import type { Room } from "@cafm/shared-schema";

// V124 (Section 173): dual area values (CadAreaM2 / BimAreaM2) beside the chosen
// NetAreaM2, with an explicit conflict decision (AreaSource). Shared by the
// import engine, LocationEditor and the Room Registry.

/** Two stored source areas conflict when they differ beyond max(0.5 m2, 1% of the larger). */
export const areaConflictTolerance = (a: number, b: number): number => Math.max(0.5, Math.max(a, b) * 0.01);

/** The conflict to show, or null when the stored source areas agree (or are missing). */
export function areaConflict(room: Pick<Room, "CadAreaM2" | "BimAreaM2">): { cad: number; bim: number } | null {
  if (room.CadAreaM2 == null || room.BimAreaM2 == null) return null;
  return Math.abs(room.CadAreaM2 - room.BimAreaM2) > areaConflictTolerance(room.CadAreaM2, room.BimAreaM2)
    ? { cad: room.CadAreaM2, bim: room.BimAreaM2 }
    : null;
}

export type AreaDecision = { source: "CAD" | "BIM" | "Manual"; value: number };

/**
 * Applies an explicit "which is correct" decision: the chosen NetAreaM2 plus the
 * AreaSource marker. Imports never call this - they never overwrite a decision.
 */
export function applyAreaDecision(room: Room, decision: AreaDecision): Room {
  return { ...room, NetAreaM2: decision.value, AreaSource: decision.source };
}

/**
 * The V91-era default convention used at import time when the user has NOT
 * decided (AreaSource undefined): CAD wins when the floor has an active plan,
 * else BIM; otherwise the incoming measured value; otherwise keep the current.
 */
export function chooseNetAreaByConvention(args: {
  cadArea?: number;
  bimArea?: number;
  incomingArea?: number;
  floorHasActivePlan: boolean;
  current?: number;
}): number | undefined {
  const { cadArea, bimArea, incomingArea, floorHasActivePlan, current } = args;
  if (floorHasActivePlan && cadArea != null) return cadArea;
  if (bimArea != null) return bimArea;
  if (incomingArea != null) return incomingArea;
  return current;
}
