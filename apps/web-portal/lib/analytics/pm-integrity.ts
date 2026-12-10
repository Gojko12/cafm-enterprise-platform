// V152 (Section 201): PMS integrity detectors - OBSERVE-ONLY Data Quality groups for
// Assessment 02 item 2. Pure functions: zero writes, zero state mutation, hint text only.
// They reuse the V147/V148 machinery (imported, never reimplemented): occurrenceKey and
// nextTickOnOrAfter/shiftDays from pm-suppression, isOccurrenceSuspended from
// pm-equipment-suspension, pmTargetKey/createPMCycleKey from @cafm/shared-schema.
// V150 (automatic generation) will use cancelledPmOccupation + invalidPmsReferences as a
// pre-flight gate - this round only provides the detectors (design note, no wiring).
import type { BaseWorkRequest, Building, Equipment, Floor, PM_ChecklistStandard, PM_Schedule, Room, SuppressedPmOccurrence } from "@cafm/shared-schema";
import { createPMCycleKey, pmTargetKey } from "@cafm/shared-schema";
import { nextTickOnOrAfter, occurrenceKey, shiftDays } from "../pm-suppression";
import { isOccurrenceSuspended } from "../pm-equipment-suspension";

/** Documented staleness window: a cancelled occurrence / suppression is "stuck" only when its due date is older than this. */
export const STALE_OCCURRENCE_DAYS = 30;
/** Documented staleness window for NextDueDate behind the rhythm position. */
export const STALE_NEXT_DUE_DAYS = 30;

export type PmIntegrityGroupId = "cancelledPmOccupation" | "orphanedSuppressionRecords" | "invalidPmsReferences" | "staleInconsistentSchedules";
export type PmIntegritySeverity = "high" | "medium" | "low";

export interface PmIntegrityItem {
  id: string;
  label: string;
  sub?: string;
  /** Drilldown target (observe-only navigation, never a write). */
  link?: { href: string; label: string };
}

export interface PmIntegrityGroup {
  id: PmIntegrityGroupId;
  label: string;
  severity: PmIntegritySeverity;
  hint: string;
  count: number;
  items: PmIntegrityItem[];
}

export interface PmIntegrityInput {
  siteId: string;
  workRequests: readonly BaseWorkRequest[];
  schedules: readonly PM_Schedule[];
  blueprints: readonly PM_ChecklistStandard[];
  equipment: readonly Equipment[];
  buildings: readonly Building[];
  floors: readonly Floor[];
  rooms: readonly Room[];
  suppressedPmOccurrences: readonly SuppressedPmOccurrence[];
  /** YYYY-MM-DD "today" (injected so the detectors are deterministic in rehearsals). */
  today: string;
}

const wrLink = (wrId: string) => ({ href: `/preventive-maintenance?wr=${encodeURIComponent(wrId)}`, label: "Open WR" });
const pmsLink = { href: "/smart-pm", label: "Smart PM" };

// ---------------------------------------------------------------------------
// A. cancelledPmOccupation: a cancelled PM WR (Percentage 27) with a PM_CycleKey whose
// occurrence has NO replacement WR, NO ledger "cancelled" entry, and a due date older
// than STALE_OCCURRENCE_DAYS - generation skips it forever and neither the V148 restore
// panel nor a ledger cancel has been used.
// ---------------------------------------------------------------------------
export function cancelledPmOccupation(input: PmIntegrityInput): PmIntegrityItem[] {
  const { workRequests, schedules, today } = input;
  const staleBefore = shiftDays(today, -STALE_OCCURRENCE_DAYS);
  const items: PmIntegrityItem[] = [];
  for (const wr of workRequests) {
    if (wr.WR_Type !== "PM" || wr.Percentage !== 27 || !wr.PM_CycleKey || wr.SiteId !== input.siteId) continue;
    if (workRequests.some((other) => other.replacesWrId === wr.WR_ID)) continue; // a replacement exists
    const [scheduleId, cycleDueDate] = wr.PM_CycleKey.split("::");
    const dueDate = cycleDueDate || wr.DueDate || "";
    const equipmentCode = wr.EquipmentCodes?.[0] ?? "";
    const schedule = schedules.find((s) => s.ScheduleId === scheduleId && s.SiteId === wr.SiteId);
    const occKey = occurrenceKey({ schedule: schedule ?? ({ SiteId: wr.SiteId, ScheduleId: scheduleId } as PM_Schedule), equipmentCode, dueDate });
    if (schedule?.occurrenceExceptions?.some((entry) => entry.occurrenceKey === occKey && entry.type === "cancelled")) continue; // ledger-cancelled
    if (!dueDate || dueDate >= staleBefore) continue; // inside the staleness window
    items.push({
      id: wr.WR_ID,
      label: `${wr.WR_ID} · ${scheduleId} · due ${dueDate}`,
      sub: equipmentCode || undefined,
      link: wrLink(wr.WR_ID),
    });
  }
  return items;
}

// ---------------------------------------------------------------------------
// B. orphanedSuppressionRecords: suppression entries whose schedule or equipment no longer
// exists, duplicate suppressions for one occurrence, suppressions for a long-past occurrence
// that already has a WR (outlived their purpose), and equipmentSuspensions naming equipment
// that is gone from the registry.
// ---------------------------------------------------------------------------
export function orphanedSuppressionRecords(input: PmIntegrityInput): PmIntegrityItem[] {
  const { schedules, equipment, suppressedPmOccurrences, workRequests, today } = input;
  const staleBefore = shiftDays(today, -STALE_OCCURRENCE_DAYS);
  const equipmentCodes = new Set(equipment.filter((item) => item.SiteId === input.siteId).map((item) => item.EquipmentCode));
  const scheduleIds = new Set(schedules.filter((s) => s.SiteId === input.siteId).map((s) => s.ScheduleId));
  const items: PmIntegrityItem[] = [];
  const seenOccurrenceKeys = new Map<string, number>();
  for (const entry of suppressedPmOccurrences) {
    if (entry.siteId !== input.siteId) continue;
    const scheduleId = entry.suppressedPmsId ?? entry.coveredByPmsId ?? "";
    const schedule = schedules.find((s) => s.ScheduleId === scheduleId && s.SiteId === input.siteId);
    if (scheduleId && !scheduleIds.has(scheduleId)) {
      items.push({ id: entry.id, label: `suppression ${entry.id} · schedule ${scheduleId || "?"} no longer exists`, link: pmsLink });
      continue;
    }
    if (!equipmentCodes.has(entry.equipmentCode)) {
      items.push({ id: entry.id, label: `suppression ${entry.id} · equipment ${entry.equipmentCode} no longer exists`, link: { href: `/equipment?eq=${encodeURIComponent(entry.equipmentCode)}`, label: "Registry" } });
      continue;
    }
    const occKey = occurrenceKey({ schedule: schedule ?? ({ SiteId: entry.siteId, ScheduleId: scheduleId } as PM_Schedule), equipmentCode: entry.equipmentCode, dueDate: entry.dueDate });
    const seen = (seenOccurrenceKeys.get(occKey) ?? 0) + 1;
    seenOccurrenceKeys.set(occKey, seen);
    if (seen > 1) items.push({ id: entry.id, label: `duplicate suppression for ${occKey}`, link: pmsLink });
    const pastWithWr = entry.dueDate < staleBefore && workRequests.some((wr) => wr.SiteId === input.siteId && wr.ScheduleId === scheduleId && wr.PM_CycleKey === createPMCycleKey(scheduleId, entry.dueDate));
    if (pastWithWr) items.push({ id: entry.id, label: `suppression ${entry.id} · occurrence ${entry.dueDate} already has a WR (outlived its purpose)`, link: pmsLink });
  }
  for (const schedule of schedules) {
    if (schedule.SiteId !== input.siteId) continue;
    for (const suspension of schedule.equipmentSuspensions ?? []) {
      if (!equipmentCodes.has(suspension.equipmentCode)) {
        items.push({ id: `${schedule.ScheduleId}:${suspension.equipmentCode}`, label: `suspension on ${schedule.ScheduleId} · equipment ${suspension.equipmentCode} no longer exists`, link: pmsLink });
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// C. invalidPmsReferences: schedules referencing a missing blueprint, target equipment codes
// absent from the registry, or location targets (BL:/FL:/RM: pmTargetKey) pointing at
// deleted buildings/floors/rooms. The hint names the dangling reference explicitly.
// ---------------------------------------------------------------------------
export function invalidPmsReferences(input: PmIntegrityInput): PmIntegrityItem[] {
  const { schedules, blueprints, equipment, buildings, floors, rooms, siteId } = input;
  const blueprintCodes = new Set(blueprints.filter((bp) => !bp.SiteId || bp.SiteId === siteId).map((bp) => bp.ChecklistCode));
  const equipmentCodes = new Set(equipment.filter((item) => item.SiteId === siteId).map((item) => item.EquipmentCode));
  const buildingIds = new Set(buildings.filter((b) => b.SiteId === siteId).map((b) => b.bl_id));
  const floorKeys = new Set(floors.filter((f) => f.SiteId === siteId).map((f) => `${f.bl_id}|${f.LevelName}`));
  const roomKeys = new Set(rooms.filter((r) => r.SiteId === siteId).map((r) => `${r.bl_id}|${r.LevelName}|${r.RoomCode}`));
  const items: PmIntegrityItem[] = [];
  for (const schedule of schedules) {
    if (schedule.SiteId !== siteId) continue;
    if (!blueprintCodes.has(schedule.ChecklistCode)) {
      items.push({ id: `${schedule.ScheduleId}:blueprint`, label: `${schedule.ScheduleId} · dangling blueprint ${schedule.ChecklistCode}`, link: pmsLink });
    }
    const missingEquipment = [...schedule.EquipmentCodes, ...(schedule.equipmentCode ? [schedule.equipmentCode] : [])].filter((code) => !equipmentCodes.has(code));
    for (const code of missingEquipment) {
      items.push({ id: `${schedule.ScheduleId}:eq:${code}`, label: `${schedule.ScheduleId} · target equipment ${code} not in the registry`, link: { href: `/equipment?eq=${encodeURIComponent(code)}`, label: "Registry" } });
    }
    if (!schedule.EquipmentCodes.length && !schedule.equipmentCode) {
      let key: string;
      try { key = pmTargetKey(schedule); } catch { key = ""; }
      if (!key) {
        items.push({ id: `${schedule.ScheduleId}:target`, label: `${schedule.ScheduleId} · malformed location target (no building/equipment)`, link: { href: "/locations", label: "Locations" } });
      } else if (key.startsWith("BL:")) {
        const bl = key.slice(3);
        if (!buildingIds.has(bl)) items.push({ id: `${schedule.ScheduleId}:bl:${bl}`, label: `${schedule.ScheduleId} · building ${bl} deleted`, link: { href: "/locations", label: "Locations" } });
      } else if (key.startsWith("FL:")) {
        const [bl, level] = key.slice(3).split("|");
        if (!buildingIds.has(bl) || !floorKeys.has(`${bl}|${level}`)) items.push({ id: `${schedule.ScheduleId}:fl:${bl}|${level}`, label: `${schedule.ScheduleId} · floor ${bl} / ${level} deleted`, link: { href: "/locations", label: "Locations" } });
      } else if (key.startsWith("RM:")) {
        const [bl, level, room] = key.slice(3).split("|");
        if (!buildingIds.has(bl) || !floorKeys.has(`${bl}|${level}`) || !roomKeys.has(`${bl}|${level}|${room}`)) items.push({ id: `${schedule.ScheduleId}:rm:${bl}|${level}|${room}`, label: `${schedule.ScheduleId} · room ${bl} / ${level} / ${room} deleted`, link: { href: "/locations", label: "Locations" } });
      }
    }
  }
  return items;
}

// ---------------------------------------------------------------------------
// D. staleInconsistentSchedules: active schedules whose NextDueDate is far behind the rhythm
// position while nothing legitimately excludes generation (V147-suspended schedules are NOT
// flagged - isOccurrenceSuspended gate, no false positives); meter-based schedules are
// info-level (generation impossible until meter readings arrive, V162); sharedAnchorDate
// schedules whose NextDueDate disagrees with nextTickOnOrAfter; suspension records on
// inactive schedules.
// ---------------------------------------------------------------------------
export function staleInconsistentSchedules(input: PmIntegrityInput): PmIntegrityItem[] {
  const { schedules, equipment, today, siteId } = input;
  const staleBefore = shiftDays(today, -STALE_NEXT_DUE_DAYS);
  const siteSchedules = schedules.filter((s) => s.SiteId === siteId);
  const items: PmIntegrityItem[] = [];
  for (const schedule of siteSchedules) {
    // suspension records referencing an inactive schedule
    if (!schedule.IsActive && (schedule.equipmentSuspensions?.length ?? 0) > 0) {
      items.push({ id: `${schedule.ScheduleId}:suspensions-inactive`, label: `${schedule.ScheduleId} · suspension records on an inactive schedule`, link: pmsLink });
    }
    if (!schedule.IsActive) continue;
    const meterBased = schedule.Frequency === "Meter-based" || !!schedule.MeterType;
    // V147 gate: a schedule whose every target equipment is suspended is legitimately excluded.
    const targets = schedule.EquipmentCodes.length ? schedule.EquipmentCodes : (schedule.equipmentCode ? [schedule.equipmentCode] : []);
    if (targets.length && targets.every((code) => isOccurrenceSuspended({ schedule, equipmentCode: code, dueDate: today, equipment }))) continue;
    let rhythmNext: string | null = null;
    let rhythmError = false;
    try { rhythmNext = nextTickOnOrAfter(schedule, today, [...siteSchedules]); } catch { rhythmError = true; }
    if (meterBased) {
      items.push({ id: `${schedule.ScheduleId}:meter`, label: `${schedule.ScheduleId} · meter-based (${schedule.MeterType ?? "?"})`, sub: "info-level: generation requires a meter reading (V162)", link: pmsLink });
      continue;
    }
    if (rhythmError) continue; // rhythm not computable - never guess
    if (schedule.NextDueDate < staleBefore && rhythmNext) {
      items.push({ id: `${schedule.ScheduleId}:stale`, label: `${schedule.ScheduleId} · NextDueDate ${schedule.NextDueDate} is behind the rhythm (next tick ${rhythmNext})`, link: pmsLink });
    }
    if (schedule.sharedAnchorDate) {
      let onRhythm = true;
      try { onRhythm = nextTickOnOrAfter(schedule, schedule.NextDueDate, [...siteSchedules]) === schedule.NextDueDate; } catch { onRhythm = true; }
      if (!onRhythm) items.push({ id: `${schedule.ScheduleId}:anchor`, label: `${schedule.ScheduleId} · sharedAnchorDate ${schedule.sharedAnchorDate} disagrees with NextDueDate ${schedule.NextDueDate} (not on rhythm)`, link: pmsLink });
    }
  }
  return items;
}

/** All four groups, non-empty only (same convention as the building-level push()). */
export function pmIntegrityGroups(input: PmIntegrityInput): PmIntegrityGroup[] {
  const defs: Array<[PmIntegrityGroupId, string, PmIntegritySeverity, string, PmIntegrityItem[]]> = [
    ["cancelledPmOccupation", "Cancelled PM occurrences stuck in limbo", "high",
      "Restore via the work request's restore panel (V148), or ledger-cancel the occurrence in Smart PM. Generation skips these forever.",
      cancelledPmOccupation(input)],
    ["orphanedSuppressionRecords", "Orphaned suppression records", "medium",
      "Clean-up guidance only: remove suppressions whose schedule/equipment is gone or whose occurrence already has a WR.",
      orphanedSuppressionRecords(input)],
    ["invalidPmsReferences", "Schedules with dangling references", "high",
      "Restore the named blueprint/equipment/location, or deactivate the schedule - generation cannot trust it.",
      invalidPmsReferences(input)],
    ["staleInconsistentSchedules", "Stale or inconsistent schedules", "medium",
      "Re-phase the schedule in Smart PM (NextDueDate behind the rhythm); V147-suspended schedules are legitimately excluded and not flagged.",
      staleInconsistentSchedules(input)],
  ];
  return defs.filter(([, , , , items]) => items.length).map(([id, label, severity, hint, items]) => ({ id, label, severity, hint, count: items.length, items }));
}
