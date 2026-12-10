// V146 (Section 195): Data Quality tab model. Per building, one scorecard with issue
// groups + drilldown item lists - the live continuation of the Dec-2026 data round
// (267 junk equipment codes recovered by hand). Pure: the BIM "room missing from model"
// check takes a pre-fetched map of building -> IFC space codes (the tab fetches the
// /api/bim-models catalogue + model files client-side, V143 pattern); buildings without
// a model are NOT flagged. Nothing is hidden or guessed: every number is a list.
import type { BaseWorkRequest, Building, CifmPerson, Equipment, Floor, PM_ChecklistStandard, PM_Schedule, Room, SuppressedPmOccurrence } from "@cafm/shared-schema";
import { areaConflict } from "../floor-import/areas";
import { pmIntegrityGroups } from "./pm-integrity";

// Junk room codes from the Dec-2026 round: 10 digits starting with 9 (e.g. 9000000001).
export const JUNK_ROOM_CODE = /^9\d{9}$/;

/** Documented score weights: score = max(0, round(100 - sum(weight * issueCount))). */
export const DQ_WEIGHTS = {
  junkRoom: 2,
  unnamedRoom: 1,
  missingArea: 1,
  areaConflict: 1,
  equipmentNoRoom: 2,
  equipmentNoCategory: 1,
  bimMissing: 0.5,
  orphanSchedule: 2,
  personNoRoom: 1,
  // V152 (Section 201): site-level PMS integrity groups (lib/analytics/pm-integrity.ts).
  // Weights: dangling references and stuck cancelled occupations undermine generation trust
  // (2, same as orphanSchedule / equipmentNoRoom); suppression hygiene and staleness are
  // cleanup-level (1). They attach at SITE level (siteIssues below), so per-building
  // scoring is untouched and the existing 9 groups stay byte-identical.
  cancelledPmOccupation: 2,
  orphanedSuppressionRecords: 1,
  invalidPmsReferences: 2,
  staleInconsistentSchedules: 1,
} as const;

export type DqSeverity = "high" | "medium" | "low";

export interface DqIssueItem {
  id: string;
  label: string;
  sub?: string;
  /** V152 (Section 201): observe-only drilldown target for site-level items (never a write). */
  link?: { href: string; label: string };
}

export interface DqIssueGroup {
  id: keyof typeof DQ_WEIGHTS;
  label: string;
  severity: DqSeverity;
  /** Documented "what to do" hint text only - no automatic actions. */
  hint: string;
  count: number;
  items: DqIssueItem[];
}

export interface BuildingQuality {
  buildingId: string;
  name: string;
  score: number;
  totalIssues: number;
  issues: DqIssueGroup[];
}

export interface DataQualityReport {
  siteId: string;
  buildings: BuildingQuality[];
  /** V152 (Section 201): SITE-level PMS integrity groups (pm-integrity.ts) - attached here,
   *  the least invasive spot: the per-building model and its scoring are untouched. */
  siteIssues: DqIssueGroup[];
  /** Issue id -> total count across all buildings AND site-level groups. */
  totals: Record<string, number>;
}

export interface DataQualityInput {
  siteId: string;
  buildings: readonly Building[];
  rooms: readonly Room[];
  equipment: readonly Equipment[];
  schedules: readonly PM_Schedule[];
  blueprints: readonly PM_ChecklistStandard[];
  people: readonly CifmPerson[];
  /** building bl_id -> set of IFC space codes present in that building's model (bundled + uploaded). */
  bimCodesByBuilding?: Record<string, ReadonlySet<string>>;
  // V152 (Section 201): inputs for the site-level PMS integrity detectors (optional so
  // existing callers keep working; detectors see empty arrays when absent).
  workRequests?: readonly BaseWorkRequest[];
  floors?: readonly Floor[];
  suppressedPmOccurrences?: readonly SuppressedPmOccurrence[];
}

const roomRef = (room: Room) => `${room.bl_id} / ${room.LevelName} / ${room.RoomCode}`;

export function dataQualityReport(input: DataQualityInput): DataQualityReport {
  const { siteId } = input;
  const siteBuildings = input.buildings.filter((building) => building.SiteId === siteId);
  const siteRooms = input.rooms.filter((room) => room.SiteId === siteId);
  // Blueprints are site-scoped when they carry a SiteId, global otherwise.
  const blueprintCodes = new Set(input.blueprints.filter((bp) => !bp.SiteId || bp.SiteId === siteId).map((bp) => bp.ChecklistCode));

  const buildings: BuildingQuality[] = siteBuildings.map((building) => {
    const rooms = siteRooms.filter((room) => room.bl_id === building.bl_id);
    const equipment = input.equipment.filter((item) => item.SiteId === siteId && item.bl_id === building.bl_id);
    const schedules = input.schedules.filter((schedule) => schedule.SiteId === siteId && schedule.bl_id === building.bl_id);
    const roomCodes = new Set(rooms.map((room) => room.RoomCode));
    const people = input.people.filter((person) => person.stationedSiteId === siteId && person.stationedBuildingId === building.bl_id);
    const bimCodes = input.bimCodesByBuilding?.[building.bl_id];

    const groups: DqIssueGroup[] = [];
    const push = (
      id: keyof typeof DQ_WEIGHTS, label: string, severity: DqSeverity, hint: string,
      items: DqIssueItem[],
    ) => {
      if (items.length) groups.push({ id, label, severity, hint, count: items.length, items });
    };

    push("junkRoom", "Junk-coded rooms", "high",
      "Room Registry → decommission these rooms in one round, then re-import clean codes (V121 wizard).",
      rooms.filter((room) => JUNK_ROOM_CODE.test(room.RoomCode))
        .map((room) => ({ id: roomRef(room), label: room.RoomCode, sub: room.Name || undefined })));
    push("unnamedRoom", "Rooms without a name", "low",
      "Fill the Name in the Locations admin building/floor/room editor.",
      rooms.filter((room) => !room.Name?.trim())
        .map((room) => ({ id: roomRef(room), label: room.RoomCode })));
    push("missingArea", "Rooms missing an area", "medium",
      "Run the V121 CAD/BIM import for the floor, or set a manual area (V124) in the Room Registry.",
      rooms.filter((room) => room.NetAreaM2 === undefined || room.NetAreaM2 === null)
        .map((room) => ({ id: roomRef(room), label: room.RoomCode, sub: room.Name || undefined })));
    push("areaConflict", "CAD vs BIM area conflicts", "medium",
      "Decide CAD / BIM / manual on the room row in the Room Registry (V124 conflict banner).",
      rooms.filter((room) => areaConflict(room) !== null)
        .map((room) => ({ id: roomRef(room), label: room.RoomCode, sub: `CAD ${areaConflict(room)!.cad} m² vs BIM ${areaConflict(room)!.bim} m²` })));
    push("equipmentNoRoom", "Equipment without a room", "high",
      "Assign a room in the asset editor, or decommission the asset via the Room Registry.",
      equipment.filter((item) => !item.RoomCode?.trim())
        .map((item) => ({ id: item.EquipmentCode, label: item.EquipmentName || item.EquipmentCode, sub: item.Category ?? undefined })));
    push("equipmentNoCategory", "Equipment without a category", "low",
      "Set the Category (A–Q) in the asset editor.",
      equipment.filter((item) => !item.Category)
        .map((item) => ({ id: item.EquipmentCode, label: item.EquipmentName || item.EquipmentCode, sub: item.RoomCode || undefined })));
    if (bimCodes && bimCodes.size > 0) {
      push("bimMissing", "Rooms missing from the BIM model", "medium",
        "Refresh the model upload (V143 catalogue) or import the room via the V121 wizard; legitimately absent rooms stay listed here.",
        rooms.filter((room) => !bimCodes.has(room.RoomCode))
          .map((room) => ({ id: roomRef(room), label: room.RoomCode, sub: room.Name || undefined })));
    }
    push("orphanSchedule", "PM schedules with a missing blueprint", "high",
      "Restore the blueprint (PM admin) or deactivate the schedule - it can no longer generate WRs.",
      schedules.filter((schedule) => !blueprintCodes.has(schedule.ChecklistCode))
        .map((schedule) => ({ id: schedule.ScheduleId, label: schedule.Title ?? schedule.ChecklistCode, sub: `blueprint ${schedule.ChecklistCode}` })));
    push("personNoRoom", "People stationed in a nonexistent room", "medium",
      "Fix the stationed room in the people admin (site + building + room must exist).",
      people.filter((person) => person.stationedRoomId.trim() !== "" && !roomCodes.has(person.stationedRoomId))
        .map((person) => ({ id: person.id, label: person.displayName, sub: `room ${person.stationedRoomId}` })));

    const totalIssues = groups.reduce((sum, group) => sum + group.count, 0);
    const penalty = groups.reduce((sum, group) => sum + DQ_WEIGHTS[group.id] * group.count, 0);
    const score = Math.max(0, Math.round(100 - penalty));
    return { buildingId: building.bl_id, name: building.Name, score, totalIssues, issues: groups };
  }).sort((a, b) => a.score - b.score || a.buildingId.localeCompare(b.buildingId));

  // V152 (Section 201): site-level PMS integrity groups, observe-only (pm-integrity.ts).
  // "today" is injected as UTC date so the report is deterministic per day.
  const siteIssues: DqIssueGroup[] = pmIntegrityGroups({
    siteId,
    workRequests: input.workRequests ?? [],
    schedules: input.schedules,
    blueprints: input.blueprints,
    equipment: input.equipment,
    buildings: input.buildings,
    floors: input.floors ?? [],
    rooms: input.rooms,
    suppressedPmOccurrences: input.suppressedPmOccurrences ?? [],
    today: new Date().toISOString().slice(0, 10),
  });

  const totals: Record<string, number> = {};
  for (const building of buildings) for (const group of building.issues) totals[group.id] = (totals[group.id] ?? 0) + group.count;
  for (const group of siteIssues) totals[group.id] = (totals[group.id] ?? 0) + group.count;
  return { siteId, buildings, siteIssues, totals };
}
