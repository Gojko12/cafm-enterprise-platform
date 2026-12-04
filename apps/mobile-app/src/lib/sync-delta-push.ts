import type { SiteId } from "@cafm/shared-schema";
import type { IDBPDatabase } from "idb";
import type { MobileAppDB } from "./db";
// request() is used at call time only; portal-sync.ts re-exports this module's helpers,
// so the cycle is runtime-deferred and safe.
import { request } from "./portal-sync";

export class SyncRequestError extends Error {
  constructor(message: string, readonly status: number, readonly details?: unknown) { super(message); }
}

// V94: the revision the app last saw per site, offered to the portal so an unchanged
// state is answered with a tiny envelope instead of re-downloading everything.
export const knownRevisions = new Map<string, number>();

// V116 (Section 165): the revision the app last acknowledged per site - the fast-path
// GET header and the single-WR delta push both rely on it.
export function getKnownRevision(site: SiteId): number | undefined {
  return knownRevisions.get(site);
}

// V116 (Section 165): single-WR delta fast path. POSTs { revision, delta } carrying only
// the changed work request plus the mobileMutationIds bookkeeping, so a checklist answer
// on the phone uploads a few KB instead of the full ~3 MB site state. The server pipeline
// is untouched (Stage B delta resolution, revision check, cafm_save_state). Any failure
// (409 stale revision, network, validation) throws - the caller falls back to the full
// sync, and nothing is marked synced until the server answers.
export async function pushWorkRequestDelta(
  site: SiteId, person: string, revision: number,
  wr: Record<string, unknown>, mutationIds: string[], signal?: AbortSignal,
): Promise<number> {
  // V117 (Section 166): a 409 reply carries the server's current revision - retry once
  // with it instead of falling back to a full sync (which is exactly what stalls on a
  // loaded backend). Any other failure still throws so the caller does the full sync.
  const body: { revision: number; delta: { workRequests: Record<string, unknown>[]; deletedWrIds: string[]; collections: Record<string, unknown> } } = {
    revision,
    delta: { workRequests: [wr], deletedWrIds: [], collections: { mobileMutationIds: mutationIds } },
  };
  for (let attempt = 0; ; attempt++) {
    try {
      const saved = await request(site, person, "POST", body, signal);
      knownRevisions.set(site, saved.revision);
      return saved.revision;
    } catch (error) {
      if (attempt === 0 && error instanceof SyncRequestError && error.status === 409) {
        const fresh = (error.details as { revision?: unknown } | undefined)?.revision;
        if (typeof fresh === "number" && Number.isInteger(fresh) && fresh >= 0) { body.revision = fresh; continue; }
      }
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
