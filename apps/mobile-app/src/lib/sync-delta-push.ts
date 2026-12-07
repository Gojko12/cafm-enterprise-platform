import type { SiteId } from "@cafm/shared-schema";
import type { IDBPDatabase } from "idb";
import type { MobileAppDB } from "./db";
// request() is used at call time only; portal-sync.ts re-exports this module's helpers,
// so the cycle is runtime-deferred and safe.
import { request } from "./portal-sync";
import { pushSyncEvent } from "./sync-events";

export class SyncRequestError extends Error {
  constructor(message: string, readonly status: number, readonly details?: unknown) { super(message); }
}

// V119 (Section 168): one-line timestamped sync events, visible in the console by
// default at info level (per-request lines are debug/verbose).
export function syncLog(level: "info" | "debug" | "warn", message: string, data?: unknown): void {
  const stamp = new Date().toISOString().slice(11, 19);
  const args = data === undefined ? [] : [data];
  if (level === "warn") console.warn(`[cafm-sync ${stamp}]`, message, ...args);
  else if (level === "info") console.info(`[cafm-sync ${stamp}]`, message, ...args);
  else console.debug(`[cafm-sync ${stamp}]`, message, ...args);
  // V129 (Section 178): mirror into the in-app ring buffer shown on the sync screen.
  pushSyncEvent(level, message, data);
}

// V94: the revision the app last saw per site, offered to the portal so an unchanged
// state is answered with a tiny envelope instead of re-downloading everything.
export const knownRevisions = new Map<string, number>();

// V116 (Section 165): the revision the app last acknowledged per site - the fast-path
// GET header and the single-WR delta push both rely on it.
export function getKnownRevision(site: SiteId): number | undefined {
  return knownRevisions.get(site);
}

// V116 (Section 165): delta fast path. POSTs { revision, delta } carrying only the
// changed work requests plus the mobileMutationIds bookkeeping, so a checklist answer
// on the phone uploads a few KB instead of the full ~3 MB site state. The server pipeline
// is untouched (Stage B delta resolution, revision check, cafm_save_state). Any failure
// (409 stale revision, network, validation) throws - the caller falls back to the full
// sync, and nothing is marked synced until the server answers.
// V132 (Section 181): accepts MULTIPLE work requests in one push (wrs array) - the server
// deltaPayloadSchema already takes an array and applySyncDelta merges each record by WR_ID.

export async function pushWorkRequestDelta(
  site: SiteId, person: string, revision: number,
  wr: Record<string, unknown> | Record<string, unknown>[], mutationIds: string[], signal?: AbortSignal,
  // V133 (Section 182): 409 rebase callback - re-reads the server state and rebases the
  // pending WRs onto the fresh revision; returns null when everything already landed
  // (caller adopts the revision, no re-POST). Without it, the legacy single retry below runs.
  rebase?: (freshRevision: number, wrs: Record<string, unknown>[]) => Promise<{ revision: number; wrs: Record<string, unknown>[] } | null>,
): Promise<number> {
  const wrs = (Array.isArray(wr) ? wr : [wr]).filter((item) => !!item && typeof item === "object");
  // V117 (Section 166): a 409 reply carries the server current revision - retry once
  // with it instead of falling back to a full sync (which is exactly what stalls on a
  // loaded backend). Any other failure still throws so the caller does the full sync.
  const body: { revision: number; delta: { workRequests: Record<string, unknown>[]; deletedWrIds: string[]; collections: Record<string, unknown> } } = {
    revision,
    delta: { workRequests: wrs, deletedWrIds: [], collections: { mobileMutationIds: mutationIds } },
  };
  const started = Date.now();
  const wrIds = wrs.map((item) => String(item.WR_ID));
  for (let attempt = 0; ; attempt++) {
    try {
      const saved = await request(site, person, "POST", body, signal);
      knownRevisions.set(site, saved.revision);
      syncLog("info", "delta push ok", { site, wrs: wrIds, from: body.revision, to: saved.revision, bytes: JSON.stringify(body).length, ms: Date.now() - started });
      return saved.revision;
    } catch (error) {
      if (attempt === 0 && error instanceof SyncRequestError && error.status === 409) {
        const fresh = (error.details as { revision?: unknown } | undefined)?.revision;
        if (typeof fresh === "number" && Number.isInteger(fresh) && fresh >= 0) {
          if (rebase) {
            // V133 (Section 182): re-read + rebase onto the fresh revision BEFORE retrying -
            // never re-send the same payload at the same revision.
            const rebased = await rebase(fresh, body.delta.workRequests);
            if (rebased === null) {
              knownRevisions.set(site, fresh);
              return fresh; // everything already on the server; pending cleared by the caller
            }
            body.revision = rebased.revision;
            body.delta.workRequests = rebased.wrs;
            continue;
          }
          syncLog("info", "delta push 409, retrying with server revision", { site, fresh });
          body.revision = fresh;
          continue;
        }
      }
      syncLog("warn", "delta push failed", { site, wrs: wrIds, revision: body.revision, ms: Date.now() - started, error: error instanceof Error ? error.message : String(error) });
      throw error;
    }
  }
}

// V117 (Section 166): known revisions are persisted to syncMetadata on every successful
// sync and reloaded on app start, so the delta fast path works immediately after a
// reload/service-worker update instead of waiting for the first full GET to finish.
export async function loadKnownRevisions(db: IDBPDatabase<MobileAppDB>): Promise<void> {
  const rows = await db.getAll("syncMetadata");
  for (const row of rows) {
    if (row && typeof row.key === "string" && row.key.startsWith("revision:") && typeof row.value === "string") {
      const rev = Number(row.value);
      if (Number.isInteger(rev) && rev >= 0) knownRevisions.set(row.key.slice("revision:".length), rev);
    }
  }
}
