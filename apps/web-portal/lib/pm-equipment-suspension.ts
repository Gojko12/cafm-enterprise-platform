// V147 (Section 196): automatic PM suspension for inactive equipment. Pure functions.
// SUSPENDING statuses (locked decision): Out Of Service, In Storage, Salvaged, Disposed Of,
// Sold. NOT suspending: "Repair" (explicitly temporary), "In Engineering" (commissioning),
// "In Service" (normal). Legacy inputs are normalized first (e.g. "Decommissioned" ->
// "Out Of Service" via normalizeEquipmentStatus, so legacy input DOES suspend).
// Granularity: PER SCHEDULE + PER EQUIPMENT - a multi-equipment schedule keeps generating
// for its other equipment; location-based schedules (no EquipmentCodes) are NEVER suspended.
import type { Equipment, EquipmentSuspension, PM_Schedule, SiteId } from "@cafm/shared-schema";
import { normalizeEquipmentStatus } from "@cafm/shared-schema";
import { nextTickOnOrAfter, shiftDays, tickDates } from "./pm-suppression";

export const SUSPENDING_EQUIPMENT_STATUSES = ["Out Of Service", "In Storage", "Salvaged", "Disposed Of", "Sold"] as const;

export function isEquipmentPmSuspended(status: string | null | undefined): boolean {
  if (!status) return false;
  return (SUSPENDING_EQUIPMENT_STATUSES as readonly string[]).includes(normalizeEquipmentStatus(status));
}

const dayOf = (isoDatetime: string) => isoDatetime.slice(0, 10);

/** Open suspension window (entry without resumedAt) for one equipment code. */
export function openSuspensionFor(schedule: PM_Schedule, equipmentCode: string): EquipmentSuspension | undefined {
  return (schedule.equipmentSuspensions ?? []).find((entry) => entry.equipmentCode === equipmentCode && !entry.resumedAt);
}

/**
 * Generation guard predicate. An occurrence is excluded when
 * (1) its due date falls inside ANY suspension window (open or closed) for that equipment
 *     on that schedule, or
 * (2) the equipment is in a suspending status TODAY (belt-and-braces for status changes
 *     made by any path that wrote no window).
 * Location-based schedules (no EquipmentCodes) are never suspended.
 */
export function isOccurrenceSuspended(input: {
  schedule: PM_Schedule;
  equipmentCode: string;
  dueDate: string;
  equipment: readonly Equipment[];
}): boolean {
  const { schedule, equipmentCode, dueDate } = input;
  if (!schedule.EquipmentCodes.length || !schedule.EquipmentCodes.includes(equipmentCode)) return false;
  const suspensions = schedule.equipmentSuspensions ?? [];
  const inWindow = suspensions.some((entry) =>
    entry.equipmentCode === equipmentCode &&
    dueDate >= dayOf(entry.suspendedAt) &&
    (entry.resumedAt ? dueDate <= dayOf(entry.resumedAt) : true));
  if (inWindow) return true;
  const item = input.equipment.find((entry) => entry.SiteId === schedule.SiteId && entry.EquipmentCode === equipmentCode);
  return isEquipmentPmSuspended(item?.Status);
}

/** Occurrences due inside the open windows [suspendedAt, toDay] - the "missed" count on resume. */
export function countMissedOccurrences(schedule: PM_Schedule, equipmentCode: string, toDay: string, schedules: readonly PM_Schedule[]): number {
  const open = openSuspensionFor(schedule, equipmentCode);
  if (!open) return 0;
  try {
    return tickDates(schedule, dayOf(open.suspendedAt), toDay, [...schedules]).length;
  } catch {
    return 0; // meter-based or broken rhythm: count what we can safely
  }
}

export interface EquipmentActivityEntry {
  id: string;
  kind: "log";
  actorId: string;
  actorName: string;
  actorRole: string;
  createdAt: string;
  text: string;
}

export interface SuspensionApplyInput {
  siteId: SiteId | string;
  equipmentBefore: Equipment;
  equipmentAfter: Equipment;
  schedules: PM_Schedule[];
  now: string; // ISO datetime
  actor: { id: string; name: string; role: string };
}

export interface SuspensionApplyResult {
  schedules: PM_Schedule[];
  /** Equipment Activity log entries to append (status change + affected schedule ids). */
  activityEntries: EquipmentActivityEntry[];
  suspendedScheduleIds: string[];
  resumedScheduleIds: string[];
}

/**
 * Called from the EquipmentRegistry save path when an equipment Status changes.
 * - new status suspends (old did not): open a suspension window on EVERY active
 *   equipment-targeting schedule of the site containing the code; idempotent (an open
 *   window for the code is never duplicated).
 * - new status does not suspend (old did): close the open windows with resumedAt and a
 *   resumeNote carrying the missed-occurrence count per schedule.
 * Returns updated schedules + the equipment Activity entries to append. Running twice
 * with an unchanged status produces no changes and no entries.
 */
export function applyEquipmentStatusSuspensions(input: SuspensionApplyInput): SuspensionApplyResult {
  const { siteId, equipmentBefore, equipmentAfter, actor, now } = input;
  const code = equipmentAfter.EquipmentCode;
  const beforeSuspends = isEquipmentPmSuspended(equipmentBefore.Status);
  const afterSuspends = isEquipmentPmSuspended(equipmentAfter.Status);
  const nowDay = dayOf(now);
  const result: SuspensionApplyResult = { schedules: input.schedules, activityEntries: [], suspendedScheduleIds: [], resumedScheduleIds: [] };
  if (beforeSuspends === afterSuspends) return result; // no status-class change: nothing to do

  const affected = input.schedules.filter((schedule) =>
    schedule.SiteId === siteId && schedule.IsActive !== false &&
    (schedule.EquipmentCodes.includes(code) || schedule.equipmentCode === code));
  if (!affected.length) {
    // No schedule targets this equipment: still log the status transition itself.
    result.activityEntries.push({
      id: `${now}:suspension:${code}`, kind: "log", actorId: actor.id, actorName: actor.name, actorRole: actor.role, createdAt: now,
      text: `PM suspension check: ${code} status '${normalizeEquipmentStatus(equipmentBefore.Status)}' -> '${normalizeEquipmentStatus(equipmentAfter.Status)}'; no active equipment-targeting PM schedule at ${siteId} contains ${code}, no suspension window written.`,
    });
    return result;
  }

  let schedules = input.schedules;
  if (afterSuspends) {
    const newStatus = normalizeEquipmentStatus(equipmentAfter.Status);
    schedules = schedules.map((schedule) => {
      if (!affected.includes(schedule)) return schedule;
      const existing = schedule.equipmentSuspensions ?? [];
      if (existing.some((entry) => entry.equipmentCode === code && !entry.resumedAt)) return schedule; // idempotent
      result.suspendedScheduleIds.push(schedule.ScheduleId);
      const entry: EquipmentSuspension = {
        equipmentCode: code, status: newStatus, suspendedAt: now,
        suspendedBy: actor.id, suspendedByName: actor.name,
      };
      return { ...schedule, equipmentSuspensions: [...existing, entry], UpdatedAt: now };
    });
    result.activityEntries.push({
      id: `${now}:suspension:${code}`, kind: "log", actorId: actor.id, actorName: actor.name, actorRole: actor.role, createdAt: now,
      text: `PM suspension: ${code} status '${normalizeEquipmentStatus(equipmentBefore.Status)}' -> '${newStatus}' by ${actor.name}. Opened suspension windows on schedules: ${result.suspendedScheduleIds.join(", ") || "none"}; generation excludes their occurrences while the window is open.`,
    });
  } else {
    schedules = schedules.map((schedule) => {
      if (!affected.includes(schedule)) return schedule;
      const existing = schedule.equipmentSuspensions ?? [];
      const openEntries = existing.filter((entry) => entry.equipmentCode === code && !entry.resumedAt);
      if (!openEntries.length) return schedule;
      const missed = countMissedOccurrences(schedule, code, nowDay, schedules);
      result.resumedScheduleIds.push(schedule.ScheduleId);
      // Resume from the preserved rhythm WITHOUT backfill: NextDueDate moves to the first
      // tick strictly after the resume moment, so the next generation run produces only
      // that first occurrence (occurrences inside the closed window stay excluded from
      // planning by isOccurrenceSuspended, so no backlog WRs are created for the window).
      let nextDue = schedule.NextDueDate;
      try { nextDue = nextTickOnOrAfter(schedule, shiftDays(nowDay, 1), [...schedules]); } catch { /* keep preserved NextDueDate */ }
      return {
        ...schedule,
        NextDueDate: nextDue,
        equipmentSuspensions: existing.map((entry) => entry.equipmentCode === code && !entry.resumedAt
          ? { ...entry, resumedAt: now, resumedBy: actor.id, resumeNote: `${missed} occurrence(s) missed during the suspension window; next generation resumes from the preserved rhythm without backfill` }
          : entry),
        UpdatedAt: now,
      };
    });
    result.activityEntries.push({
      id: `${now}:resume:${code}`, kind: "log", actorId: actor.id, actorName: actor.name, actorRole: actor.role, createdAt: now,
      text: `PM suspension resumed: ${code} status '${normalizeEquipmentStatus(equipmentBefore.Status)}' -> '${normalizeEquipmentStatus(equipmentAfter.Status)}' by ${actor.name}. Closed suspension windows on schedules: ${result.resumedScheduleIds.join(", ") || "none"}; missed occurrences are logged in each window's resumeNote.`,
    });
  }
  result.schedules = schedules;
  return result;
}
