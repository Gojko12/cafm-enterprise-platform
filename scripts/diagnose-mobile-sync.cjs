#!/usr/bin/env node
// Read-only diagnostic for the stuck mobile sync queue: the mobile app reports
// "The portal returned invalid synchronization data." when ANY record in the
// site state fails its strict response schema (apps/mobile-app/src/lib/
// portal-sync.ts stateSchema). This script fetches the live state with the sync
// token (GET only; it never POSTs anything) and re-runs the same collection
// validations using the compiled @cafm/shared-schema package the mobile app
// itself validates with, then prints the exact records and fields that fail.
// Run from the repository root:
//   node scripts\diagnose-mobile-sync.cjs "<token>" [site]
// Token: first argument (like backup-state.cjs) or CAFM_SYNC_TOKEN in the env.
// Site defaults to 02-ESOC (change it to the site the mobile app is logged into).
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const { createRequire } = require("node:module");

const API = "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const token = (process.env.CAFM_SYNC_TOKEN || process.argv[2] || "").trim();
const site = (process.argv[3] || "02-ESOC").trim();
if (!token) {
  console.error('No token. Run: node scripts\\diagnose-mobile-sync.cjs "<token>" [site]');
  process.exit(1);
}

function getState() {
  return new Promise((resolve, reject) => {
    const req = https.request(API, { timeout: 240000, headers: { Authorization: `Bearer ${token}`, "X-CAFM-Site-Id": site } }, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => resolve({ status: res.statusCode, body: data }));
    });
    req.on("timeout", () => req.destroy(new Error("Request timed out.")));
    req.on("error", reject);
    req.end();
  });
}

function issueText(result) {
  return result.error.issues.slice(0, 3).map((issue) => `${issue.path.join(".")}: ${issue.message}`).join(" | ");
}

(async () => {
  const dist = path.join(__dirname, "..", "packages", "shared-schema", "dist", "index.js");
  if (!fs.existsSync(dist)) {
    console.error("Missing packages/shared-schema/dist; build the shared-schema package first (npm --prefix packages\\shared-schema run build).");
    process.exit(1);
  }
  const schema = await import("file:///" + dist.replace(/\\/g, "/"));
  const { z } = createRequire(dist)("zod");
  console.log(`Diagnosing site ${site} against the live API...`);
  const { status, body } = await getState();
  if (status !== 200) { console.error(`HTTP ${status}: ${body.slice(0, 300)}`); process.exit(1); }
  let parsed;
  try { parsed = JSON.parse(body); } catch { console.error("The response is not valid JSON."); process.exit(1); }
  if (typeof parsed.revision !== "number" || !Number.isInteger(parsed.revision) || parsed.revision < 0) {
    console.error(`Envelope invalid: revision=${JSON.stringify(parsed.revision)}`); process.exit(1);
  }
  if (!parsed.state || typeof parsed.state !== "object") {
    console.error(`Envelope invalid: state is ${parsed.state === null ? "null (unchanged fast path?)" : typeof parsed.state}`); process.exit(1);
  }
  const state = parsed.state;
  console.log(`revision ${parsed.revision}; collections: ${Object.keys(state).map((key) => `${key}(${Array.isArray(state[key]) ? state[key].length : "?"})`).join(", ")}`);
  const craftspeopleSchema = z.object({ id: z.string().min(1), Name: z.string().min(1), LastName: z.string(), Trade: z.string(), HourlyRate: z.number().nonnegative(), SiteId: schema.SiteIdSchema }).passthrough();
  const required = new Set(["buildings", "floors", "rooms", "equipment", "blueprints", "schedules", "workRequests"]);
  const checks = [
    ["buildings", (r) => r.bl_id, schema.BuildingSchema],
    ["floors", (r) => `${r.bl_id ?? "?"}/${r.LevelName ?? "?"}`, schema.FloorSchema],
    ["rooms", (r) => `${r.bl_id ?? "?"}/${r.LevelName ?? "?"}/${r.RoomCode ?? "?"}`, schema.RoomSchema],
    ["equipment", (r) => r.EquipmentCode ?? "?", schema.EquipmentSchema],
    ["blueprints", (r) => r.ChecklistCode ?? "?", schema.PM_ChecklistStandardSchema],
    ["schedules", (r) => r.ScheduleId ?? "?", schema.PM_ScheduleSchema],
    ["workRequests", (r) => r.WR_ID ?? "?", schema.BaseWorkRequestSchema],
    ["craftspeople", (r) => r.id ?? "?", craftspeopleSchema],
    ["suppressedPmOccurrences", (r) => `${r.siteId ?? "?"}`, schema.SuppressedPmOccurrenceSchema],
    ["blueprintAuditLog", (r) => `${r.siteId ?? "?"}/${r.blueprintCode ?? "?"}`, schema.BlueprintAuditEntrySchema],
    ["userAccessProfiles", (r) => `${r.siteId ?? "?"}/${r.personName ?? "?"}`, schema.UserAccessProfileSchema],
    ["locationFreezes", (r) => `${r.siteId ?? "?"}/${r.freezeName ?? r.name ?? "?"}`, schema.LocationFreezeSchema],
    ["stakeholderTeams", (r) => r.siteId ?? "?", schema.SiteStakeholderTeamSchema],
    ["coordinationRequirements", (r) => r.siteId ?? "?", schema.SiteCoordinationRequirementSchema],
    ["pmCoordination", (r) => r.siteId ?? "?", schema.PmCoordinationRecordSchema],
  ];
  let bad = 0;
  for (const [name, identity, validator] of checks) {
    if (state[name] === undefined) {
      console.log(`- ${name}: absent${required.has(name) ? "  <-- MOBILE REQUIRES THIS ARRAY; its absence fails every sync" : " (optional)"}`);
      if (required.has(name)) bad += 1;
      continue;
    }
    if (!Array.isArray(state[name])) {
      console.log(`- ${name}: NOT AN ARRAY (${typeof state[name]})  <-- fails every sync`);
      bad += 1;
      continue;
    }
    let failures = 0;
    for (const record of state[name]) {
      const result = validator.safeParse(record);
      if (result.success) continue;
      failures += 1;
      bad += 1;
      if (failures <= 3) console.log(`- ${name}: FAIL ${identity(record)} :: ${issueText(result)}`);
    }
    if (failures > 3) console.log(`- ${name}: ...and ${failures - 3} more failing records`);
    if (failures === 0) console.log(`- ${name}: ${state[name].length} records, all valid`);
  }
  for (const [name, identity] of [
    ["buildings", (r) => r.bl_id ?? "?"], ["floors", (r) => `${r.bl_id ?? "?"}/${r.LevelName ?? "?"}`],
    ["rooms", (r) => `${r.bl_id ?? "?"}/${r.LevelName ?? "?"}/${r.RoomCode ?? "?"}`], ["equipment", (r) => r.EquipmentCode ?? "?"],
    ["schedules", (r) => r.ScheduleId ?? "?"], ["workRequests", (r) => r.WR_ID ?? "?"],
  ]) {
    const foreign = (state[name] ?? []).filter((r) => r && r.SiteId !== site);
    if (foreign.length) {
      console.log(`- ${name}: ${foreign.length} record(s) with SiteId != ${site} (first: ${identity(foreign[0])} SiteId=${foreign[0].SiteId})  <-- fails every sync`);
      bad += foreign.length;
    }
  }
  const blueprintForeign = (state.blueprints ?? []).filter((r) => r && r.SiteId !== undefined && r.SiteId !== site);
  if (blueprintForeign.length) {
    console.log(`- blueprints: ${blueprintForeign.length} record(s) with a foreign SiteId  <-- fails every sync`);
    bad += blueprintForeign.length;
  }
  if (bad === 0) {
    console.log("All shared-schema collections pass. The mobile failure is then in the collections this script cannot import");
    console.log("(auditCampaigns, auditFindings, auditInspections, auditSettings, auditTemplates, auditAssurance), the PM-state");
    console.log("migration, or the merge of the queued WR_UPDATE payloads. Paste this whole output back into the chat.");
  } else {
    console.log(`${bad} record(s) fail the mobile app's response schema  <-- this is why the queue cannot drain.`);
    console.log("Paste this whole output back into the chat for the fix.");
  }
})().catch((error) => { console.error(error); process.exit(1); });
