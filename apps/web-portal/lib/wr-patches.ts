// V134 (Section 183): field-level timestamped WR patches - Gregor's locked model.
// The web client pushes per-WR FIELD patches (changed value fields + ms timestamps +
// list appends), not whole records; the server applies them as a per-field merge:
// VALUE fields last-writer-wins by SERVER RECEIVE time (device clocks are advisory
// tiebreaks only), LIST fields (comments/Activity, photos/Attachments, QA entries...)
// UNION by stable id and are never replaced (Attachments keep the server-wins rule on
// id conflicts, per V132). Whole-record pushes (mobile V49 delta fast path) are
// translated into patch sets stamped at push receive time and run the SAME merge, so a
// whole-record push can no longer wipe another device's comment/photo.
// Shared by the browser store (buildWrPatches/buildPatchDelta) and the sync API route
// (recordToPatch/applyWrPatches). Pure functions, no dependencies beyond ./sync-delta.
import { applySyncDelta, buildSyncDelta, records as _records, same, type SyncDelta } from "./sync-delta";

export const records = _records;
export { same };

/** List fields and the stable identity key of their items. */
export const LIST_FIELD_IDS: Record<string, string> = {
  Activity: "id", ChecklistResults: "stepId", ChecklistHistory: "id", StepAuditLogs: "AuditLogId",
  ChecklistInstances: "StepInstanceId", MobileWorkSessions: "SessionId", Attachments: "id",
  timeSessions: "id", laborEntries: "craftpersonId", SpareParts: "id", ChecklistSteps: "StepId",
  qaTeamLeaderChallenges: "id", technicianFieldUpdates: "id",
};

/** String-array list fields (union of values, no item identity). */
export const STRING_LIST_FIELDS = new Set(["FollowUpFJIds"]);

export function isListField(field: string): boolean {
  return field in LIST_FIELD_IDS || STRING_LIST_FIELDS.has(field);
}

export interface WrFieldWrite {
  value: unknown;
  /** Client-provided ms timestamp (advisory tiebreak only). */
  at: number;
}

export interface WrPatch {
  wrId: string;
  /** Value fields: applied in server receive order (later receive wins). */
  set?: Record<string, WrFieldWrite>;
  /** List fields: UNION by stable id, never replace. */
  append?: Record<string, unknown[]>;
}

export type PatchDelta = SyncDelta & {
  wrPatches?: WrPatch[];
  // V134.1 (Section 183 hotfix, payload diet part 2): record-shaped collections
  // (fjNotifications etc.) travel as CHANGED RECORDS ONLY (upsert/append by id),
  // never the whole collection - a comment push stays KB-scale on sites with 150+
  // notification records.
  collectionRecords?: Record<string, Record<string, unknown>[]>;
};

const isRec = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const stampOf = (item: unknown): number => {
  if (!isRec(item)) return 0;
  return Math.max(
    Date.parse(String(item.UpdatedAt ?? "")) || 0,
    Date.parse(String(item.updatedAt ?? "")) || 0,
    Date.parse(String(item.createdAt ?? "")) || 0,
    Date.parse(String(item.timestamp ?? "")) || 0,
  );
};

/** UNION of two list values: by stable id when the field has one (Attachments: the
 *  stored/server item wins on id conflict per V132; other lists: newer item timestamp
 *  wins, tie -> stored), string lists by value, identity-less lists by JSON equality. */
export function unionListField(field: string, current: unknown, incoming: unknown): unknown[] {
  const cur = Array.isArray(current) ? current : [];
  const inc = Array.isArray(incoming) ? incoming : [];
  if (STRING_LIST_FIELDS.has(field)) return [...new Set([...cur.map(String), ...inc.map(String)])];
  const key = LIST_FIELD_IDS[field];
  const out: unknown[] = [...cur];
  if (!key) {
    for (const item of inc) if (!out.some((o) => same(o, item))) out.push(item);
    return out;
  }
  const byId = new Map(cur.filter(isRec).map((item) => [String(item[key]), item]));
  for (const item of inc) {
    if (!isRec(item) || typeof item[key] !== "string") {
      if (!out.some((o) => same(o, item))) out.push(item);
      continue;
    }
    const id = String(item[key]);
    const existing = byId.get(id);
    if (!existing) { out.push(item); byId.set(id, item); }
    else if (field === "Attachments") { /* server-wins on id conflict (V132): keep stored */ }
    else if (stampOf(item) > stampOf(existing)) out[out.indexOf(existing)] = item;
  }
  return out;
}

/** A whole WR record translated into a patch set stamped at (server) receive time. */
export function recordToPatch(wr: Record<string, unknown>, at: number): WrPatch {
  const patch: WrPatch = { wrId: String(wr.WR_ID), set: {}, append: {} };
  for (const [field, value] of Object.entries(wr)) {
    if (field === "WR_ID" || field === "updatedAt" || field === "UpdatedAt") continue;
    if (isListField(field)) (patch.append as Record<string, unknown[]>)[field] = Array.isArray(value) ? value : [];
    else (patch.set as Record<string, WrFieldWrite>)[field] = { value, at };
  }
  return patch;
}

/**
 * Apply field patches onto the stored state. Ordering authority is the SERVER RECEIVE
 * time (`receivedAtMs`): patches are applied in the order they arrive, so for value
 * fields the later-received patch wins; list fields union per unionListField.
 * Returns a new state object; the input is not mutated.
 */
export function applyWrPatches(state: Record<string, unknown>, patches: WrPatch[], receivedAtMs: number): Record<string, unknown> {
  const workRequests = [...records(state.workRequests)];
  const byId = new Map(workRequests.map((wr) => [String(wr.WR_ID), wr]));
  for (const patch of patches) {
    const id = String(patch.wrId);
    const existing = byId.get(id);
    if (!existing) {
      const wr: Record<string, unknown> = { WR_ID: id };
      for (const [field, write] of Object.entries(patch.set ?? {})) wr[field] = write.value;
      for (const [field, items] of Object.entries(patch.append ?? {})) wr[field] = items;
      const at = new Date(receivedAtMs).toISOString();
      wr.updatedAt = at; wr.UpdatedAt = at;
      byId.set(id, wr);
      continue;
    }
    const wr: Record<string, unknown> = { ...existing };
    // V134 (Section 183): a patch that changes nothing must leave the row untouched
    // (no re-stamp) - a no-op save then writes no rows and the sync log shows no ids.
    let dirty = false;
    for (const [field, write] of Object.entries(patch.set ?? {})) {
      if (!same(wr[field], write.value)) { wr[field] = write.value; dirty = true; }
    }
    for (const [field, items] of Object.entries(patch.append ?? {})) {
      const merged = unionListField(field, wr[field], items);
      if (!same(merged, wr[field])) { wr[field] = merged; dirty = true; }
    }
    if (dirty) {
      const stamp = new Date(Math.max(receivedAtMs, Date.parse(String(existing.updatedAt ?? existing.UpdatedAt ?? "")) || 0)).toISOString();
      wr.updatedAt = stamp; wr.UpdatedAt = stamp;
      byId.set(id, wr);
    }
  }
  return { ...state, workRequests: [...byId.values()] };
}

/**
 * Client-side patch builder: ONLY the dirty WRs (the user's actual edits) become
 * patches - records the snapshot happens to contain but nobody touched are never
 * flushed (kills the rider-WR / ghost-flush anomaly). Value fields carry the client
 * ms timestamp; list fields carry only the ADDED items (unions cannot express
 * removals - locked). WRs absent from the base (locally created) are NOT patched
 * here; they ride the delta's workRequests array as creations.
 */
export function buildWrPatches(base: unknown, next: unknown, dirtyWrIds: ReadonlySet<string>, nowMs = Date.now()): WrPatch[] {
  const baseState = base && typeof base === "object" ? base as Record<string, unknown> : null;
  const nextState = next && typeof next === "object" ? next as Record<string, unknown> : {};
  const baseById = new Map(records(baseState?.workRequests).map((wr) => [String(wr.WR_ID), wr]));
  const nextById = new Map(records(nextState.workRequests).map((wr) => [String(wr.WR_ID), wr]));
  const patches: WrPatch[] = [];
  for (const id of dirtyWrIds) {
    const wr = nextById.get(id);
    const old = baseById.get(id);
    if (!wr || !old) continue;
    const set: Record<string, WrFieldWrite> = {};
    const append: Record<string, unknown[]> = {};
    for (const [field, value] of Object.entries(wr)) {
      if (field === "WR_ID" || field === "updatedAt" || field === "UpdatedAt") continue;
      if (isListField(field)) {
        const key = LIST_FIELD_IDS[field];
        const oldItems = Array.isArray(old[field]) ? old[field] : [];
        const newItems = Array.isArray(value) ? value : [];
        let added: unknown[];
        if (STRING_LIST_FIELDS.has(field)) added = newItems.filter((v) => !oldItems.map(String).includes(String(v)));
        else if (key) {
          const oldIds = new Set(oldItems.filter(isRec).map((i) => String(i[key])));
          added = newItems.filter((i) => !isRec(i) || typeof i[key] !== "string" ? !oldItems.some((o) => same(o, i)) : !oldIds.has(String(i[key])));
        } else added = newItems.filter((i) => !oldItems.some((o) => same(o, i)));
        if (added.length) append[field] = added;
      } else if (!same(old[field], value)) set[field] = { value, at: nowMs };
    }
    if (Object.keys(set).length || Object.keys(append).length) patches.push({ wrId: id, set, append });
  }
  return patches;
}

/**
 * V134 delta for the web push: field patches for the dirty existing WRs, whole-record
 * entries ONLY for locally created WRs, plus the unchanged collections/deleted ids.
 * A comment push is therefore exactly one WR patch and KB-scale, no riders.
 */
/** Record-shaped collection value: an array of records carrying a string `id`. */
export function isRecordArray(value: unknown): value is Record<string, unknown>[] {
  return Array.isArray(value) && value.length > 0 && value.every((item) => isRec(item) && typeof item.id === "string");
}

/** Upsert records into a stored record-array by id (existing order kept, new appended). */
export function upsertRecordsById(current: unknown, incoming: Record<string, unknown>[]): Record<string, unknown>[] {
  return upsertRecordsByKeys(current, incoming, ["id"]);
}

// V137.1 (Section 186 hotfix): per-kind identity keys mirroring DB uniqueness.
// fj_notifications' PK is (site_id, wr_id, recipient) (supabase-v58), NOT id - ids
// were not unique in live data. Merging by id appended a second row for the same
// (wrId, recipient) and the delete+insert in the save RPC hit fj_notifications_pkey
// (23505) -> the wedged save. Every other record-shaped kind keeps ["id"].
export const COLLECTION_KEYS: Record<string, string[]> = { fjNotifications: ["wrId", "recipient"] };

export function collectionKeys(kind: string): string[] {
  return COLLECTION_KEYS[kind] ?? ["id"];
}

function keyOf(item: Record<string, unknown>, keys: string[]): string {
  return keys.map((k) => String(item[k] ?? "")).join("");
}

/** Upsert records by a composite identity key. An incoming record whose key already
 * exists REPLACES the stored one (newest wins by createdAt/timestamp, ties ->
 * incoming/payload order), so the DB can never see a duplicate PK. */
export function upsertRecordsByKeys(current: unknown, incoming: Record<string, unknown>[], keys: string[]): Record<string, unknown>[] {
  const out = Array.isArray(current) ? [...current] : [];
  const byKey = new Map(out.filter(isRec).map((item) => [keyOf(item, keys), item]));
  for (const item of incoming) {
    if (!isRec(item)) { out.push(item); continue; }
    const key = keyOf(item, keys);
    const existing = byKey.get(key);
    if (existing) {
      if (stampOf(item) >= stampOf(existing)) out[out.indexOf(existing)] = item;
    } else { out.push(item); byKey.set(key, item); }
  }
  return out;
}

export function buildPatchDelta(base: unknown, next: unknown, dirtyWrIds: ReadonlySet<string>): PatchDelta {
  const full = buildSyncDelta(base, next);
  const baseState = base && typeof base === "object" ? base as Record<string, unknown> : null;
  const baseIds = new Set(records(baseState?.workRequests).map((wr) => String(wr.WR_ID)));
  // Payload diet part 2: record-shaped collections -> only the new/changed records.
  const collections: Record<string, unknown> = {};
  const collectionRecords: Record<string, Record<string, unknown>[]> = {};
  for (const [key, value] of Object.entries(full.collections)) {
    if (isRecordArray(value)) {
      const baseItems = Array.isArray(baseState?.[key]) ? (baseState[key] as Record<string, unknown>[]) : [];
      // V137.1: changed-record detection keyed by the kind's DB identity (fjNotifications: wrId+recipient).
      const keys = collectionKeys(key);
      const baseByKey = new Map(baseItems.filter(isRec).map((item) => [keyOf(item, keys), item]));
      const changed = value.filter((item) => !same(baseByKey.get(keyOf(item, keys)), item));
      if (changed.length) collectionRecords[key] = changed;
    } else collections[key] = value;
  }
  return {
    workRequests: full.workRequests.filter((wr) => !baseIds.has(String(wr.WR_ID))),
    deletedWrIds: full.deletedWrIds,
    collections,
    wrPatches: buildWrPatches(base, next, dirtyWrIds),
    collectionRecords,
  };
}

/**
 * Server-side application of a V134 delta envelope onto the stored (DB-confirmed)
 * state: wrPatches apply directly; whole records in workRequests (mobile V49 delta
 * fast path) are translated to patch sets stamped at server receive time and run the
 * SAME merge; collections and deleted ids keep the Stage B semantics.
 */
export function applyDeltaPatches(state: Record<string, unknown>, delta: PatchDelta, receivedAtMs: number): Record<string, unknown> {
  const patches = [...(delta.wrPatches ?? []), ...records(delta.workRequests).map((wr) => recordToPatch(wr, receivedAtMs))];
  const withPatches = patches.length ? applyWrPatches(state, patches, receivedAtMs) : state;
  const applied = applySyncDelta(withPatches, { workRequests: [], deletedWrIds: delta.deletedWrIds, collections: delta.collections });
  // Record-shaped collections apply as appends/upserts by the kind's DB identity
  // key (V137.1: fjNotifications by (wrId, recipient), replacing on key match),
  // never wholesale replace.
  for (const [key, items] of Object.entries(delta.collectionRecords ?? {})) applied[key] = upsertRecordsByKeys(applied[key], items, collectionKeys(key));
  return applied;
}
