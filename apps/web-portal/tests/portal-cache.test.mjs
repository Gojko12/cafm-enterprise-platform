import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { buildSync } from "esbuild";
import "fake-indexeddb/auto";
import { openDB } from "idb";

// Bundle once without writing files. Each tab gets independent module state
// (connections, queues, etc.) while sharing the same browser storage.
const bundle = buildSync({
  absWorkingDir: fileURLToPath(new URL("../", import.meta.url)),
  entryPoints: ["lib/portal-cache.ts"],
  tsconfig: "tsconfig.json",
  bundle: true,
  write: false,
  format: "iife",
  globalName: "portalCache",
  platform: "browser",
  jsx: "automatic",
}).outputFiles[0].text;
const tab = new Script(`(() => { ${bundle}\n return portalCache; })()`, { filename: "portal-cache.bundle.js" });

class MemoryStorage {
  #items = new Map();
  get length() { return this.#items.size; }
  key(index) { return [...this.#items.keys()][index] ?? null; }
  getItem(key) { return this.#items.get(key) ?? null; }
  setItem(key, value) { this.#items.set(key, String(value)); }
  removeItem(key) { this.#items.delete(key); }
}

const site = "02-ESOC";
const other = "01-ESTEC";
const snapshotKey = `cafm-demo-data-v24:${site}`;
const revisionKey = `cafm-demo-base-v2:${site}`;
const pendingKey = `cafm-demo-pending-v1:${site}`;
const keys = [snapshotKey, revisionKey, pendingKey];
let PortalCache, clearPortalCache;

beforeEach(() => {
  globalThis.window = globalThis;
  globalThis.indexedDB = new IDBFactory();
  Object.defineProperty(globalThis, "localStorage", { configurable: true, value: new MemoryStorage() });
  ({ PortalCache, clearPortalCache } = tab.runInThisContext());
});

function openOtherTab() {
  const next = tab.runInThisContext();
  return new next.PortalCache(site);
}

function record(label, revision = 32, actorId = null) {
  const snapshot = JSON.stringify({
    buildings: [], floors: [], rooms: [], equipment: [], blueprints: [], schedules: [],
    workRequests: [{ WR_ID: "2026000001", Description: label }],
  });
  const pending = actorId ? {
    userEdits: true, revision, actorId, dirtyWrIds: ["2026000001"], dirtyFields: ["workRequests"],
  } : null;
  return { snapshot, revision, pending };
}

function seedLegacy(draft) {
  localStorage.setItem(snapshotKey, draft.snapshot);
  localStorage.setItem(revisionKey, JSON.stringify({ revision: draft.revision }));
  if (draft.pending) localStorage.setItem(pendingKey, JSON.stringify(draft.pending));
}

function legacyValues() {
  return keys.map((key) => localStorage.getItem(key));
}

// Check what was committed independently of the portal's hydration logic.
async function stored(id = site) {
  const db = await openDB("cafm-portal");
  try {
    return await db.get("sites", id);
  } finally {
    db.close();
  }
}

function assertRecord(actual, expected) {
  assert.ok(actual, "missing snapshot");
  assert.equal(actual.snapshot, expected.snapshot);
  assert.equal(actual.revision, expected.revision);
  assert.deepEqual(actual.pending, expected.pending);
}

// The request succeeds, then the transaction aborts before commit. This catches
// code that treats put() resolving as proof of durability and drops the old data.
function abortWrites(t) {
  const put = IDBObjectStore.prototype.put;
  return t.mock.method(IDBObjectStore.prototype, "put", function (...args) {
    const request = put.apply(this, args);
    if (this.name === "stamps") request.addEventListener("success", () => this.transaction.abort());
    return request;
  });
}

test("v24 upgrade preserves the exact draft, revision and actor across a new tab", async () => {
  const draft = record("Črpalka – Δ", 42, "user-7");
  seedLegacy(draft);
  localStorage.setItem(`cafm-demo-data-v24:${other}`, "other site");
  localStorage.setItem("cafm_alerts_muted_v1", "1");
  const result = await new PortalCache(site).load();
  assert.equal(result.warning, null);
  assertRecord(result.record, draft);
  assertRecord(await stored(), draft);
  assert.deepEqual(legacyValues(), [null, null, null]);
  assert.equal(localStorage.getItem(`cafm-demo-data-v24:${other}`), "other site");
  assert.equal(localStorage.getItem("cafm_alerts_muted_v1"), "1");
  assertRecord((await openOtherTab().load()).record, draft);
});

test("parallel first opens, including a repeated mount, see the same migrated draft", async () => {
  const draft = record("concurrent", 19, "owner");
  seedLegacy(draft);
  const first = new PortalCache(site);
  const second = openOtherTab();
  const results = await Promise.all([first.load(), first.load(), second.load()]);
  for (const result of results) {
    assertRecord(result.record, draft);
    assert.equal(result.warning, null);
  }
  assertRecord(await stored(), draft);
  assert.deepEqual(legacyValues(), [null, null, null]);
});

test("v23 uses the historical site alias without inventing a baseline", async () => {
  const old = record("earlier install", null);
  const key = "cafm-demo-data-v23:SITE-01";
  localStorage.setItem(key, old.snapshot);
  const result = await new PortalCache(site).load();
  assertRecord(result.record, old);
  assertRecord(await stored(), old);
  assert.equal(localStorage.getItem(key), null);
});

test("upgrading one site leaves a shared v23 snapshot available to the others", async () => {
  const old = record("shared", null);
  localStorage.setItem("cafm-demo-data-v23", old.snapshot);
  assertRecord((await new PortalCache(site).load()).record, old);
  assert.equal(localStorage.getItem("cafm-demo-data-v23"), old.snapshot);
  await clearPortalCache(site);
  assert.equal((await new PortalCache(site).load()).record, null, "discarded site must stay empty");
  assertRecord((await new PortalCache(other).load()).record, old);
});

test("diagnostics are scoped and count UTF-8 bytes without exposing row contents", async () => {
  const { inspectPortalCache } = tab.runInThisContext();
  const cache = new PortalCache(site);
  const second = new PortalCache(other);
  await Promise.all([cache.load(), second.load()]);
  const draft = record("Črpalka ⚙", 9, "person");
  await cache.save(draft);
  await second.save(record("clean"));
  const [detail] = await inspectPortalCache(site);
  assert.equal(detail.site, site);
  assert.equal(detail.bytes, Buffer.byteLength(draft.snapshot, "utf8"));
  assert.equal(detail.largest[0].name, "workRequests");
  assert.equal(detail.pending, true);
  assert.equal(detail.revision, 9);
  assert.equal((await inspectPortalCache("*")).length, 2);
  assert.equal(JSON.stringify(detail).includes("Črpalka"), false);
  assertRecord(await stored(), draft);
});

test("a standalone legacy baseline cannot make a missing snapshot look current", async () => {
  localStorage.setItem(revisionKey, JSON.stringify({ revision: 128 }));
  const result = await new PortalCache(site).load();
  assert.equal(result.record, null);
});

test("a missing v24 draft cannot be reconstructed from unrelated shared data", async (t) => {
  t.mock.method(console, "warn", () => {});
  seedLegacy(record("missing", 3, "user-2"));
  localStorage.removeItem(snapshotKey);
  localStorage.setItem("cafm-demo-data-v23", record("unrelated").snapshot);
  const original = legacyValues();
  const result = await new PortalCache(site).load();
  assert.ok(result.warning);
  assert.equal(result.record, null);
  assert.deepEqual(legacyValues(), original);
});

test("pending changes keep their original revision when the separate baseline advanced", async () => {
  const draft = record("local update", 7, "user-3");
  seedLegacy(draft);
  localStorage.setItem(revisionKey, JSON.stringify({ revision: 8 }));
  assertRecord((await new PortalCache(site).load()).record, draft);
  assertRecord(await stored(), draft);
});

test("a snapshot exceeding 5 MiB survives reopening with localStorage empty", async () => {
  const large = record("a".repeat(6 * 1024 * 1024), 108);
  const cache = new PortalCache(site);
  assert.equal((await cache.load()).record, null);
  await cache.save(large);
  assert.deepEqual(legacyValues(), [null, null, null]);
  assertRecord((await new PortalCache(site).load()).record, large);
});

test("rapid edits followed by an acknowledgement commit in submission order", async () => {
  const cache = new PortalCache(site);
  await cache.load();
  const saved = record("latest", 33);
  await Promise.all([
    cache.save(record("first", 32, "user-1")),
    cache.save(record("latest", 32, "user-1")),
    cache.save(saved),
  ]);
  assertRecord(await stored(), saved);
});

test("an aborted save keeps the complete last draft and the queue accepts a retry", async (t) => {
  const cache = new PortalCache(site);
  await cache.load();
  const old = record("before", 14, "user-1");
  const fresh = record("after", 15);
  await cache.save(old);
  const fault = abortWrites(t);
  await assert.rejects(cache.save(fresh));
  assertRecord(await stored(), old);
  fault.mock.restore();
  await cache.save(fresh);
  assertRecord(await stored(), fresh);
});

test("an aborted migration leaves the legacy copy recoverable", async (t) => {
  t.mock.method(console, "warn", () => {});
  const draft = record("pending", 31, "user-2");
  seedLegacy(draft);
  const original = legacyValues();
  const fault = abortWrites(t);
  const result = await new PortalCache(site).load();
  assert.ok(result.warning);
  assertRecord(result.record, draft);
  assert.deepEqual(legacyValues(), original);
  fault.mock.restore();
  assertRecord((await new PortalCache(site).load()).record, draft);
  assertRecord(await stored(), draft);
});

test("a conflicting V156 tab cannot silently replace or replay an existing IndexedDB draft", async () => {
  const cache = new PortalCache(site);
  await cache.load();
  const draft = record("new portal", 3, "user-2");
  await cache.save(draft);
  seedLegacy(record("old portal", 3, "user-2"));
  const before = legacyValues();
  const result = await openOtherTab().load();
  assert.ok(result.warning);
  assert.equal(result.record, null);
  assertRecord(await stored(), draft);
  assert.deepEqual(legacyValues(), before);
});

test("failed read-back verification keeps the migration source intact", async (t) => {
  t.mock.method(console, "warn", () => {});
  const draft = record("pending", 31, "user-2");
  seedLegacy(draft);
  const original = legacyValues();
  const get = IDBObjectStore.prototype.get;
  t.mock.method(IDBObjectStore.prototype, "get", function (...args) {
    const request = get.apply(this, args);
    if (this.name === "sites") request.addEventListener("success", () => {
      if (request.result) request.result.snapshot = record("corrupted copy").snapshot;
    });
    return request;
  });
  const result = await new PortalCache(site).load();
  assert.ok(result.warning);
  assertRecord(result.record, draft);
  assert.deepEqual(legacyValues(), original);
});

test("denied IndexedDB access reports degraded storage without deleting pending work", async (t) => {
  t.mock.method(console, "warn", () => {});
  const draft = record("offline", 32, "user-2");
  seedLegacy(draft);
  const original = legacyValues();
  t.mock.method(indexedDB, "open", () => { throw new DOMException("Access denied", "SecurityError"); });
  const cache = new PortalCache(site);
  const result = await cache.load();
  assert.ok(result.warning);
  assertRecord(result.record, draft);
  await assert.rejects(cache.save(record("new", 33)));
  assert.deepEqual(legacyValues(), original);
});

test("denied localStorage access does not prevent IndexedDB operation", async (t) => {
  t.mock.method(console, "warn", () => {});
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true, get() { throw new DOMException("Access denied", "SecurityError"); },
  });
  const cache = new PortalCache(site);
  assert.equal((await cache.load()).record, null);
  const draft = record("offline", 1, "user-3");
  await cache.save(draft);
  assertRecord((await new PortalCache(site).load()).record, draft);
});

test("an inconsistent IndexedDB draft is not replayed or replaced by a clean poll", async (t) => {
  t.mock.method(console, "warn", () => {});
  const cache = new PortalCache(site);
  await cache.load();
  const invalid = record("offline", 3, "user-1");
  invalid.pending.revision = 2;
  const db = await openDB("cafm-portal");
  try {
    await db.put("sites", invalid, site);
  } finally {
    db.close();
  }
  const next = new PortalCache(site);
  const result = await next.load();
  assert.ok(result.warning);
  assert.equal(result.record, null);
  await assert.rejects(next.save(record("clean", 4)));
  assertRecord(await stored(), invalid);
});

for (const [label, key, badValue] of [
  ["invalid JSON", snapshotKey, "{"],
  ["missing collections", snapshotKey, JSON.stringify({ workRequests: [] })],
  ["negative revision", revisionKey, JSON.stringify({ revision: -1 })],
  ["pre-userEdits draft", pendingKey, JSON.stringify({ revision: 3 })],
  ["invalid edit metadata", pendingKey, JSON.stringify({ userEdits: true, revision: 3, dirtyWrIds: [1], dirtyFields: [] })],
]) {
  test(`unsafe legacy data (${label}) is preserved and never marked for automatic push`, async (t) => {
    t.mock.method(console, "warn", () => {});
    seedLegacy(record("offline", 3, "user-1"));
    localStorage.setItem(key, badValue);
    const original = legacyValues();
    const result = await new PortalCache(site).load();
    assert.ok(result.warning);
    assert.equal(result.record, null);
    assert.deepEqual(legacyValues(), original);
  });
}

test("a stale tab's clean poll cannot erase another tab's pending changes", async () => {
  const first = new PortalCache(site);
  const second = openOtherTab();
  await Promise.all([first.load(), second.load()]);
  const draft = record("local update", 7, "user-1");
  await first.save(draft);
  await assert.rejects(second.save(record("fresh poll", 8)));
  assertRecord(await stored(), draft);
});

test("an older poll cannot make the cross-tab revision regress", async () => {
  const first = new PortalCache(site);
  const second = openOtherTab();
  await Promise.all([first.load(), second.load()]);
  const latest = record("newer", 20);
  await first.save(latest);
  await assert.rejects(second.save(record("older", 19)));
  assertRecord(await stored(), latest);
});

test("an aborted discard preserves the previous snapshot and any legacy copy", async (t) => {
  const draft = record("pending", 7, "user-1");
  const cache = new PortalCache(site);
  await cache.load();
  await cache.save(draft);
  seedLegacy(draft);
  const original = legacyValues();
  abortWrites(t);
  await assert.rejects(clearPortalCache(site));
  assertRecord(await stored(), draft);
  assert.deepEqual(legacyValues(), original);
});

test("discard while IndexedDB is disabled prevents draft replay after access returns", async (t) => {
  t.mock.method(console, "warn", () => {});
  const cache = new PortalCache(site);
  await cache.load();
  await cache.save(record("pending", 2, "user-2"));
  const failure = t.mock.method(indexedDB, "open", () => { throw new DOMException("Denied", "SecurityError"); });
  await clearPortalCache(site, 29);
  assert.equal((await openOtherTab().load()).record, null);
  failure.mock.restore();
  assert.equal((await openOtherTab().load()).record, null);
  assert.equal(await stored(), undefined);
  assert.equal(await cache.canResumeDraft(), false);
});

test("a failed clean write cannot delete another tab's more recent draft", async () => {
  const first = new PortalCache(site);
  await first.load();
  await first.save(record("old draft", 15, "user-1"));
  const second = openOtherTab();
  await second.load();
  const newer = record("latest draft", 15, "user-1");
  await second.save(newer);
  assert.equal(await first.canResumeDraft(), false);
  await assert.rejects(first.save(record("old draft confirmed", 16), true));
  assertRecord(await stored(), newer);
});

test("site discard fences stale tabs and keeps other sites intact", async () => {
  const stale = openOtherTab();
  const unaffected = new PortalCache(other);
  await Promise.all([stale.load(), unaffected.load()]);
  const draft = record("draft to discard", 7, "user-1");
  const keep = record("different site", 18, "user-2");
  await Promise.all([stale.save(draft), unaffected.save(keep)]);
  seedLegacy(draft);
  await clearPortalCache(site);
  await assert.rejects(stale.save(draft));
  assert.deepEqual(legacyValues(), [null, null, null]);
  assert.equal((await new PortalCache(site).load()).record, null);
  assertRecord(await stored(other), keep);
});
