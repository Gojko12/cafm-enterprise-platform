// V148 (Section 197), assessment item 4: SAFE restoration of a cancelled PM occurrence.
// Pure functions. The explicit authorized action is the ONLY way a cancelled PM occurrence
// gets a replacement WR - generation NEVER regenerates cancelled PMs (that occupation
// behavior stays exactly as is). The ORIGINAL cancelled WR is never modified, deleted or
// unfrozen: byte-identical after restore. The replacement keeps the ORIGINAL PM_CycleKey
// (`ScheduleId:originalDueDate::target`), carries replacesWrId + restorationReason, and a
// "restored" ledger entry with relatedWrId is appended - so every existing
// duplicate-prevention path applies and a second restore attempt is refused.
import type { BaseWorkRequest, PM_ChecklistStandard, PM_Schedule, SiteId } from "@cafm/shared-schema";
import { createPMCycleKey, getInitialIssuedStatus, pmTargetKey } from "@cafm/shared-schema";
import { allocateWorkRequestId } from "./wr-id-migration";
import { occurrenceKey, withCompiledScope } from "./pm-suppression";
import { latestExceptions, type ExceptionActor } from "./pm-occurrence-exceptions";
import type { OccurrenceException } from "@cafm/shared-schema";

const addDays = (date: string, days: number) => {
  const result = new Date(`${date}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  return result.toISOString().slice(0, 10);
};

export interface RestoreInput {
  schedule: PM_Schedule;
  equipmentCode: string; // pmTargetKey(schedule) for location-based schedules
  originalDueDate: string; // YYYY-MM-DD of the cancelled occurrence
  cancelledWr: BaseWorkRequest;
  workRequests: BaseWorkRequest[];
  deletedWorkRequests?: BaseWorkRequest[];
  blueprints: PM_ChecklistStandard[];
  schedules: PM_Schedule[];
  reason: string;
  actor: ExceptionActor;
  now: Date;
  /** Optional new due date chosen on the move path; default = the original due date. */
  newDueDate?: string;
}

export type RestoreResult =
  | { ok: true; workRequests: BaseWorkRequest[]; schedules: PM_Schedule[]; replacement: BaseWorkRequest; entry: OccurrenceException }
  | { ok: false; error: string };

/** A valid (non-cancelled) replacement already exists for this cancelled WR. */
export function existingReplacementFor(
  cancelledWrId: string,
  workRequests: readonly BaseWorkRequest[],
  schedule: PM_Schedule,
  equipmentCode: string,
  originalDueDate: string,
): BaseWorkRequest | undefined {
  const byReplaces = workRequests.find((wr) => wr.replacesWrId === cancelledWrId && wr.Percentage !== 27);
  if (byReplaces) return byReplaces;
  const key = occurrenceKey({ schedule, equipmentCode, dueDate: originalDueDate });
  const restoredEntry = latestExceptions(schedule).get(key);
  if (restoredEntry?.type === "restored" && restoredEntry.relatedWrId) {
    const wr = workRequests.find((item) => item.WR_ID === restoredEntry.relatedWrId && item.Percentage !== 27);
    if (wr) return wr;
  }
  return undefined;
}

export function restoreCancelledOccurrence(input: RestoreInput): RestoreResult {
  const reason = input.reason.trim();
  const { cancelledWr, schedule } = input;
  if (!reason) return { ok: false, error: "A reason is required to restore a cancelled PM occurrence." };
  if (cancelledWr.WR_Type !== "PM") return { ok: false, error: "Only PM work requests can be restored." };
  if (cancelledWr.Percentage !== 27) return { ok: false, error: `Refused: ${cancelledWr.WR_ID} is not cancelled (Percentage ${cancelledWr.Percentage}%); only cancelled PM WRs can be restored.` };
  const dueDate = (cancelledWr.DueDate ?? input.originalDueDate).slice(0, 10);
  const cycleOfOriginal = `${createPMCycleKey(schedule.ScheduleId, dueDate)}::${input.equipmentCode ?? "location"}`;
  if (cancelledWr.PM_CycleKey && cancelledWr.PM_CycleKey !== cycleOfOriginal &&
      !(cancelledWr.PM_CycleKey?.startsWith(`${createPMCycleKey(schedule.ScheduleId, dueDate)}::`))) {
    return { ok: false, error: `Refused: ${cancelledWr.WR_ID} does not occupy occurrence ${dueDate} of schedule ${schedule.ScheduleId}.` };
  }
  const replacement = existingReplacementFor(cancelledWr.WR_ID, input.workRequests, schedule, input.equipmentCode, dueDate);
  if (replacement) {
    return { ok: false, error: `Refused: a valid replacement ${replacement.WR_ID} already exists for ${cancelledWr.WR_ID}.` };
  }
  const blueprint = input.blueprints.find((item) => item.SiteId === schedule.SiteId && item.ChecklistCode === schedule.ChecklistCode && item.IsActive)
    ?? input.blueprints.find((item) => item.ChecklistCode === schedule.ChecklistCode && item.IsActive);
  if (!blueprint) return { ok: false, error: `Active blueprint ${schedule.ChecklistCode} not found for schedule ${schedule.ScheduleId}.` };
  const now = input.now.toISOString();
  const today = input.now.toISOString().slice(0, 10);
  const due = (input.newDueDate ?? dueDate).slice(0, 10);
  const status = getInitialIssuedStatus("Preventive Maintenance");
  const wrId = allocateWorkRequestId(input.workRequests, { site: schedule.SiteId as SiteId, deleted: input.deletedWorkRequests ?? [] });
  const target = cancelledWr.EquipmentCodes[0] ?? input.equipmentCode ?? pmTargetKey(schedule);
  const request: BaseWorkRequest = {
    WR_ID: wrId, WR_Type: "PM",
    Description: blueprint.Title, TradeId: blueprint.TradeId, TradeName: blueprint.TradeName,
    EquipmentCodes: cancelledWr.EquipmentCodes.length ? cancelledWr.EquipmentCodes : (target && target !== pmTargetKey(schedule) ? [target] : []),
    // ORIGINAL cycle key: every existing duplicate-prevention path applies.
    PM_CycleKey: `${createPMCycleKey(schedule.ScheduleId, dueDate)}::${target ?? "location"}`,
    ScheduleId: schedule.ScheduleId,
    ExpectedHours: blueprint.ExpectedHours, TotalTimeMinutes: 0, CreatedDate: today,
    StartDate: addDays(due, -schedule.LeadTimeDays), StartDateTBD: false, DueDate: due,
    MarginDate: addDays(due, schedule.MarginWindowDays), ...status,
    SiteId: schedule.SiteId, bl_id: cancelledWr.bl_id, LevelName: cancelledWr.LevelName, RoomCode: cancelledWr.RoomCode,
    CreatedBy: input.actor.id, AssignedCraftpersonIds: [], AssignedUserIds: [], IsFrozen: false,
    RequiresSAT: false, RequiresDrawingUpdate: false, RequiresInventoryUpdate: false, AcceptanceGates: [],
    ChecklistSteps: structuredClone(blueprint.Steps), ChecklistResults: [], UpdatedAt: now,
    ...(blueprint.regulatoryReferences?.length ? { regulatoryReferences: structuredClone(blueprint.regulatoryReferences) } : {}),
    // V148: restoration markers - this WR replaces the cancelled original.
    replacesWrId: cancelledWr.WR_ID, restorationReason: reason,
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
      Action: "created" as const, NewValue: structuredClone(step), OccurredAt: now })),
    Activity: [{ id: crypto.randomUUID(), kind: "log", actorId: input.actor.id, actorName: input.actor.name,
      actorRole: input.actor.role, createdAt: now,
      text: `Restoration replacement for cancelled PM ${cancelledWr.WR_ID} (occurrence ${dueDate} of PMS ${schedule.ScheduleId}) created by ${input.actor.name}. Reason: ${reason}. The cancelled original stays untouched in history.` }],
  };
  // Inherited SmartPM steps stay valid on the replacement.
  const scoped = withCompiledScope(request, schedule, input.schedules, input.blueprints);
  const workRequests = [...input.workRequests, scoped];
  const key = occurrenceKey({ schedule, equipmentCode: input.equipmentCode ?? pmTargetKey(schedule), dueDate });
  const entry: OccurrenceException = {
    id: crypto.randomUUID(), occurrenceKey: key, originalDueDate: dueDate, type: "restored",
    reason, createdBy: input.actor.id, createdByName: input.actor.name, createdAt: now, relatedWrId: wrId,
  };
  const schedules = input.schedules.map((item) => item.SiteId === schedule.SiteId && item.ScheduleId === schedule.ScheduleId
    ? { ...item, occurrenceExceptions: [...(item.occurrenceExceptions ?? []), entry], UpdatedAt: now }
    : item);
  return { ok: true, workRequests, schedules, replacement: scoped, entry };
}
