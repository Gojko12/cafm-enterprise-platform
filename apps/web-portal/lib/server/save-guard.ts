// V136 (Section 185): concurrent-save black-hole mitigation + observability.
// Live evidence (two battery runs): under truly concurrent same-site pushes, ~3 of 4
// losing save RPCs never answered for the full 120 s general timeout (ms=123309
// "Could not persist CAFM state" lines). Root cause NOT identified - this module
// (a) bounds the save RPC to its own budget (CAFM_SAVE_RPC_TIMEOUT_MS, default 45 s),
// (b) queues same-site saves in-process so one instance never issues two truly
// concurrent save RPCs for one site, and (c) tracks the request phase so the route's
// error line names WHERE the time went (control-read / state-load / save-rpc).
// The DB-side try-lock (55P03 -> 503) stays the correctness authority for
// multi-instance deployments; the in-process queue is an optimization + trigger
// removal, NOT a correctness mechanism.

/** Tracks which phase a request is in, with per-phase elapsed ms for error lines. */
export interface PhaseTracker {
  readonly name: string;
  readonly startedAt: number;
  /** Switch phase; returns the new phase's start timestamp. */
  enter(name: string): number;
}

export function createPhaseTracker(startedAt: number): PhaseTracker {
  let name = "parse";
  let phaseStartedAt = startedAt;
  return {
    get name() { return name; },
    get startedAt() { return phaseStartedAt; },
    enter(next: string) { name = next; phaseStartedAt = Date.now(); return phaseStartedAt; },
  };
}

/** General Supabase call budget (reads included) - see database.ts. */
export function generalTimeoutMs(): number {
  return Math.max(1000, Number(process.env.CAFM_SUPABASE_TIMEOUT_MS ?? 120000));
}

// V136 (Section 185): the save RPC gets its own tighter budget. The DB-side
// statement_timeout is 30 s and healthy saves measure ~200 ms, so a black-holed
// save must surface its clean retryable 504 within 45 s, not 120 s.
// Clamp: at least 1000 ms, at most the general CAFM_SUPABASE_TIMEOUT_MS.
export function saveRpcTimeoutMs(): number {
  const general = generalTimeoutMs();
  const requested = Number(process.env.CAFM_SAVE_RPC_TIMEOUT_MS ?? 45000);
  return Math.max(1000, Math.min(requested, general));
}

/** Per-site in-process save queue wait bound (env CAFM_SITE_SAVE_QUEUE_MS, default 60 s). */
export function siteSaveQueueWaitMs(): number {
  return Math.max(100, Number(process.env.CAFM_SITE_SAVE_QUEUE_MS ?? 60000));
}

// Map<site, tail promise of the queue chain>. A waiter chains onto the tail; the
// holder resolves its gate on release, so waiters proceed one at a time, in order.
const queues = new Map<string, Promise<void>>();

/**
 * Acquire the per-site in-process save slot. Resolves with a release function, or
 * null when the wait exceeded waitMs (the caller answers the existing clean 503).
 * The release function must be called in a finally block - also on error paths.
 */
export async function acquireSiteSave(site: string, waitMs: number): Promise<(() => void) | null> {
  const prev = queues.get(site) ?? Promise.resolve();
  let releaseGate!: () => void;
  const gate = new Promise<void>((resolve) => { releaseGate = resolve; });
  const chain = prev.then(() => gate);
  queues.set(site, chain);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<"timeout">(resolve => {
    timer = setTimeout(() => resolve("timeout"), waitMs);
    timer.unref?.();
  });
  try {
    const won = await Promise.race([prev.then(() => "acquired" as const), timeout]);
    if (won === "timeout") {
      // We never held the slot: free our own gate so the chain is not stuck on us.
      releaseGate();
      if (queues.get(site) === chain) queues.delete(site);
      return null;
    }
    return () => {
      releaseGate();
      if (queues.get(site) === chain) queues.delete(site);
    };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// V137.1 (Section 186 hotfix): classify a save-RPC error that the DATABASE rejected
// (supabaseRequest attached { saveRejected, body } on a non-revision-conflict 409).
export interface SaveRejection { sqlstate: string; constraint: string; message: string; details: unknown }

export function saveRejectionOf(error: unknown): SaveRejection | null {
  if (!(error instanceof Error) || !("saveRejected" in error)) return null;
  const body = (error as { body?: unknown }).body;
  const r = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const sqlstate = typeof r.code === "string" && r.code ? r.code : "unknown";
  const message = typeof r.message === "string" && r.message ? r.message : error.message;
  const constraint = /constraint "([^"]+)"/.exec(message)?.[1] ?? "unknown";
  return { sqlstate, constraint, message, details: r.details };
}

/**
 * Run `run` under the per-site save queue. Returns { busy: true } when the wait
 * bound expired (caller replies 503), else { busy: false, value } with the run's
 * result. The slot is released in a finally, so an error inside `run` never blocks
 * the next save.
 */
export async function withSiteSaveQueue<T>(site: string, run: () => Promise<T>): Promise<{ busy: true } | { busy: false; value: T }> {
  const release = await acquireSiteSave(site, siteSaveQueueWaitMs());
  if (!release) return { busy: true };
  try {
    return { busy: false, value: await run() };
  } finally {
    release();
  }
}
