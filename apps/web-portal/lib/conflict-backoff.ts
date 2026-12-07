// V132 (Section 181): conflict backoff for the cafm-store push loop. The old
// behavior waited a FIXED 200 ms after every 409 "state changed" and re-pushed
// immediately - two clients with pending edits fought at ~1 conflict/sec
// forever, edits never landed, and DevTools showed nothing on that path (live
// storms 22:07:54-22:08:24 and 22:29:56-22:31:18+ on 06-12). Now every conflict
// waits a jittered exponential delay (500 ms * 2^n, +/- 50% random, capped at
// 10 s), is logged once per conflict with attempt count + delay, and after
// CONFLICT_RETRY_CAP attempts the store escalates to the existing stuck banner
// instead of retrying forever.
import { StateRequestError } from "./cafm-state-request";
import { syncLog } from "./sync-log";

export const CONFLICT_RETRY_CAP = 8;
const BASE_DELAY_MS = 500;
const MAX_DELAY_MS = 10000;

/** 503 (write in progress) or 409 "state changed" - the retryable push conflicts. */
export function isConflictError(error: unknown): boolean {
  return error instanceof StateRequestError &&
    (error.status === 503 || error.status === 409 && /state (has )?changed/i.test(error.message));
}

export class ConflictBackoff {
  attempts = 0;

  reset(): void {
    this.attempts = 0;
  }

  /**
   * Register one conflict and return the jittered delay to wait before the next
   * push, or null when the retry cap is reached (caller escalates to the banner).
   * One syncLog line per conflict so the path is always visible in DevTools.
   * V137 (Section 186): when the 409 body carried the server's revision, the log
   * line shows both sides of the mismatch (client base vs server revision).
   */
  next(revision: number, error?: unknown): number | null {
    // V137: server revision from the StateRequestError response body, when present
    // (the pre-save 409 shape includes `revision`; the mid-save 409 shape does not).
    const serverRevision = error instanceof StateRequestError && error.responseBody && typeof error.responseBody === "object"
      && typeof (error.responseBody as Record<string, unknown>).revision === "number"
      ? (error.responseBody as Record<string, unknown>).revision as number
      : undefined;
    this.attempts += 1;
    if (this.attempts > CONFLICT_RETRY_CAP) {
      syncLog("warn", "state conflict retry cap reached, escalating to the stuck banner", { attempts: this.attempts - 1, cap: CONFLICT_RETRY_CAP, revision, ...(serverRevision !== undefined ? { serverRevision } : {}) });
      return null;
    }
    const base = Math.min(MAX_DELAY_MS, BASE_DELAY_MS * 2 ** (this.attempts - 1));
    const delay = Math.round(base * (0.5 + Math.random()));
    syncLog("warn", "state conflict, retrying with jittered backoff", { attempt: this.attempts, delayMs: delay, revision, ...(serverRevision !== undefined ? { serverRevision } : {}) });
    return delay;
  }
}
