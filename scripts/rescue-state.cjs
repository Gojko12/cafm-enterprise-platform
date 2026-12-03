#!/usr/bin/env node
// V89 RESCUE (MASTER_SPEC Section 139, critical open issue): the browser tab
// state grew to ~97 MB because targetKey strings in workRequests, schedules
// and suppressedPmOccurrences were replaced by huge digit runs. This script
// rebuilds every corrupted targetKey from the record's own reference fields
// (equipmentCode / EquipmentCodes / ProblemLocation / the PM schedule link),
// using exactly the pmTargetKey format from shared-schema:
//   equipment -> EQ:<code>            building -> BL:<bl_id>
//   floor     -> FL:<bl_id>|<level>   room     -> RM:<bl_id>|<level>|<room>
// A rebuilt equipment key is accepted only when the code exists in the
// state's own equipment list AND is at most 64 chars, so junk codes cannot
// sneak back in. Dry run prints a report only; --apply additionally
// downloads the current server state as a backup file, POSTs the cleaned
// state as a force-reset (the exported tab is the newest truth; governance
// is bypassed by design) and verifies the stored result afterwards.
// Usage:
//   node scripts/rescue-state.cjs 02-ESOC-cafm.json            dry run
//   node scripts/rescue-state.cjs 02-ESOC-cafm.json --apply    fix + upload
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");

const API = "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const SITE = "02-ESOC";
// V103 (Section 153): the state API requires a Bearer token once CAFM_SYNC_TOKEN
// is set on the server. Set it here in the environment (or edit this line).
const TOKEN = (process.env.CAFM_SYNC_TOKEN || "").trim();
function authHeaders() { return TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}; }
const SUSPICIOUS = 64; // every legitimate targetKey is far shorter than this
const MAX_CODE = 64; // longest acceptable equipment/location code

const file = process.argv[2];
if (!file) {
  console.error("Usage: node scripts/rescue-state.cjs <export.json> [--apply]");
  process.exit(1);
}
const apply = process.argv.includes("--apply");

function httpJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { timeout: 240000, ...options }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

const kb = (n) => `${Math.round(n / 1024)} KB`;
const trimmed = (s) => (typeof s === "string" && s.length > 90 ? `${s.slice(0, 90)}...(${s.length} chars)` : s);

console.log(`reading ${file} ...`);
const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
const state =
  parsed && typeof parsed === "object" && parsed.state && typeof parsed.state === "object" && parsed.revision !== undefined
    ? parsed.state
    : parsed;

// Reference data the rebuilt keys are verified against.
const equipment = state.equipment ?? [];
const buildings = state.buildings ?? [];
const schedules = state.schedules ?? [];
const eqCodes = new Set(equipment.map((e) => String(e.EquipmentCode ?? "")).filter(Boolean));
const goodCode = (value) => typeof value === "string" && value.length > 0 && value.length <= MAX_CODE && eqCodes.has(value);

function locKey(rec) {
  const bl = rec.bl_id;
  const level = rec.levelName ?? rec.LevelName;
  const room = rec.roomCode ?? rec.RoomCode;
  if (rec.targetType === "building" && bl) return `BL:${bl}`;
  if (rec.targetType === "floor" && bl && level) return `FL:${bl}|${level}`;
  if (rec.targetType === "room" && bl && level && room) return `RM:${bl}|${level}|${room}`;
  return null;
}

const stats = {
  corrupted: {}, // collection -> count of corrupted keys found
  byType: {}, // collection/targetType/WR_Type -> count
  fixed: {}, // collection -> count fixed
  methods: {}, // recovery method -> count
  samples: [],
  unrecoverable: [],
  distinctPrefixes: new Set(),
  corruptedBytes: 0,
};

function fixRecord(rec, where) {
  const key = rec.targetKey;
  const collection = where.split(/[\[.]/)[0];
  stats.corrupted[collection] = (stats.corrupted[collection] ?? 0) + 1;
  stats.corruptedBytes += key.length;
  stats.distinctPrefixes.add(key.slice(0, 40));
  const typeKey = `${collection}/${rec.targetType ?? "?"}/${rec.WR_Type ?? "?"}`;
  stats.byType[typeKey] = (stats.byType[typeKey] ?? 0) + 1;

  let fixed = null;
  let how = "";
  if (rec.targetType === "equipment") {
    const schedule = rec.pmsId ? schedules.find((s) => String(s.ScheduleId) === String(rec.pmsId)) : null;
    const candidates = [
      ["equipmentCode", rec.equipmentCode],
      ["EquipmentCode", rec.EquipmentCode],
      ["EquipmentCodes[0]", Array.isArray(rec.EquipmentCodes) ? rec.EquipmentCodes[0] : undefined],
      ["ProblemLocation", /^workRequest/.test(collection) ? rec.ProblemLocation : undefined],
      ["via-pmsId-schedule", schedule && Array.isArray(schedule.EquipmentCodes) ? schedule.EquipmentCodes[0] : undefined],
    ];
    const hit = candidates.find(([, value]) => goodCode(value));
    if (hit) {
      fixed = `EQ:${hit[1]}`;
      how = hit[0];
    } else {
      // Last resort: the original code is usually the start of the corrupted run.
      const digits = key.slice(key.indexOf(":") + 1);
      let best = null;
      for (const code of eqCodes) if (digits.startsWith(code) && (!best || code.length > best.length)) best = code;
      if (best && best.length <= MAX_CODE) {
        fixed = `EQ:${best}`;
        how = "prefix-of-corrupted-key";
      }
    }
  } else if (rec.targetType === "building" || rec.targetType === "floor" || rec.targetType === "room") {
    fixed = locKey(rec);
    how = "location-fields";
  }

  if (fixed) {
    stats.fixed[collection] = (stats.fixed[collection] ?? 0) + 1;
    stats.methods[how] = (stats.methods[how] ?? 0) + 1;
    if (stats.samples.length < 10) stats.samples.push(`${where}: ${trimmed(key)} -> ${fixed} (${how})`);
    rec.targetKey = fixed;
  } else {
    stats.unrecoverable.push({ where, id: rec.WR_ID ?? rec.ScheduleId ?? rec.id ?? "?", targetKey: trimmed(key) });
  }
}

function walk(value, where) {
  if (Array.isArray(value)) {
    value.forEach((item, index) => walk(item, `${where}[${index}]`));
    return;
  }
  if (value && typeof value === "object") {
    if (typeof value.targetKey === "string" && value.targetKey.length > SUSPICIOUS) fixRecord(value, where);
    for (const [field, child] of Object.entries(value)) if (field !== "targetKey") walk(child, `${where}.${field}`);
  }
}
for (const [field, value] of Object.entries(state)) walk(value, field);

// After the fix: catch any other runaway strings the first analysis may have missed.
const longStrings = [];
function scanLongStrings(value, where) {
  if (typeof value === "string") {
    if (value.length > 10000) longStrings.push({ where, length: value.length });
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item, index) => scanLongStrings(item, `${where}[${index}]`));
    return;
  }
  if (value && typeof value === "object") for (const [field, child] of Object.entries(value)) scanLongStrings(child, `${where}.${field}`);
}
for (const [field, value] of Object.entries(state)) scanLongStrings(value, field);

// The deployed Supabase cafm_save_state (SQL V62) also writes every collection
// into normalized tables with strict primary keys: workRequests and
// deletedWorkRequests by WR_ID, equipment by EquipmentCode, rooms by RoomCode
// (unique across the whole site), buildings by bl_id, floors by
// (bl_id, level_name), desks by id, fjNotifications by (wrId, recipient).
// One single duplicate in any of those keys and the database rejects the
// entire save with the 409 "State changed during save" the API reports.
// The stuck tab session can have created exactly such duplicates, so they
// are detected and resolved here, before anything is sent.
const DB_KEYS = [
  ["workRequests", (r) => r.WR_ID, "newest"],
  ["deletedWorkRequests", (r) => r.WR_ID, "newest"],
  ["equipment", (r) => r.EquipmentCode, "richest"],
  ["rooms", (r) => r.RoomCode, "richest"],
  ["buildings", (r) => r.bl_id, "richest"],
  ["floors", (r) => `${r.bl_id}|${r.LevelName ?? r.levelName}`, "richest"],
  ["desks", (r) => r.id ?? r.DeskId, "richest"],
  ["fjNotifications", (r) => `${r.wrId}|${r.recipient}`, "newest"],
];
const dedupNotes = [];
function recordStamp(row) {
  return Math.max(
    Date.parse(String(row.updatedAt ?? "")) || 0,
    Date.parse(String(row.UpdatedAt ?? "")) || 0,
    Date.parse(String(row.createdAt ?? "")) || 0,
  );
}
function recordRichness(row) {
  return Object.keys(row ?? {}).length * 1000000 + JSON.stringify(row ?? {}).length;
}
for (const [collection, keyOf, policy] of DB_KEYS) {
  const rows = state[collection];
  if (!Array.isArray(rows) || rows.length < 2) continue;
  const groups = new Map();
  rows.forEach((row, index) => {
    const key = keyOf(row);
    if (key == null || key === "") return;
    const list = groups.get(key) ?? [];
    list.push(index);
    groups.set(key, list);
  });
  for (const [key, indexes] of groups) {
    if (indexes.length < 2) continue;
    const first = JSON.stringify(rows[indexes[0]]);
    const exact = indexes.every((index) => JSON.stringify(rows[index]) === first);
    let keepIndex;
    if (exact) keepIndex = indexes[indexes.length - 1];
    else if (policy === "newest")
      keepIndex = indexes.reduce((best, index) => (recordStamp(rows[index]) > recordStamp(rows[best]) ? index : best));
    else
      keepIndex = indexes.reduce((best, index) => (recordRichness(rows[index]) > recordRichness(rows[best]) ? index : best));
    for (const index of indexes) {
      if (index !== keepIndex)
        dedupNotes.push({
          collection, key, exact, droppedIndex: index, keptIndex: keepIndex,
          droppedFields: Object.keys(rows[index] ?? {}).length, droppedBytes: JSON.stringify(rows[index] ?? {}).length,
          keptFields: Object.keys(rows[keepIndex] ?? {}).length, keptBytes: JSON.stringify(rows[keepIndex] ?? {}).length,
        });
    }
  }
}
for (const collection of [...new Set(dedupNotes.map((note) => note.collection))]) {
  const drop = new Set(dedupNotes.filter((note) => note.collection === collection).map((note) => note.droppedIndex));
  state[collection] = state[collection].filter((_, index) => !drop.has(index));
}
function remainingDbKeyViolations() {
  const found = [];
  for (const [collection, keyOf] of DB_KEYS) {
    const rows = state[collection];
    if (!Array.isArray(rows)) continue;
    const seen = new Set();
    for (const row of rows) {
      const key = keyOf(row);
      if (key == null || key === "") continue;
      if (seen.has(key)) found.push(`${collection} key "${String(key).slice(0, 60)}"`);
      seen.add(key);
    }
  }
  return [...new Set(found)];
}

// Equipment code health: long or repeated-pattern codes must not feed the rebuilt keys.
const longCodes = equipment
  .map((e) => String(e.EquipmentCode ?? ""))
  .filter((code) => code.length > 32)
  .slice(0, 5)
  .map(trimmed);

const rooms = state.rooms ?? [];
const roomsByBuilding = {};
for (const room of rooms) roomsByBuilding[room.bl_id] = (roomsByBuilding[room.bl_id] ?? 0) + 1;

console.log("");
console.log("=== RESCUE REPORT (dry run, nothing was sent) ===");
console.log(`corrupted targetKeys found: ${Object.values(stats.corrupted).reduce((a, b) => a + b, 0)} (${kb(stats.corruptedBytes)})`);
for (const [collection, count] of Object.entries(stats.corrupted)) console.log(`   ${collection}: ${count}`);
console.log(`distinct corrupted key prefixes: ${stats.distinctPrefixes.size}`);
console.log("corrupted records by type:");
for (const [type, count] of Object.entries(stats.byType)) console.log(`   ${type}: ${count}`);
console.log("fixed via:");
for (const [method, count] of Object.entries(stats.methods)) console.log(`   ${method}: ${count}`);
console.log("samples:");
for (const sample of stats.samples) console.log(`   ${sample}`);
console.log(`UNRECOVERABLE: ${stats.unrecoverable.length}`);
for (const item of stats.unrecoverable.slice(0, 20)) console.log(`   ${item.where} (id ${item.id}): ${item.targetKey}`);
console.log(`other long strings (> 10 KB) after fix: ${longStrings.length}`);
for (const item of longStrings.slice(0, 10)) console.log(`   ${item.where}: ${item.length} chars`);
console.log(`equipment codes longer than 32 chars: ${longCodes.length === 5 ? "5+" : longCodes.length}`);
for (const code of longCodes) console.log(`   ${code}`);
console.log("");
console.log("=== DUPLICATE DATABASE KEYS (each one was blocking the upload) ===");
console.log(`duplicate records resolved: ${dedupNotes.length}`);
const dedupByCollection = {};
for (const note of dedupNotes) dedupByCollection[note.collection] = (dedupByCollection[note.collection] ?? 0) + 1;
for (const [collection, count] of Object.entries(dedupByCollection)) console.log(`   ${collection}: ${count} duplicate record(s) removed`);
for (const note of dedupNotes.slice(0, 15))
  console.log(`   ${note.collection}[${note.droppedIndex}] key "${String(note.key).slice(0, 40)}" dropped (${note.exact ? "exact copy" : `${note.droppedFields} fields, ${note.droppedBytes} B`}); kept [${note.keptIndex}] (${note.keptFields} fields, ${note.keptBytes} B)`);
const remainingKeys = remainingDbKeyViolations();
console.log(`remaining duplicate database keys (must be 0): ${remainingKeys.length}`);
for (const item of remainingKeys.slice(0, 20)) console.log(`   ${item}`);
console.log("");
console.log("=== SANITY CHECKS ON THE CLEANED STATE ===");
const cleaned = JSON.stringify(state);
console.log(`cleaned state size: ${kb(Buffer.byteLength(cleaned))} (limit before upload: 32 MB)`);
console.log(`buildings: ${buildings.map((b) => b.bl_id).join(", ")}`);
console.log(`rooms per building: ${Object.entries(roomsByBuilding).map(([bl, count]) => `${bl}=${count}`).join(", ")}`);
console.log(`02-Z rooms: ${roomsByBuilding["02-Z"] ?? 0}`);
console.log(`workRequests: ${(state.workRequests ?? []).length}, schedules: ${schedules.length}, equipment: ${equipment.length}`);
console.log(`cadPlans: ${(state.cadPlans ?? []).length}, cadPlanAuditLog: ${(state.cadPlanAuditLog ?? []).length}`);

if (!apply) {
  console.log("");
  console.log("Dry run only. Run again with --apply to fix and upload once the report looks right.");
  return;
}

if (stats.unrecoverable.length > 0) {
  console.error("ABORT: some targetKeys could not be rebuilt. Nothing was sent.");
  process.exit(1);
}
if (remainingDbKeyViolations().length > 0) {
  console.error("ABORT: duplicate database keys could not be resolved. Nothing was sent.");
  process.exit(1);
}
if (Buffer.byteLength(cleaned) > 32 * 1024 * 1024) {
  console.error("ABORT: the cleaned state still exceeds 32 MB. Nothing was sent.");
  process.exit(1);
}

const dir = path.dirname(path.resolve(file));
const cleanPath = path.join(dir, `${SITE}-clean.json`);
fs.writeFileSync(cleanPath, cleaned);
console.log(``);
console.log(`cleaned state saved to ${path.basename(cleanPath)}`);

function saveState(revision, stateToSave) {
  const payload = JSON.stringify({ revision, forceReset: true, state: stateToSave });
  return httpJson(`${API}?siteId=${SITE}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CAFM-Site-Id": SITE, "X-CAFM-Person": "Rescue Script", ...authHeaders() },
    body: payload,
  });
}

async function main() {
  console.log("downloading current server state as a backup ...");
  const before = await httpJson(`${API}?siteId=${SITE}`, { headers: authHeaders() });
  if (before.status !== 200) throw new Error(`Server GET failed: ${before.status} ${before.body.slice(0, 300)}`);
  fs.writeFileSync(path.join(dir, `${SITE}-server-backup.json`), before.body);
  const server = JSON.parse(before.body);
  let revision = server.revision;
  console.log(`server revision: ${revision}, backup saved to ${SITE}-server-backup.json`);

  // Preflight: save the server's own state unchanged first. If that works, the
  // save path is healthy and we know the exact fresh revision to build on.
  console.log("preflight: saving the current server state unchanged ...");
  const preflight = await saveState(revision, server.state);
  console.log(`preflight POST status: ${preflight.status}`);
  if (preflight.status !== 200) {
    console.error(`Preflight failed, the save path itself is blocked: ${preflight.body.slice(0, 2000)}`);
    process.exit(1);
  }
  revision = JSON.parse(preflight.body).revision;
  console.log(`preflight ok, server revision is now ${revision}`);

  let attempt = 0;
  while (true) {
    attempt++;
    console.log(`uploading the cleaned state (attempt ${attempt}, base revision ${revision}) ...`);
    const posted = await saveState(revision, state);
    console.log(`POST status: ${posted.status}`);
    if (posted.status === 200) {
      const saved = JSON.parse(posted.body);
      console.log(`server accepted the state, new revision: ${saved.revision}`);
      break;
    }
    if (posted.status !== 409 || attempt >= 5) {
      console.error(`Upload failed: ${posted.body.slice(0, 2000)}`);
      process.exit(1);
    }
    console.log("revision conflict, fetching the fresh revision and retrying in 3 s ...");
    await new Promise((resolve) => setTimeout(resolve, 3000));
    const fresh = await httpJson(`${API}?siteId=${SITE}`, { headers: authHeaders() });
    if (fresh.status === 200) revision = JSON.parse(fresh.body).revision;
  }

  console.log("verifying ...");
  const after = await httpJson(`${API}?siteId=${SITE}`, { headers: authHeaders() });
  const verified = JSON.parse(after.body);
  const hasTestBuilding = (verified.state.buildings ?? []).some((b) => b.bl_id === "02-Z");
  console.log(`revision on server: ${verified.revision}`);
  console.log(`state bytes on server: ${after.headers["x-cafm-state-bytes"] ?? kb(Buffer.byteLength(after.body))}`);
  console.log(`02-Z Test Building present on server: ${hasTestBuilding ? "YES" : "NO"}`);
  console.log(`rooms on server: ${(verified.state.rooms ?? []).length}, workRequests: ${(verified.state.workRequests ?? []).length}`);
  console.log("");
  console.log("RESCUE COMPLETE. It is now safe to close the old browser tab and reload the app.");
}

main().catch((error) => {
  console.error(`RESCUE FAILED, nothing more was sent: ${error.message}`);
  process.exit(1);
});
