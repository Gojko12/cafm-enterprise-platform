// V126 (Section 175): client side of the delta READ. The server answers
// GET /api/cafm-state?since=N with { revision, state: null, delta } when the
// client's revision is inside the change-log window; this module patches a
// local state object from that envelope. Fallback (full GET) is the caller's.

export interface StateDelta {
  since: number;
  changedKinds: string[];
  changedWrIds: string[];
  deletedWrIds: string[];
  workRequests: unknown[];
  collections: Record<string, unknown>;
  complete: boolean;
}

/** A delta is only usable when the server could describe every change (complete !== false). */
export function deltaIsComplete(delta: StateDelta): boolean {
  return delta.complete !== false;
}

/**
 * Patches `state` from a complete delta: whole small collections are replaced,
 * work requests are merged by WR_ID (changed rows put, deleted ids removed).
 */
export function applyDeltaToState<T extends Record<string, unknown>>(state: T, delta: StateDelta): T {
  const next: Record<string, unknown> = { ...state };
  for (const [kind, payload] of Object.entries(delta.collections ?? {})) next[kind] = payload;
  if (delta.changedKinds.includes("workRequests") || delta.changedWrIds.length > 0 || (delta.deletedWrIds ?? []).length > 0) {
    const existing = Array.isArray(state.workRequests) ? state.workRequests as { WR_ID: string }[] : [];
    const byId = new Map(existing.map((wr) => [wr.WR_ID, wr]));
    for (const wr of delta.workRequests as { WR_ID: string }[]) byId.set(wr.WR_ID, wr);
    for (const id of delta.deletedWrIds ?? []) byId.delete(id);
    next.workRequests = [...byId.values()];
  }
  return next as T;
}
