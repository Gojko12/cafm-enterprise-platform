// V133 (Section 182): 409 rebase for the mobile delta fast path. The V117 retry
// re-sent the SAME payload at the server's fresh revision without re-reading; now
// the push re-reads the server state, merges each pending WR onto its server row
// (3-way merge via mergeLocalWorkRequestChanges), drops WRs that are already on
// the server (the silent-success case: landed but never acknowledged), and only
// then retries at the NEW revision. Returning null means everything already
// landed: the caller adopts the revision and clears the queue without a POST.
import type { SiteId } from "@cafm/shared-schema";

import { mergeLocalWorkRequestChanges, request, stable } from "./portal-sync";

import { knownRevisions, syncLog } from "./sync-delta-push";

export interface RebasingDelta {
  revision: number;
  wrs: Record<string, unknown>[];
}

const ignored = new Set(["UpdatedAt", "updatedAt"]);
const stripStamps = (wr: Record<string, unknown>) => Object.fromEntries(Object.entries(wr).filter(([k]) => !ignored.has(k)));

/**
 * Re-reads the server state (delta when in-window, else full) and rebases the
 * pending WR payloads onto the fresh revision. Returns null when every pending
 * WR already matches the server (nothing left to push).
 */
export async function rebaseDeltaPush(
  site: SiteId, person: string, freshRevision: number, wrs: Record<string, unknown>[], signal?: AbortSignal,
): Promise<RebasingDelta | null> {
  const known = knownRevisions.get(site);
  // No `since` on purpose: a delta envelope carries changed rows, not a full state,
  // and the rebase merge needs the server's full WR rows -> plain full GET.
  const response = await request(site, person, "GET", undefined, signal, known);
  const state = response.state;
  if (!state) throw new Error("Rebase re-read returned no state.");
  const serverById = new Map((state.workRequests ?? []).map((wr) => [String(wr.WR_ID), wr]));
  const kept: Record<string, unknown>[] = [];
  let landed = 0;
  for (const wr of wrs) {
    const id = String(wr.WR_ID);
    const serverWr = serverById.get(id);
    if (!serverWr) { kept.push(wr); continue; } // new WR the server does not have yet
    if (stable(stripStamps(serverWr as unknown as Record<string, unknown>)) === stable(stripStamps(wr))) { landed++; continue; } // already on the server
    kept.push(mergeLocalWorkRequestChanges(serverWr, serverWr, { ...serverWr, ...wr } as never) as unknown as Record<string, unknown>);
  }
  const revision = response.revision || freshRevision;
  if (kept.length === 0) {
    syncLog("info", `rebased onto revision ${revision}; all ${landed} pending WRs already on the server, no re-push`, { site, actor: person, from: freshRevision, to: revision });
    return null;
  }
  syncLog("info", `rebased onto revision ${revision}, retrying`, { site, actor: person, from: freshRevision, to: revision, wrs: kept.map((w) => String(w.WR_ID)), landed });
  return { revision, wrs: kept };
}
