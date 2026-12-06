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
import { supabaseRequest, type Backend } from "./database";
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
// Storage. Both backends share readSyncLog/appendSyncLog; the Supabase table is
// probed once - if it is missing (SQL not pasted yet) the module falls back to
// an in-memory ring buffer for the life of the instance.
// ---------------------------------------------------------------------------

const memoryLog = new Map<string, SyncLogEntry[]>();
let supabaseLogAvailable: "unknown" | "yes" | "no" = "unknown";
const LOG_FILE = "cafm-sync-log.json";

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
  await supabaseRequest(storage, "/cafm_sync_log", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=minimal" },
    body: JSON.stringify({
      site_id: site, revision: latest.revision,
      changed_kinds: latest.changedKinds, changed_wr_ids: latest.changedWrIds, deleted_wr_ids: latest.deletedWrIds,
    }),
  });
  // Prune on write: keep the last SYNC_LOG_CAP revisions per site.
  const cutoff = latest.revision - SYNC_LOG_CAP;
  if (cutoff > 0) {
    await supabaseRequest(storage, `/cafm_sync_log?site_id=eq.${encodeURIComponent(site)}&revision=lt.${cutoff}`, { method: "DELETE" });
  }
}

/** Read the change log for a site; null when no log exists at all. */
export async function readSyncLog(storage: Backend, site: string): Promise<SyncLogEntry[] | null> {
  if (storage.kind === "supabase") {
    if (supabaseLogAvailable === "yes") {
      try { return await readSupabaseLog(storage, site); }
      catch (error) { supabaseLogAvailable = "no"; log.warn("Sync log table unavailable; falling back to in-memory log", { site, error: error instanceof Error ? error.message : String(error) }); }
    } else if (supabaseLogAvailable === "unknown") {
      try {
        const rows = await readSupabaseLog(storage, site);
        supabaseLogAvailable = "yes";
        return rows;
      } catch {
        supabaseLogAvailable = "no";
        log.warn("Sync log table cafm_sync_log missing; using the in-memory log until scripts/supabase-v126-sync-log.sql is pasted. Full-state GET remains the fallback.", { site });
      }
    }
    return memoryLog.get(site) ?? null;
  }
  return readDiskLog(storage, site);
}

/** Append one entry (pruned to the cap) and persist it where the backend allows. Best-effort: never fails a save. */
export async function appendSyncLog(storage: Backend, site: string, entry: SyncLogEntry): Promise<void> {
  const current = (await readSyncLog(storage, site)) ?? [];
  const next = pruneSyncLog([...current, entry]);
  memoryLog.set(site, next);
  try {
    if (storage.kind === "supabase") {
      if (supabaseLogAvailable === "yes" || supabaseLogAvailable === "unknown") await appendSupabaseLog(storage, site, next);
    } else {
      await writeDiskLog(storage, site, next);
    }
  } catch (error) {
    if (storage.kind === "supabase") supabaseLogAvailable = "no";
    log.warn("Could not persist sync change log entry", { site, revision: entry.revision, error: error instanceof Error ? error.message : String(error) });
  }
}
