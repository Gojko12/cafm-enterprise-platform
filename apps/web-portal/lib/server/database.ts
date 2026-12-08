// V105 (Section 155): WP-3 phase 1 of the ESA-preparation program: the state
// persistence mechanics (backend resolution, Supabase PostgREST transport,
// atomic file replacement, error mapping) move out of the cafm-state route
// into this server-only module, establishing the database seam. A future
// PgAdapter (direct node-postgres against a local Docker Postgres 16)
// implements the DatabaseAdapter interface below without touching the route
// or any business code; all Supabase specifics stay contained here. Behavior
// is identical to the inline route code this replaces: same requests, same
// error strings, same file semantics.
import { constants } from "node:fs";
import { access, mkdir, rename } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { z } from "zod";
import { log } from "@/lib/server/logging";

export type SupabaseBackend = { kind: "supabase"; url: string; key: string };
export type FileBackend = { kind: "disk" | "temporary"; directory: string; filename: string; lockFile: string };
export type Backend = SupabaseBackend | FileBackend;

/**
 * WP-3 seam. loadRaw returns the unvalidated multi-site document ({ sites });
 * the route validates it with its own zod databaseSchema. saveSite returns the
 * stored revision, or null on a revision conflict (the caller answers 409).
 */
export interface DatabaseAdapter {
  readonly kind: string;
  loadRaw(): Promise<unknown>;
  saveSite(site: string, expectedRevision: number, newRevision: number, state: unknown): Promise<number | null>;
}

export async function resolveBackend(): Promise<Backend> {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (url || key) {
    if (!url || !key) throw new Error("Both SUPABASE_URL and a Supabase key are required.");
    const parsedUrl = new URL(url);
    // V111 (Section 160): CAFM_ALLOW_HTTP_BACKEND=1 explicitly trusts a
    // plain-HTTP backend URL - the Docker POC network (SUPABASE_URL points at
    // the internal nginx /rest/v1 gateway, http://nginx:3100, never reachable
    // outside the machine). On Render the flag stays unset and the HTTPS-only
    // guard is unchanged.
    const allowHttp = process.env.CAFM_ALLOW_HTTP_BACKEND === "1";
    if (!allowHttp && parsedUrl.protocol !== "https:" && parsedUrl.hostname !== "localhost" && parsedUrl.hostname !== "127.0.0.1") throw new Error("Supabase URL must use HTTPS.");
    return { kind: "supabase", url: `${url.replace(/\/+$/, "")}/rest/v1`, key };
  }
  const directory = path.join(process.cwd(), ".data");
  try {
    if (process.env.VERCEL) throw Object.assign(new Error("Serverless deployment"), { code: "EROFS" });
    await mkdir(directory, { recursive: true });
    await access(directory, constants.W_OK);
    return { kind: "disk", directory, filename: path.join(directory, "cafm-db.json"), lockFile: path.join(directory, "cafm-db.lock") };
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code !== "EROFS" && code !== "EACCES" && code !== "EPERM") throw error;
    try { await access(path.join(directory, "cafm-db.json")); throw new Error("Existing CAFM database is not writable; refusing to switch storage."); }
    catch (existingError) {
      if (!(existingError instanceof Error && "code" in existingError && existingError.code === "ENOENT")) throw existingError;
    }
    const temporaryDirectory = path.join(os.tmpdir(), "cafm-state");
    await mkdir(temporaryDirectory, { recursive: true });
    console.warn("CAFM state is using temporary, instance-local storage; it is not durable or shared between instances.");
    return { kind: "temporary", directory: temporaryDirectory, filename: path.join(temporaryDirectory, "cafm-db.json"), lockFile: path.join(temporaryDirectory, "cafm-db.lock") };
  }
}

// V133 (Section 182): every Supabase call gets a bounded AbortSignal timeout (long
// enough for the legacy big full-state RPC) so a hung gateway can never hold a
// request - or the site's advisory save lock - forever. CAFM_SUPABASE_TIMEOUT_MS
// overrides the 120 s default. The single 502/503/504 retry in
// supabaseRequestWithRetry and the V129 409 -> null rule are unchanged.
const SUPABASE_TIMEOUT_MS = Math.max(1000, Number(process.env.CAFM_SUPABASE_TIMEOUT_MS ?? 120000));

// V136 (Section 185): the SAVE rpc gets its own tighter budget (default 45 s, env
// CAFM_SAVE_RPC_TIMEOUT_MS), clamped to [1000, SUPABASE_TIMEOUT_MS]. Reads keep the
// general budget. Rationale: DB statement_timeout is 30 s and healthy saves measure
// ~200 ms, so a black-holed save must surface its clean retryable 504 in <=45 s
// instead of 120 s. saveSitePartial passes this as the request's AbortSignal.
export const SAVE_RPC_TIMEOUT_MS = Math.max(1000, Math.min(Number(process.env.CAFM_SAVE_RPC_TIMEOUT_MS ?? 45000), SUPABASE_TIMEOUT_MS));

// V137.1: PostgREST error bodies look like { code, message, details, hint } - the
// message carries the constraint name (e.g. 'duplicate key value violates unique
// constraint "fj_notifications_pkey"').
export function postgrestErrorText(body: unknown): string {
  if (body && typeof body === "object") {
    const r = body as Record<string, unknown>;
    const code = typeof r.code === "string" ? r.code : "";
    const message = typeof r.message === "string" ? r.message : "";
    return [code, message].filter(Boolean).join(" ") || "the database refused the save";
  }
  return String(body ?? "the database refused the save").slice(0, 300);
}

export async function supabaseRequest(storage: SupabaseBackend, query: string, init: RequestInit = {}) {
  const response = await fetch(`${storage.url}${query}`, {
    ...init,
    signal: init.signal ?? AbortSignal.timeout(SUPABASE_TIMEOUT_MS),
    headers: { apikey: storage.key, Authorization: `Bearer ${storage.key}`, "Content-Type": "application/json", Prefer: "return=representation", ...init.headers },
    cache: "no-store",
  });
  if (!response.ok) {
    // V137.1 (Section 186 hotfix): a 409 on a SAVE rpc is the revision-conflict null
    // ONLY when the body says so; any other save-409 is a DATABASE rejection (e.g.
    // 23505 fj_notifications_pkey) and throws with the parsed body attached so the
    // route can name the SQLSTATE + constraint. Non-save 409s (sync-log upsert etc.)
    // keep the plain null rule unchanged.
    if (response.status === 409) {
      if (!query.startsWith("/rpc/cafm_save_state")) return null;
      const conflictText = await response.text();
      if (conflictText.includes("State has changed; reload and resolve the conflict.")) return null;
      let parsedConflict: unknown = conflictText;
      try { parsedConflict = JSON.parse(conflictText); } catch { /* keep raw text */ }
      throw Object.assign(new Error(`Save rejected by the database: ${postgrestErrorText(parsedConflict)}`), { status: 409, body: parsedConflict, saveRejected: true });
    }
    // V132 (Section 181): the status rides along so callers can tell "function not
    // found yet" (PostgREST 404/PGRST202 on an unpasted RPC argument) apart from other
    // failures; the message and every other rule (413, rooms_pkey) are unchanged.
    if (response.status === 404) throw Object.assign(new Error("V44 CAFM database objects are missing; run scripts/supabase-v44-blocks.sql once in the Supabase SQL editor."), { status: 404 });
    const body = await response.text();
    // SQLSTATE 40001 from cafm_save_state surfaces as a conflict, whatever HTTP status the gateway picked.
    if (body.includes("State has changed; reload and resolve the conflict.")) return null;
    // V137.1: some gateways answer 500 for constraint violations; on save RPCs any
    // PostgREST error body (4xxxx/5xxxx code) that is not the revision conflict is a
    // DATABASE rejection and throws with the body attached.
    if (query.startsWith("/rpc/cafm_save_state") && /"code":\s*"[45]\d{4}"/.test(body)) {
      let parsedBody: unknown = body;
      try { parsedBody = JSON.parse(body); } catch { /* keep raw text */ }
      throw Object.assign(new Error(`Save rejected by the database: ${postgrestErrorText(parsedBody)}`), { status: response.status, body: parsedBody, saveRejected: true });
    }
    // V133 (Section 182): the partial RPC's try-lock raises 55P03 "cafm save lock busy"
    // when another save holds the site lock; mapped to a retryable 503 on the route.
    if (body.includes("cafm save lock busy")) throw Object.assign(new Error(`Supabase CAFM state request failed (503): ${body}`), { status: 503, body });
    // V125 (Section 174): keep the rooms_pkey body on the thrown error (same
    // detection pattern as the revision conflict) so the route can translate it
    // into the readable room-code message.
    if (body.includes("rooms_pkey")) throw Object.assign(new Error(`Supabase CAFM state request failed (${response.status}): ${body}`), { status: response.status, body });
    if (response.status === 413) throw new Error("The site state is too large for the database API; the Stage B split (per-collection writes) is required.");
    throw Object.assign(new Error(`Supabase CAFM state request failed (${response.status}); check table, permissions, and configuration.`), { status: response.status });
  }
  return response.json() as Promise<unknown>;
}

// V113 (Section 162): the shared PostgREST gateway occasionally answers 504 on
// the big-site save rpc (observed live on 02-ESOC; transient, self-healing via
// the mobile retry design). The save rpc is atomic, revision-checked and
// mutation-id deduped, so one bounded retry can never double-apply: if the
// first attempt committed but its response was lost, the retry returns the
// revision conflict (null -> 409) and the client's reload path resolves
// cleanly. Only gateway blips (502/503/504) are retried, once, after 2 s;
// every other error surfaces unchanged.
const GATEWAY_BLIP_STATUSES = new Set([502, 503, 504]);

export async function supabaseRequestWithRetry(storage: SupabaseBackend, query: string, init: RequestInit = {}) {
  try {
    return await supabaseRequest(storage, query, init);
  } catch (error) {
    const status = error instanceof Error && "status" in error ? (error as { status?: number }).status : undefined;
    if (status === undefined || !GATEWAY_BLIP_STATUSES.has(status)) throw error;
    // V114 (Section 163): one warn line per blip makes the backend's timeout
    // frequency countable per day; the error only logs when the retry also fails.
    log.warn("Supabase gateway blip; retrying state request", { status, query: query.slice(0, 40) });
    await new Promise((resolve) => setTimeout(resolve, 2000));
    return supabaseRequest(storage, query, init);
  }
}

// V44 database layout: one row per site and per state collection (cafm_blocks + cafm_site_revision).
// Reads all revision rows and all block rows (one small request per site, V94) and assembles the
// multi-site { sites } document; the route validates it with its own zod databaseSchema, so every
// downstream check is unchanged. Returns raw data: no validation happens here.
export async function loadSupabaseRaw(storage: SupabaseBackend): Promise<unknown> {
  const revisionRowSchema = z.array(z.object({ site_id: z.string().min(1), revision: z.number().int().nonnegative() }));
  const revisions = revisionRowSchema.parse(await supabaseRequest(storage, "/cafm_site_revision?select=site_id,revision&order=site_id") ?? []);
  const blockSchema = z.array(z.object({ site_id: z.string().min(1), kind: z.string().min(1), payload: z.unknown() }));
  const perSiteBlocks = await Promise.all(revisions.map((row) =>
    supabaseRequest(storage, `/cafm_blocks?select=site_id,kind,payload&site_id=eq.${encodeURIComponent(row.site_id)}`)));
  const blocks = blockSchema.parse(perSiteBlocks.flatMap((rows) => Array.isArray(rows) ? rows : []));
  if (!revisions.length) {
    const migrated = z.object({ migratedSites: z.number().int().nonnegative().default(0) })
      .parse(await supabaseRequest(storage, "/rpc/cafm_migrate_v44", { method: "POST", body: "{}" }) ?? {});
    if (migrated.migratedSites > 0) return loadSupabaseRaw(storage);
    return { sites: {} };
  }
  const sites: { [site: string]: { revision: number; state: Record<string, unknown> } } = {};
  for (const row of revisions) sites[row.site_id] = { revision: row.revision, state: {} };
  for (const row of blocks) {
    const entry = sites[row.site_id];
    if (entry) entry.state[row.kind] = row.payload;
  }
  return { sites };
}

// Windows can keep a just-closed file locked briefly; replaceDatabase retries the rename.
export async function replaceDatabase(temporary: string, filename: string) {
  for (let attempt = 0; ; attempt++) {
    try {
      await rename(temporary, filename);
      return;
    } catch (error) {
      const code = error instanceof Error && "code" in error ? error.code : undefined;
      if (process.platform !== "win32" || (code !== "EPERM" && code !== "EBUSY") || attempt >= 4) throw error;
      await new Promise((resolve) => setTimeout(resolve, 50 * (attempt + 1)));
    }
  }
}

export function persistenceError(error: unknown) {
  if (error instanceof z.ZodError || error instanceof SyntaxError) {
    return "Could not persist the CAFM state: the existing database is invalid. The database was not replaced.";
  }
  const code = error instanceof Error && "code" in error ? error.code : undefined;
  if (code === "ENOSPC") return "Could not persist the CAFM state: the server disk is full.";
  if (code === "EACCES" || code === "EPERM") return "Could not persist the CAFM state: the server cannot write or replace the database file.";
  if (code === "EBUSY") return "Could not persist the CAFM state: the database file is busy. Please retry.";
  return "Could not persist the CAFM state. See the server log for details.";
}
