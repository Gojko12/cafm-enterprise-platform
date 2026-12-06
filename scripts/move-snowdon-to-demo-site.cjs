#!/usr/bin/env node
// V128 (Section 177): one-off move of the Snowdon Towers showcase building S01-BL-2
// from production site 02-ESOC into the dedicated demo site 03-DEMO.
//
//   node scripts\move-snowdon-to-demo-site.cjs            -> DRY-RUN (default; writes NOTHING)
//   node scripts\move-snowdon-to-demo-site.cjs --apply    -> backups + saves both sites via the API
//
// Live mode reads/writes https://cafm-enterprise-platform.onrender.com/api/cafm-state
// (override with CAFM_STATE_API); the token comes from CAFM_SYNC_TOKEN or argv[2] and is
// never stored. Offline rehearsal mode:
//   node scripts\move-snowdon-to-demo-site.cjs --apply --state-file <02-ESOC-envelope.json>
//       [--demo-file <03-DEMO-envelope.json>] --out-dir <dir> --backup-dir <dir>
// writes the two resulting envelopes into --out-dir instead of POSTing.
//
// Preflight (apply only): timestamped backups of BOTH site states are written before any
// write. Idempotent: a second run finds nothing referencing S01-BL-2 in 02-ESOC and exits
// without writing. The seed signature (which entities are regenerable in 03-DEMO) comes
// from apps/web-portal/lib/snowdon-seed.ts, bundled at runtime with esbuild into a temp
// file outside the repo - the script itself stays plain CJS.
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const http = require("node:http");

const REPO = path.resolve(__dirname, "..");
const SOURCE_SITE = "02-ESOC";
const DEMO_SITE = "03-DEMO";
const BUILDING = "S01-BL-2";
const API = process.env.CAFM_STATE_API || "https://cafm-enterprise-platform.onrender.com/api/cafm-state";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const opt = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const STATE_FILE = opt("--state-file");
const DEMO_FILE = opt("--demo-file");
const OUT_DIR = opt("--out-dir");
const BACKUP_DIR = opt("--backup-dir") || path.resolve(REPO, "..", "cafm-state-backups", `snowdon-move-${new Date().toISOString().replace(/[:.]/g, "-")}`);
const token = (process.env.CAFM_SYNC_TOKEN || (args.length && !args[0].startsWith("--") ? args[0] : "") || "").trim();

function httpJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    // V131: protocol-aware so the mandatory local rehearsal can point CAFM_STATE_API
    // at a plain-HTTP local web-portal (https in production, unchanged).
    const transport = url.startsWith("https:") ? https : http;
    const req = transport.request(url, { timeout: 240000, ...options }, (res) => {
      let data = "";
      res.on("data", (c) => (data += c));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

async function apiGet(site) {
  const headers = { "X-CAFM-Site-Id": site, "X-CAFM-Person": "Gregor", "X-CAFM-Actor-Id": "gregor.adf" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await httpJson(API, { headers });
  if (res.status !== 200) throw new Error(`GET ${site} -> HTTP ${res.status}: ${res.body.slice(0, 200)}`);
  return JSON.parse(res.body);
}

async function apiPost(site, revision, state) {
  const headers = { "X-CAFM-Site-Id": site, "X-CAFM-Person": "Gregor", "X-CAFM-Actor-Id": "gregor.adf", "Content-Type": "application/json" };
  if (token) headers.Authorization = `Bearer ${token}`;
  const res = await httpJson(API, { method: "POST", headers, body: JSON.stringify({ revision, state }) });
  let body = null;
  try { body = JSON.parse(res.body); } catch { /* non-JSON error body */ }
  if (res.status !== 200) {
    // The 400 body carries zod `details` (exact failing fields) - keep them in the error.
    const details = body && Array.isArray(body.details) ? ` | ${JSON.stringify(body.details).slice(0, 800)}` : "";
    const err = new Error(`POST ${site} -> HTTP ${res.status}: ${(body && body.error) || res.body.slice(0, 200)}${details}`);
    err.status = res.status;
    throw err;
  }
  return body;
}

// ---------------------------------------------------------------------------
// Seed helper: bundle the web-portal seed modules with esbuild into os.tmpdir()
// (nothing is written into the repo) and require the bundle.
// ---------------------------------------------------------------------------
function loadSeedHelper() {
  const pnpmDir = path.join(REPO, "node_modules", ".pnpm");
  let esbuildDir = null;
  try {
    for (const entry of fs.readdirSync(pnpmDir)) {
      if (entry.startsWith("esbuild@")) {
        const candidate = path.join(pnpmDir, entry, "node_modules", "esbuild");
        if (fs.existsSync(candidate)) { esbuildDir = candidate; break; }
      }
    }
  } catch { /* fall through to plain require */ }
  const esbuild = esbuildDir ? require(esbuildDir) : require("esbuild");
  const entry = path.join(os.tmpdir(), `cafm-v128-seed-entry-${process.pid}.cjs`);
  const out = path.join(os.tmpdir(), `cafm-v128-seed-bundle-${process.pid}.cjs`);
  fs.writeFileSync(entry, [
    `const sig = require(${JSON.stringify(path.join(REPO, "apps/web-portal/lib/snowdon-seed.ts"))});`,
    `const demo = require(${JSON.stringify(path.join(REPO, "apps/web-portal/lib/demo-seed.ts"))});`,
    `module.exports = { SNOWDON_SEED_SIGNATURE: sig.SNOWDON_SEED_SIGNATURE, SNOWDON_BUILDING_ID: sig.SNOWDON_BUILDING_ID, seedSiteData: demo.seedSiteData, seedData: demo.seedData, scopeData: demo.scopeData, withAccessProfileDefaults: demo.withAccessProfileDefaults, stripSnowdonSeedFromSource: sig.stripSnowdonSeedFromSource, removeSnowdonShowcase: sig.removeSnowdonShowcase };`,
    "",
  ].join("\n"));
  esbuild.buildSync({
    entryPoints: [entry],
    bundle: true,
    platform: "node",
    format: "cjs",
    outfile: out,
    absWorkingDir: path.join(REPO, "apps", "web-portal"),
    alias: { "@": path.join(REPO, "apps", "web-portal") },
    logLevel: "silent",
  });
  const helper = require(out);
  fs.rmSync(entry, { force: true });
  fs.rmSync(out, { force: true });
  return helper;
}

// ---------------------------------------------------------------------------
// Extraction: everything in the 02-ESOC state that references S01-BL-2.
// ---------------------------------------------------------------------------
function extractSnowdon(state, signature) {
  const bl = signature.buildingId;
  const globalIds = new Set(signature.assetGlobalIds);
  const moved = {}; // collection -> entries moved to 03-DEMO
  const take = (name, arr, pred) => { moved[name] = (arr ?? []).filter(pred); return moved[name]; };
  const has = (v) => v === bl || (Array.isArray(v) && v.includes(bl)) || (typeof v === "string" && v.includes(`"${bl}"`));
  const refJson = (item) => JSON.stringify(item).includes(`"${bl}"`);

  take("buildings", state.buildings, (b) => b.bl_id === bl && b.SiteId === SOURCE_SITE);
  take("floors", state.floors, (f) => f.bl_id === bl && f.SiteId === SOURCE_SITE);
  const rooms = take("rooms", state.rooms, (r) => r.bl_id === bl && r.SiteId === SOURCE_SITE);
  const roomCodes = new Set(rooms.map((r) => String(r.RoomCode)));
  const floorNames = new Set(moved.floors.map((f) => f.LevelName));
  take("equipment", state.equipment, (e) => e.bl_id === bl && e.SiteId === SOURCE_SITE);
  const eqCodes = new Set(moved.equipment.map((e) => String(e.EquipmentCode)));
  take("desks", state.desks, (d) => d.SiteId === SOURCE_SITE && (d.bl_id === bl || (roomCodes.has(String(d.RoomCode)) && floorNames.has(d.LevelName)) || refJson(d)));
  take("workRequests", state.workRequests, (w) => w.SiteId === SOURCE_SITE && (w.bl_id === bl || String(w.ProblemLocation ?? "").startsWith(bl)));
  // V131 (Section 180): terminal PMs (100% Closed / 27% Cancelled) are PINNED to their site by
  // the route's governance (validateGovernance in lib/wr-governance.ts) - removing one from a
  // state is a 403 ("terminal... administrator") and creating a new terminal PM in another
  // site is a 403 as well. They therefore STAY in 02-ESOC, deep-equal and untouched; only the
  // non-terminal WRs move to 03-DEMO.
  const pinnedWrs = (moved.workRequests ?? []).filter((w) => w.WR_Type === "PM" && (w.Percentage === 100 || w.Percentage === 27));
  moved._pinnedTerminalWrs = pinnedWrs.map((w) => w.WR_ID);
  if (pinnedWrs.length) console.log(`  pinned terminal PMs staying in ${SOURCE_SITE} (governance-frozen): ${moved._pinnedTerminalWrs.join(", ")}`);
  moved.workRequests = (moved.workRequests ?? []).filter((w) => !pinnedWrs.includes(w));
  take("deletedWorkRequests", state.deletedWorkRequests, (w) => w.SiteId === SOURCE_SITE && (w.bl_id === bl || refJson(w)));
  take("locationFreezes", state.locationFreezes, (f) => f.siteId === SOURCE_SITE && has(f.buildingId));
  take("schedules", state.schedules, (o) => eqCodes.has(String(o.equipmentCode ?? ""))
    || (String(o.targetKey ?? "").startsWith("EQ:") && eqCodes.has(String(o.targetKey).slice(3)))
    || (roomCodes.has(String(o.roomCode ?? "")) && floorNames.has(o.levelName))
    || refJson(o));
  take("missionEvents", state.missionEvents, (m) => m.siteId === SOURCE_SITE && has(m.buildingIds));
  take("cifmPeople", state.cifmPeople, (p) => p.stationedSiteId === SOURCE_SITE && (p.stationedBuildingId === bl || refJson(p)));
  take("onboardingRequests", state.onboardingRequests, (o) => o.stationedSiteId === SOURCE_SITE && (o.stationedBuildingId === bl || refJson(o)));
  take("auditCampaigns", state.auditCampaigns, (a) => a.siteId === SOURCE_SITE && has(a.buildingIds));
  take("auditFindings", state.auditFindings, (a) => a.siteId === SOURCE_SITE && (a.buildingId === bl || refJson(a)));
  take("auditInspections", state.auditInspections, (a) => a.siteId === SOURCE_SITE && (a.buildingId === bl || refJson(a)));
  // V131 (Section 180): the route validates auditFindings/auditInspections/auditImports per
  // site - campaignId must exist among the auditCampaigns of the SAME state. A campaign that
  // also covers other buildings therefore STAYS in 02-ESOC (buildingIds minus S01-BL-2, see
  // stripMoved) and is COPIED into 03-DEMO under the same id; only a Snowdon-only campaign
  // moves entirely, cascading ALL of its findings/inspections/imports with it.
  const fullyMovedCampIds = new Set((moved.auditCampaigns ?? [])
    .filter((c) => (c.buildingIds ?? []).every((b) => b === bl))
    .map((c) => c.id));
  moved._splitCampaigns = (moved.auditCampaigns ?? [])
    .filter((c) => !fullyMovedCampIds.has(c.id))
    .map((c) => ({ ...c, siteId: DEMO_SITE, buildingIds: [bl], selectedEquipmentIds: (c.selectedEquipmentIds ?? []).filter((e) => eqCodes.has(String(e))) }));
  moved.auditCampaigns = (moved.auditCampaigns ?? []).filter((c) => fullyMovedCampIds.has(c.id));
  const cascade = (item) => fullyMovedCampIds.has(item.campaignId);
  moved.auditFindings = [...new Set([...(moved.auditFindings ?? []), ...(state.auditFindings ?? []).filter((a) => a.siteId === SOURCE_SITE && cascade(a))])];
  moved.auditInspections = [...new Set([...(moved.auditInspections ?? []), ...(state.auditInspections ?? []).filter((a) => a.siteId === SOURCE_SITE && cascade(a))])];
  take("auditImports", state.auditImports, (a) => a.siteId === SOURCE_SITE && (cascade(a) || refJson(a)));
  // auditAssurance.equipmentInspections sheets that reference the moved building/equipment (or
  // a fully moved campaign) move too; auditAssurance is an object, handled in strip/merge.
  moved._movedAaSheets = (state.auditAssurance?.equipmentInspections ?? [])
    .filter((s) => s.siteId === SOURCE_SITE && (s.buildingId === bl || eqCodes.has(String(s.equipmentId ?? "")) || cascade(s)));
  // Generic sweep over any remaining array collection: move entries that name the building.
  const handled = new Set(["buildings", "floors", "rooms", "equipment", "desks", "workRequests", "deletedWorkRequests", "locationFreezes", "schedules", "missionEvents", "cifmPeople", "onboardingRequests", "auditCampaigns", "auditFindings", "auditInspections", "auditImports", "users", "userAccessProfiles", "roleDefinitions", "craftspeople", "siteRoleAssignments", "tradeRoleMappings", "siteRoleMappings"]);
  for (const key of Object.keys(state)) {
    if (handled.has(key) || !Array.isArray(state[key])) continue;
    const hits = state[key].filter((item) => item && typeof item === "object" && refJson(item));
    if (hits.length) moved[key] = hits;
  }
  // bimElementLinks is an object keyed "<buildingId>:<globalId>".
  const links = state.bimElementLinks ?? {};
  moved.bimElementLinks = Object.fromEntries(Object.entries(links).filter(([k]) => k.startsWith(`${bl}:`)));

  // V128: the exact seed signature is NOT moved - it is stripped from 02-ESOC (see
  // stripSnowdonSeedFromSource) and regenerated in 03-DEMO by the retargeted seed with
  // clean IFC-bound room codes. Only the remainder (legacy rooms/assets/WRs/freezes/
  // schedules/links plus referencing entries) is moved by this script.
  const seedAssetCodes = new Set((state.equipment ?? [])
    .filter((e) => e.SiteId === SOURCE_SITE && e.bimGlobalId && globalIds.has(e.bimGlobalId))
    .map((e) => String(e.EquipmentCode)));
  const seedRoomRemap = new Map();
  for (const r of state.rooms ?? []) {
    if (r.bl_id !== bl || r.SiteId !== SOURCE_SITE) continue;
    const sigRoom = signature.rooms.find((s) => s.name === r.Name && s.level === r.LevelName);
    if (sigRoom && String(r.RoomCode) !== sigRoom.code) seedRoomRemap.set(String(r.RoomCode), sigRoom.code);
  }
  const remapRooms = (item) => {
    const out = { ...item };
    for (const key of ["RoomCode", "roomId", "stationedRoomId", "roomCode"]) {
      if (out[key] !== undefined && seedRoomRemap.has(String(out[key]))) out[key] = seedRoomRemap.get(String(out[key]));
    }
    return out;
  };
  const isSigRoom = (r) => r.bl_id === bl && r.SiteId === SOURCE_SITE
    && signature.rooms.some((s) => s.code === String(r.RoomCode) || (s.name === r.Name && s.level === r.LevelName));
  moved.rooms = moved.rooms.filter((r) => !isSigRoom(r));
  moved.floors = moved.floors.filter((f) => !signature.floorNames.includes(f.LevelName));
  moved.equipment = moved.equipment.filter((e) => !(e.bimGlobalId && globalIds.has(e.bimGlobalId)));
  moved.workRequests = moved.workRequests.filter((w) => !signature.wrIds.includes(w.WR_ID));
  moved.deletedWorkRequests = (moved.deletedWorkRequests ?? []).filter((w) => !signature.wrIds.includes(w.WR_ID));
  moved.locationFreezes = moved.locationFreezes.filter((f) => f.id !== signature.freezeId);
  moved.schedules = moved.schedules.filter((o) => !seedAssetCodes.has(String(o.equipmentCode ?? ""))
    && !(String(o.targetKey ?? "").startsWith("EQ:") && seedAssetCodes.has(String(o.targetKey).slice(3))));
  moved.bimElementLinks = Object.fromEntries(Object.entries(moved.bimElementLinks).filter(([k]) => !globalIds.has(k.slice(bl.length + 1))));
  moved._linkKeysAll = Object.keys(moved.bimElementLinks);
  // NOTE: `moved` keeps the ORIGINAL object references so stripMoved can remove them
  // by identity; the remap is applied to clones at merge time (mergeIntoDemo).
  moved._seedRoomRemap = Object.fromEntries(seedRoomRemap);
  // PM blueprints are COPIED (not moved - 02-ESOC keeps its own): the ones referenced
  // by moved schedules (validation: migratePmState needs the blueprint present) plus
  // the active Mechanical ones the retargeted seed picks for its PM orders.
  const movedSchedCodes = new Set((moved.schedules ?? []).map((o) => String(o.ChecklistCode ?? o.blueprintId ?? "")).filter(Boolean));
  moved._copiedBlueprints = (state.blueprints ?? []).filter((b) => b.SiteId === SOURCE_SITE
    && (movedSchedCodes.has(String(b.ChecklistCode)) || (b.IsActive && b.blueprintMode !== "family_ladder" && b.TradeId === "Mechanical")));
  return moved;
}

function retarget(entry) {
  const out = { ...entry };
  for (const key of ["SiteId", "siteId", "stationedSiteId"]) if (typeof out[key] === "string") out[key] = DEMO_SITE;
  return out;
}

function stripMoved(state, moved) {
  const clone = { ...state };
  for (const [key, entries] of Object.entries(moved)) {
    if (key === "bimElementLinks" || key === "_linkKeysAll") continue;
    if (!Array.isArray(state[key])) continue;
    const movedSet = new Set(entries);
    clone[key] = state[key].filter((item) => !movedSet.has(item));
  }
  const links = { ...(state.bimElementLinks ?? {}) };
  for (const k of moved._linkKeysAll ?? []) delete links[k];
  clone.bimElementLinks = links;
  // V131 (Section 180): auditAssurance is an object, not an array - remove the moved sheets.
  if (moved._movedAaSheets?.length && clone.auditAssurance) {
    const gone = new Set(moved._movedAaSheets);
    clone.auditAssurance = { ...clone.auditAssurance, equipmentInspections: (clone.auditAssurance.equipmentInspections ?? []).filter((s) => !gone.has(s)) };
  }
  // V131 (Section 180): split audit campaigns STAY in the source with S01-BL-2 removed from
  // buildingIds (the demo gets its own copy under the same id via moved._splitCampaigns).
  if (moved._splitCampaigns?.length) {
    const splitIds = new Set(moved._splitCampaigns.map((c) => c.id));
    clone.auditCampaigns = (clone.auditCampaigns ?? []).map((c) => splitIds.has(c.id)
      ? { ...c, buildingIds: (c.buildingIds ?? []).filter((b) => b !== BUILDING) }
      : c);
  }
  return clone;
}

function mergeIntoDemo(demo, moved) {
  const out = { ...demo };
  const remap = moved._seedRoomRemap ?? {};
  const retargetMoved = (item) => {
    const out = retarget(item);
    for (const key of ["RoomCode", "roomId", "stationedRoomId", "roomCode"]) {
      if (out[key] !== undefined && remap[String(out[key])]) out[key] = remap[String(out[key])];
    }
    return out;
  };
  const keyOf = (item) => JSON.stringify([item.WR_ID ?? item.EquipmentCode ?? item.id ?? item.ScheduleId ?? item.QueueId ?? [item.bl_id, item.RoomCode, item.LevelName].join("|"), item.SiteId ?? item.siteId]);
  const arrays = ["buildings", "floors", "rooms", "equipment", "desks", "workRequests", "deletedWorkRequests", "locationFreezes", "schedules", "missionEvents", "cifmPeople", "onboardingRequests", "auditCampaigns", "auditFindings", "auditInspections"];
  for (const key of arrays) {
    const existing = out[key] ?? [];
    const existingKeys = new Set(existing.map(keyOf));
    const add = (moved[key] ?? []).map(retargetMoved).filter((item) => !existingKeys.has(keyOf(item)));
    out[key] = [...existing, ...add];
  }
  for (const key of Object.keys(moved)) {
    // Internal markers (_linkKeysAll/_seedRoomRemap/_copiedBlueprints/_splitCampaigns/
    // _movedAaSheets) must never leak into the POSTed state: the server state schema is
    // strict and rejects unknown keys.
    if (arrays.includes(key) || key === "bimElementLinks" || key.startsWith("_")) continue;
    if (Array.isArray(moved[key])) out[key] = [...(out[key] ?? []), ...moved[key].map(retargetMoved)];
  }
  // V131 (Section 180): demo-side copies of split audit campaigns (same id, Snowdon-only,
  // equipment list filtered to what actually moves) so the moved findings/inspections keep a
  // valid campaignId on the demo side. Idempotent via the existing-id check.
  const splitCamps = (moved._splitCampaigns ?? []).filter((c) => !(out.auditCampaigns ?? []).some((x) => x.id === c.id));
  if (splitCamps.length) out.auditCampaigns = [...(out.auditCampaigns ?? []), ...splitCamps];
  if (moved._movedAaSheets?.length) {
    const existingSheetIds = new Set((out.auditAssurance?.equipmentInspections ?? []).map((s) => s.id));
    out.auditAssurance = {
      ...(out.auditAssurance ?? {}),
      equipmentInspections: [...(out.auditAssurance?.equipmentInspections ?? []), ...moved._movedAaSheets.map(retargetMoved).filter((s) => !existingSheetIds.has(s.id))],
    };
  }
  out.bimElementLinks = { ...(out.bimElementLinks ?? {}), ...Object.fromEntries(Object.entries(moved.bimElementLinks ?? {}).map(([k, v]) => [k, { ...v, buildingId: BUILDING }])) };
  // copied (not moved) collections: present in BOTH states
  const existingBp = new Set((out.blueprints ?? []).map((b) => String(b.ChecklistCode)));
  out.blueprints = [...(out.blueprints ?? []), ...(moved._copiedBlueprints ?? []).map(retarget).filter((b) => !existingBp.has(String(b.ChecklistCode)))];
  out.sites = [...new Set([...(out.sites ?? []), DEMO_SITE])];
  return out;
}

// V131 (Section 180): the copied PM blueprints keep 02-ESOC's CB codes, and the
// route's blueprint guard 409s on any CB-xxxx prefix existing at another site -
// while 02-ESOC must RETAIN its blueprints. So each copied blueprint gets a NEW
// sequential CB number above the GLOBAL max (all platform sites), keeping the
// suffix after char 7, and every exact string reference in the demo state is remapped.
function renumberCopiedBlueprints(demoState, moved, globalMaxCb) {
  const remap = new Map();
  let next = globalMaxCb + 1;
  for (const bp of moved._copiedBlueprints ?? []) {
    const old = String(bp.ChecklistCode);
    if (!/^CB-\d{4}-/.test(old)) continue;
    if (next > 9999) throw new Error("CB 4-digit cap (9999) reached; cannot allocate new blueprint numbers.");
    remap.set(old, `CB-${String(next).padStart(4, "0")}${old.slice(7)}`);
    next++;
  }
  if (!remap.size) return demoState;
  const remapDeep = (v) => {
    if (typeof v === "string") return remap.get(v) ?? v;
    if (Array.isArray(v)) return v.map(remapDeep);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => [remap.get(k) ?? k, remapDeep(val)]));
    return v;
  };
  const out = remapDeep(demoState);
  console.log(`Renumbered ${remap.size} copied blueprint(s) above global max CB-${String(globalMaxCb).padStart(4, "0")}: ${[...remap.entries()].map(([o, n]) => `${o}->${n}`).join(", ")}`);
  return out;
}

// V131 (Section 180): the route 409s on any PMS ScheduleId that exists at ANOTHER site
// (and is not already in this site's stored state). The 03-DEMO seed allocates its showcase
// PM orders from the demo's own low watermark, which collides with 02-ESOC's remaining
// orders - so every demo schedule id that exists at another site gets a fresh id above the
// global max, remapped deep (WR links, suppressions, etc. reference the id as a string).
function renumberCollidingSchedules(demoState, demoExistingIds, otherScheduleIds) {
  const numeric = (id) => { const n = Number(String(id).replace(/^0+/, "")); return Number.isFinite(n) && n > 0 ? n : null; };
  let max = Number(demoState.pmsOrderHighWatermark ?? 0);
  for (const id of [...demoExistingIds, ...otherScheduleIds]) { const n = numeric(id); if (n !== null) max = Math.max(max, n); }
  const remap = new Map();
  let next = max + 1;
  for (const order of demoState.schedules ?? []) {
    const id = String(order.ScheduleId);
    if (otherScheduleIds.has(id) && !demoExistingIds.has(id)) {
      remap.set(id, String(next).padStart(5, "0"));
      next++;
    }
  }
  if (!remap.size) return demoState;
  const remapDeep = (v) => {
    if (typeof v === "string") return remap.get(v) ?? v;
    if (Array.isArray(v)) return v.map(remapDeep);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, val]) => [remap.get(k) ?? k, remapDeep(val)]));
    return v;
  };
  const out = remapDeep(demoState);
  out.pmsOrderHighWatermark = Math.max(Number(out.pmsOrderHighWatermark ?? 0), next - 1);
  console.log(`Renumbered ${remap.size} PMS order(s) colliding across sites above global max: ${[...remap.entries()].map(([o, n]) => `${o}->${n}`).join(", ")}`);
  return out;
}

// ScheduleIds stored at every OTHER site. Live mode reads the platform sites; the source
// site contributes its POST-STRIP state (the strip is POSTed first, so at demo-POST time the
// stored source no longer holds the moved ids). Offline mode uses the loaded files only.
async function collectOtherScheduleIds(strippedSourceState, extraStates) {
  const ids = new Set((strippedSourceState?.schedules ?? []).map((o) => String(o.ScheduleId)));
  if (!STATE_FILE) {
    for (const site of ["01-ESTEC", "03-HQ", "04-ESRIN", "05-ESAC"]) {
      try { const env = await apiGet(site); (env.state?.schedules ?? []).forEach((o) => ids.add(String(o.ScheduleId))); } catch { /* site not bootstrapped */ }
    }
  }
  for (const s of extraStates ?? []) (s?.schedules ?? []).forEach((o) => ids.add(String(o.ScheduleId)));
  return ids;
}

// Global max CB number across every platform site (guards compare per prefix).
async function computeGlobalMaxCb(extraStates) {
  let max = 0;
  const scan = (state) => {
    for (const bp of state?.blueprints ?? []) {
      const m = /^CB-(\d{4})-/.exec(String(bp.ChecklistCode ?? ""));
      if (m) max = Math.max(max, Number(m[1]));
    }
    max = Math.max(max, Number(state?.blueprintHighWatermark ?? 0));
  };
  for (const state of extraStates) scan(state);
  if (!STATE_FILE) {
    for (const site of ["01-ESTEC", "02-ESOC", "03-HQ", "04-ESRIN", "05-ESAC", DEMO_SITE]) {
      try { const env = await apiGet(site); scan(env.state); } catch { /* site not bootstrapped */ }
    }
  }
  return max;
}

function countRefs(state, bl) {
  let n = 0;
  const perKey = {};
  const scan = (v, key) => {
    if (!v) return;
    if (typeof v === "string") { if (v.includes(bl)) { n++; perKey[key] = (perKey[key] ?? 0) + 1; } return; }
    if (Array.isArray(v)) { v.forEach((item, i) => scan(item, `${key}[${i}]`)); return; }
    if (typeof v === "object") { for (const [k, val] of Object.entries(v)) { if (k.includes(bl)) { n++; perKey[`${key}.${k}(key)`] = (perKey[`${key}.${k}(key)`] ?? 0) + 1; } scan(val, `${key}.${k}`); } }
  };
  scan(state, "state");
  countRefs.perKey = perKey;
  return n;
}

function printInventory(moved) {
  for (const [key, entries] of Object.entries(moved)) {
    if (key.startsWith("_")) continue;
    if (key === "bimElementLinks") { console.log(`  bimElementLinks: ${Object.keys(entries).length} -> ${Object.keys(entries).join(", ")}`); continue; }
    const ids = entries.map((e) => e.WR_ID ?? e.EquipmentCode ?? e.id ?? e.ScheduleId ?? `${e.bl_id ?? ""}/${e.RoomCode ?? e.roomCode ?? ""}/${e.LevelName ?? e.levelName ?? ""}`).join(", ");
    console.log(`  ${key}: ${entries.length}${ids ? " -> " + ids.slice(0, 400) : ""}`);
  }
}

(async () => {
  const helper = loadSeedHelper();
  const signature = helper.SNOWDON_SEED_SIGNATURE;
  console.log(`V128 move: ${BUILDING} (${SOURCE_SITE} -> ${DEMO_SITE}) | mode: ${APPLY ? "APPLY" : "DRY-RUN"}${STATE_FILE ? " | offline state file" : ""}`);

  // 1) Load both envelopes (API or files).
  const esoc = STATE_FILE ? JSON.parse(fs.readFileSync(STATE_FILE, "utf8")) : await apiGet(SOURCE_SITE);
  let demo = null;
  if (DEMO_FILE) { try { demo = JSON.parse(fs.readFileSync(DEMO_FILE, "utf8")); } catch { demo = null; } }
  else if (!STATE_FILE) demo = await apiGet(DEMO_SITE);
  const esocState = esoc.state;
  if (!esocState) throw new Error(`02-ESOC state is null - nothing to read.`);
  console.log(`02-ESOC revision ${esoc.revision}; 03-DEMO ${demo && demo.state ? `revision ${demo.revision}` : "not bootstrapped yet"}`);

  // 2) Extract.
  const moved = extractSnowdon(esocState, signature);
  const total = Object.entries(moved).filter(([k]) => !k.startsWith("_")).reduce((n, [k, v]) => n + (Array.isArray(v) ? v.length : Object.keys(v).length), 0);
  console.log(`\nExtraction inventory (${total} entries referencing ${BUILDING}):`);
  printInventory(moved);
  if (moved._splitCampaigns?.length) console.log(`  split audit campaigns (stay in ${SOURCE_SITE} minus ${BUILDING}, copied to ${DEMO_SITE} under the same id): ${moved._splitCampaigns.map((c) => c.id).join(", ")}`);
  if (total === 0) { console.log(`\nNothing references ${BUILDING} in ${SOURCE_SITE} anymore - idempotent no-op, nothing written.`); process.exit(0); }

  // 3) Build resulting states. The 03-DEMO showcase is (re)seeded AFTER merging the
  // moved legacy content, so pickShowcaseCodes avoids the legacy equipment codes and
  // the PM orders are created with the copied blueprints present.
  let demoBase = demo && demo.state ? demo.state : helper.scopeData(helper.withAccessProfileDefaults(helper.seedData(), DEMO_SITE), DEMO_SITE);
  demoBase = helper.removeSnowdonShowcase(JSON.parse(JSON.stringify(demoBase)), DEMO_SITE);
  const globalMaxCb = await computeGlobalMaxCb([esocState, demoBase]);
  // 02-ESOC loses the moved remainder AND the exact seed signature (regenerated in 03-DEMO).
  const newEsoc = helper.stripSnowdonSeedFromSource(stripMoved(esocState, moved), SOURCE_SITE);
  // V131: renumber copied blueprints (new CB numbers above the global max) BEFORE the
  // final scopeData pass, so the seed's PM orders reference the renumbered blueprint.
  const demoExistingIds = new Set((demo?.state?.schedules ?? []).map((o) => String(o.ScheduleId)));
  const otherScheduleIds = await collectOtherScheduleIds(newEsoc, [demoBase]);
  let newDemo = helper.scopeData(renumberCopiedBlueprints(mergeIntoDemo(demoBase, moved), moved, globalMaxCb), DEMO_SITE);
  // V131: PMS ids that exist at another site get fresh ids above the global max (the route
  // 409s on cross-site PMS collisions); ids already stored in 03-DEMO keep theirs.
  newDemo = renumberCollidingSchedules(newDemo, demoExistingIds, otherScheduleIds);
  const remainingRefs = countRefs(newEsoc, BUILDING);
  console.log(`\n03-DEMO bootstrap plan: ${demo && demo.state ? "existing 03-DEMO state merged" : "bootstrap via seedSiteData(\"03-DEMO\") + scopeData (incl. retargeted Snowdon seed)"}`);
  console.log(`Post-move counts: 02-ESOC rooms ${esocState.rooms.length} -> ${newEsoc.rooms.length}, equipment ${esocState.equipment.length} -> ${newEsoc.equipment.length}, WRs ${esocState.workRequests.length} -> ${newEsoc.workRequests.length}`);
  console.log(`                  03-DEMO rooms ${demoBase.rooms?.length ?? 0} -> ${newDemo.rooms.length}, equipment ${(demoBase.equipment ?? []).length} -> ${newDemo.equipment.length}, WRs ${(demoBase.workRequests ?? []).length} -> ${newDemo.workRequests.length}`);
  console.log(`Remaining "${BUILDING}" references in post-move 02-ESOC: ${remainingRefs}${moved._pinnedTerminalWrs?.length ? ` (expected: the ${moved._pinnedTerminalWrs.length} governance-pinned terminal PMs stay in ${SOURCE_SITE})` : ""}`);
  if (remainingRefs > 0) {
    const grouped = {};
    for (const [k, n] of Object.entries(countRefs.perKey ?? {})) { const root = k.split(".").slice(0, 2).join("."); grouped[root] = (grouped[root] ?? 0) + n; }
    for (const [k, n] of Object.entries(grouped).sort((a, b) => b[1] - a[1]).slice(0, 12)) console.log(`    ${k}: ${n}`);
  }

  if (!APPLY) {
    console.log("\nDRY-RUN complete - nothing written. Re-run with --apply to save both sites.");
    process.exit(0);
  }

  // 4) Preflight backups of BOTH states before any write.
  fs.mkdirSync(BACKUP_DIR, { recursive: true });
  fs.writeFileSync(path.join(BACKUP_DIR, `${SOURCE_SITE}-before-snowdon-move.json`), JSON.stringify(esoc));
  fs.writeFileSync(path.join(BACKUP_DIR, `${DEMO_SITE}-before-snowdon-move.json`), JSON.stringify(demo ?? { revision: 0, state: null }));
  console.log(`\nPreflight backups written to ${BACKUP_DIR}`);

  // 5) Save.
  if (OUT_DIR) {
    fs.mkdirSync(OUT_DIR, { recursive: true });
    fs.writeFileSync(path.join(OUT_DIR, `${SOURCE_SITE}-after-snowdon-move.json`), JSON.stringify({ revision: esoc.revision, state: newEsoc }));
    fs.writeFileSync(path.join(OUT_DIR, `${DEMO_SITE}-after-snowdon-move.json`), JSON.stringify({ revision: demo?.revision ?? 0, state: newDemo }));
    console.log(`Offline apply: resulting envelopes written to ${OUT_DIR}`);
  } else {
    // V131 (Section 180): POST the STRIPPED SOURCE FIRST, then 03-DEMO. The route's
    // cross-site guards (PMS ScheduleId, WR_ID with OriginatingWR_ID, blueprint CB
    // prefix) compare incoming ids against ALL OTHER sites, so the moved PMS numbers
    // and WRs must leave 02-ESOC before they arrive in 03-DEMO.
    let savedEsoc;
    try { savedEsoc = await apiPost(SOURCE_SITE, esoc.revision, newEsoc); }
    catch (error) {
      if (error.status !== 409) throw error;
      const fresh = await apiGet(SOURCE_SITE);
      const moved2 = extractSnowdon(fresh.state, signature);
      savedEsoc = await apiPost(SOURCE_SITE, fresh.revision, helper.stripSnowdonSeedFromSource(stripMoved(fresh.state, moved2), SOURCE_SITE));
    }
    console.log(`POST ${SOURCE_SITE} (stripped): ok, new revision ${savedEsoc.revision}`);
    try {
      const demoRev = demo?.revision ?? 0;
      let savedDemo;
      try { savedDemo = await apiPost(DEMO_SITE, demoRev, newDemo); }
      catch (error) {
        if (error.status !== 409) throw error;
        const fresh = await apiGet(DEMO_SITE);
        const freshExistingIds = new Set((fresh.state?.schedules ?? []).map((o) => String(o.ScheduleId)));
        const retryDemo = fresh.state
          ? renumberCollidingSchedules(renumberCopiedBlueprints(mergeIntoDemo(fresh.state, moved), moved, globalMaxCb), freshExistingIds, otherScheduleIds)
          : newDemo;
        savedDemo = await apiPost(DEMO_SITE, fresh.revision, retryDemo);
      }
      console.log(`POST ${DEMO_SITE}: ok, new revision ${savedDemo.revision}`);
    } catch (error) {
      // ROLLBACK: never leave the source stripped when the demo write failed.
      const fresh = await apiGet(SOURCE_SITE);
      await apiPost(SOURCE_SITE, fresh.revision, esoc.state);
      throw new Error(`POST ${DEMO_SITE} failed (${error.message}). ROLLBACK done: ${SOURCE_SITE} restored to its original content (new revision ${fresh.revision}). Nothing was lost.`);
    }
  }
  console.log(`\nDone. Verify: 02-ESOC Room Registry has no ${BUILDING}; the site selector shows ${DEMO_SITE} with the demo building, BIM model, WRs and freeze.`);
  process.exit(0);
})().catch((error) => { console.error("MOVE FAILED:", error.message); process.exit(1); });
