import type { BaseWorkRequest, Equipment } from "@cafm/shared-schema";

// V120 Section 169: moving an equipment item can carry its open work requests
// along. Terminal WRs (27 Cancelled, 29, 100 Closed, per central WR_Statuses)
// are NEVER listed or touched, anywhere in the platform.

export const TERMINAL_WR_PERCENTAGES: readonly number[] = [27, 29, 100];

export function isOpenWorkRequest(wr: Pick<BaseWorkRequest, "Percentage">): boolean {
  return !TERMINAL_WR_PERCENTAGES.includes(wr.Percentage);
}

export interface EquipmentMoveTarget {
  bl_id: string;
  LevelName: string;
  RoomCode: string;
}

export function locationLabelOf(target: EquipmentMoveTarget): string {
  return `${target.bl_id} / ${target.LevelName} / ${target.RoomCode}`;
}

/** Open work requests that reference the given equipment code at the given site. */
export function findOpenReferencingWorkRequests(workRequests: readonly BaseWorkRequest[], equipmentCode: string, siteId: string): BaseWorkRequest[] {
  return workRequests.filter((wr) => wr.SiteId === siteId && wr.EquipmentCodes.includes(equipmentCode) && isOpenWorkRequest(wr));
}

export interface MoveActor {
  id: string;
  name: string;
  role: string;
}

/** What the move prompt decided for the referencing work requests. */
export type MoveWrChoice = { mode: "moveAll" } | { mode: "leave" } | { mode: "perWr"; movedIds: string[] };

/** Resolves a prompt choice to the concrete set of WR IDs to move (never terminal WRs). */
export function moveWrChoiceIds(choice: MoveWrChoice, candidates: readonly BaseWorkRequest[]): Set<string> {
  if (choice.mode === "leave") return new Set<string>();
  if (choice.mode === "moveAll") return new Set(candidates.map((wr) => wr.WR_ID));
  return new Set(choice.movedIds.filter((id) => candidates.some((wr) => wr.WR_ID === id)));
}

export interface ApplyEquipmentMoveArgs {
  equipment: Equipment[];
  workRequests: BaseWorkRequest[];
  siteId: string;
  equipmentCode: string;
  /** Fully prepared replacement record for the moved equipment (already carries the target location). */
  nextEquipment: Equipment;
  target: EquipmentMoveTarget;
  /** WR IDs to move; anything not listed (or terminal / non-referencing) stays untouched. */
  movedWrIds: ReadonlySet<string>;
  actor: MoveActor;
  now?: string;
  reason?: string;
}

/**
 * Applies an equipment move together with the chosen WR moves as one mutation:
 * the equipment record is replaced by nextEquipment, and every listed open
 * referencing WR gets the new bl_id/LevelName/RoomCode (plus legacy
 * levelName/roomCode), ProblemLocation = "bl / level / room", and one
 * kind:"log" Activity entry - the same field handling as the RoomRegistry
 * decommission wizard. Callers apply the returned collections in ONE setData.
 */
export function applyEquipmentMoveWithWorkRequests(args: ApplyEquipmentMoveArgs): { equipment: Equipment[]; workRequests: BaseWorkRequest[] } {
  const { equipment, workRequests, siteId, equipmentCode, nextEquipment, target, movedWrIds, actor } = args;
  const now = args.now ?? new Date().toISOString();
  const label = locationLabelOf(target);
  const reason = args.reason ?? `Location updated to ${label} because equipment ${equipmentCode} was moved`;
  const nextEquipmentList = equipment.map((eq) => (eq.SiteId === siteId && eq.EquipmentCode === equipmentCode ? nextEquipment : eq));
  const nextWorkRequests = workRequests.map((wr) => {
    if (wr.SiteId !== siteId || !movedWrIds.has(wr.WR_ID)) return wr;
    if (!wr.EquipmentCodes.includes(equipmentCode) || !isOpenWorkRequest(wr)) return wr;
    return {
      ...wr,
      bl_id: target.bl_id,
      LevelName: target.LevelName,
      RoomCode: target.RoomCode,
      levelName: target.LevelName,
      roomCode: target.RoomCode,
      ProblemLocation: label,
      UpdatedAt: now,
      Activity: [...(wr.Activity ?? []), { id: crypto.randomUUID(), kind: "log" as const, actorId: actor.id, actorName: actor.name, actorRole: actor.role, createdAt: now, text: reason }],
    };
  });
  return { equipment: nextEquipmentList, workRequests: nextWorkRequests };
}
