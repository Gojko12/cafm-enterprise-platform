// V148 (Section 197): PMS occurrence exception ledger - pure functions. The ledger lives
// ON the PM_Schedule (occurrenceExceptions, append-only history; the LATEST entry per
// occurrenceKey wins at generation). Normal occurrences stay DERIVED - no stored PMSD
// records. Occurrence identity (occurrenceKey + PM_CycleKey) keeps the ORIGINAL due date
// even when moved, so all existing duplicate-prevention paths keep working.
import type { BaseWorkRequest, OccurrenceException, PM_Schedule } from "@cafm/shared-schema";
import { createPMCycleKey, pmTargetKey } from "@cafm/shared-schema";
import { isUnstarted, occurrenceKey, shiftDays, type PmOccurrence } from "./pm-suppression";

export type { OccurrenceException };

export interface ExceptionActor { id: string; name: string; role: string }

/**
 * Planned occurrence after the ledger is applied: `dueDate` is the EFFECTIVE date used
 * for planning/collision/eligibility, `originalDueDate` keeps the rhythm date so identity
 * (occurrenceKey for dedupe against the ledger, PM_CycleKey for WRs) stays original.
 */
export type PlannedOccurrence = PmOccurrence & { originalDueDate?: string };

/** Effective planning date for a rhythm occurrence: latest "moved" newDueDate, else the rhythm date. */
export function effectiveDueDateFor(schedule: PM_Schedule, equipmentCode: string, dueDate: string): string {
  const key = occurrenceKey({ schedule, equipmentCode, dueDate });
  return latestMovedFor(schedule, key)?.newDueDate ?? dueDate;
}

/** Latest ledger entry per occurrenceKey (later createdAt wins; array order breaks ties). */
export function latestExceptions(schedule: PM_Schedule): Map<string, OccurrenceException> {
  const map = new Map<string, OccurrenceException>();
  for (const entry of schedule.occurrenceExceptions ?? []) {
    const existing = map.get(entry.occurrenceKey);
    if (!existing || existing.createdAt <= entry.createdAt) map.set(entry.occurrenceKey, entry);
  }
  return map;
}

const latestMovedFor = (schedule: PM_Schedule, key: string): OccurrenceException | undefined =>
  (schedule.occurrenceExceptions ?? [])
    .filter((entry) => entry.occurrenceKey === key && entry.type === "moved" && entry.newDueDate)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    .at(-1);

/**
 * Apply the ledger to planned occurrences, BEFORE planOccurrences (same hook style as the
 * V147 suspension exclusion): "cancelled" removes the occurrence entirely (it neither
 * covers nor is covered), "moved"/"restored" keep it and relocate it to the effective date
 * (latest "moved" newDueDate for the key, else the original date). Composes with V147:
 * suspension is checked separately by the caller and always wins over exceptions.
 */
export function applyExceptionToPlan(planned: readonly PmOccurrence[]): PlannedOccurrence[] {
  const cache = new Map<string, Map<string, OccurrenceException>>();
  const ledgerOf = (schedule: PM_Schedule) => {
    let map = cache.get(schedule.ScheduleId);
    if (!map) { map = latestExceptions(schedule); cache.set(schedule.ScheduleId, map); }
    return map;
  };
  const out: PlannedOccurrence[] = [];
  for (const item of planned) {
    const key = occurrenceKey(item);
    const latest = ledgerOf(item.schedule).get(key);
    if (latest?.type === "cancelled") continue;
    const moved = latestMovedFor(item.schedule, key);
    if (moved?.newDueDate && moved.newDueDate !== item.dueDate) {
      out.push({ ...item, dueDate: moved.newDueDate, originalDueDate: item.dueDate });
    } else out.push(item);
  }
  return out;
}

/** True when the latest ledger entry for the occurrence is "cancelled". */
export function isOccurrenceCancelled(schedule: PM_Schedule, equipmentCode: string, dueDate: string): boolean {
  const key = occurrenceKey({ schedule, equipmentCode, dueDate });
  return latestExceptions(schedule).get(key)?.type === "cancelled";
}

/** The WR occupying an occurrence (cycle-key match on the ORIGINAL date, or date+equipment match). */
export function findOccurrenceWr(
  workRequests: readonly BaseWorkRequest[],
  schedule: PM_Schedule,
  equipmentCode: string,
  originalDueDate: string,
): BaseWorkRequest | undefined {
  const cycle = `${createPMCycleKey(schedule.ScheduleId, originalDueDate)}::${equipmentCode ?? "location"}`;
  return workRequests.find((wr) => wr.SiteId === schedule.SiteId && wr.ScheduleId === schedule.ScheduleId &&
    (wr.PM_CycleKey === cycle ||
      ((wr.EquipmentCodes[0] ?? pmTargetKey(schedule)) === equipmentCode && wr.DueDate?.slice(0, 10) === originalDueDate)));
}

const dayDiff = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);

export type ExceptionResult =
  | { ok: true; schedule: PM_Schedule; workRequests: BaseWorkRequest[]; entry: OccurrenceException }
  | { ok: false; error: string };

/**
 * MOVE one occurrence to a new date. REQUIRES a reason. If an UNSTARTED WR exists for the
 * occurrence, the WR's DueDate/StartDate/MarginDate shift by the same offset and an
 * Activity entry is appended; if the WR is started/completed the move is REFUSED (unsafe
 * change prevention). Appends a "moved" ledger entry (identity keeps the original date).
 */
export function moveOccurrenceWithWr(input: {
  schedule: PM_Schedule;
  equipmentCode: string;
  originalDueDate: string;
  newDueDate: string;
  reason: string;
  actor: ExceptionActor;
  now: string;
  workRequests: BaseWorkRequest[];
}): ExceptionResult {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "A reason is required for every occurrence exception." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.newDueDate) || input.newDueDate === input.originalDueDate) {
    return { ok: false, error: "Choose a different, valid new date (YYYY-MM-DD)." };
  }
  const key = occurrenceKey({ schedule: input.schedule, equipmentCode: input.equipmentCode, dueDate: input.originalDueDate });
  const wr = findOccurrenceWr(input.workRequests, input.schedule, input.equipmentCode, input.originalDueDate);
  if (wr && !isUnstarted(wr)) {
    return { ok: false, error: `Refused: work request ${wr.WR_ID} for this occurrence is already started or completed; moving it would be an unsafe change.` };
  }
  const delta = dayDiff(input.originalDueDate, input.newDueDate);
  const workRequests = wr
    ? input.workRequests.map((item) => item.WR_ID === wr.WR_ID && item.SiteId === wr.SiteId
      ? {
          ...item,
          DueDate: input.newDueDate,
          StartDate: item.StartDate ? shiftDays(item.StartDate.slice(0, 10), delta) : item.StartDate,
          MarginDate: item.MarginDate ? shiftDays(item.MarginDate.slice(0, 10), delta) : item.MarginDate,
          UpdatedAt: input.now,
          Activity: [...(item.Activity ?? []), {
            id: crypto.randomUUID(), kind: "log" as const, actorId: input.actor.id, actorName: input.actor.name,
            actorRole: input.actor.role, createdAt: input.now,
            text: `Occurrence moved ${input.originalDueDate} -> ${input.newDueDate} by ${input.actor.name}. Reason: ${reason}`,
          }],
        }
      : item)
    : input.workRequests;
  const entry: OccurrenceException = {
    id: crypto.randomUUID(), occurrenceKey: key, originalDueDate: input.originalDueDate,
    type: "moved", newDueDate: input.newDueDate, reason,
    createdBy: input.actor.id, createdByName: input.actor.name, createdAt: input.now,
    relatedWrId: wr?.WR_ID,
  };
  const schedule: PM_Schedule = {
    ...input.schedule,
    occurrenceExceptions: [...(input.schedule.occurrenceExceptions ?? []), entry],
    UpdatedAt: input.now,
  };
  return { ok: true, schedule, workRequests, entry };
}

/**
 * CANCEL one occurrence (ledger only). Allowed ONLY when NO WR exists for the occurrence -
 * if a WR exists the user must handle the WR first; WRs are never silently cancelled.
 */
export function cancelOccurrence(input: {
  schedule: PM_Schedule;
  equipmentCode: string;
  originalDueDate: string;
  reason: string;
  actor: ExceptionActor;
  now: string;
  workRequests: readonly BaseWorkRequest[];
}): ExceptionResult {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "A reason is required for every occurrence exception." };
  const key = occurrenceKey({ schedule: input.schedule, equipmentCode: input.equipmentCode, dueDate: input.originalDueDate });
  const wr = findOccurrenceWr(input.workRequests, input.schedule, input.equipmentCode, input.originalDueDate);
  if (wr) {
    return { ok: false, error: `Refused: work request ${wr.WR_ID} exists for this occurrence (${wr.Percentage}%). Handle the work request first; occurrences with a WR cannot be ledger-cancelled.` };
  }
  const entry: OccurrenceException = {
    id: crypto.randomUUID(), occurrenceKey: key, originalDueDate: input.originalDueDate,
    type: "cancelled", reason,
    createdBy: input.actor.id, createdByName: input.actor.name, createdAt: input.now,
  };
  const schedule: PM_Schedule = {
    ...input.schedule,
    occurrenceExceptions: [...(input.schedule.occurrenceExceptions ?? []), entry],
    UpdatedAt: input.now,
  };
  return { ok: true, schedule, workRequests: [...input.workRequests], entry };
}

/**
 * RESTORE a ledger-cancelled occurrence: appends a "restored" entry (latest wins). The
 * occurrence plans again at the effective date (latest "moved" newDueDate, else original).
 */
export function restoreCancelledOccurrence(input: {
  schedule: PM_Schedule;
  equipmentCode: string;
  originalDueDate: string;
  reason: string;
  actor: ExceptionActor;
  now: string;
}): ExceptionResult {
  const reason = input.reason.trim();
  if (!reason) return { ok: false, error: "A reason is required for every occurrence exception." };
  const key = occurrenceKey({ schedule: input.schedule, equipmentCode: input.equipmentCode, dueDate: input.originalDueDate });
  const entry: OccurrenceException = {
    id: crypto.randomUUID(), occurrenceKey: key, originalDueDate: input.originalDueDate,
    type: "restored", reason,
    createdBy: input.actor.id, createdByName: input.actor.name, createdAt: input.now,
  };
  const schedule: PM_Schedule = {
    ...input.schedule,
    occurrenceExceptions: [...(input.schedule.occurrenceExceptions ?? []), entry],
    UpdatedAt: input.now,
  };
  return { ok: true, schedule, workRequests: [], entry };
}
