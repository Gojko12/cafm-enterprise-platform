import type { Floor, Room, SiteId } from "@cafm/shared-schema";
import type { CadPlan, CadPlanAuditEntry, ExtractedDesk } from "@/lib/cafm-data";
import { chooseNetAreaByConvention } from "./areas";
import { duplicateRoomMessage } from "@/lib/room-identity";
import type { FloorDiff, FloorSnapshot, ImportSummaryCounts } from "./types";

// V121 (Section 170): the apply planner. Pure: given the current collections
// plus the wizard decisions, it returns the next collections; the caller puts
// them into ONE setData (rooms + desks + floors + plans + audit together).

export type PolygonSourceKind = NonNullable<Room["PolygonSource"]>;

export interface NewRoomAttributes {
  Unit?: string;
  RoomCategory?: string;
}

export interface FloorImportApplyArgs {
  rooms: Room[];
  desks: ExtractedDesk[];
  floors: Floor[];
  cadPlans: CadPlan[];
  cadPlanAuditLog: CadPlanAuditEntry[];
  siteId: SiteId;
  bl_id: string;
  levelName: string;
  /** Create the floor in data.floors when it does not exist yet (metadata step). */
  createFloor: boolean;
  floorNumber: number;
  snapshot: FloorSnapshot;
  diff: FloorDiff;
  /** Resolved codes of new rooms to insert (default: all). */
  selectedNew: ReadonlySet<string>;
  /** Resolved codes of changed rooms to upsert (default: all). */
  selectedChanged: ReadonlySet<string>;
  /** Per resolved code, attributes for NEW rooms only. */
  attributes: Record<string, NewRoomAttributes>;
  /** Stored plan record when a real file was uploaded; null for the sample / BIM. */
  newPlan: CadPlan | null;
  polygonSource: PolygonSourceKind;
  /** CAD replaces the floor's desks; BIM carries no desk data and keeps them. */
  replaceDesks: boolean;
  /** "cad" (upload/sample) or "ifc" - only feeds the audit entry wording. */
  sourceKind: "cad" | "ifc";
  fileName: string;
  actor: string;
  now: string;
}

export interface FloorImportApplyResult {
  rooms: Room[];
  desks: ExtractedDesk[];
  floors: Floor[];
  cadPlans: CadPlan[];
  cadPlanAuditLog: CadPlanAuditEntry[];
  summary: ImportSummaryCounts & { renamedCodes: string[] };
}

export function buildFloorImportApply(args: FloorImportApplyArgs): FloorImportApplyResult {
  const { snapshot, diff, siteId, bl_id, levelName, now } = args;
  const rooms = [...args.rooms];
  const floorKey = (room: Pick<Room, "SiteId" | "bl_id" | "LevelName" | "RoomCode">) =>
    room.SiteId === siteId && room.bl_id === bl_id && room.LevelName === levelName;
  // V124 (Section 173): the floor "has an active plan" when this import stores one
  // or one was already active - that decides the default area winner (CAD wins).
  const floorHasActivePlan = !!args.newPlan || args.cadPlans.some((plan) =>
    plan.siteId === siteId && plan.buildingId === bl_id && plan.levelName === levelName && plan.status === "active");
  // 1. New rooms: inserted with geometry + attributes, never flagged missing.
  for (const entry of diff.newRooms) {
    if (!args.selectedNew.has(entry.code)) continue;
    const attr = args.attributes[entry.code] ?? {};
    const incomingArea = entry.incoming.NetAreaM2;
    rooms.push({
      bl_id, SiteId: siteId, LevelName: levelName, RoomCode: entry.code,
      Name: entry.incoming.Name,
      // V123: BIM snapshots may carry no area/polygon - then those fields stay unset.
      // V124: each source also stores its own measured area (CadAreaM2 / BimAreaM2).
      ...(incomingArea !== undefined ? { NetAreaM2: incomingArea, ...(args.sourceKind === "ifc" ? { BimAreaM2: incomingArea } : { CadAreaM2: incomingArea }) } : {}),
      ...(entry.incoming.Polygon ? { Polygon: entry.incoming.Polygon } : {}),
      PolygonSource: args.polygonSource, IsActive: true, IsDeskReservable: false,
      ...(attr.Unit?.trim() ? { Unit: attr.Unit.trim() } : {}),
      ...(attr.RoomCategory?.trim() ? { RoomCategory: attr.RoomCategory.trim() } : {}),
    });
  }
  // 2. Changed rooms: upsert area/name/geometry; a room back in the drawing
  //    clears a stale missing flag.
  for (const entry of diff.changedRooms) {
    if (!args.selectedChanged.has(entry.code)) continue;
    const index = rooms.findIndex((room) => floorKey(room) && room.RoomCode === entry.code);
    if (index < 0) continue;
    const room = rooms[index];
    const incomingArea = entry.incoming.NetAreaM2;
    // V124: store the measured area on the source's own field; the chosen
    // NetAreaM2 follows the convention ONLY when the user has not decided
    // (AreaSource undefined) - a decision is never silently overwritten.
    const cadArea = args.sourceKind === "cad" && incomingArea !== undefined ? incomingArea : room.CadAreaM2;
    const bimArea = args.sourceKind === "ifc" && incomingArea !== undefined ? incomingArea : room.BimAreaM2;
    const netArea = room.AreaSource
      ? room.NetAreaM2
      : chooseNetAreaByConvention({ cadArea, bimArea, incomingArea, floorHasActivePlan, current: room.NetAreaM2 });
    rooms[index] = {
      ...room,
      ...(entry.nameChanged ? { Name: entry.incoming.Name } : {}),
      ...(incomingArea !== undefined ? { NetAreaM2: netArea } : {}),
      ...(args.sourceKind === "cad" && incomingArea !== undefined ? { CadAreaM2: incomingArea } : {}),
      ...(args.sourceKind === "ifc" && incomingArea !== undefined ? { BimAreaM2: incomingArea } : {}),
      ...(entry.incoming.Polygon ? { Polygon: entry.incoming.Polygon } : {}),
      PolygonSource: args.polygonSource,
      MissingFromPlanAt: undefined,
    };
  }
  // 3. Missing rooms: NEVER deleted here - kept and flagged with the import
  //    time. The decommission wizard / V87 removal card stay the only actions.
  const drawnCodes = new Set(snapshot.rooms.map((room) => diff.resolution.codeMap.get(room.RoomCode) ?? room.RoomCode));
  for (let index = 0; index < rooms.length; index += 1) {
    const room = rooms[index];
    if (!floorKey(room)) continue;
    if (drawnCodes.has(room.RoomCode)) {
      if (room.MissingFromPlanAt) rooms[index] = { ...room, MissingFromPlanAt: undefined };
    } else if (!room.MissingFromPlanAt) {
      rooms[index] = { ...room, MissingFromPlanAt: now };
    }
  }
  // 4. Desks: CAD replaces them for this floor only; BIM keeps the existing ones.
  const desks = args.replaceDesks
    ? args.desks.filter((desk) => !(desk.SiteId === siteId && desk.bl_id === bl_id && desk.LevelName === levelName))
    : args.desks;
  if (args.replaceDesks) desks.push(...snapshot.desks.map((desk) => ({
    id: JSON.stringify([siteId, bl_id, levelName, desk.desk_id]),
    SiteId: siteId,
    bl_id,
    LevelName: levelName,
    RoomCode: diff.resolution.codeMap.get(desk.room_code) ?? desk.room_code,
    centerX: desk.center_x,
    centerY: desk.center_y,
    widthM: desk.width_m ?? undefined,
    heightM: desk.height_m ?? undefined,
    name: desk.desk_name ?? undefined,
    deskType: desk.desk_type,
    isPermanent: desk.is_permanent,
  })));
  // 5. New floor if the metadata step asked for one (LocationsWorkbench pattern).
  let floors = args.floors;
  if (args.createFloor && !floors.some((floor) => floor.SiteId === siteId && floor.bl_id === bl_id && floor.LevelName === levelName)) {
    floors = [...floors, { bl_id, SiteId: siteId, LevelName: levelName, FloorNumber: args.floorNumber, IsActive: true }];
  }
  // 6. Plan supersede/active + one audit entry with the summary counts.
  let cadPlans = args.cadPlans;
  if (args.newPlan) {
    cadPlans = [
      ...cadPlans.map((plan) =>
        plan.siteId === siteId && plan.buildingId === bl_id && plan.levelName === levelName && plan.status === "active"
          ? { ...plan, status: "superseded" as const }
          : plan,
      ),
      args.newPlan,
    ];
  }
  // V125 (Section 174): refuse to write poison - the V91 code guard prefixes
  // foreign codes, but if ANY duplicate (site, room code) survives (any apply
  // path: new rooms, changed rooms, desks' room codes), throw the readable
  // message and the caller refuses the whole import.
  const roomConflict = duplicateRoomMessage(rooms, siteId);
  if (roomConflict) throw new Error(roomConflict);
  const summary = {
    added: diff.newRooms.filter((entry) => args.selectedNew.has(entry.code)).length,
    updated: diff.changedRooms.filter((entry) => args.selectedChanged.has(entry.code)).length,
    flaggedMissing: diff.missingRooms.length,
    desks: snapshot.desks.length,
    renamedCodes: diff.resolution.renamedCodes,
  };
  const auditEntry: CadPlanAuditEntry = {
    id: crypto.randomUUID(),
    planId: args.newPlan?.id ?? (args.sourceKind === "ifc" ? "bim-import" : "sample-import"),
    siteId,
    action: args.newPlan ? "uploaded" : args.sourceKind === "ifc" ? "bim-imported" : "sample-imported",
    fileName: args.fileName,
    actor: args.actor,
    at: now,
    summary: { added: summary.added, updated: summary.updated, flaggedMissing: summary.flaggedMissing, desks: summary.desks },
    ...(summary.renamedCodes.length ? { renamedCodes: summary.renamedCodes } : {}),
  };
  return { rooms, desks, floors, cadPlans, cadPlanAuditLog: [...args.cadPlanAuditLog, auditEntry], summary };
}
