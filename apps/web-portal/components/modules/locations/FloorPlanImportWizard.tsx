"use client";

import React, { useMemo, useState } from "react";
import type { Floor } from "@cafm/shared-schema";
import { useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import type { CadPlan } from "@/lib/cafm-data";
import { parseCadSource, storeCadPlanFile } from "@/lib/floor-import/cad-source";
import { fetchIfcModelInfo, fetchIfcModelText, parseIfcModel, produceIfcSnapshot, type IfcModelInfo } from "@/lib/floor-import/ifc-source";
import { computeFloorDiff } from "@/lib/floor-import/differ";
import { parsePlanFileName } from "@/lib/floor-import/metadata";
import { buildFloorImportApply, type NewRoomAttributes } from "@/lib/floor-import/apply";
import type { FloorDiff, FloorSnapshot } from "@/lib/floor-import/types";
import { DiffReviewPanel } from "./import/DiffReviewPanel";
import { NewRoomAttributesPanel } from "./import/NewRoomAttributes";

// V121 (Section 170): floor-plan import wizard (phase 1 = CAD/DXF source).
// Steps: file -> metadata (building/floor, smart defaults, new floor possible)
// -> diff review (new / missing / changed panels) -> attributes for new rooms
// -> review & confirm -> ONE setData applies everything. Replaces the blind
// upsert body of CadUpload, which now only launches this wizard.

type Step = "file" | "metadata" | "diff" | "attributes" | "confirm" | "done";

const REGISTRY_HREF = "/admin/room-registry";

export function FloorPlanImportWizard({ initialFloor, onClose }: { initialFloor?: Floor; onClose: () => void }) {
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const [step, setStep] = useState<Step>("file");
  const [source, setSource] = useState<"cad" | "ifc">("cad");
  const [file, setFile] = useState<File | null>(null);
  const [snapshot, setSnapshot] = useState<FloorSnapshot | null>(null);
  // V123 (Section 172): BIM source state - probed model per building, loaded text + storeys.
  const [ifcModels, setIfcModels] = useState<Record<string, IfcModelInfo | null | undefined>>({});
  const [ifcText, setIfcText] = useState("");
  const [ifcStoreys, setIfcStoreys] = useState<string[]>([]);
  const [ifcLoading, setIfcLoading] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [blId, setBlId] = useState(initialFloor?.bl_id ?? "");
  const [levelName, setLevelName] = useState(initialFloor?.LevelName ?? "");
  const [createFloor, setCreateFloor] = useState(false);
  const [floorNumber, setFloorNumber] = useState(1);
  const [diff, setDiff] = useState<FloorDiff | null>(null);
  const [newPlan, setNewPlan] = useState<CadPlan | null>(null);
  const [planNote, setPlanNote] = useState("");
  const [selectedNew, setSelectedNew] = useState<Set<string>>(new Set());
  const [selectedChanged, setSelectedChanged] = useState<Set<string>>(new Set());
  const [attributes, setAttributes] = useState<Record<string, NewRoomAttributes>>({});
  const [doneMessage, setDoneMessage] = useState("");

  const buildings = useMemo(() => data.buildings.filter((entry) => entry.SiteId === activeSiteId), [data.buildings, activeSiteId]);
  const floors = useMemo(() => data.floors.filter((entry) => entry.SiteId === activeSiteId), [data.floors, activeSiteId]);
  // V122 (Section 171): the attributes table offers the managed category list
  // when it exists; otherwise it falls back to free text with existing values.
  const managedCategories = useMemo(() => (data.roomCategories ?? [])
    .filter((entry) => entry.siteId === activeSiteId)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.label.localeCompare(b.label))
    .map((entry) => entry.label), [data.roomCategories, activeSiteId]);
  const categorySuggestions = useMemo(() => managedCategories.length > 0 ? managedCategories
    : [...new Set(data.rooms.filter((room) => room.SiteId === activeSiteId && room.RoomCategory).map((room) => room.RoomCategory as string))], [managedCategories, data.rooms, activeSiteId]);
  const existingFloor = floors.some((entry) => entry.bl_id === blId && entry.LevelName === levelName);
  const targetValid = blId.trim() !== "" && levelName.trim() !== "" && (!createFloor || !existingFloor);

  // V123: probe which buildings of this site have an IFC model (runtime upload or bundled).
  React.useEffect(() => {
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(buildings.map(async (building) => {
        try { return [building.bl_id, await fetchIfcModelInfo(activeSiteId, building.bl_id)] as const; }
        catch { return [building.bl_id, null] as const; }
      }));
      if (!cancelled) setIfcModels(Object.fromEntries(entries));
    })();
    return () => { cancelled = true; };
  }, [buildings, activeSiteId]);

  const loadIfcModel = async (buildingId: string) => {
    const info = ifcModels[buildingId];
    if (!info || ifcLoading) return;
    setIfcLoading(buildingId);
    setError("");
    try {
      const text = await fetchIfcModelText(activeSiteId, buildingId, info);
      const parsed = parseIfcModel(text);
      setIfcText(text);
      setIfcStoreys(parsed.storeys);
      setBlId(buildingId);
      const normalize = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, "");
      const matched = parsed.storeys.find((storey) => floors.some((floor) => floor.bl_id === buildingId && normalize(floor.LevelName) === normalize(storey)));
      setLevelName(initialFloor?.bl_id === buildingId && initialFloor ? initialFloor.LevelName : matched ?? parsed.storeys[0] ?? "");
      setCreateFloor(false);
      setStep("metadata");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load the BIM model.");
    } finally {
      setIfcLoading("");
    }
  };

  const toggleIn = (setter: React.Dispatch<React.SetStateAction<Set<string>>>) => (code: string) =>
    setter((prev) => { const next = new Set(prev); if (next.has(code)) next.delete(code); else next.add(code); return next; });

  const parseFile = async (chosen?: File) => {
    setBusy(true);
    setError("");
    try {
      const parsed = await parseCadSource(chosen);
      setFile(chosen ?? null);
      setSnapshot(parsed);
      // Smart metadata defaults: file name hints, then latest active plan, then the passed floor.
      const hints = chosen ? parsePlanFileName(chosen.name, buildings, floors, activeSiteId) : {};
      const lastPlan = [...(data.cadPlans ?? [])]
        .filter((plan) => plan.siteId === activeSiteId && plan.status === "active")
        .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0];
      setBlId(initialFloor?.bl_id ?? hints.bl_id ?? lastPlan?.buildingId ?? buildings[0]?.bl_id ?? "");
      setLevelName(initialFloor?.LevelName ?? hints.levelName ?? lastPlan?.levelName ?? "");
      setCreateFloor(false);
      setStep("metadata");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "CAD extraction failed.");
    } finally {
      setBusy(false);
    }
  };

  const continueFromMetadata = async () => {
    if (!targetValid) return;
    setBusy(true);
    setError("");
    try {
      let plan: CadPlan | null = null;
      let note = "";
      let nextSnapshot = snapshot;
      if (source === "ifc") {
        // V123: build the snapshot from the loaded IFC text for the chosen storey.
        nextSnapshot = produceIfcSnapshot(ifcText, ifcStoreys.length > 0 ? levelName.trim() : null);
        if (nextSnapshot.rooms.length === 0) throw new Error("The model has no spaces on the chosen floor/storey.");
        setSnapshot(nextSnapshot);
        note = "BIM (IFC) import: no plan file is stored and existing desks are kept (the model carries no desks).";
      } else if (file) {
        const stored = await storeCadPlanFile(file, activeSiteId, blId, levelName.trim(), activePerson);
        plan = stored.plan;
        note = stored.note;
      }
      if (!nextSnapshot) throw new Error("No source loaded.");
      const nextDiff = computeFloorDiff(nextSnapshot, data.rooms, activeSiteId, blId, levelName.trim());
      setNewPlan(plan);
      setPlanNote(note);
      setDiff(nextDiff);
      setSelectedNew(new Set(nextDiff.newRooms.map((entry) => entry.code)));
      setSelectedChanged(new Set(nextDiff.changedRooms.map((entry) => entry.code)));
      setAttributes(Object.fromEntries(nextDiff.newRooms.map((entry) => [entry.code, {}])));
      if (createFloor) {
        const numbers = floors.filter((entry) => entry.bl_id === blId).map((entry) => entry.FloorNumber);
        setFloorNumber(numbers.length ? Math.max(...numbers) + 1 : 1);
      }
      setStep("diff");
    } finally {
      setBusy(false);
    }
  };

  const applyImport = () => {
    if (!snapshot || !diff) return;
    setData((current) => {
      let result;
      try {
        result = buildFloorImportApply({
          rooms: current.rooms, desks: current.desks, floors: current.floors,
          cadPlans: current.cadPlans ?? [], cadPlanAuditLog: current.cadPlanAuditLog ?? [],
          siteId: activeSiteId, bl_id: blId, levelName: levelName.trim(), createFloor, floorNumber,
          snapshot, diff, selectedNew, selectedChanged, attributes,
          newPlan, polygonSource: source === "ifc" ? "BIM" : file ? "CAD" : "CAD Sample",
          replaceDesks: source === "cad", sourceKind: source, fileName: file?.name ?? `${blId}.ifc`,
          actor: activePerson, now: new Date().toISOString(),
        });
      } catch (error) {
        // V125 (Section 174): collision at apply time = refuse, never write poison.
        queueMicrotask(() => setError(error instanceof Error ? error.message : "Import refused: room code collision."));
        return current;
      }
      queueMicrotask(() => setDoneMessage(
        `Added ${result.summary.added} rooms, updated ${result.summary.updated}, flagged ${result.summary.flaggedMissing} as missing from the plan, replaced desks with ${result.summary.desks} extracted.` +
        (result.summary.renamedCodes.length ? ` Renamed codes: ${result.summary.renamedCodes.join(", ")}.` : "") +
        (newPlan ? ` Plan "${newPlan.fileName}" is now active for ${blId} / ${levelName.trim()}.` : "") +
        (planNote ? ` ${planNote}` : ""),
      ));
      return { ...current, rooms: result.rooms, desks: result.desks, floors: result.floors, cadPlans: result.cadPlans, cadPlanAuditLog: result.cadPlanAuditLog };
    });
    setStep("done");
  };

  const newSelected = diff?.newRooms.filter((entry) => selectedNew.has(entry.code)) ?? [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="flex items-center justify-between border-b px-4 py-3">
          <h2 className="text-base font-semibold">Import floor plan</h2>
          <button onClick={onClose} className="rounded border px-2 py-0.5 text-xs">Close</button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto px-4 py-3 text-sm">
          {step === "file" && (
            <div className="space-y-2">
              <p className="text-xs text-slate-600">Choose the source. The import is always reviewed before anything is written.</p>
              <div className="flex gap-2 text-xs">
                <label className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 ${source === "cad" ? "border-blue-600 bg-blue-50" : ""}`}>
                  <input type="radio" name="import-source" checked={source === "cad"} onChange={() => setSource("cad")} /> CAD drawing (DXF)
                </label>
                <label className={`flex cursor-pointer items-center gap-1 rounded border px-2 py-1 ${source === "ifc" ? "border-blue-600 bg-blue-50" : ""}`}>
                  <input type="radio" name="import-source" checked={source === "ifc"} onChange={() => setSource("ifc")} /> BIM model (IFC)
                </label>
              </div>
              {source === "cad" && (
                <div className="flex flex-wrap gap-2">
                  <label className="cursor-pointer rounded bg-blue-600 px-3 py-2 text-sm text-white">
                    Upload DXF
                    <input type="file" accept=".dxf" className="hidden" disabled={busy} onChange={(event) => { const picked = event.target.files?.[0]; event.target.value = ""; if (picked) void parseFile(picked); }} />
                  </label>
                  <button type="button" disabled={busy} onClick={() => void parseFile()} className="rounded border border-blue-600 px-3 py-2 text-sm text-blue-600 disabled:opacity-50">Generate sample DXF</button>
                </div>
              )}
              {source === "ifc" && (
                <div className="space-y-2">
                  <p className="text-xs text-slate-600">Pick a building with a model (runtime upload or bundled), then load it. If no model file is available for a building, it is listed as unavailable.</p>
                  <div className="flex flex-wrap items-center gap-2">
                    <select value={blId} onChange={(event) => setBlId(event.target.value)} className="rounded border p-1 text-sm" aria-label="BIM building">
                      <option value="">Select building</option>
                      {buildings.map((building) => {
                        const info = ifcModels[building.bl_id];
                        const available = info === undefined ? undefined : !!info;
                        return <option key={building.bl_id} value={building.bl_id} disabled={available === false}>{building.bl_id} · {building.Name}{available === undefined ? " (checking…)" : available ? ` (${info?.fileName})` : " (no model file available)"}</option>;
                      })}
                    </select>
                    <button type="button" disabled={!blId || !ifcModels[blId] || !!ifcLoading} onClick={() => void loadIfcModel(blId)} className="rounded bg-blue-600 px-3 py-1.5 text-sm text-white disabled:opacity-40">
                      {ifcLoading === blId ? "Loading model…" : "Load BIM model"}
                    </button>
                  </div>
                </div>
              )}
              {busy && <p className="text-xs">Extracting rooms...</p>}
              {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
            </div>
          )}
          {step === "metadata" && (
            <div className="space-y-2">
              <h3 className="font-semibold">Where does this drawing belong?</h3>
              <label className="block text-xs">Building
                <select value={blId} onChange={(event) => setBlId(event.target.value)} className="mt-1 block w-full rounded border p-1 text-sm" aria-label="Building">
                  <option value="">Select building</option>
                  {buildings.map((building) => <option key={building.bl_id} value={building.bl_id}>{building.bl_id} · {building.Name}</option>)}
                </select>
              </label>
              {!createFloor && (
                <label className="block text-xs">{source === "ifc" ? "Storey (floor) in the model" : "Floor"}
                  <select value={levelName} onChange={(event) => setLevelName(event.target.value)} className="mt-1 block w-full rounded border p-1 text-sm" aria-label="Floor">
                    <option value="">Select floor</option>
                    {(source === "ifc" ? ifcStoreys : floors.filter((entry) => entry.bl_id === blId).map((entry) => entry.LevelName))
                      .map((name) => <option key={name} value={name}>{name}{source === "ifc" && floors.some((entry) => entry.bl_id === blId && entry.LevelName === name) ? " (existing floor)" : ""}</option>)}
                  </select>
                </label>
              )}
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={createFloor} onChange={(event) => setCreateFloor(event.target.checked)} />
                Create a new floor
              </label>
              {createFloor && (
                <div className="grid grid-cols-2 gap-2">
                  <label className="block text-xs">New floor name (LevelName)
                    <input value={levelName} onChange={(event) => setLevelName(event.target.value)} className="mt-1 block w-full rounded border p-1 text-sm" aria-label="New floor name" />
                  </label>
                  <label className="block text-xs">Floor number
                    <input type="number" value={floorNumber} onChange={(event) => setFloorNumber(Number(event.target.value))} className="mt-1 block w-full rounded border p-1 text-sm" aria-label="Floor number" />
                  </label>
                </div>
              )}
              {createFloor && existingFloor && <p className="text-xs text-rose-700">That floor already exists - pick it instead of creating it.</p>}
              {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
            </div>
          )}
          {step === "diff" && diff && (
            <DiffReviewPanel diff={diff} selectedNew={selectedNew} selectedChanged={selectedChanged}
              onToggleNew={toggleIn(setSelectedNew)} onToggleChanged={toggleIn(setSelectedChanged)} registryHref={REGISTRY_HREF} />
          )}
          {step === "attributes" && diff && (
            <div className="space-y-2">
              <h3 className="font-semibold">Attributes for the {newSelected.length} new room(s)</h3>
              <NewRoomAttributesPanel entries={newSelected} attributes={attributes} categories={categorySuggestions} managed={managedCategories.length > 0}
                onChange={(code, patch) => setAttributes((prev) => ({ ...prev, [code]: patch }))} />
            </div>
          )}
          {step === "confirm" && diff && (
            <div className="space-y-2 text-xs">
              <h3 className="text-sm font-semibold">Review - this is exactly what will be written in one save:</h3>
              <ul className="list-disc space-y-1 pl-5">
                <li>Source: {source === "ifc" ? `BIM model (IFC) of ${blId}` : file ? `CAD file ${file.name}` : "CAD sample"}</li>
                <li>Add {newSelected.length} new room(s): {newSelected.map((entry) => entry.code).join(", ") || "none"}</li>
                <li>Update {selectedChanged.size} changed room(s): {diff.changedRooms.filter((entry) => selectedChanged.has(entry.code)).map((entry) => entry.code).join(", ") || "none"}</li>
                <li>Flag {diff.missingRooms.length} room(s) as missing from the plan (kept, not deleted): {diff.missingRooms.map((entry) => entry.room.RoomCode).join(", ") || "none"}</li>
                {source === "cad"
                  ? <li>Replace the desks of {blId} / {levelName.trim()} with {snapshot?.desks.length ?? 0} extracted desk(s)</li>
                  : <li>Keep the existing desks of {blId} / {levelName.trim()} (a BIM model carries no desk data)</li>}
                {createFloor && !existingFloor && <li>Create floor {levelName.trim()} (number {floorNumber}) in {blId}</li>}
                {newPlan && <li>Store "{newPlan.fileName}" as the active plan for {blId} / {levelName.trim()} (previous active plan becomes superseded)</li>}
                {diff.resolution.renamedCodes.length > 0 && <li>Site-unique code renames: {diff.resolution.renamedCodes.join(", ")}</li>}
              </ul>
              {planNote && <p className="text-amber-700">{planNote}</p>}
              {snapshot?.notes?.length ? <p className="text-slate-500">{snapshot.notes.join(" ")}</p> : null}
            </div>
          )}
          {step === "done" && <p role="status" className="rounded bg-emerald-50 p-2 text-emerald-800">{doneMessage}</p>}
        </div>
        <div className="flex justify-between border-t px-4 py-3">
          <div className="flex gap-2">
            {step === "diff" && <button className="rounded border px-3 py-1 text-xs" onClick={() => setStep("metadata")}>Back</button>}
            {step === "attributes" && <button className="rounded border px-3 py-1 text-xs" onClick={() => setStep("diff")}>Back</button>}
            {step === "confirm" && <button className="rounded border px-3 py-1 text-xs" onClick={() => setStep("attributes")}>Back</button>}
          </div>
          <div className="flex gap-2">
            {step === "metadata" && <button disabled={!targetValid || busy} onClick={() => void continueFromMetadata()} className="rounded bg-blue-700 px-3 py-1 text-xs text-white disabled:opacity-40">Review changes</button>}
            {step === "diff" && <button onClick={() => setStep("attributes")} className="rounded bg-blue-700 px-3 py-1 text-xs text-white">Continue</button>}
            {step === "attributes" && <button onClick={() => setStep("confirm")} className="rounded bg-blue-700 px-3 py-1 text-xs text-white">Review and confirm</button>}
            {step === "confirm" && <button onClick={applyImport} className="rounded bg-emerald-700 px-3 py-1 text-xs font-semibold text-white">Apply import</button>}
            {step === "done" && <button onClick={onClose} className="rounded bg-blue-700 px-3 py-1 text-xs text-white">Done</button>}
          </div>
        </div>
      </div>
    </div>
  );
}
