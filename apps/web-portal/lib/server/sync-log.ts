// V126 (Section 175): the per-revision change log that powers the delta READ
// (GET /api/cafm-state?since=N). It lives OUTSIDE the strict state schema, next
// to the site revision, so it survives and serves even while the state itself is
// being repaired. Storage: disk/temporary backends keep a sidecar JSON file;
// the Supabase backend uses the dedicated cafm_sync_log table (proposed in
// scripts/supabase-v126-sync-log.sql - until Gregor pastes it, an in-memory
// per-instance ring buffer keeps the feature working and cold starts simply
// fall back to the full-state GET, which is always safe).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { supabaseRequest, supabaseRequestWithRetry, type Backend } from "./database";
import { log } from "./logging";

export interface SyncLogEntry {
  revision: number;
  changedKinds: string[];
  changedWrIds: string[];
  deletedWrIds: string[];
}

/** Keep the last ~200 revisions per site. */
export const SYNC_LOG_CAP = 200;
/** Non-WR collections up to this JSON size ride inside the delta envelope. */
export const SMALL_COLLECTION_BYTES = 64 * 1024;

/** Diff two states (previous stored vs next saved) into one log entry. Pure. */
export function computeSyncLogEntry(previous: Record<string, unknown> | undefined, next: Record<string, unknown>, revision: number): SyncLogEntry {
  const before = previous ?? {};
  const changedKinds: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(next)])) {
    if (JSON.stringify(before[key]) !== JSON.stringify(next[key])) changedKinds.push(key);
  }
  const prevWrs = Array.isArray(before.workRequests) ? before.workRequests as { WR_ID: string }[] : [];
  const nextWrs = Array.isArray(next.workRequests) ? next.workRequests as { WR_ID: string }[] : [];
  const prevById = new Map(prevWrs.map((wr) => [wr.WR_ID, wr]));
  const nextIds = new Set(nextWrs.map((wr) => wr.WR_ID));
  const changedWrIds = nextWrs
    .filter((wr) => JSON.stringify(prevById.get(wr.WR_ID)) !== JSON.stringify(wr))
    .map((wr) => wr.WR_ID);
  const deletedWrIds = prevWrs.filter((wr) => !nextIds.has(wr.WR_ID)).map((wr) => wr.WR_ID);
  return { revision, changedKinds, changedWrIds, deletedWrIds };
}

export function pruneSyncLog(entries: SyncLogEntry[]): SyncLogEntry[] {
  return entries.length > SYNC_LOG_CAP ? entries.slice(entries.length - SYNC_LOG_CAP) : entries;
}

export interface StateDelta {
  since: number;
  changedKinds: string[];
  changedWrIds: string[];
  deletedWrIds: string[];
  workRequests: unknown[];
  collections: Record<string, unknown>;
  /** false when a changed kind was too big to ride the envelope (client must full-GET). */
  complete: boolean;
}

/** Union the log entries after `since` into one delta envelope against the current state. */
export function buildStateDelta(state: Record<string, unknown>, since: number, entries: SyncLogEntry[]): StateDelta | null {
  const window = entries.filter((entry) => entry.revision > since);
  // The window must be contiguous (every revision since+1..newest present);
  // otherwise the log was pruned and the delta would silently miss changes.
  if (!window.length || window[0].revision !== since + 1 || window[window.length - 1].revision !== entries[entries.length - 1].revision) return null;
  const changedKinds = [...new Set(window.flatMap((entry) => entry.changedKinds))];
  const changedWrIds = [...new Set(window.flatMap((entry) => entry.changedWrIds))];
  const deletedWrIds = [...new Set(window.flatMap((entry) => entry.deletedWrIds))];
  const changedWrSet = new Set(changedWrIds);
  const workRequests = Array.isArray(state.workRequests)
    ? (state.workRequests as { WR_ID: string }[]).filter((wr) => changedWrSet.has(wr.WR_ID))
    : [];
  const collections: Record<string, unknown> = {};
  let complete = true;
  for (const kind of changedKinds) {
    if (kind === "workRequests") continue;
    const payload = state[kind];
    if (Buffer.byteLength(JSON.stringify(payload ?? null)) <= SMALL_COLLECTION_BYTES) collections[kind] = payload;
    else complete = false;
  }
  return { since, changedKinds, changedWrIds, deletedWrIds, workRequests, collections, complete };
}

// ---------------------------------------------------------------------------
// Storage. Both backends share readSyncLog/appendSyncLog. V129 (Section 178):
// the Supabase table is the PRIMARY path, not a probe-once fallback. A write is
// verified with a cheap re-select; a failure logs loudly (error level) and marks
// the instance degraded (in-memory ring buffer keeps serving + every state
// response carries syncLogMode: "memory"). Only DEFINITIVE errors (table missing,
// permission denied) latch the probe off; transient blips never do - the next
// write retries the table. (V129 root cause of the live 11:20-12:00 incident: one
// transient failure latched `supabaseLogAvailable = "no"` forever, so INSERTs were
// skipped unconditionally while reads were served from memory - the table froze at
// max revision 158 while revisions 159-162 were served as deltas.)
// ---------------------------------------------------------------------------

const memoryLog = new Map<string, SyncLogEntry[]>();
let supabaseLogAvailable: "unknown" | "yes" | "no" = "unknown";
let supabaseLogDegraded = false;
let lastDegradedWarnAt = 0;

const LOG_FILE = "cafm-sync-log.json";

/** "supabase" when the table path is healthy, "memory" when degraded/unavailable. */
export function getSyncLogMode(): "supabase" | "memory" {
  return supabaseLogAvailable === "no" || supabaseLogDegraded ? "memory" : "supabase";
}

/** Definitive = the table itself is missing or forbidden; anything else is transient. */
function isDefinitiveLogError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("Could not find the table") || message.includes("V44 CAFM database objects are missing")
    || message.includes("permission denied") || message.includes("42501") || message.includes("42P01") || message.includes("does not exist");
}

function markDegraded(error: unknown, site: string, revision: number): void {
  supabaseLogDegraded = true;
  if (isDefinitiveLogError(error)) supabaseLogAvailable = "no";
  log.error("Sync log write failed - degraded to the in-memory log (deltas survive until restart; X-CAFM responses carry syncLogMode=memory)", { site, revision, error: error instanceof Error ? error.message : String(error) });
}

interface SyncLogDocument {
  sites?: Record<string, SyncLogEntry[]>;
}

async function readDiskLog(storage: Extract<Backend, { directory: string }>, site: string): Promise<SyncLogEntry[]> {
  try {
    const raw = await readFile(path.join(storage.directory, LOG_FILE), "utf8");
    const doc = JSON.parse(raw) as SyncLogDocument;
    return Array.isArray(doc.sites?.[site]) ? doc.sites[site] : [];
  } catch {
    return memoryLog.get(site) ?? [];
  }
}

async function writeDiskLog(storage: Extract<Backend, { directory: string }>, site: string, entries: SyncLogEntry[]): Promise<void> {
  await mkdir(storage.directory, { recursive: true });
  let doc: SyncLogDocument = {};
  try { doc = JSON.parse(await readFile(path.join(storage.directory, LOG_FILE), "utf8")) as SyncLogDocument; } catch { doc = {}; }
  doc.sites = { ...(doc.sites ?? {}), [site]: entries };
  await writeFile(path.join(storage.directory, LOG_FILE), JSON.stringify(doc), "utf8");
}

async function readSupabaseLog(storage: Extract<Backend, { kind: "supabase" }>, site: string): Promise<SyncLogEntry[] | null> {
  const rows = await supabaseRequest(storage,
    `/cafm_sync_log?select=revision,changed_kinds,changed_wr_ids,deleted_wr_ids&site_id=eq.${encodeURIComponent(site)}&order=revision.asc`) as unknown;
  if (!Array.isArray(rows)) return null;
  return rows.map((row) => {
    const r = row as { revision: number; changed_kinds?: string[]; changed_wr_ids?: string[]; deleted_wr_ids?: string[] };
    return { revision: Number(r.revision), changedKinds: r.changed_kinds ?? [], changedWrIds: r.changed_wr_ids ?? [], deletedWrIds: r.deleted_wr_ids ?? [] };
  });
}

async function appendSupabaseLog(storage: Extract<Backend, { kind: "supabase" }>, site: string, entries: SyncLogEntry[]): Promise<void> {
  const latest = entries[entries.length - 1];
  // V129 (Section 178): retry gateway blips like the save path does, and never
  // accept the silent 409->null mapping as success - a null upsert result is a failure.
  const result = await supabaseRequestWithRetry(storage, "/cafm_sync_log", {
    method: "POST",
    // V130 (Section 179): return=representation, NOT return=minimal - real PostgREST
    // answers return=minimal upserts with 201 + EMPTY body and response.json() throws
    // "Unexpected end of JSON input" on every log write.
    // V134 (Section 183): ignore-duplicates - on the partial-save path the RPC already
    // inserted the DB-truth row (actor/source + actually-changed wr ids) in the same
    // transaction, and this route-level fallback must NOT overwrite it; on the legacy
    // full-save path no row exists yet and this insert still lands.
    headers: { Prefer: "resolution=ignore-duplicates,return=representation" },
    body: JSON.stringify({
      site_id: site, revision: latest.revision,
      changed_kinds: latest.changedKinds, changed_wr_ids: latest.changedWrIds, deleted_wr_ids: latest.deletedWrIds,
    }),
  });
  if (result === null) throw new Error("cafm_sync_log upsert returned a conflict (409 mapped to null) - row not written");
  // Verify the row actually exists (cheap re-select) before trusting the write.
  const check = await supabaseRequestWithRetry(storage,
    `/cafm_sync_log?select=revision&site_id=eq.${encodeURIComponent(site)}&revision=eq.${latest.revision}`) as unknown;
  if (!Array.isArray(check) || !check.some((row) => Number((row as { revision: number }).revision) === latest.revision)) {
    throw new Error(`cafm_sync_log row revision ${latest.revision} not present after upsert`);
  }
  // Prune on write: keep the last SYNC_LOG_CAP revisions per site.
  const cutoff = latest.revision - SYNC_LOG_CAP;
  if (cutoff > 0) {
    await supabaseRequestWithRetry(storage, `/cafm_sync_log?site_id=eq.${encodeURIComponent(site)}&revision=lt.${cutoff}`, { method: "DELETE" });
  }
}

/** Read the change log for a site; null when no log exists at all. */
export async function readSyncLog(storage: Backend, site: string): Promise<SyncLogEntry[] | null> {
  if (storage.kind === "supabase") {
    if (supabaseLogAvailable === "yes" || supabaseLogAvailable === "unknown") {
      try {
        const rows = await readSupabaseLog(storage, site);
        if (supabaseLogAvailable === "unknown") supabaseLogAvailable = "yes";
        if (supabaseLogDegraded) { supabaseLogDegraded = false; log.warn("Sync log table reachable again; leaving degraded mode", { site }); }
        return rows;
      } catch (error) {
        // V129: never latch off on a transient error - only a definitive one flips the probe.
        if (isDefinitiveLogError(error)) {
          supabaseLogAvailable = "no";
          supabaseLogDegraded = true;
          log.error("Sync log table cafm_sync_log missing or forbidden; using the in-memory log until it is fixed. Full-state GET remains the fallback.", { site, error: error instanceof Error ? error.message : String(error) });
        } else {
          supabaseLogDegraded = true;
          if (Date.now() - lastDegradedWarnAt > 30000) { lastDegradedWarnAt = Date.now(); log.warn("Sync log read failed transiently; serving the in-memory log this round", { site, error: error instanceof Error ? error.message : String(error) }); }
        }
      }
    }
    return memoryLog.get(site) ?? null;
  }
  return readDiskLog(storage, site);
}

/** Append one entry (pruned to the cap) and persist it where the backend allows.
 *  The Supabase table is the primary path and every write is verified; on failure
 *  the in-memory ring buffer keeps serving and the failure is loud (error log +
 *  getSyncLogMode() reports "memory"). Never fails a save. */
export async function appendSyncLog(storage: Backend, site: string, entry: SyncLogEntry): Promise<void> {
  const current = (await readSyncLog(storage, site)) ?? [];
  const next = pruneSyncLog([...current, entry]);
  memoryLog.set(site, next);
  try {
    if (storage.kind === "supabase") {
      if (supabaseLogAvailable === "yes" || supabaseLogAvailable === "unknown") {
        await appendSupabaseLog(storage, site, next);
        supabaseLogDegraded = false;
      }
    } else {
      await writeDiskLog(storage, site, next);
    }
  } catch (error) {
    if (storage.kind === "supabase") markDegraded(error, site, entry.revision);
    else log.warn("Could not persist sync change log entry", { site, revision: entry.revision, error: error instanceof Error ? error.message : String(error) });
  }
}
