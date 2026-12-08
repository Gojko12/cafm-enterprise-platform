import { StateRequestError } from "./cafm-state-request";

// V54 (Section 104): push failures that can never succeed by retrying.
// 400/401/403/422 = the server examined the payload and refused it (schema
// validation, governance rejection, permission). The local merge conflicts
// ("changed elsewhere", "require conflict resolution") are deterministic
// refusals too: the local edit, the acknowledged baseline and the newer server
// copy disagree, so every retry reproduces the exact same throw. 409 revision
// races, 503 and network/timeout errors stay in the normal retry loop.
// Without this classification a single unacceptable record wedges the session:
// pushes are atomic deltas, so the rejected record blocked every later edit
// and the app only healed after a manual DevTools local-storage clear.
export function permanentPushFailure(error: unknown): boolean {
  if (error instanceof StateRequestError) return [400, 401, 403, 422].includes(error.status);
  return error instanceof Error && /require conflict resolution|changed elsewhere/i.test(error.message);
}

// V137.1 (Section 186 hotfix): a 409 whose body names a DATABASE rejection (a
// PostgREST error with code/message but NO revision field) can never succeed by
// retrying - the save itself is refused (e.g. 23505 fj_notifications_pkey). Returns
// the banner reason, or null for genuine revision conflicts (body carries revision).
export function databaseRejectionReason(error: unknown): string | null {
  if (!(error instanceof StateRequestError) || error.status !== 409) return null;
  const body = error.responseBody;
  if (!body || typeof body !== "object") return null;
  const r = body as Record<string, unknown>;
  if (typeof r.revision === "number") return null; // real conflict path (route 549) - unchanged
  // V137.1 route shape: the save route re-wraps DB rejections as { error: "Save rejected by the database: <code> <message>" }.
  if (typeof r.error === "string" && /^Save rejected by the database:/i.test(r.error)) return r.error;
  if (typeof r.code === "string" && typeof r.message === "string") {
    return `Save rejected by the database: ${r.code} ${r.message}`;
  }
  return null;
}

// V137.1 belt and braces: a mid-save "State changed during save" 409 (no revision in
// the body) that persists across >= 2 attempts while the revision never moved is a
// permanent failure too - escalate instead of burning the conflict cap.
export function staleSaveEscalation(error: unknown, attempts: number): string | null {
  if (!(error instanceof StateRequestError) || error.status !== 409 || attempts < 2) return null;
  const body = error.responseBody;
  if (body && typeof body === "object" && typeof (body as Record<string, unknown>).revision === "number") return null;
  if (!/State changed during save/i.test(error.message)) return null;
  return "Save rejected at the same revision twice; the server revision never moved. Reload from the server or discard the stuck changes.";
}
