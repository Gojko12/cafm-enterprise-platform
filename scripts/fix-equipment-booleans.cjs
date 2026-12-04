#!/usr/bin/env node
// Data surgery for the stuck mobile sync (diagnosed 03-12-2026): equipment
// records carry IsInstallation as the STRING "false" instead of a boolean,
// because the legacy V70 SQL seed built its JSON with
// jsonb_build_object('IsInstallation', 'false', ...) - a JSON string, not a
// JSON boolean (scripts/supabase-v70-2-equipment-tree-restructure.sql). The
// server's state schema accepts anything there, but the mobile app validates
// every equipment record with EquipmentSchema, and one invalid record makes
// the whole sync response fail ("The portal returned invalid synchronization
// data."), which is why the queued WR_UPDATE items cannot drain.
// The fix follows the app's own convention (AddEquipmentModal): IsInstallation
// is derived from the hierarchy level, which also satisfies the schema
// refinement "Installation flag must match the hierarchy level".
// Safety: the untouched state JSON is saved next to the other backups BEFORE
// anything is written; after the fix every mobile-validated collection is
// re-validated with the compiled @cafm/shared-schema package, and the script
// REFUSES to POST if anything still fails. Run:
//   node scripts\fix-equipment-booleans.cjs [token] [site]
// Token: first argument or CAFM_SYNC_TOKEN; site defaults to 02-ESOC.
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const { createRequire } = require("node:module");

const API = "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const token = (process.env.CAFM_SYNC_TOKEN || process.argv[2] || "").trim();
const site = (process.argv[3] || "02-ESOC").trim();
if (!token) {
  console.error('No token. Run: node scripts\\fix-equipment-booleans.cjs "<token>" [site] (or set CAFM_SYNC_TOKEN).');
  process.exit(1);
}

function httpJson(url, options = {}) {
  return new Promise((resolve, reject) => {
    const req = https.request(url, { timeout: 240000, ...options, headers: { "X-CAFM-Site-Id": site, ...(options.headers ?? {}) } }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    if (options.body) req.write(options.body);
    req.end();
  });
}

function authHeaders() {
  return { Authorization: `Bearer ${token}` };
}

function issueText(result) {
  return result.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" | ");
}

(async () => {
  const dist = path.join(__dirname, "..", "packages", "shared-schema", "dist", "index.js");
  if (!fs.existsSync(dist)) {
    console.error("Missing packages/shared-schema/dist; build the shared-schema package first.");
    process.exit(1);
  }
  const schema = await import("file:///" + dist.replace(/\\/g, "/"));
  const { z } = createRequire(dist)("zod");
  const craftspeopleSchema = z.object({ id: z.string().min(1), Name: z.string().min(1), LastName: z.string(), Trade: z.string(), HourlyRate: z.number().nonnegative(), SiteId: schema.SiteIdSchema }).passthrough();
  const checks = [
    ["buildings", (r) => r.bl_id, schema.BuildingSchema],
    ["floors", (r) => `${r.bl_id}/${r.LevelName}`, schema.FloorSchema],
    ["rooms", (r) => `${r.bl_id}/${r.LevelName}/${r.RoomCode}`, schema.RoomSchema],
    ["equipment", (r) => r.EquipmentCode, schema.EquipmentSchema],
    ["blueprints", (r) => r.ChecklistCode, schema.PM_ChecklistStandardSchema],
    ["schedules", (r) => r.ScheduleId, schema.PM_ScheduleSchema],
    ["workRequests", (r) => r.WR_ID, schema.BaseWorkRequestSchema],
    ["craftspeople", (r) => r.id, craftspeopleSchema],
    ["suppressedPmOccurrences", (r) => r.siteId, schema.SuppressedPmOccurrenceSchema],
    ["blueprintAuditLog", (r) => `${r.siteId}/${r.blueprintCode}`, schema.BlueprintAuditEntrySchema],
    ["userAccessProfiles", (r) => `${r.siteId}/${r.personName}`, schema.UserAccessProfileSchema],
    ["locationFreezes", (r) => r.siteId, schema.LocationFreezeSchema],
    ["stakeholderTeams", (r) => r.siteId, schema.SiteStakeholderTeamSchema],
    ["coordinationRequirements", (r) => r.siteId, schema.SiteCoordinationRequirementSchema],
    ["pmCoordination", (r) => r.siteId, schema.PmCoordinationRecordSchema],
  ];
  for (let attempt = 1; attempt <= 3; attempt++) {
    console.log(`Attempt ${attempt}: GET ${site} state...`);
    const fetched = await httpJson(API, { headers: authHeaders() });
    if (fetched.status !== 200) { console.error(`GET failed: HTTP ${fetched.status}: ${fetched.body.slice(0, 200)}`); process.exit(1); }
    const envelope = JSON.parse(fetched.body);
    if (typeof envelope.revision !== "number" || !envelope.state) { console.error("Incomplete envelope (no revision/state)."); process.exit(1); }
    const state = envelope.state;
    // Fix: derive the boolean from the hierarchy level (the app's own rule).
    const changed = [];
    for (const record of state.equipment ?? []) {
      if (typeof record.IsInstallation === "boolean") continue;
      record.IsInstallation = record.HierarchyLevel === "Installation";
      changed.push(record.EquipmentCode);
    }
    console.log(`revision ${envelope.revision}; equipment records needing the fix: ${changed.length}${changed.length ? ` (first: ${changed.slice(0, 5).join(", ")})` : ""}`);
    if (changed.length === 0) { console.log("Nothing to fix; the state is already clean. Do not POST."); return; }
    // Validate EVERY mobile-validated collection before writing.
    let invalid = 0;
    for (const [name, identity, validator] of checks) {
      const rows = state[name] ?? [];
      for (const record of rows) {
        const result = validator.safeParse(record);
        if (result.success) continue;
        invalid += 1;
        if (invalid <= 5) console.log(`STILL INVALID ${name}: ${identity(record)} :: ${issueText(result)}`);
      }
    }
    if (invalid > 0) { console.error(`${invalid} record(s) still fail validation; nothing was written. Report this output.`); process.exit(1); }
    // Save the untouched original next to the other backups, before the POST.
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const outDir = path.resolve(__dirname, "..", "..", "cafm-state-backups", `surgery-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });
    const snapshot = path.join(outDir, `${site}.json`);
    fs.writeFileSync(snapshot, JSON.stringify(envelope, null, 2));
    console.log(`pre-surgery snapshot: ${snapshot} (sha256 ${crypto.createHash("sha256").update(fs.readFileSync(snapshot)).digest("hex")})`);
    // POST the corrected state with the expected revision.
    const posted = await httpJson(API, {
      method: "POST",
      headers: { ...authHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify({ revision: envelope.revision, state }),
    });
    if (posted.status === 409) { console.log("HTTP 409: the state changed during the save; retrying with a fresh read."); continue; }
    if (posted.status !== 200) { console.error(`POST failed: HTTP ${posted.status}: ${posted.body.slice(0, 300)}`); process.exit(1); }
    const saved = JSON.parse(posted.body);
    console.log(`Fixed and saved: ${changed.length} equipment records corrected; revision ${envelope.revision} -> ${saved.revision}.`);
    console.log("Next: re-run scripts\\diagnose-mobile-sync.cjs (expect all valid), then open the mobile app and tap Sync Now.");
    return;
  }
  console.error("Gave up after 3 attempts (the state kept changing during the save).");
  process.exit(1);
})().catch((error) => { console.error(error); process.exit(1); });
