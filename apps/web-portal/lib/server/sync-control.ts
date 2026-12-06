// V127 (Section 176): the admin sync control, stored OUTSIDE the state save
// pipeline (next to the revision, same seam as the V126 change log) so it works
// exactly when saves are broken. One record per site plus one global ("*")
// record; a site's effective control is its own record, else the global one,
// else normal. Storage: disk/temporary backends keep a sidecar
// cafm-sync-control.json; the Supabase backend uses the dedicated table
// cafm_sync_control proposed in scripts/supabase-v127-sync-control.sql (until
// pasted: probe once, then in-memory per-instance fallback - always safe).
import { readFile, writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { supabaseRequest, type Backend } from "./database";
import { log } from "./logging";

export type SyncControlMode = "normal" | "readonly" | "reload";

export interface SyncControlHistoryEntry {
  at: string;
  by: string;
  mode: SyncControlMode;
  message: string;
  reloadEpoch: number;
}

export interface SyncControlRecord {
  siteId: string;
  mode: SyncControlMode;
  reloadEpoch: number;
  message: string;
  updatedAt: string;
  updatedBy: string;
  history: SyncControlHistoryEntry[];
}

export const GLOBAL_CONTROL_SITE = "*";
const HISTORY_CAP = 50;
const CONTROL_FILE = "cafm-sync-control.json";

const memoryRecords = new Map<string, SyncControlRecord>();
const effectiveCache = new Map<string, SyncControlRecord>();
let supabaseControlAvailable: "unknown" | "yes" | "no" = "unknown";

export function defaultControl(siteId: string): SyncControlRecord {
  return { siteId, mode: "normal", reloadEpoch: 0, message: "", updatedAt: "", updatedBy: "", history: [] };
}

/** Effective control for a site from the in-memory cache (refreshed per request). */
export function getSyncControlCached(site: string): SyncControlRecord {
  return effectiveCache.get(site) ?? effectiveCache.get(GLOBAL_CONTROL_SITE) ?? memoryRecords.get(site) ?? defaultControl(site);
}

function effectiveFor(site: string, records: Map<string, SyncControlRecord>): SyncControlRecord {
  return records.get(site) ?? records.get(GLOBAL_CONTROL_SITE) ?? defaultControl(site);
}

interface ControlDocument {
  records?: Record<string, SyncControlRecord>;
}

async function readAll(storage: Backend): Promise<Map<string, SyncControlRecord>> {
  const records = new Map<string, SyncControlRecord>(memoryRecords);
  if (storage.kind === "supabase") {
    if (supabaseControlAvailable === "yes" || supabaseControlAvailable === "unknown") {
      try {
        const rows = await supabaseRequest(storage, "/cafm_sync_control?select=site_id,mode,reload_epoch,message,updated_at,updated_by,history&order=site_id") as unknown;
        if (Array.isArray(rows)) {
          for (const row of rows) {
            const r = row as { site_id: string; mode: SyncControlMode; reload_epoch: number; message: string; updated_at: string; updated_by: string; history?: SyncControlHistoryEntry[] };
            records.set(r.site_id, { siteId: r.site_id, mode: r.mode, reloadEpoch: Number(r.reload_epoch), message: r.message ?? "", updatedAt: r.updated_at ?? "", updatedBy: r.updated_by ?? "", history: r.history ?? [] });
          }
          supabaseControlAvailable = "yes";
          memoryRecords.clear();
          for (const [k, v] of records) memoryRecords.set(k, v);
          return records;
        }
      } catch (error) {
        supabaseControlAvailable = "no";
        log.warn("Sync control table unavailable; using in-memory control until scripts/supabase-v127-sync-control.sql is pasted.", { error: error instanceof Error ? error.message : String(error) });
      }
    }
    return records;
  }
  try {
    const raw = await readFile(path.join(storage.directory, CONTROL_FILE), "utf8");
    const doc = JSON.parse(raw) as ControlDocument;
    for (const [siteId, record] of Object.entries(doc.records ?? {})) records.set(siteId, record);
  } catch { /* no sidecar yet */ }
  memoryRecords.clear();
  for (const [k, v] of records) memoryRecords.set(k, v);
  return records;
}

async function writeAll(storage: Backend, records: Map<string, SyncControlRecord>): Promise<void> {
  memoryRecords.clear();
  for (const [k, v] of records) memoryRecords.set(k, v);
  if (storage.kind === "supabase") {
    if (supabaseControlAvailable === "yes" || supabaseControlAvailable === "unknown") {
      for (const record of records.values()) {
        await supabaseRequest(storage, "/cafm_sync_control", {
          method: "POST",
          // V130 (Section 179): return=representation, NOT return=minimal - real
          // PostgREST answers return=minimal upserts with 201 + EMPTY body and
          // response.json() then throws "Unexpected end of JSON input" (500 after
          // the row was already written).
          headers: { Prefer: "resolution=merge-duplicates,return=representation" },
          body: JSON.stringify({
            site_id: record.siteId, mode: record.mode, reload_epoch: record.reloadEpoch,
            message: record.message, updated_at: record.updatedAt, updated_by: record.updatedBy, history: record.history,
          }),
        });
      }
      supabaseControlAvailable = "yes";
      return;
    }
    return;
  }
  await mkdir(storage.directory, { recursive: true });
  const doc: ControlDocument = { records: Object.fromEntries(records) };
  await writeFile(path.join(storage.directory, CONTROL_FILE), JSON.stringify(doc), "utf8");
}

/** Refresh the effective control cache for a site (called at the start of GET/POST). */
export async function refreshSyncControl(storage: Backend, site: string): Promise<SyncControlRecord> {
  const records = await readAll(storage);
  const effective = effectiveFor(site, records);
  effectiveCache.set(site, effective);
  return effective;
}

/** Admin: list every stored record (plus the effective control per known site is derived client-side). */
export async function listSyncControls(storage: Backend): Promise<SyncControlRecord[]> {
  const records = await readAll(storage);
  return [...records.values()].sort((a, b) => a.siteId.localeCompare(b.siteId));
}

/** Admin: set the control for one site (or "*" for global). "reload" always bumps the epoch. */
export async function writeSyncControl(storage: Backend, siteId: string, mode: SyncControlMode, message: string, actor: string): Promise<SyncControlRecord> {
  const records = await readAll(storage);
  const previous = records.get(siteId) ?? defaultControl(siteId);
  const reloadEpoch = mode === "reload" ? previous.reloadEpoch + 1 : previous.reloadEpoch;
  const now = new Date().toISOString();
  const record: SyncControlRecord = {
    siteId, mode, reloadEpoch, message,
    updatedAt: now, updatedBy: actor,
    history: [...previous.history, { at: now, by: actor, mode, message, reloadEpoch }].slice(-HISTORY_CAP),
  };
  records.set(siteId, record);
  await writeAll(storage, records);
  effectiveCache.set(siteId, effectiveFor(siteId, records));
  return record;
}
