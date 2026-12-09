"use client";

// V100 (MASTER_SPEC Section 150) Room Registry: admin integrity view over the
// room inventory with integrity tabs (No plan geometry / No BIM / No CAD /
// Dangling equipment) and a room decommission wizard. The wizard inventories
// equipment, desks, open + completed work requests, room PM schedules and
// freezes, then applies every decision in ONE setData so the Stage B delta
// sync pushes only the changed collections. BIM-sourced equipment
// (bimGlobalId / BIM_GlobalId) is never deleted, only moved or left.
import React, { useEffect, useMemo, useState } from "react";
import { AlertTriangle, DoorClosed, Map as MapIcon, QrCode, Wrench, X } from "lucide-react";
import { formatDateDDMMYYYY } from "@cafm/shared-schema";
import type { BaseWorkRequest, Equipment, PM_Schedule, Room } from "@cafm/shared-schema";
import { useApp } from "@/lib/hooks/useApp";
import { useActiveUserPermissions, useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import type { DemoData, ExtractedDesk } from "@/lib/cafm-data";
import { applyEquipmentMoveWithWorkRequests, findOpenReferencingWorkRequests } from "@/lib/equipment-move";
import { downloadBulkDoorLabels, downloadSingleDoorLabel, roomsForLabelScope, type DoorLabelContext } from "@/lib/door-labels";
import { applyAreaDecision, areaConflict, type AreaDecision } from "@/lib/floor-import/areas";
import { fetchBimModels } from "@/components/common/LocateInBim";

const TERMINAL_PERCENTAGES = [27, 29, 100];
type Tab = "all" | "geometry" | "bim" | "cad" | "dangling" | "missing";
type Step = "inventory" | "decide" | "review" | "done";
type EquipmentChoice = "move" | "leave" | "delete";
type DeskChoice = "move" | "delete";
type WrChoice = "leave" | "move" | "cancel";
type ScheduleChoice = "leave" | "retarget" | "deactivate";
interface Options {
  mode: "decommission" | "merge";
  targetKey: string | null;
  equipment: EquipmentChoice;
  desks: DeskChoice;
  openWr: WrChoice;
  cancelReason: string;
  schedules: ScheduleChoice;
}
const DEFAULT_OPTIONS: Options = { mode: "decommission", targetKey: null, equipment: "move", desks: "move", openWr: "move", cancelReason: "", schedules: "deactivate" };
interface RoomStats {
  equipment: Equipment[];
  desks: ExtractedDesk[];
  openWr: BaseWorkRequest[];
  completedWr: number;
  schedules: PM_Schedule[];
  freezes: number;
}
const EMPTY_STATS: RoomStats = { equipment: [], desks: [], openWr: [], completedWr: 0, schedules: [], freezes: 0 };
const keyOf = (bl: string | undefined, level: string | undefined, code: string | undefined) => `${bl ?? ""}|${level ?? ""}|${code ?? ""}`;
const roomKeyOf = (room: Pick<Room, "bl_id" | "LevelName" | "RoomCode">) => keyOf(room.bl_id, room.LevelName, room.RoomCode);
const isOpen = (wr: BaseWorkRequest) => !TERMINAL_PERCENTAGES.includes(wr.Percentage);
const locationLabel = (bl: string, level: string, code: string) => `${bl} / ${level} / ${code}`;
const isBimSourced = (item: Equipment) => !!(item.bimGlobalId || item.BIM_GlobalId);
// V101 (Section 151) + V143 (Section 192): honest per-room BIM membership. The model
// content comes from the /api/bim-models list entry's URL (bundled /bim/ file OR the
// durable bucket public URL for uploaded models), unpacks it with the browser-native
// DecompressionStream when compressed and collects the quoted strings of every
// IFCSPACE line (Name / Description / LongName / ObjectType); a room counts as
// "in model" when its code appears among them. No web-ifc WASM.
const fetchIfcSpaceCodes = async (siteId: string, bl: string): Promise<string[]> => {
  const entry = (await fetchBimModels(siteId).catch(() => [])).find((model) => model.buildingId === bl);
  if (!entry?.url) throw new Error(`No BIM model for ${bl}`);
  const res = await fetch(entry.url, { cache: "no-store" });
  if (!res.ok) throw new Error(`No BIM model for ${bl}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = entry.compressed
    ? await (typeof DecompressionStream === "undefined"
        ? Promise.reject(new Error("This browser cannot unpack the model file."))
        : new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).text())
    : new TextDecoder().decode(bytes);
  const codes = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.includes("IFCSPACE(")) continue;
    for (const match of line.matchAll(/'([^']*)'/g)) {
      const value = match[1].trim();
      if (value && value.length <= 64 && /^[\x21-\x7E]+$/.test(value)) codes.add(value);
    }
  }
  return [...codes];
};
const chip = (text: string, tone: "ok" | "warn" | "bad" | "muted") => (
  <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-bold ${tone === "ok" ? "bg-emerald-100 text-emerald-800" : tone === "warn" ? "bg-amber-100 text-amber-800" : tone === "bad" ? "bg-rose-100 text-rose-800" : "bg-slate-200 text-slate-600"}`}>{text}</span>
);
const th = "px-2 py-1.5 text-left text-[11px] font-semibold uppercase tracking-wide text-slate-500";
const td = "px-2 py-1.5 text-xs";

export function RoomRegistry() {
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const { canAccess, currentRole } = useApp();
  const { profile } = useActiveUserPermissions();
  const canWrite = canAccess("locations.write");
  const actorName = profile?.fullName?.trim() || activePerson;
  const [tab, setTab] = useState<Tab>("all");
  const [query, setQuery] = useState("");
  const [wizardKey, setWizardKey] = useState<string | null>(null);
  const [step, setStep] = useState<Step>("inventory");
  const [options, setOptions] = useState<Options>(DEFAULT_OPTIONS);
  const [bimCovered, setBimCovered] = useState<Record<string, boolean>>({});
  const [modelCodes, setModelCodes] = useState<Record<string, string[]>>({});
  const [scanning, setScanning] = useState(false);
  const [danglingChoice, setDanglingChoice] = useState<Record<string, { action: "leave" | "move" | "delete"; targetKey?: string }>>({});
  // V124 (Section 173): manual area override input per room row (CAD-vs-BIM conflict choice).
  const [areaManual, setAreaManual] = useState<Record<string, string>>({});
  const decideArea = (room: Room, decision: AreaDecision) => setData((current) => ({
    ...current,
    rooms: current.rooms.map((entry) =>
      entry.SiteId === room.SiteId && entry.bl_id === room.bl_id && entry.LevelName === room.LevelName && entry.RoomCode === room.RoomCode
        ? applyAreaDecision(entry, decision) : entry),
  }));

  const siteRooms = useMemo(() => data.rooms.filter((room) => room.SiteId === activeSiteId), [data.rooms, activeSiteId]);
  const roomByKey = useMemo(() => new Map(siteRooms.map((room) => [roomKeyOf(room), room])), [siteRooms]);
  const buildings = useMemo(() => Array.from(new Set(siteRooms.map((room) => room.bl_id))).sort(), [siteRooms]);
  // V145 (Section 194): door label export - client-side PDF from the state
  // already in the store, no server round-trip. Bulk scope: one floor or one building.
  const [bulkBuilding, setBulkBuilding] = useState("");
  const [bulkScope, setBulkScope] = useState<"building" | "floor">("building");
  const [bulkFloor, setBulkFloor] = useState("");
  const labelCtx = useMemo<DoorLabelContext>(
    () => ({ siteId: activeSiteId, buildings: data.buildings, people: data.cifmPeople }),
    [activeSiteId, data.buildings, data.cifmPeople]);
  const bulkBuildingId = bulkBuilding || buildings[0] || "";
  const bulkLevelName = bulkScope === "floor" ? bulkFloor || undefined : undefined;
  const downloadLabels = () => {
    if (!bulkBuildingId) return;
    void downloadBulkDoorLabels(
      roomsForLabelScope(data.rooms, activeSiteId, bulkBuildingId, bulkLevelName, data.floors),
      labelCtx, { buildingId: bulkBuildingId, levelName: bulkLevelName });
  };

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const results: Record<string, boolean> = {};
      await Promise.all(buildings.map(async (bl) => {
        // V143 (Section 192): probe the /api/bim-models list (bundled + uploaded), not the hardcoded /bim/ path.
        try { results[bl] = (await fetchBimModels(activeSiteId).catch(() => [])).some((model) => model.buildingId === bl); }
        catch { results[bl] = false; }
      }));
      if (!cancelled) setBimCovered((prev) => ({ ...prev, ...results }));
    })();
    return () => { cancelled = true; };
  }, [buildings, activeSiteId]);

  // V101 (Section 151) + V143 (Section 192): unpack every model of this site (bundled + uploaded) once per click and
  // keep the IfcSpace code list per building in local state.
  const scanModelRooms = async () => {
    const targets = buildings.filter((bl) => bimCovered[bl] === true);
    if (targets.length === 0 || scanning) return;
    setScanning(true);
    const next: Record<string, string[]> = {};
    await Promise.all(targets.map(async (bl) => {
      try { next[bl] = await fetchIfcSpaceCodes(activeSiteId, bl); }
      catch { next[bl] = []; }
    }));
    setModelCodes((prev) => ({ ...prev, ...next }));
    setScanning(false);
  };

  const hasActiveCadPlan = (room: Room) => !!data.cadPlans?.some((plan) =>
    plan.siteId === activeSiteId && plan.buildingId === room.bl_id && plan.levelName === room.LevelName && plan.status === "active");

  const statsByKey = useMemo(() => {
    const map = new Map<string, RoomStats>();
    siteRooms.forEach((room) => map.set(roomKeyOf(room), { equipment: [], desks: [], openWr: [], completedWr: 0, schedules: [], freezes: 0 }));
    data.equipment.forEach((item) => { if (item.SiteId !== activeSiteId) return; const entry = map.get(keyOf(item.bl_id, item.LevelName, item.RoomCode)); if (entry) entry.equipment.push(item); });
    data.desks.forEach((desk) => { if (desk.SiteId !== activeSiteId) return; const entry = map.get(keyOf(desk.bl_id, desk.LevelName, desk.RoomCode)); if (entry) entry.desks.push(desk); });
    data.workRequests.forEach((wr) => { if (wr.SiteId !== activeSiteId) return; const entry = map.get(keyOf(wr.bl_id, wr.LevelName, wr.RoomCode)); if (!entry) return; if (isOpen(wr)) entry.openWr.push(wr); else entry.completedWr += 1; });
    data.schedules.forEach((schedule) => { if (schedule.SiteId !== activeSiteId) return; const entry = map.get(keyOf(schedule.bl_id, schedule.LevelName ?? schedule.levelName, schedule.RoomCode ?? schedule.roomCode)); if (entry) entry.schedules.push(schedule); });
    data.locationFreezes.forEach((freeze) => { if (freeze.siteId !== activeSiteId) return; const ids = freeze.roomIds ?? (freeze.roomId ? [freeze.roomId] : []); ids.forEach((id) => siteRooms.forEach((room) => { if (room.RoomCode === id || roomKeyOf(room) === id) map.get(roomKeyOf(room))!.freezes += 1; })); });
    return map;
  }, [data, siteRooms, activeSiteId]);

  const danglingEquipment = useMemo(() => data.equipment.filter((item) => item.SiteId === activeSiteId && !roomByKey.has(keyOf(item.bl_id, item.LevelName, item.RoomCode))), [data.equipment, roomByKey, activeSiteId]);

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const base = siteRooms.filter((room) => !needle || `${room.RoomCode} ${room.Name} ${room.bl_id} ${room.LevelName}`.toLowerCase().includes(needle));
    if (tab === "geometry") return base.filter((room) => !room.Polygon);
    if (tab === "bim") return base.filter((room) => bimCovered[room.bl_id] === false);
    if (tab === "cad") return base.filter((room) => !hasActiveCadPlan(room));
    if (tab === "missing") return base.filter((room) => !!room.MissingFromPlanAt);
    return base;
  }, [siteRooms, query, tab, bimCovered, data.cadPlans, activeSiteId]);

  const openWizard = (key: string) => { setWizardKey(key); setStep("inventory"); setOptions(DEFAULT_OPTIONS); };
  const closeWizard = () => { setWizardKey(null); setStep("inventory"); };
  const wizardRoom = wizardKey ? roomByKey.get(wizardKey) ?? null : null;
  const wizardStats = wizardKey ? statsByKey.get(wizardKey) ?? EMPTY_STATS : EMPTY_STATS;
  const targetRoom = options.targetKey ? roomByKey.get(options.targetKey) ?? null : null;
  const bimCount = wizardStats.equipment.filter(isBimSourced).length;
  const canConfirmDecide = (options.mode !== "merge" || !!targetRoom) && (options.openWr !== "cancel" || options.cancelReason.trim().length > 0) && (options.schedules !== "retarget" || !!targetRoom);
  const mergeTargets = wizardRoom ? siteRooms.filter((room) => roomKeyOf(room) !== roomKeyOf(wizardRoom)) : [];

  const applyDangling = (code: string) => {
    const item = data.equipment.find((entry) => entry.EquipmentCode === code && entry.SiteId === activeSiteId);
    const choice = danglingChoice[code] ?? { action: "leave" };
    if (!item || choice.action === "leave") return;
    if (choice.action === "delete") {
      if (isBimSourced(item)) return;
      setData({ ...data, equipment: data.equipment.filter((entry) => !(entry.EquipmentCode === code && entry.SiteId === activeSiteId)) });
    } else {
      const target = choice.targetKey ? roomByKey.get(choice.targetKey) : undefined;
      if (!target) return;
      const now = new Date().toISOString();
      const targetLocation = { bl_id: target.bl_id, LevelName: target.LevelName, RoomCode: target.RoomCode };
      // V120 Section 169: the dangling fix moves the equipment, and its open
      // referencing work requests follow through the shared move helper.
      const moved = applyEquipmentMoveWithWorkRequests({
        equipment: data.equipment, workRequests: data.workRequests, siteId: activeSiteId, equipmentCode: code,
        nextEquipment: { ...item, ...targetLocation, Activity: [...(item.Activity ?? []), { id: crypto.randomUUID(), kind: "log" as const, actorId: activePerson, actorName, actorRole: currentRole, createdAt: now, text: `Moved from dangling location ${locationLabel(item.bl_id, item.LevelName, item.RoomCode)} to ${locationLabel(target.bl_id, target.LevelName, target.RoomCode)} by the Room Registry.` }] },
        target: targetLocation,
        movedWrIds: new Set(findOpenReferencingWorkRequests(data.workRequests, code, activeSiteId).map((wr) => wr.WR_ID)),
        actor: { id: activePerson, name: actorName, role: currentRole }, now,
      });
      setData({ ...data, equipment: moved.equipment, workRequests: moved.workRequests });
    }
    setDanglingChoice((prev) => { const next = { ...prev }; delete next[code]; return next; });
  };

  const applyWizard = () => {
    const room = wizardRoom;
    if (!room || !canWrite) return;
    const stats = wizardStats;
    const sourceKey = roomKeyOf(room);
    const target = targetRoom;
    const now = new Date().toISOString();
    const log = (text: string) => ({ id: crypto.randomUUID(), kind: "log" as const, actorId: activePerson, actorName, actorRole: currentRole, createdAt: now, text });
    const deleteEquipCodes = new Set(options.equipment === "delete" ? stats.equipment.filter((item) => !isBimSourced(item)).map((item) => item.EquipmentCode) : []);
    const deleteDeskIds = new Set(options.desks === "delete" ? stats.desks.map((desk) => desk.id) : []);
    const moveEquipment = options.equipment === "move" && !!target;
    const moveDesks = options.desks === "move" && !!target;
    const moveWr = options.openWr === "move" && !!target;
    const retargetSchedules = options.schedules === "retarget" && !!target;
    const next: DemoData = {
      ...data,
      rooms: data.rooms.filter((entry) => !(entry.SiteId === room.SiteId && roomKeyOf(entry) === sourceKey)),
      equipment: data.equipment.filter((entry) => !deleteEquipCodes.has(entry.EquipmentCode)).map((entry) => {
        if (!moveEquipment || entry.SiteId !== room.SiteId || keyOf(entry.bl_id, entry.LevelName, entry.RoomCode) !== sourceKey) return entry;
        return { ...entry, bl_id: target!.bl_id, LevelName: target!.LevelName, RoomCode: target!.RoomCode,
          Activity: [...(entry.Activity ?? []), log(`Moved from ${locationLabel(room.bl_id, room.LevelName, room.RoomCode)} to ${locationLabel(target!.bl_id, target!.LevelName, target!.RoomCode)} while decommissioning the source room.`)] };
      }),
      desks: data.desks.filter((desk) => !deleteDeskIds.has(desk.id)).map((desk) => {
        if (!moveDesks || desk.SiteId !== room.SiteId || keyOf(desk.bl_id, desk.LevelName, desk.RoomCode) !== sourceKey) return desk;
        return { ...desk, bl_id: target!.bl_id, LevelName: target!.LevelName, RoomCode: target!.RoomCode };
      }),
      workRequests: data.workRequests.map((wr) => {
        if (wr.SiteId !== room.SiteId || keyOf(wr.bl_id, wr.LevelName, wr.RoomCode) !== sourceKey || !isOpen(wr)) return wr;
        if (options.openWr === "cancel") return { ...wr, Percentage: 27, WorkRequestStatus: "Cancelled", WorkRequestSubstatus: "Cancelled", IsFrozen: false, UpdatedAt: now,
          Activity: [...(wr.Activity ?? []), log(`Cancelled by the Room Registry wizard while decommissioning ${locationLabel(room.bl_id, room.LevelName, room.RoomCode)}. Reason: ${options.cancelReason.trim()}`)] };
        if (moveWr) return { ...wr, bl_id: target!.bl_id, LevelName: target!.LevelName, RoomCode: target!.RoomCode, levelName: target!.LevelName, roomCode: target!.RoomCode, ProblemLocation: locationLabel(target!.bl_id, target!.LevelName, target!.RoomCode), UpdatedAt: now,
          Activity: [...(wr.Activity ?? []), log(`Moved from ${locationLabel(room.bl_id, room.LevelName, room.RoomCode)} to ${locationLabel(target!.bl_id, target!.LevelName, target!.RoomCode)} while decommissioning the source room.`)] };
        return wr;
      }),
      schedules: data.schedules.map((schedule) => {
        const key = keyOf(schedule.bl_id, schedule.LevelName ?? schedule.levelName, schedule.RoomCode ?? schedule.roomCode);
        if (schedule.SiteId !== room.SiteId || key !== sourceKey) return schedule;
        if (options.schedules === "deactivate") return { ...schedule, IsActive: false, UpdatedAt: now };
        if (retargetSchedules) return { ...schedule, bl_id: target!.bl_id, LevelName: target!.LevelName, RoomCode: target!.RoomCode, levelName: target!.LevelName, roomCode: target!.RoomCode, targetType: "room", targetKey: `RM:${target!.bl_id}|${target!.LevelName}|${target!.RoomCode}`, UpdatedAt: now };
        return schedule;
      }),
    };
    setData(next);
    setStep("done");
  };

  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "all", label: "All rooms", count: siteRooms.length },
    { id: "geometry", label: "No plan geometry", count: siteRooms.filter((room) => !room.Polygon).length },
    { id: "bim", label: "No BIM model", count: siteRooms.filter((room) => bimCovered[room.bl_id] === false).length },
    { id: "cad", label: "No CAD plan", count: siteRooms.filter((room) => !hasActiveCadPlan(room)).length },
    { id: "dangling", label: "Dangling equipment", count: danglingEquipment.length },
    { id: "missing", label: "Missing from latest plan", count: siteRooms.filter((room) => !!room.MissingFromPlanAt).length },
  ];

  return (
    <div className="space-y-3 p-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-bold"><DoorClosed className="h-5 w-5" /> Room Registry</h1>
          <p className="text-xs text-slate-500">Integrity of the room inventory for site {activeSiteId}. BIM coverage checks bundled and uploaded models (via the /api/bim-models catalogue).</p>
        </div>
        <div className="flex items-center gap-2">
          <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder="Search room, name, building, floor" className="w-64 rounded border px-2 py-1 text-xs" aria-label="Search rooms" />
          {buildings.length > 0 && <>
            <select value={bulkBuildingId} onChange={(event) => { setBulkBuilding(event.target.value); setBulkFloor(""); }}
              className="rounded border px-2 py-1 text-xs" aria-label="Door labels building">
              {buildings.map((bl) => <option key={bl} value={bl}>{bl}</option>)}
            </select>
            <select value={bulkScope} onChange={(event) => setBulkScope(event.target.value as "building" | "floor")}
              className="rounded border px-2 py-1 text-xs" aria-label="Door labels scope">
              <option value="building">This building</option>
              <option value="floor">This floor</option>
            </select>
            {bulkScope === "floor" && (
              <select value={bulkFloor} onChange={(event) => setBulkFloor(event.target.value)}
                className="rounded border px-2 py-1 text-xs" aria-label="Door labels floor">
                <option value="">Select floor…</option>
                {data.floors.filter((floor) => floor.SiteId === activeSiteId && floor.bl_id === bulkBuildingId)
                  .map((floor) => <option key={floor.LevelName} value={floor.LevelName}>{floor.LevelName}</option>)}
              </select>
            )}
            <button type="button" onClick={downloadLabels} disabled={bulkScope === "floor" && !bulkFloor}
              title="One A4 PDF, one door label per page, rooms ordered basement-first then by room code"
              className="flex items-center gap-1 rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-40">
              <QrCode className="h-3.5 w-3.5" /> Door labels PDF
            </button>
          </>}
          {buildings.some((bl) => bimCovered[bl] === true) && (
            <button type="button" onClick={scanModelRooms} disabled={scanning}
              title="Unpacks the models of this site (bundled + uploaded) and marks each room as being in the model or not (the honest per-room check; the chip alone only says whether the building has a model file)."
              className="rounded border px-3 py-1 text-xs font-semibold disabled:opacity-40">
              {scanning ? "Checking models..." : Object.keys(modelCodes).length > 0 ? "Re-check rooms against model" : "Check rooms against model"}
            </button>
          )}
        </div>
      </div>
      {Object.keys(modelCodes).length > 0 && (
        <p className="text-[11px] text-slate-500">Model room check loaded for: {Object.keys(modelCodes).join(", ")}. Rooms of those buildings now show an "in model" or "not in model" chip.</p>
      )}
      <div className="flex flex-wrap gap-1 border-b pb-1">
        {tabs.map((entry) => (
          <button key={entry.id} onClick={() => setTab(entry.id)}
            className={`rounded-t px-3 py-1.5 text-xs font-semibold ${tab === entry.id ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200"}`}>
            {entry.label} <span className={`ml-1 rounded-full px-1.5 text-[10px] ${tab === entry.id ? "bg-white/20" : "bg-white"}`}>{entry.count}</span>
          </button>
        ))}
      </div>
      {tab === "dangling" ? (
        <div className="overflow-auto rounded-lg border bg-white">
          <table className="w-full">
            <thead className="bg-slate-50"><tr><th className={th}>Equipment</th><th className={th}>Claimed location</th><th className={th}>Source</th><th className={th}>Fix</th></tr></thead>
            <tbody>
              {danglingEquipment.length === 0 && <tr><td className={td} colSpan={4}>No dangling equipment. Every equipment record points to a room that exists.</td></tr>}
              {danglingEquipment.map((item) => {
                const choice = danglingChoice[item.EquipmentCode] ?? { action: "leave" as const };
                return (
                  <tr key={item.EquipmentCode} className="border-t">
                    <td className={td}><span className="font-semibold">{item.EquipmentCode}</span> {item.EquipmentName}</td>
                    <td className={td}>{locationLabel(item.bl_id, item.LevelName, item.RoomCode)} {chip("missing room", "bad")}</td>
                    <td className={td}>{isBimSourced(item) ? chip("BIM", "warn") : chip("manual", "muted")}</td>
                    <td className={td}>
                      <div className="flex items-center gap-1">
                        <select value={choice.action} onChange={(event) => setDanglingChoice((prev) => ({ ...prev, [item.EquipmentCode]: { ...choice, action: event.target.value as "leave" | "move" | "delete" } }))} className="rounded border px-1 py-0.5 text-xs" aria-label={`Fix for ${item.EquipmentCode}`}>
                          <option value="leave">Leave as is</option>
                          <option value="move">Move to room</option>
                          <option value="delete" disabled={isBimSourced(item)}>Delete</option>
                        </select>
                        {choice.action === "move" && (
                          <select value={choice.targetKey ?? ""} onChange={(event) => setDanglingChoice((prev) => ({ ...prev, [item.EquipmentCode]: { action: "move", targetKey: event.target.value } }))} className="rounded border px-1 py-0.5 text-xs" aria-label="Target room">
                            <option value="">Select room</option>
                            {siteRooms.map((room) => <option key={roomKeyOf(room)} value={roomKeyOf(room)}>{locationLabel(room.bl_id, room.LevelName, room.RoomCode)} {room.Name}</option>)}
                          </select>
                        )}
                        {canWrite && <button onClick={() => applyDangling(item.EquipmentCode)} disabled={choice.action === "leave" || (choice.action === "move" && !choice.targetKey)} className="rounded bg-slate-800 px-2 py-0.5 text-xs font-semibold text-white disabled:opacity-40">Apply</button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="overflow-auto rounded-lg border bg-white">
          <table className="w-full">
            <thead className="bg-slate-50"><tr>
              <th className={th}>Room</th><th className={th}>Name</th><th className={th}>Building / Floor</th>
              <th className={th}>Geometry</th><th className={th}>Coverage</th><th className={th}>Contents</th><th className={th}></th>
            </tr></thead>
            <tbody>
              {rows.length === 0 && <tr><td className={td} colSpan={7}>No rooms match this view.</td></tr>}
              {rows.map((room) => {
                const stats = statsByKey.get(roomKeyOf(room)) ?? EMPTY_STATS;
                return (
                  <tr key={roomKeyOf(room)} className="border-t hover:bg-slate-50">
                    <td className={td}><span className="font-semibold">{room.RoomCode}</span> {room.IsActive === false ? chip("inactive", "muted") : null} {room.MissingFromPlanAt ? chip(`missing from plan ${formatDateDDMMYYYY(room.MissingFromPlanAt)}`, "bad") : null}</td>
                    <td className={td}>{room.Name}</td>
                    <td className={td}>{room.bl_id} / {room.LevelName}</td>
                    <td className={td}>
                      {room.Polygon ? chip(room.PolygonSource ?? "geometry", "ok") : chip("no geometry", "bad")}
                      {room.NetAreaM2 != null && <> {chip(`area ${room.NetAreaM2} m² · ${room.AreaSource ?? "auto"}`, "muted")}</>}
                      {(() => {
                        const conflict = areaConflict(room);
                        if (!conflict) return null;
                        const key = roomKeyOf(room);
                        const manual = areaManual[key] ?? "";
                        return (
                          <div className="mt-1 rounded border border-amber-300 bg-amber-50 p-1 text-[11px] text-amber-900">
                            CAD {conflict.cad} m² vs BIM {conflict.bim} m² differ. Which is correct?
                            {canWrite && <div className="mt-1 flex flex-wrap items-center gap-1">
                              <button onClick={() => decideArea(room, { source: "CAD", value: conflict.cad })} className="rounded bg-slate-800 px-1.5 py-0.5 text-white">Use CAD {conflict.cad}</button>
                              <button onClick={() => decideArea(room, { source: "BIM", value: conflict.bim })} className="rounded bg-slate-800 px-1.5 py-0.5 text-white">Use BIM {conflict.bim}</button>
                              <input type="number" value={manual} onChange={(event) => setAreaManual((prev) => ({ ...prev, [key]: event.target.value }))} placeholder="manual m²" className="w-20 rounded border px-1 py-0.5" aria-label={`Manual area for ${room.RoomCode}`} />
                              <button disabled={!manual.trim() || !Number.isFinite(Number(manual))} onClick={() => decideArea(room, { source: "Manual", value: Number(manual) })} className="rounded bg-slate-800 px-1.5 py-0.5 text-white disabled:opacity-40">Set manual</button>
                            </div>}
                          </div>
                        );
                      })()}
                    </td>
                    <td className={td}>
                      {hasActiveCadPlan(room) ? chip("CAD plan", "ok") : chip("no CAD", "warn")}&nbsp;
                      {modelCodes[room.bl_id]
                        ? (modelCodes[room.bl_id].includes(room.RoomCode) ? chip("in model", "ok") : chip("not in model", "bad"))
                        : bimCovered[room.bl_id] === false ? chip("no BIM", "warn") : bimCovered[room.bl_id] === true ? chip("BIM", "ok") : chip("BIM check", "muted")}
                    </td>
                    <td className={td}>{stats.equipment.length} eq, {stats.desks.length} desks, {stats.openWr.length} open WR, {stats.completedWr} closed WR, {stats.schedules.length} PM{stats.freezes > 0 ? `, ${stats.freezes} freeze${stats.freezes > 1 ? "s" : ""}` : ""}</td>
                    <td className={td}>
                      <div className="flex flex-wrap gap-1">
                        <button onClick={() => void downloadSingleDoorLabel(room, labelCtx)}
                          title="Download the printable door label for this room (A4 PDF, building color band + QR code of the room code)"
                          className="flex items-center gap-1 rounded border px-2 py-0.5 text-xs font-semibold hover:bg-slate-100">
                          <QrCode className="h-3 w-3" /> Door label
                        </button>
                        {canWrite && <button onClick={() => openWizard(roomKeyOf(room))} className="rounded bg-rose-600 px-2 py-0.5 text-xs font-semibold text-white hover:bg-rose-700">Decommission</button>}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {wizardRoom && (
        <div role="dialog" aria-modal="true" aria-label="Room decommission wizard" className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="flex max-h-[85vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
            <div className="flex items-center justify-between border-b px-4 py-2">
              <div className="text-sm font-bold">Decommission {locationLabel(wizardRoom.bl_id, wizardRoom.LevelName, wizardRoom.RoomCode)} {wizardRoom.Name}</div>
              <button onClick={closeWizard} aria-label="Close wizard" className="rounded p-1 hover:bg-slate-100"><X className="h-4 w-4" /></button>
            </div>
            <div className="flex-1 space-y-3 overflow-auto p-4 text-xs">
              {step === "inventory" && (
                <div className="space-y-3">
                  <p className="font-semibold">Step 1 of 3: everything that references this room</p>
                  <section className="rounded border p-2">
                    <h3 className="mb-1 flex items-center gap-1 font-semibold"><MapIcon className="h-3.5 w-3.5" /> The room itself</h3>
                    <p>Geometry: {wizardRoom.Polygon ? `${wizardRoom.PolygonSource ?? "source"} polygon` : "none"}. {hasActiveCadPlan(wizardRoom) ? "An active CAD plan covers its floor." : "No active CAD plan covers its floor."} {bimCovered[wizardRoom.bl_id] === true ? "A BIM model covers its building." : "No BIM model detected for its building."}{modelCodes[wizardRoom.bl_id] ? (modelCodes[wizardRoom.bl_id].includes(wizardRoom.RoomCode) ? " The room exists in the model." : " The room does NOT exist in the model.") : ""}</p>
                  </section>
                  <section className="rounded border p-2">
                    <h3 className="mb-1 flex items-center gap-1 font-semibold"><Wrench className="h-3.5 w-3.5" /> Equipment ({wizardStats.equipment.length})</h3>
                    {wizardStats.equipment.length === 0 ? <p>No equipment in this room.</p> : <ul className="list-inside list-disc">{wizardStats.equipment.map((item) => <li key={item.EquipmentCode}>{item.EquipmentCode} {item.EquipmentName} {isBimSourced(item) ? chip("BIM-sourced, never deleted", "warn") : null}</li>)}</ul>}
                  </section>
                  <section className="rounded border p-2">
                    <h3 className="mb-1 font-semibold">Desks ({wizardStats.desks.length})</h3>
                    {wizardStats.desks.length === 0 ? <p>No desks in this room.</p> : <p>{wizardStats.desks.map((desk) => desk.name ?? desk.id).join(", ")}</p>}
                  </section>
                  <section className="rounded border p-2">
                    <h3 className="mb-1 font-semibold">Work requests</h3>
                    <p>Open: {wizardStats.openWr.length === 0 ? "none" : wizardStats.openWr.map((wr) => `${wr.WR_ID} (${wr.Percentage}%)`).join(", ")}</p>
                    <p>Completed or closed: {wizardStats.completedWr}. These are never changed by the wizard; their stored location stays as history.</p>
                  </section>
                  <section className="rounded border p-2">
                    <h3 className="mb-1 font-semibold">Room PM schedules ({wizardStats.schedules.length})</h3>
                    {wizardStats.schedules.length === 0 ? <p>No PM schedules target this room.</p> : <ul className="list-inside list-disc">{wizardStats.schedules.map((schedule) => <li key={schedule.ScheduleId}>{schedule.ScheduleId} {schedule.Title ?? schedule.ChecklistCode} {schedule.IsActive === false ? chip("already inactive", "muted") : null}</li>)}</ul>}
                  </section>
                  {wizardStats.freezes > 0 && (
                    <p className="flex items-center gap-1 rounded border border-amber-300 bg-amber-50 p-2 font-semibold text-amber-800"><AlertTriangle className="h-3.5 w-3.5" /> {wizardStats.freezes} active location freeze(s) mention this room. Freezes are never changed automatically; clear them on the freeze board first if needed.</p>
                  )}
                </div>
              )}
              {step === "decide" && (
                <div className="space-y-3">
                  <p className="font-semibold">Step 2 of 3: decide what happens to each part</p>
                  <label className="block font-semibold">Mode
                    <select value={options.mode} onChange={(event) => setOptions((prev) => ({ ...prev, mode: event.target.value as "decommission" | "merge" }))} className="mt-1 w-full rounded border px-2 py-1">
                      <option value="decommission">Decommission (remove the room)</option>
                      <option value="merge">Merge into another room</option>
                    </select>
                  </label>
                  {options.mode === "merge" && (
                    <label className="block font-semibold">Merge target room
                      <select value={options.targetKey ?? ""} onChange={(event) => setOptions((prev) => ({ ...prev, targetKey: event.target.value || null }))} className="mt-1 w-full rounded border px-2 py-1">
                        <option value="">Select the room that receives everything</option>
                        {mergeTargets.map((room) => <option key={roomKeyOf(room)} value={roomKeyOf(room)}>{locationLabel(room.bl_id, room.LevelName, room.RoomCode)} {room.Name}</option>)}
                      </select>
                    </label>
                  )}
                  <fieldset className="space-y-1 rounded border p-2">
                    <legend className="font-semibold">Equipment ({wizardStats.equipment.length})</legend>
                    <label className="flex items-center gap-2"><input type="radio" name="equipment" checked={options.equipment === "move"} onChange={() => setOptions((prev) => ({ ...prev, equipment: "move" }))} /> Move to {options.mode === "merge" ? "the merge target" : "a target room"} {targetRoom ? `(${locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode)})` : ""}</label>
                    <label className="flex items-center gap-2"><input type="radio" name="equipment" checked={options.equipment === "leave"} onChange={() => setOptions((prev) => ({ ...prev, equipment: "leave" }))} /> Leave in place (stays flagged as dangling)</label>
                    <label className="flex items-center gap-2"><input type="radio" name="equipment" checked={options.equipment === "delete"} onChange={() => setOptions((prev) => ({ ...prev, equipment: "delete" }))} /> Delete{bimCount > 0 ? ` (the ${bimCount} BIM-sourced item(s) stay and are only flagged)` : ""}</label>
                  </fieldset>
                  <fieldset className="space-y-1 rounded border p-2">
                    <legend className="font-semibold">Desks ({wizardStats.desks.length})</legend>
                    <label className="flex items-center gap-2"><input type="radio" name="desks" checked={options.desks === "move"} onChange={() => setOptions((prev) => ({ ...prev, desks: "move" }))} /> Move{targetRoom ? ` to ${locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode)}` : ""}</label>
                    <label className="flex items-center gap-2"><input type="radio" name="desks" checked={options.desks === "delete"} onChange={() => setOptions((prev) => ({ ...prev, desks: "delete" }))} /> Delete</label>
                  </fieldset>
                  <fieldset className="space-y-1 rounded border p-2">
                    <legend className="font-semibold">Open work requests ({wizardStats.openWr.length})</legend>
                    <label className="flex items-center gap-2"><input type="radio" name="openwr" checked={options.openWr === "move"} onChange={() => setOptions((prev) => ({ ...prev, openWr: "move" }))} /> Move{targetRoom ? ` to ${locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode)}` : ""}</label>
                    <label className="flex items-center gap-2"><input type="radio" name="openwr" checked={options.openWr === "leave"} onChange={() => setOptions((prev) => ({ ...prev, openWr: "leave" }))} /> Leave open (stays flagged as dangling)</label>
                    <label className="flex items-center gap-2"><input type="radio" name="openwr" checked={options.openWr === "cancel"} onChange={() => setOptions((prev) => ({ ...prev, openWr: "cancel" }))} /> Cancel with a reason</label>
                    {options.openWr === "cancel" && <textarea value={options.cancelReason} onChange={(event) => setOptions((prev) => ({ ...prev, cancelReason: event.target.value }))} placeholder="Reason written into each cancelled work request" className="mt-1 w-full rounded border px-2 py-1" rows={2} />}
                  </fieldset>
                  <fieldset className="space-y-1 rounded border p-2">
                    <legend className="font-semibold">Room PM schedules ({wizardStats.schedules.length})</legend>
                    <label className="flex items-center gap-2"><input type="radio" name="schedules" checked={options.schedules === "deactivate"} onChange={() => setOptions((prev) => ({ ...prev, schedules: "deactivate" }))} /> Deactivate (IsActive: false)</label>
                    <label className="flex items-center gap-2"><input type="radio" name="schedules" checked={options.schedules === "retarget"} onChange={() => setOptions((prev) => ({ ...prev, schedules: "retarget" }))} disabled={!targetRoom} /> Retarget{targetRoom ? ` to ${locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode)}` : " (needs a target room)"}</label>
                    <label className="flex items-center gap-2"><input type="radio" name="schedules" checked={options.schedules === "leave"} onChange={() => setOptions((prev) => ({ ...prev, schedules: "leave" }))} /> Leave (stays flagged as dangling)</label>
                  </fieldset>
                </div>
              )}
              {step === "review" && (
                <div className="space-y-2">
                  <p className="font-semibold">Step 3 of 3: review every change before confirming</p>
                  <ol className="list-inside list-decimal space-y-1">
                    <li>Room {locationLabel(wizardRoom.bl_id, wizardRoom.LevelName, wizardRoom.RoomCode)} {wizardRoom.Name} is {options.mode === "merge" ? `merged into ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "..."}` : "removed"}.</li>
                    <li>Equipment: {options.equipment === "delete" ? `delete ${wizardStats.equipment.filter((item) => !isBimSourced(item)).length} of ${wizardStats.equipment.length}${bimCount > 0 ? `, ${bimCount} BIM-sourced item(s) left in place` : ""}` : options.equipment === "move" ? `move ${wizardStats.equipment.length} to ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "..."}` : `leave ${wizardStats.equipment.length} in place (dangling)`}. Each move gets an Activity log entry.</li>
                    <li>Desks: {options.desks === "delete" ? `delete ${wizardStats.desks.length}` : `move ${wizardStats.desks.length} to ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "..."}`}.</li>
                    <li>Open work requests: {options.openWr === "cancel" ? `cancel ${wizardStats.openWr.length} (27% / Cancelled) with reason "${options.cancelReason.trim()}"` : options.openWr === "move" ? `move ${wizardStats.openWr.length} to ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "..."}` : `leave ${wizardStats.openWr.length} open (dangling)`}.</li>
                    <li>Completed work requests ({wizardStats.completedWr}): never changed.</li>
                    <li>PM schedules: {options.schedules === "deactivate" ? `deactivate ${wizardStats.schedules.length}` : options.schedules === "retarget" ? `retarget ${wizardStats.schedules.length} to ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "..."}` : `leave ${wizardStats.schedules.length} (dangling)`}.</li>
                    <li>Location freezes ({wizardStats.freezes}): never changed automatically.</li>
                  </ol>
                  <p className="rounded border border-amber-300 bg-amber-50 p-2 text-amber-800">This applies in one save. The next sync pushes only the changed collections.</p>
                </div>
              )}
              {step === "done" && (
                <div className="space-y-2">
                  <p className="font-semibold text-emerald-700">Done. The room was {options.mode === "merge" ? `merged into ${targetRoom ? locationLabel(targetRoom.bl_id, targetRoom.LevelName, targetRoom.RoomCode) : "the target"}` : "decommissioned"} and every chosen action was applied in one save.</p>
                  <p>The list refreshes automatically. Work request and equipment moves carry an Activity log entry naming {actorName}.</p>
                </div>
              )}
            </div>
            {step !== "done" && (
              <div className="flex items-center justify-between border-t px-4 py-2">
                <button onClick={() => (step === "decide" ? setStep("inventory") : step === "review" ? setStep("decide") : closeWizard())} className="rounded border px-3 py-1 text-xs font-semibold">Back</button>
                <div className="flex gap-2">
                  {step === "inventory" && <button onClick={() => setStep("decide")} className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white">Next</button>}
                  {step === "decide" && <button onClick={() => setStep("review")} disabled={!canConfirmDecide} className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white disabled:opacity-40">Next</button>}
                  {step === "review" && <button onClick={applyWizard} className="rounded bg-rose-600 px-3 py-1 text-xs font-semibold text-white hover:bg-rose-700">Confirm and apply</button>}
                </div>
              </div>
            )}
            {step === "done" && (
              <div className="flex justify-end border-t px-4 py-2"><button onClick={closeWizard} className="rounded bg-slate-800 px-3 py-1 text-xs font-semibold text-white">Close</button></div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
