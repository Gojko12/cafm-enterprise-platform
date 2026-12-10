import { createPMCycleKey, getInitialIssuedStatus, pmTargetKey } from "@cafm/shared-schema";
import { allocateWorkRequestId } from "./wr-id-migration";
import { applyAllPmsAutoSchedules } from "./pms-auto-schedule";
import type { Craftsperson } from "./pms-auto-schedule";
import type { BaseWorkRequest, Equipment, PM_ChecklistStandard, PM_Schedule, SiteId } from "@cafm/shared-schema";
import type { SuppressedPmOccurrence } from "@cafm/shared-schema";
import { collisionWindow, compileChecklist, frequencyOf, isUnstarted, mergeSuppressionLogs, nextTickOnOrAfter, occurrenceKey, orderedFrequencies, planOccurrences, reconcileOpenPMs, resolveBlueprintSchedule, sameLadder, shiftDays, suppressionLog, withCompiledScope } from "./pm-suppression";
import type { PmOccurrence } from "./pm-suppression";
import { isOccurrenceSuspended } from "./pm-equipment-suspension";
import { applyExceptionToPlan, effectiveDueDateFor, isOccurrenceCancelled } from "./pm-occurrence-exceptions";

type Actor = { id: string; name: string; role: string };
type GenerationInput = {
  schedules: PM_Schedule[];
  blueprints: PM_ChecklistStandard[];
  equipment: Equipment[];
  workRequests: BaseWorkRequest[];
  deletedWorkRequests?: BaseWorkRequest[];
  siteId: SiteId;
  mode: "single" | "selected" | "horizon";
  selectedIds: string[];
  horizonDays: number;
  now: Date;
  actor: Actor;
  craftspeople?: Craftsperson[];
  suppressedPmOccurrences?: SuppressedPmOccurrence[];
};

function addDays(date: string, days: number): string {
  const result = new Date(`${date}T00:00:00.000Z`);
  if (Number.isNaN(result.getTime())) throw new Error(`Invalid schedule date: ${date}`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
}

function nextDue(schedule: PM_Schedule, due: string, schedules: PM_Schedule[]): string {
  if (schedule.frequencyCode || schedule.sharedAnchorDate) {
    return nextTickOnOrAfter(schedule, shiftDays(due, 1), schedules);
  }
  if (schedule.Frequency === "Daily") return addDays(due, schedule.FrequencyInterval);
  if (schedule.Frequency === "Weekly") return addDays(due, schedule.FrequencyInterval * 7);
  if (schedule.Frequency === "Meter-based") throw new Error(`Schedule ${schedule.ScheduleId} is meter-based and requires a meter reading before generation.`);
  const date = new Date(`${due}T00:00:00.000Z`);
  const months = schedule.FrequencyInterval * (schedule.Frequency === "Quarterly" ? 3 : schedule.Frequency === "Yearly" ? 12 : 1);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return date.toISOString().slice(0, 10);
}

export function generatePMWorkRequests(input: GenerationInput): { workRequests: BaseWorkRequest[]; schedules: PM_Schedule[]; generated: number; skipped: number; suppressedPmOccurrences: SuppressedPmOccurrence[] } {
  input = { ...input, schedules: input.schedules.map((item) => resolveBlueprintSchedule(item, input.blueprints)) };
  if (!Number.isInteger(input.horizonDays) || input.horizonDays < 1 || input.horizonDays > 365) throw new Error("Horizon must be between 1 and 365 days.");
  if (input.mode !== "horizon" && (input.selectedIds.length === 0 || (input.mode === "single" && input.selectedIds.length !== 1))) {
    throw new Error(input.mode === "single" ? "Select one schedule." : "Select at least one schedule.");
  }
  if (input.mode !== "horizon" && input.selectedIds.some((id) =>
    !input.schedules.some((schedule) => schedule.SiteId === input.siteId && schedule.IsActive && schedule.ScheduleId === id))) {
    throw new Error("A selected schedule is no longer active at this site.");
  }
  const status = getInitialIssuedStatus("Preventive Maintenance");
  const today = input.now.toISOString().slice(0, 10);
  const horizon = addDays(today, input.horizonDays);
  const requests = [...input.workRequests];
  let generated = 0;
  let skipped = 0;
  const selected = input.schedules.filter((item) => item.SiteId === input.siteId && item.IsActive &&
    (input.mode === "horizon" || input.selectedIds.includes(item.ScheduleId)));
  const included = input.schedules.filter((item) => item.SiteId === input.siteId && item.IsActive &&
    (selected.includes(item) || selected.some((other) => sameLadder(item, other, pmTargetKey(other)))));
  const planned: PmOccurrence[] = [];
  const dueDates = new Map<string, string[]>();
  const eligible = new Set<string>();
  const maxWindow = Math.max(0, ...included.map(collisionWindow));
  const bounds = selected.map((schedule) => input.mode === "horizon" ? addDays(horizon, schedule.LeadTimeDays) :
    schedule.sharedAnchorDate ? nextTickOnOrAfter(schedule, schedule.NextDueDate, included) : schedule.NextDueDate);
  const end = addDays(bounds.sort().at(-1) ?? horizon, maxWindow);
  for (const schedule of included) {
    if (schedule.Frequency === "Meter-based") continue;
    let due = schedule.NextDueDate;
    if (schedule.effectiveFromDate && due < schedule.effectiveFromDate) due = schedule.effectiveFromDate;
    if (schedule.sharedAnchorDate) due = nextTickOnOrAfter(schedule, due, included);
    const dates: string[] = [];
    for (let count = 0; due <= end; count++) {
      if (count > 1000) throw new Error(`Schedule ${schedule.ScheduleId} has too many overdue cycles.`);
      dates.push(due);
      if (selected.includes(schedule) && (input.mode === "horizon" ? addDays(due, -schedule.LeadTimeDays) <= horizon : dates.length === 1)) eligible.add(`${schedule.ScheduleId}:${due}`);
      for (const equipmentCode of schedule.EquipmentCodes.length ? schedule.EquipmentCodes : [pmTargetKey(schedule)]) {
        // V147 (Section 196): suspended equipment occurrences are excluded BEFORE
        // planOccurrences, so they neither cover nor are covered by ladder siblings.
        if (isOccurrenceSuspended({ schedule, equipmentCode, dueDate: due, equipment: input.equipment })) continue;
        planned.push({ schedule, equipmentCode, dueDate: due });
      }
      due = nextDue(schedule, due, included);
    }
    dueDates.set(schedule.ScheduleId, dates);
  }
  const existingByKey = new Map<string, BaseWorkRequest>();
  const earliest = shiftDays([...dueDates.values()].flat().sort()[0] ?? today, -maxWindow);
  for (const wr of requests) {
    const schedule = included.find((item) => item.ScheduleId === wr.ScheduleId && item.SiteId === wr.SiteId);
    if (wr.WR_Type !== "PM" || !schedule || !wr.DueDate || wr.EquipmentCodes.length > 1) continue;
    const occurrence = { schedule, equipmentCode: wr.EquipmentCodes[0] ?? pmTargetKey(schedule), dueDate: wr.DueDate.slice(0, 10) };
    existingByKey.set(occurrenceKey(occurrence), wr);
    if (sameLadder(schedule, schedule, occurrence.equipmentCode) && occurrence.dueDate >= earliest && occurrence.dueDate <= end &&
        !planned.some((item) => occurrenceKey(item) === occurrenceKey(occurrence)) &&
        !isOccurrenceSuspended({ schedule, equipmentCode: occurrence.equipmentCode, dueDate: occurrence.dueDate, equipment: input.equipment })) planned.push(occurrence);
  }
  const canCover = (wr: BaseWorkRequest, occurrence: PmOccurrence) => wr.Percentage !== 27 && !wr.suppressedByWrId &&
    (isUnstarted(wr) || compileChecklist(occurrence.schedule, occurrence.equipmentCode, input.schedules, input.blueprints)
      .every((step) => wr.ChecklistSteps?.some((existing) => existing.StepId === step.StepId)));
  const retained = new Map<string, { schedule: PM_Schedule; dueDate: string; wrId: string }>();
  included.flatMap((schedule) => (schedule.scheduleChangeLog ?? []).flatMap((change) =>
    (change.preservedCycles ?? []).map((cycle) => ({ ...cycle, schedule, changedAt: change.changedAt }))))
    .sort((a, b) => a.changedAt.localeCompare(b.changedAt)).forEach((cycle) => retained.set(`${cycle.schedule.SiteId}:${cycle.wrId}`, cycle));
  const consumed = new Set<string>();
  for (const cycle of retained.values()) {
    const wr = requests.find((item) => item.SiteId === cycle.schedule.SiteId && item.WR_ID === cycle.wrId && item.Percentage !== 27);
    if (!wr) continue;
    for (const schedule of included.filter((item) => item.ScheduleId === cycle.schedule.ScheduleId || sameLadder(item, cycle.schedule, pmTargetKey(cycle.schedule)))) {
      const key = occurrenceKey({ schedule, equipmentCode: schedule.EquipmentCodes[0] ?? pmTargetKey(schedule), dueDate: cycle.dueDate });
      existingByKey.set(key, wr);
      consumed.add(key);
    }
  }
  // V148 (Section 197): occurrence exceptions apply BEFORE planOccurrences (same hook style
  // as the V147 suspension exclusion): ledger-cancelled occurrences are removed entirely,
  // moved occurrences keep their original identity key but plan at the effective date.
  // Composition with V147: suspension is re-checked on BOTH the original and the effective
  // date and always wins - neither feature resurrects the other's exclusions.
  const exceptioned = applyExceptionToPlan(planned).filter((item) => {
    if (isOccurrenceSuspended({ schedule: item.schedule, equipmentCode: item.equipmentCode, dueDate: item.dueDate, equipment: input.equipment })) return false;
    const original = item.originalDueDate;
    if (original && original !== item.dueDate &&
        isOccurrenceSuspended({ schedule: item.schedule, equipmentCode: item.equipmentCode, dueDate: original, equipment: input.equipment })) return false;
    return true;
  });
  // Moved occurrences are eligible under their EFFECTIVE date as well as the rhythm date.
  for (const item of exceptioned) {
    if (item.originalDueDate) eligible.add(`${item.schedule.ScheduleId}:${item.dueDate}`);
  }
  const candidatePlan = planOccurrences(exceptioned.filter((item) => {
    if (consumed.has(occurrenceKey(item))) return false;
    const existing = existingByKey.get(occurrenceKey(item));
    return !existing || canCover(existing, item);
  }));
  const plan = { ...candidatePlan, suppressed: candidatePlan.suppressed.filter(({ occurrence }) => {
    const existing = existingByKey.get(occurrenceKey(occurrence));
    return !existing || isUnstarted(existing);
  }) };
  const needed = (item: PmOccurrence) => eligible.has(`${item.schedule.ScheduleId}:${item.dueDate}`);
  const winners = plan.winners.filter((item) => needed(item) || plan.suppressed.some((entry) => occurrenceKey(entry.coveredBy) === occurrenceKey(item) && needed(entry.occurrence)));
  const winnerKeys = new Set(winners.map(occurrenceKey));
  const coveredIds = new Map<string, string>();
  for (const winner of winners) {
    const existing = existingByKey.get(occurrenceKey(winner));
    if (!existing) continue;
    coveredIds.set(occurrenceKey(winner), existing.WR_ID);
    const absorbed = plan.suppressed.filter((entry) => occurrenceKey(entry.coveredBy) === occurrenceKey(winner)).map((entry) => frequencyOf(entry.occurrence.schedule)!);
    if (absorbed.length) {
      const scoped = isUnstarted(existing) ? withCompiledScope(existing, winner.schedule, input.schedules, input.blueprints) : existing;
      const now = input.now.toISOString();
      const additions = scoped.ChecklistInstances?.filter((step) => !existing.ChecklistInstances?.some((old) => old.StepInstanceId === step.StepInstanceId)) ?? [];
      requests[requests.indexOf(existing)] = { ...scoped, absorbedFrequencies: orderedFrequencies([...(existing.absorbedFrequencies ?? []), ...absorbed]),
        UpdatedAt: now, updatedAt: now, StepAuditLogs: [...(existing.StepAuditLogs ?? []), ...additions.map((step) => ({
          AuditLogId: crypto.randomUUID(), StepInstanceId: step.StepInstanceId, WR_ID: existing.WR_ID, ActorId: input.actor.id, Action: "created" as const, OccurredAt: now,
        }))] };
    }
  }
  const schedules = input.schedules.map((schedule) => {
    if (!included.includes(schedule)) return schedule;
    if (schedule.Frequency === "Meter-based") {
      if (input.mode === "horizon") return schedule;
      throw new Error(`Schedule ${schedule.ScheduleId} is meter-based and requires a meter reading before generation.`);
    }
    if (!Number.isInteger(schedule.FrequencyInterval) || schedule.FrequencyInterval < 1) {
      throw new Error(`Schedule ${schedule.ScheduleId} has an invalid frequency interval.`);
    }
    const blueprint = input.blueprints.find((item) => item.SiteId === input.siteId && item.ChecklistCode === schedule.ChecklistCode && item.IsActive);
    if (!blueprint) throw new Error(`Active blueprint ${schedule.ChecklistCode} was not found for schedule ${schedule.ScheduleId}.`);
    const targets = schedule.EquipmentCodes.length
      ? schedule.EquipmentCodes.map((code) => {
          const item = input.equipment.find((entry) => entry.SiteId === input.siteId && entry.EquipmentCode === code);
          if (!item) throw new Error(`Equipment ${code} for schedule ${schedule.ScheduleId} was not found at this site.`);
          return { code, bl_id: item.bl_id, LevelName: item.LevelName, RoomCode: item.RoomCode };
        })
      : [{ code: undefined, bl_id: schedule.bl_id, LevelName: schedule.LevelName, RoomCode: schedule.RoomCode }];
    if (targets.some((target) => !target.bl_id)) throw new Error(`Schedule ${schedule.ScheduleId} has no building.`);
    let cycles = 0;
    let lastProcessed: string | undefined;
    for (const due of dueDates.get(schedule.ScheduleId) ?? []) {
      const processed = (schedule.EquipmentCodes.length ? schedule.EquipmentCodes : [pmTargetKey(schedule)]).some((equipmentCode) => {
        // V147 (Section 196): a suspended occurrence never counts as processed, so a
        // skipped-only cycle does NOT advance NextDueDate (rhythm, anchor, history preserved).
        if (isOccurrenceSuspended({ schedule, equipmentCode, dueDate: due, equipment: input.equipment })) return false;
        // V148 (Section 197): a ledger-cancelled occurrence never counts as processed either.
        if (isOccurrenceCancelled(schedule, equipmentCode, due)) return false;
        // Winners are keyed by the EFFECTIVE date; look up both rhythm and effective key.
        const effective = effectiveDueDateFor(schedule, equipmentCode, due);
        const key = occurrenceKey({ schedule, equipmentCode, dueDate: effective });
        const rhythmKey = occurrenceKey({ schedule, equipmentCode, dueDate: due });
        return (eligible.has(`${schedule.ScheduleId}:${due}`) && existingByKey.has(rhythmKey)) || winnerKeys.has(key) || winnerKeys.has(rhythmKey) || plan.suppressed.some((entry) => occurrenceKey(entry.occurrence) === key && winnerKeys.has(occurrenceKey(entry.coveredBy)));
      });
      if (!processed) continue;
      lastProcessed = due;
      if (++cycles > 1000) throw new Error(`Schedule ${schedule.ScheduleId} has too many overdue cycles; update its next due date.`);
      const baseCycle = createPMCycleKey(schedule.ScheduleId, due);
      for (const target of targets) {
        // V148 (Section 197): winners are keyed by the EFFECTIVE date; the WR's dates use
        // the effective date, while PM_CycleKey keeps the ORIGINAL rhythm date (identity
        // preserved, dedupe holds). NextDueDate still advances from the rhythm position.
        const effectiveDue = effectiveDueDateFor(schedule, target.code ?? pmTargetKey(schedule), due);
        const occurrence = { schedule, equipmentCode: target.code ?? pmTargetKey(schedule), dueDate: effectiveDue };
        if (!winnerKeys.has(occurrenceKey(occurrence))) { skipped++; continue; }
        const cycle = `${baseCycle}::${target.code ?? "location"}`;
        const existing = existingByKey.get(occurrenceKey(occurrence)) ?? requests.find((wr) => wr.SiteId === input.siteId && wr.ScheduleId === schedule.ScheduleId &&
          (wr.PM_CycleKey === cycle || (wr.PM_CycleKey === baseCycle && (!target.code || wr.EquipmentCodes.includes(target.code))) ||
            ((target.code ? wr.EquipmentCodes.includes(target.code) : !wr.EquipmentCodes.length) && wr.DueDate?.slice(0, 10) === due)));
        if (existing) {
          if (occurrence && !existing.suppressedByWrId && existing.Percentage !== 27) coveredIds.set(occurrenceKey(occurrence), existing.WR_ID);
          skipped++;
          continue;
        }
        const timestamp = input.now.toISOString();
        const wrId = allocateWorkRequestId(requests, { site: input.siteId, deleted: input.deletedWorkRequests ?? [] });
        const request: BaseWorkRequest = {
          WR_ID: wrId, WR_Type: "PM",
          Description: blueprint.Title, TradeId: blueprint.TradeId, TradeName: blueprint.TradeName,
          EquipmentCodes: target.code ? [target.code] : [], PM_CycleKey: cycle, ScheduleId: schedule.ScheduleId,
          ExpectedHours: blueprint.ExpectedHours, TotalTimeMinutes: 0, CreatedDate: today,
          StartDate: addDays(effectiveDue, -schedule.LeadTimeDays), StartDateTBD: false, DueDate: effectiveDue,
          MarginDate: addDays(effectiveDue, schedule.MarginWindowDays), ...status,
          SiteId: input.siteId, bl_id: target.bl_id!, LevelName: target.LevelName, RoomCode: target.RoomCode,
          CreatedBy: input.actor.id, AssignedCraftpersonIds: [], AssignedUserIds: [], IsFrozen: false,
          RequiresSAT: false, RequiresDrawingUpdate: false, RequiresInventoryUpdate: false, AcceptanceGates: [],
          ChecklistSteps: structuredClone(blueprint.Steps), ChecklistResults: [], UpdatedAt: timestamp,
          // V147 (Section 196): copy the blueprint's optional regulatory references onto the
          // generated PM WR (same copy philosophy as ChecklistSteps).
          ...(blueprint.regulatoryReferences?.length ? { regulatoryReferences: structuredClone(blueprint.regulatoryReferences) } : {}),
          ChecklistInstances: blueprint.Steps.map((step) => ({
            StepInstanceId: `${wrId}:${step.StepId}`, WR_ID: wrId, ScheduleId: schedule.ScheduleId,
            ChecklistCode: blueprint.ChecklistCode, StepId: step.StepId, Title: step.Title,
            Instructions: step.Instructions, SortOrder: step.SortOrder, InputType: step.InputType,
            favourableBoolean: step.favourableBoolean, Unit: step.Unit, MinThreshold: step.MinThreshold,
            MaxThreshold: step.MaxThreshold, Options: structuredClone(step.Options),
            RequiresPhotoOnFailure: step.RequiresPhotoOnFailure, RequiresCommentOnFailure: step.RequiresCommentOnFailure,
            PhotoIds: [], IsFailed: false, IsCompleted: false,
          })),
          StepAuditLogs: blueprint.Steps.map((step) => ({ AuditLogId: crypto.randomUUID(),
            StepInstanceId: `${wrId}:${step.StepId}`, WR_ID: wrId, ActorId: input.actor.id,
            Action: "created" as const, NewValue: structuredClone(step), OccurredAt: timestamp })),
          Activity: [{ id: crypto.randomUUID(), kind: "log", actorId: input.actor.id, actorName: input.actor.name,
            actorRole: input.actor.role, createdAt: timestamp, text: `PM work request generated at 50% Issued by ${input.actor.name}` }],
        };
        const scoped = withCompiledScope(request, schedule, input.schedules, input.blueprints);
        const absorbed = occurrence ? plan.suppressed.filter((entry) => occurrenceKey(entry.coveredBy) === occurrenceKey(occurrence)).map((entry) => frequencyOf(entry.occurrence.schedule)!) : [];
        scoped.absorbedFrequencies = orderedFrequencies([...(scoped.absorbedFrequencies ?? []), ...absorbed]);
        scoped.StepAuditLogs = scoped.ChecklistSteps?.map((step) => ({ AuditLogId: crypto.randomUUID(), StepInstanceId: `${wrId}:${step.StepId}`, WR_ID: wrId, ActorId: input.actor.id, Action: "created", NewValue: structuredClone(step), OccurredAt: timestamp }));
        requests.push(scoped);
        if (occurrence) coveredIds.set(occurrenceKey(occurrence), wrId);
        generated++;
      }
    }
    return lastProcessed ? { ...schedule, NextDueDate: nextDue(schedule, lastProcessed, input.schedules), UpdatedAt: input.now.toISOString() } : schedule;
  });
  const addedLogs = plan.suppressed.flatMap(({ occurrence, coveredBy }) => {
    const id = coveredIds.get(occurrenceKey(coveredBy));
    if (!winnerKeys.has(occurrenceKey(coveredBy))) return [];
    if (!id) throw new Error(`Suppression winner ${occurrenceKey(coveredBy)} has no persisted work request.`);
    return [suppressionLog(occurrence, coveredBy, id, input.now.toISOString())];
  });
  const reconciled = reconcileOpenPMs(requests, schedules, input.blueprints,
    mergeSuppressionLogs(input.suppressedPmOccurrences ?? [], addedLogs), input.now.toISOString());
  const created = new Set(requests.slice(input.workRequests.length).map((wr) => wr.WR_ID));
  const scheduled = input.craftspeople && created.size
    ? applyAllPmsAutoSchedules(reconciled.workRequests, schedules.filter((item) => item.SiteId === input.siteId), input.craftspeople, { onlyIds: created, from: today })
    : reconciled.workRequests;
  return { schedules, workRequests: scheduled, generated, skipped, suppressedPmOccurrences: reconciled.suppressedPmOccurrences };
}
