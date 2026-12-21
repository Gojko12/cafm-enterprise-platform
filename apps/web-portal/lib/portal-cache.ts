import { openDB, type DBSchema, type IDBPDatabase } from "idb";
import { PLATFORM_SITE_IDS } from "@cafm/shared-schema";
import type { DemoData } from "./cafm-data";
import { PENDING_KEY, readLegacy, removeLegacy, validateRecord, type PortalRecord } from "./portal-cache-legacy";

// A small separate store lets a writer check other tabs without reading a
// multi-megabyte snapshot back on every edit. Both stores commit together.
interface Stamp {
  generation: number;
  version: number;
  pending: boolean;
  revision: number | null;
  reloadEpoch?: number;
}

interface PortalDatabase extends DBSchema {
  sites: { key: string; value: PortalRecord };
  stamps: { key: string; value: Stamp };
}

interface CacheLoad {
  record: PortalRecord | null;
  parsed: Partial<DemoData> | null;
  warning: string | null;
}

const empty: CacheLoad = { record: null, parsed: null, warning: null };
const initialStamp: Stamp = { generation: 0, version: 0, pending: false, revision: null };
const unavailable = "Browser storage is unavailable. Keep this page open until your edits sync to the server.";
const invalid = "The local copy could not be verified. It was kept for recovery. Check server sync before closing this page.";
const legacyConflict = "An older portal tab changed its draft during migration. Both copies were kept. Check the original tab before continuing.";

// Serialise operations across mounts in this document, including a fast
// A -> B -> A switch. IndexedDB transactions coordinate separate documents.
const tails = new Map<string, Promise<void>>();
const epochs = new Map<string, number>();
export function cachedReloadEpoch(site: string) { return epochs.get(site) ?? 0; }
const deferredClearKey = (site: string) => `cafm-cache-discard:${site}`;
function enqueue<T>(site: string, operation: () => Promise<T>): Promise<T> {
  const result = (tails.get(site) ?? Promise.resolve()).then(operation);
  const tail = result.then(() => {}, () => {});
  tails.set(site, tail);
  void tail.then(() => { if (tails.get(site) === tail) tails.delete(site); });
  return result;
}

async function database(): Promise<IDBPDatabase<PortalDatabase>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let expired = false;
  const opening = openDB<PortalDatabase>("cafm-portal", 1, {
    upgrade(db) {
      db.createObjectStore("sites");
      db.createObjectStore("stamps");
    },
  });
  // An old or blocked connection must not keep the portal on its loading screen.
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      expired = true;
      reject(new Error("Timed out opening the local CAFM database."));
    }, 4000);
  });
  try {
    return await Promise.race([opening.then((db) => {
      if (expired) db.close();
      return db;
    }), timeout]);
  } finally { clearTimeout(timer); }
}

async function read(site: string) {
  const db = await database();
  try {
    const tx = db.transaction(["sites", "stamps"]);
    const [record, stamp] = await Promise.all([tx.objectStore("sites").get(site), tx.objectStore("stamps").get(site), tx.done]);
    return { record, stamp };
  } finally { db.close(); }
}

class ConcurrentMigration extends Error {}
export class CacheConflict extends Error {}

interface WriteOptions {
  expected?: Stamp;
  migrating?: boolean;
  reloadEpoch?: number;
}

async function write(site: string, record: PortalRecord | null, options: WriteOptions = {}): Promise<Stamp> {
  const { expected, migrating, reloadEpoch = 0 } = options;
  const db = await database();
  try {
    const tx = db.transaction(["sites", "stamps"], "readwrite");
    const sites = tx.objectStore("sites");
    const stamps = tx.objectStore("stamps");
    try {
      const current = await stamps.get(site) ?? initialStamp;
      if (migrating && current.version !== 0) throw new ConcurrentMigration();
      if (expected && (expected.generation !== current.generation ||
          (current.version !== expected.version && (!record || current.pending ||
            (expected.pending && record.pending) || (current.revision ?? -1) > (record.revision ?? -1))))) {
        throw new CacheConflict("Another tab updated or discarded this site's local copy.");
      }
      const next = {
        generation: current.generation + (record ? 0 : 1),
        version: current.version + 1,
        revision: record?.revision ?? null,
        pending: !!record?.pending,
        reloadEpoch: Math.max(current.reloadEpoch ?? 0, reloadEpoch),
      };
      if (record) await sites.put(record, site);
      else await sites.delete(site);
      await stamps.put(next, site);
      await tx.done;
      return next;
    } catch (error) {
      try { tx.abort(); } catch { /* already aborted */ }
      await tx.done.catch(() => {});
      throw error;
    }
  } finally { db.close(); }
}

/** One instance per mounted site. An unreadable draft is never replaced with seed data. */
export class PortalCache {
  private stamp: Stamp | undefined;
  private firstRead?: Promise<CacheLoad>;
  private legacyDraft?: () => void;

  constructor(private readonly site: string) {}

  load(): Promise<CacheLoad> {
    // React StrictMode can start initialization twice. Share the in-flight
    // read, but don't keep a second copy of the loaded state afterwards.
    return this.firstRead ??= enqueue(this.site, () => this.restore())
      .finally(() => { this.firstRead = undefined; });
  }

  private async restore(): Promise<CacheLoad> {
    this.stamp = undefined;
    this.legacyDraft = undefined;
    let deferred: string | null = null;
    try { deferred = window.localStorage.getItem(deferredClearKey(this.site)); }
    catch { /* IndexedDB is independent of Web Storage. */ }
    let stored: Awaited<ReturnType<typeof read>> | undefined;
    try {
      if (deferred) {
        await write(this.site, null, { reloadEpoch: Number(deferred) || 0 });
        window.localStorage.removeItem(deferredClearKey(this.site));
      }
      stored = await read(this.site);
      epochs.set(this.site, stored.stamp?.reloadEpoch ?? 0);
    } catch (error) {
      console.warn("Could not read the portal cache.", error);
      if (deferred) return { ...empty, warning: unavailable };
    }
    if (stored?.record !== undefined) {
      try {
        const parsed = validateRecord(stored.record);
        // A V156 tab can still write its own draft after the upgrade. Never
        // silently pick one of two different pending snapshots for replay.
        let legacyPending = false;
        try { legacyPending = !!window.localStorage.getItem(`${PENDING_KEY}:${this.site}`); }
        catch { /* IndexedDB is still usable. */ }
        if (legacyPending) {
          const legacy = readLegacy(this.site);
          if (legacy && (legacy.record.snapshot !== stored.record.snapshot ||
              JSON.stringify(legacy.record.pending) !== JSON.stringify(stored.record.pending))) {
            return { ...empty, warning: legacyConflict };
          }
        }
        this.stamp = stored.stamp ?? initialStamp;
        return { record: stored.record, parsed, warning: null };
      } catch (error) {
        console.warn("Invalid portal cache.", error);
        return { ...empty, warning: invalid };
      }
    }
    // A clear leaves a tombstone. Never revive pre-migration keys on reset.
    if (stored?.stamp) {
      this.stamp = stored.stamp;
      return { ...empty };
    }
    let legacy: ReturnType<typeof readLegacy>;
    try {
      legacy = readLegacy(this.site);
    } catch (error) {
      console.warn("Could not read the legacy portal cache.", error);
      if (stored && error instanceof DOMException && error.name === "SecurityError") {
        this.stamp = initialStamp;
        return { ...empty };
      }
      return { ...empty, warning: invalid };
    }
    if (legacy?.record.pending) this.legacyDraft = legacy.retire;
    if (!stored) return { record: legacy?.record ?? null, parsed: legacy?.parsed ?? null, warning: unavailable };
    if (!legacy) {
      this.stamp = initialStamp;
      return { ...empty };
    }
    const { record, parsed } = legacy;
    try {
      const stamp = await write(this.site, record, { migrating: true });
      // Verify after commit. Never remove source keys on abort, mismatch,
      // blocked storage, or a concurrent change in the old application.
      const copy = await read(this.site);
      if (copy.stamp?.version !== stamp.version || copy.record?.snapshot !== record.snapshot ||
          copy.record.revision !== record.revision || JSON.stringify(copy.record.pending) !== JSON.stringify(record.pending)) {
        if (copy.stamp && copy.stamp.version !== stamp.version) return this.restore();
        throw new Error("The migrated portal cache could not be verified.");
      }
      if (!legacy.retire()) return { ...empty, warning: legacyConflict };
      this.stamp = stamp;
      this.legacyDraft = undefined;
      return { record, parsed, warning: null };
    } catch (error) {
      if (error instanceof ConcurrentMigration) return this.restore();
      console.warn("The old local cache was retained.", error);
      return { record, parsed, warning: unavailable };
    }
  }

  // When IndexedDB was unavailable on first use, the old draft can still
  // reach the server. Never replay that exact legacy edit on the next visit.
  retireAcknowledgedLegacy() {
    try { this.legacyDraft?.(); }
    catch (error) { console.warn("Could not retire the synchronized local draft.", error); }
    this.legacyDraft = undefined;
  }

  /** A different tab may already have edited, synchronized or discarded a
   * recovered draft while this tab was offline. Do not send the old copy. */
  canResumeDraft(): Promise<boolean> {
    return enqueue(this.site, async () => {
      if (!this.stamp) return true;
      const db = await database();
      try {
        const latest = await db.get("stamps", this.site);
        return latest?.version === this.stamp.version && latest.generation === this.stamp.generation;
      } finally { db.close(); }
    });
  }

  save(record: PortalRecord, serverConfirmed = false): Promise<void> {
    return enqueue(this.site, async () => {
      if (!this.stamp) throw new Error("The local cache has not been safely loaded.");
      try {
        this.stamp = await write(this.site, record, { expected: this.stamp });
      } catch (error) {
        if (!serverConfirmed || record.pending || !this.stamp.pending || error instanceof CacheConflict) throw error;
        // A confirmed save must not be replayed as a new edit if its larger
        // clean copy no longer fits. Delete ONLY our exact acknowledged draft
        // and retry. A newer tab's stamp prevents the deletion.
        this.stamp = await write(this.site, null, { expected: this.stamp });
        this.stamp = await write(this.site, record, { expected: this.stamp });
      }
    });
  }
}

/** Administrative or user-confirmed discard. Wait for the delete before navigating. */
export function clearPortalCache(site: string, reloadEpoch = 0): Promise<void> {
  return enqueue(site, async () => {
    try {
      const stamp = await write(site, null, { reloadEpoch });
      epochs.set(site, stamp.reloadEpoch ?? 0);
    } catch (error) {
      // Remember an explicit discard while IndexedDB is disabled. A real
      // transaction abort must still fail without retiring any source data.
      if (!(error instanceof DOMException && error.name === "SecurityError") && typeof indexedDB !== "undefined") throw error;
      window.localStorage.setItem(deferredClearKey(site), String(reloadEpoch));
    }
    try { removeLegacy(site); }
    catch (error) { console.warn("Legacy storage unavailable during discard.", error); }
  });
}

/** On-demand diagnostics read only the committed copies, one site at a time.
 * Report UTF-8 payload sizes, independent of engine-specific disk overhead. */
export async function inspectPortalCache(scope: string) {
  const db = await database();
  const rows = [];
  const bytes = (text: string) => new Blob([text]).size;
  try {
    for (const site of PLATFORM_SITE_IDS) {
      if (scope !== "*" && scope !== site) continue;
      const record = await db.get("sites", site);
      if (!record) continue;
      const data = validateRecord(record);
      const largest = Object.entries(data)
        .map(([name, value]) => ({ name, bytes: bytes(JSON.stringify(value)) }))
        .sort((a, b) => b.bytes - a.bytes)
        .slice(0, 10);
      rows.push({ site, bytes: bytes(record.snapshot), revision: record.revision, pending: !!record.pending, largest });
    }
    return rows;
  } finally { db.close(); }
}
