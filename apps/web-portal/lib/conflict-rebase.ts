// V133 (Section 182): 409 rebase. The V132 retry loop re-sent the same payload at
// the same revision after every 409 (live livelock 08:23:08-08:24:47 on 02-ESOC);
// now the client re-reads the server state (delta when in-window against the
// acknowledged base, else full), rebases the pending save onto the fresh revision
// with the auto-heal merge (server-wins Attachments union, dirty-WR kept - the
// baseline throw is NOT used on this path), and only then retries. It also detects
// "my change is already on the server" (the silent-success case: the save landed
// but its response was never registered) and reports it so the caller clears the
// pending state instead of double-saving.
import type { SiteId } from "@cafm/shared-schema";

import type { MutableRefObject } from "react";

import { stateRequest } from "./cafm-state-request";

import type { DemoData } from "./cafm-data";

import { applyDeltaToState, deltaIsComplete, type StateDelta } from "./sync-delta-read";

import { mergeUserEdits } from "./state-merge";

import { syncLog } from "./sync-log";

export interface RebaseResult {
  revision: number;
  /** The fresh server state (base for the next delta push). */
  server: DemoData;
  /** Server state + pending local edits (auto-heal merge). */
  state: DemoData;
  /** Every dirty WR already matches the server: pending can be cleared, no re-save. */
  alreadyOnServer: boolean;
}

export async function rebaseAfterConflict(args: {
  site: SiteId;
  person: string;
  revision: number;
  knownRevision: boolean;
  current: DemoData;
  /** The last acknowledged server state - delta reads are applied onto it. */
  base: DemoData | null;
  dirtyWrIds: ReadonlySet<string>;
  dirtyFields: ReadonlySet<string>;
  normalize: (state: DemoData, site: SiteId) => DemoData;
  // V137 (Section 186): never null - a failed rebase THROWS so the caller's
  // loud catch logs it; the silent `return null` livelock path is gone.
}): Promise<RebaseResult> {
  const { site, person, revision, current, base, dirtyWrIds, dirtyFields, normalize } = args;
  // Delta only when we hold the acknowledged base it applies to; otherwise full GET.
  const since = base ? revision : undefined;
  const remote = await stateRequest(site, person, "GET", undefined, undefined, args.knownRevision ? revision : undefined, since);
  const deltaComplete = !!(remote.delta && deltaIsComplete(remote.delta));
  let raw = remote.delta && deltaComplete && base
    ? applyDeltaToState(base as unknown as Record<string, unknown>, remote.delta as StateDelta)
    : remote.state;
  // V137 (Section 186): the rebase path must NEVER return null silently. Delta
  // responses carry state:null, so an incomplete delta or an unchanged envelope
  // used to fall through to raw = null and the caller gave up with no log (the
  // wedge livelock: every retry re-pushed at the same stale base). Fall back to a
  // FULL GET - exactly the V126 poll fallback in cafm-store.tsx - and only throw
  // when even that yields no usable state, so the V134.1 catch logs the loud line.
  const usable = (value: unknown): value is DemoData =>
    !!value && typeof value === "object" && "workRequests" in value && Array.isArray((value as DemoData).workRequests);
  if (!usable(raw)) {
    syncLog("info", "rebase delta read incomplete; falling back to full read", { site, actor: person, from: revision, unchanged: remote.unchanged, deltaComplete, hasDelta: !!remote.delta });
    let full;
    try {
      full = await stateRequest(site, person, "GET");
    } catch (fullError) {
      // V137: a failed full GET also throws the naming error (cause attached) so the
      // V134.1 catch logs one loud line instead of a silent loop at the stale base.
      const err = new Error(`V137 rebase: full read failed at base ${revision} (first read: unchanged=${remote.unchanged}, deltaComplete=${deltaComplete}, revision=${remote.revision}); ${fullError instanceof Error ? fullError.message : String(fullError)}`);
      (err as Error & { cause?: unknown }).cause = fullError;
      throw err;
    }
    raw = full.state;
    if (!usable(raw)) {
      throw new Error(`V137 rebase: no usable server state at base ${revision} (first read: unchanged=${remote.unchanged}, deltaComplete=${deltaComplete}, revision=${remote.revision}; full read: unchanged=${full.unchanged}, revision=${full.revision}, state=${raw ? "present" : "null"})`);
    }
  }
  const server = normalize(raw as DemoData, site);
  // Auto-heal merge WITHOUT baseline: concurrent changes never throw on this path.
  const merged = mergeUserEdits(current, server, dirtyWrIds, dirtyFields);
  const serverById = new Map(server.workRequests.map((wr) => [wr.WR_ID, wr]));
  const mergedById = new Map(merged.workRequests.map((wr) => [wr.WR_ID, wr]));
  // V134 (Section 183): ignore UpdatedAt/updatedAt - the server re-stamps on receive,
  // so a landed edit always differs in the stamp but is equal in content.
  const stripStamps = (wr: unknown) => {
    if (!wr || typeof wr !== "object") return wr;
    const { UpdatedAt, updatedAt, ...rest } = wr as Record<string, unknown>;
    return rest;
  };
  let alreadyOnServer = dirtyWrIds.size > 0;
  for (const id of dirtyWrIds) {
    if (JSON.stringify(stripStamps(mergedById.get(id) ?? null)) !== JSON.stringify(stripStamps(serverById.get(id) ?? null))) { alreadyOnServer = false; break; }
  }
  syncLog("info", `rebased onto revision ${remote.revision}, retrying`, { site, actor: person, from: revision, to: remote.revision, alreadyOnServer, wrs: [...dirtyWrIds] });
  return { revision: remote.revision, server, state: merged, alreadyOnServer };
}

/**
 * V133 (Section 182): store-side application of a conflict rebase - runs the
 * re-read + auto-heal merge, adopts the fresh revision into the store refs, and
 * clears the pending state when the changes are already on the server. One call
 * from the store's conflict catch; the jittered backoff (pacing) stays there.
 */
export async function applyConflictRebase(args: {
  site: SiteId;
  person: string;
  active: boolean;
  revision: MutableRefObject<number>;
  knownRevision: MutableRefObject<boolean>;
  current: MutableRefObject<DemoData>;
  acknowledged: MutableRefObject<string>;
  dirtyWrIds: MutableRefObject<Set<string>>;
  dirtyFields: MutableRefObject<Set<string>>;
  hasUnsaved: MutableRefObject<boolean>;
  pendingActor: MutableRefObject<string | null>;
  pendingKey: string;
  baseKey: string;
  setData: (data: DemoData) => void;
  safeStorageSet: (key: string, value: string) => boolean;
  normalize: (state: DemoData, site: SiteId) => DemoData;
}): Promise<void> {
  const a = args;
  try {
    const rebased = await rebaseAfterConflict({
      site: a.site, person: a.person, revision: a.revision.current, knownRevision: a.knownRevision.current,
      current: a.current.current, base: a.acknowledged.current ? JSON.parse(a.acknowledged.current) as DemoData : null,
      dirtyWrIds: a.dirtyWrIds.current, dirtyFields: a.dirtyFields.current, normalize: a.normalize,
    });
    // V137: rebaseAfterConflict never returns null (it throws on failure, caught
    // by the loud warn below); the rebased result is always applied here.
    a.revision.current = rebased.revision;
    a.acknowledged.current = JSON.stringify(rebased.server);
    a.current.current = rebased.state;
    if (a.active) a.setData(rebased.state);
    if (rebased.alreadyOnServer && a.hasUnsaved.current) {
      a.hasUnsaved.current = false;
      a.pendingActor.current = null;
      a.dirtyFields.current.clear();
      a.dirtyWrIds.current.clear();
      window.localStorage.removeItem(a.pendingKey);
      syncLog("info", "pending changes already on the server; cleared without re-saving", { site: a.site, revision: rebased.revision, actor: a.person });
    }
    a.safeStorageSet(a.baseKey, JSON.stringify({ revision: a.revision.current }));
  } catch (rebaseError) {
    // V134.1 (Section 183 hotfix): fail LOUD, never silently loop at the old base -
    // the merge itself can no longer throw (V134 semantics), so this is a re-read
    // failure; the conflict cap still escalates to the stuck banner as the safety valve.
    syncLog("warn", `rebase onto a fresh revision FAILED at base ${a.revision.current}; next poll re-reads, no retry at the stale base`, { site: a.site, error: rebaseError instanceof Error ? rebaseError.message : String(rebaseError) });
  }
}
