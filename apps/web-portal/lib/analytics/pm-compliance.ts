// V146 (Section 195): PM adherence + coordination statistics for the "PM & Coordination"
// analytics tab. Pure over the store state; drilldowns are WR id lists like the other
// analytics libs. Coordination numbers reuse the V144 machinery unchanged:
// buildCoordinationItems (gate states), detectMissionConflicts (mission conflicts),
// impactClassOf / IMPACT_CLASS_LABELS (impact class 0-4).
import type { BaseWorkRequest, PM_ChecklistStandard, PM_Schedule, PmCoordinationRecord, PmGateState, SuppressedPmOccurrence } from "@cafm/shared-schema";
import { detectMissionConflicts, IMPACT_CLASS_LABELS, PM_GATE_LABELS } from "@cafm/shared-schema";
import type { DemoData } from "../cafm-data";
import { buildCoordinationItems, buildingIdOf, impactClassOf, type CoordinationItem } from "../pm-coordination";
import { completionMs, dueMs, isCancelled } from "./core";

// ---------------------------------------------------------------------------
// PM adherence per blueprint
// ---------------------------------------------------------------------------

export interface BlueprintAdherence {
  blueprintCode: string;
  title: string;
  total: number;
  onTime: number;
  late: number;
  openOverdue: number;
  openOnTrack: number;
  /** onTime / (onTime + late) over closed PM WRs; null when nothing closed yet. */
  onTimePct: number | null;
  onTimeWrs: BaseWorkRequest[];
  lateWrs: BaseWorkRequest[];
  openOverdueWrs: BaseWorkRequest[];
}

export interface PmAdherence {
  perBlueprint: BlueprintAdherence[];
  overallOnTimePct: number | null;
  overduePms: BaseWorkRequest[];
}

/**
 * On-time = completed at/before end of DueDate (a closed PM without a due date counts as
 * on-time); late = completed after DueDate; open-overdue = still open with DueDate past.
 */
export function pmAdherence(
  wrs: readonly BaseWorkRequest[],
  schedules: readonly PM_Schedule[],
  blueprints: readonly PM_ChecklistStandard[],
  now = new Date(),
): PmAdherence {
  const nowMs = now.getTime();
  const scheduleById = new Map(schedules.map((schedule) => [schedule.ScheduleId, schedule] as const));
  const blueprintByCode = new Map(blueprints.map((blueprint) => [blueprint.ChecklistCode, blueprint] as const));
  // V148 (Section 197): count per OCCURRENCE, not per WR row - a non-cancelled WR with
  // replacesWrId counts as the obligation's fulfillment; the cancelled original counts as
  // cancelled only, never as fulfilled and never twice for the same occurrence.
  const byOccurrence = new Map<string, BaseWorkRequest[]>();
  for (const wr of wrs) {
    if (wr.WR_Type !== "PM" || !wr.ScheduleId) continue;
    const key = wr.PM_CycleKey ?? `${wr.ScheduleId}@${(wr.DueDate ?? "").slice(0, 10)}`;
    const list = byOccurrence.get(key) ?? [];
    list.push(wr);
    byOccurrence.set(key, list);
  }
  const pmWrs = [...byOccurrence.values()].flatMap((group) => {
    const active = group.filter((wr) => !isCancelled(wr));
    if (!active.length) return []; // cancelled-only occurrence: cancelled, never fulfilled
    const replacement = active.find((wr) => wr.replacesWrId);
    return [replacement ?? active[0]];
  });
  const rows = new Map<string, BlueprintAdherence>();
  for (const wr of pmWrs) {
    const schedule = scheduleById.get(wr.ScheduleId!);
    if (!schedule) continue;
    const code = schedule.ChecklistCode;
    let row = rows.get(code);
    if (!row) {
      row = {
        blueprintCode: code, title: blueprintByCode.get(code)?.Title ?? code, total: 0, onTime: 0, late: 0,
        openOverdue: 0, openOnTrack: 0, onTimePct: null, onTimeWrs: [], lateWrs: [], openOverdueWrs: [],
      };
      rows.set(code, row);
    }
    row.total += 1;
    const due = dueMs(wr);
    const completion = completionMs(wr);
    if (completion !== null) {
      if (due === null || completion <= due) { row.onTime += 1; row.onTimeWrs.push(wr); }
      else { row.late += 1; row.lateWrs.push(wr); }
    } else if (due !== null && due < nowMs) { row.openOverdue += 1; row.openOverdueWrs.push(wr); }
    else row.openOnTrack += 1;
  }
  const perBlueprint = [...rows.values()]
    .map((row) => ({ ...row, onTimePct: row.onTime + row.late > 0 ? (row.onTime / (row.onTime + row.late)) * 100 : null }))
    .sort((a, b) => (b.onTimePct ?? -1) - (a.onTimePct ?? -1) || b.total - a.total || a.blueprintCode.localeCompare(b.blueprintCode));
  const onTime = perBlueprint.reduce((sum, row) => sum + row.onTime, 0);
  const late = perBlueprint.reduce((sum, row) => sum + row.late, 0);
  const overduePms = perBlueprint.flatMap((row) => row.openOverdueWrs);
  return { perBlueprint, overallOnTimePct: onTime + late > 0 ? (onTime / (onTime + late)) * 100 : null, overduePms };
}

// ---------------------------------------------------------------------------
// Suppressions & postponements
// ---------------------------------------------------------------------------

export interface SuppressionImpact {
  suppressedCount: number;
  suppressions: SuppressedPmOccurrence[];
  postponements: PmCoordinationRecord[];
  postponementCount: number;
}

/** Suppressed PM occurrences plus coordination records that requested/hold a postponement. */
export function suppressionImpact(state: Pick<DemoData, "suppressedPmOccurrences" | "pmCoordination">): SuppressionImpact {
  const suppressions = state.suppressedPmOccurrences ?? [];
  const postponements = (state.pmCoordination ?? []).filter((record) =>
    record.decisionOverride === "Hold_Postponed" ||
    (record.discussionLog ?? []).some((entry) => entry.outcomeTag === "Postpone_Requested"));
  return { suppressedCount: suppressions.length, suppressions, postponements, postponementCount: postponements.length };
}

// ---------------------------------------------------------------------------
// Coordination stats (V144 data)
// ---------------------------------------------------------------------------

export interface CoordinationStats {
  items: CoordinationItem[];
  gateDistribution: { state: PmGateState; label: string; count: number; wrIds: string[] }[];
  impactDistribution: { impactClass: number; label: string; count: number }[];
  conflictedItems: { item: CoordinationItem; conflicts: { missionRef: string; missionName: string; criticality: string; acknowledged: boolean }[] }[];
  conflictCount: number;
  openConflicts: number;
  acknowledgedConflicts: number;
}

export function coordinationStats(state: DemoData, horizonDays = 180): CoordinationStats {
  const items = buildCoordinationItems(state, horizonDays);
  const gateOrder: PmGateState[] = ["Action", "Postpone", "Discussion", "None", "Cleared"];
  const gateDistribution = gateOrder.map((state) => ({
    state,
    label: PM_GATE_LABELS[state],
    count: items.filter((item) => item.gate.state === state).length,
    wrIds: items.filter((item) => item.gate.state === state && item.wrId).map((item) => item.wrId as string),
  }));
  const records = state.pmCoordination ?? [];
  const impactDistribution = [0, 1, 2, 3, 4].map((impactClass) => ({
    impactClass,
    label: IMPACT_CLASS_LABELS[impactClass] ?? `Class ${impactClass}`,
    count: records.filter((record) => (record.impactClass ?? 0) === impactClass).length,
  }));
  const conflicts = detectMissionConflicts(
    items.map((item) => ({ key: item.key, targetDate: item.targetDate, buildingId: buildingIdOf(item) })),
    state.missionEvents ?? [],
  );
  const conflictedItems = items
    .filter((item) => conflicts.has(item.key))
    .map((item) => ({
      item,
      conflicts: (conflicts.get(item.key) ?? []).map((conflict) => ({
        missionRef: conflict.missionRef,
        missionName: conflict.missionName,
        criticality: conflict.criticality,
        acknowledged: Boolean(item.record?.missionResolutions?.[conflict.missionRef]),
      })),
    }));
  const conflictCount = conflictedItems.reduce((sum, entry) => sum + entry.conflicts.length, 0);
  const acknowledgedConflicts = conflictedItems.reduce((sum, entry) => sum + entry.conflicts.filter((conflict) => conflict.acknowledged).length, 0);
  return {
    items, gateDistribution, impactDistribution, conflictedItems,
    conflictCount, openConflicts: conflictCount - acknowledgedConflicts, acknowledgedConflicts,
  };
}

/** Items whose gate asked for a postponement (gate state Postpone), for the top-postponed list. */
export function postponedItems(items: readonly CoordinationItem[]): CoordinationItem[] {
  return items.filter((item) => item.gate.state === "Postpone");
}

/** Impact class of a coordination item (V144): record value, default 0. */
export { impactClassOf };
