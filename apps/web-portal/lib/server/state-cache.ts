// V133 (Section 182): read-side split. Every cafm-state request used to load the
// full multi-megabyte state from Supabase (1 s live-watch polls, 15 s mobile
// polls, every push), which is why a phone answer took ~60 s to appear on web.
// Render runs a single instance (documented), so a per-instance in-memory cache
// keyed by the revision signature is safe: one cheap /cafm_site_revision query
// per request decides whether the cached parse is still current. On any revision
// change (own save or another writer) the signature mismatches and the next
// request falls back to one full load. The V126 wire semantics are unchanged:
// unchanged envelope, in-window delta, out-of-window full GET all behave
// exactly as before - only the full-state ASSEMBLY is cached.
import { supabaseRequest, type SupabaseBackend } from "./database";

export interface RevisionRow {
  site_id: string;
  revision: number;
}

interface CachedDatabase {
  sites: Record<string, { revision: number; state: unknown }>;
}

let cached: { signature: string; database: CachedDatabase } | null = null;

/** All site revisions in one cheap query; also used as the cache signature. */
export async function fetchRevisionRows(storage: SupabaseBackend): Promise<RevisionRow[]> {
  const rows = await supabaseRequest(storage, "/cafm_site_revision?select=site_id,revision&order=site_id");
  if (!Array.isArray(rows)) return [];
  return rows
    .filter((row): row is RevisionRow => !!row && typeof row === "object" &&
      typeof (row as RevisionRow).site_id === "string" && typeof (row as RevisionRow).revision === "number")
    .map((row) => ({ site_id: row.site_id, revision: Number(row.revision) }));
}

export function signatureOf(rows: RevisionRow[]): string {
  return [...rows].sort((a, b) => a.site_id.localeCompare(b.site_id)).map((row) => `${row.site_id}:${row.revision}`).join("|");
}

/** The cached parsed database when its signature still matches the server, else null. */
export function getCachedDatabase(signature: string): CachedDatabase | null {
  return cached && cached.signature === signature ? cached.database : null;
}

export function setCachedDatabase(signature: string, database: CachedDatabase): void {
  cached = { signature, database };
}

/**
 * After a successful save, adopt the new revision into the cache so the next
 * read/poll is served without any Supabase state fetch. Only called on success;
 * a failed save never touches the cache.
 */
export function noteSiteSaved(site: string, revision: number, state: unknown): void {
  if (!cached) return;
  cached.database.sites[site] = { revision, state };
  const rows = Object.entries(cached.database.sites)
    .map(([siteId, entry]) => ({ site_id: siteId, revision: Number(entry.revision) }));
  cached.signature = signatureOf(rows);
}

/** Test/rehearsal hook: drop the cache (a fresh instance starts empty anyway). */
export function clearStateCache(): void {
  cached = null;
}

/**
 * V134 (Section 183) cache purity: after ANY failed save (409/5xx/timeout) the cache
 * entry must be dropped so the next read re-hydrates from the DB. The cache may only
 * ever be written from (i) a confirmed DB read and (ii) a save the DB confirmed -
 * never from an incoming payload and never on a failure - so wiping the cache can
 * never change what clients see, except removing ghost data.
 */
export function invalidateStateCache(): void {
  cached = null;
}
