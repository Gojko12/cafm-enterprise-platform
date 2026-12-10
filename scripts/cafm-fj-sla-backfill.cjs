#!/usr/bin/env node
// V151 (Section 198): backfill of missing SLA fields on existing non-terminal FJ work
// requests, using the ONE shared SLA engine from packages/shared-schema (dist).
//
//   node scripts/cafm-fj-sla-backfill.cjs report [--site 02-ESOC] [--url <api base>] [--token <t>]
//   node scripts/cafm-fj-sla-backfill.cjs apply  [--site 02-ESOC] [--url <api base>] [--token <t>] [--yes]
//
// report = READ-ONLY: fetches the live state, counts non-terminal FJs with null SLA
// fields grouped by origin evidence, writes a plan JSON and prints before-stats.
// apply = writes its own timestamped local backup first, then ONE normal revision-checked
// delta POST (retry-on-409 max 3, NO forceReset) that fills ONLY null SLA fields on FJs
// where Percentage !== 27 and Percentage !== 100 and WorkRequestStatus !== "Cancelled".
// Manually adjusted (non-null) fields are never touched; terminal/cancelled FJs never
// touched; idempotent (a second run finds no nulls and changes nothing).
//
// Token: CAFM_SYNC_TOKEN env or --token (same as backup-state.cjs / cafm-battery.mjs).
// API base: CAFM_API_BASE_URL env or --url; default = the live Render deployment.
// SLA math: the engine is machine-local; to be timezone-independent the script shifts
// the input by (siteOffset - machineOffset) so the engine always sees the site wall
// clock (Slovenia +01:00/+02:00 by EU DST on the CreatedDate month - same rule and the
// same DST limitation as the server guard, documented in MASTER_SPEC Section 198).
const fs = require("node:fs");
const path = require("node:path");
const schema = require(path.join(__dirname, "..", "packages", "shared-schema", "dist", "index.js"));
const { computeFjSla, slaStoredDate, getSiteSlaConfigFromState } = schema;

const SLA_FIELDS = ["SlaTargetLabel", "SlaStartAt", "SlaDueAt", "SlaMarginAt", "DueDate", "MarginDate", "Urgency", "UrgencyCode"];

// CLI arguments are only parsed when run as a script; requiring the module (rehearsal
// pins) skips them and just exports the internals below.
const IS_CLI = require.main === module;
const args = IS_CLI ? process.argv.slice(2) : [];
const mode = args[0] === "apply" ? "apply" : args[0] === "report" ? "report" : null;
function argValue(name) {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : undefined;
}
if (IS_CLI && !mode) {
  console.error("usage: node scripts/cafm-fj-sla-backfill.cjs <report|apply> [--site 02-ESOC] [--url <api base>] [--token <t>] [--yes]");
  process.exit(2);
}
const BASE_URL = (argValue("url") ?? process.env.CAFM_API_BASE_URL ?? "https://cafm-enterprise-platform.onrender.com").replace(/\/+$/, "");
const SITE = argValue("site") ?? process.env.CAFM_SITE_ID ?? "02-ESOC";
const TOKEN = (argValue("token") ?? process.env.CAFM_SYNC_TOKEN ?? process.env.CAFM_API_TOKEN ?? "").trim();
const ASSUME_YES = args.includes("--yes");

function endpoint() { return `${BASE_URL}/api/cafm-state?siteId=${encodeURIComponent(SITE)}`; }
function baseHeaders() {
  const headers = { "x-cafm-site-id": SITE, "X-CAFM-Actor-Id": "gregor.adf", "X-CAFM-Person": "Gregor", "X-CAFM-Client": "script" };
  if (TOKEN) headers["Authorization"] = `Bearer ${TOKEN}`;
  return headers;
}
async function apiGet() {
  const res = await fetch(endpoint(), { headers: baseHeaders() });
  const text = await res.text();
  if (res.status === 401) throw new Error("401 unauthorized: set --token or CAFM_SYNC_TOKEN.");
  let json = null;
  try { json = JSON.parse(text); } catch { /* null */ }
  return { status: res.status, json, text };
}
async function apiPost(bodyText) {
  const res = await fetch(endpoint(), { method: "POST", headers: { ...baseHeaders(), "content-type": "application/json" }, body: bodyText });
  const text = await res.text();
  if (res.status === 401) throw new Error("401 unauthorized: set --token or CAFM_SYNC_TOKEN.");
  let json = null;
  try { json = JSON.parse(text); } catch { /* null */ }
  return { status: res.status, json, text };
}

// Site offset for a creation instant: EU DST (last Sunday of March .. last Sunday of
// October => +02:00, else +01:00) - identical rule to lib/server/fj-sla-guard.ts.
function siteOffsetMs(iso) {
  const created = new Date(iso);
  if (!Number.isFinite(created.getTime())) return 3600000;
  const year = created.getUTCFullYear();
  const lastSundayMarch = Date.UTC(year, 2, 31 - new Date(Date.UTC(year, 2, 31)).getUTCDay());
  const lastSundayOctober = Date.UTC(year, 9, 31 - new Date(Date.UTC(year, 9, 31)).getUTCDay());
  return created.getTime() >= lastSundayMarch && created.getTime() < lastSundayOctober ? 7200000 : 3600000;
}

// Runs the shared engine so its machine-local getters see the SITE wall clock,
// independent of the machine the script runs on.
function computeSiteLocal(config, trade, urgencyCode, createdAtIso) {
  const created = new Date(createdAtIso);
  const machineOffsetMs = -new Date().getTimezoneOffset() * 60000;
  const shiftMs = siteOffsetMs(createdAtIso) - machineOffsetMs;
  const shifted = Number.isFinite(created.getTime()) ? new Date(created.getTime() + shiftMs).toISOString() : createdAtIso;
  return computeFjSla(config, trade, urgencyCode, shifted, {});
}

const isBlank = (value) => value === null || value === undefined || value === "";
const isTerminal = (wr) => wr.Percentage === 27 || wr.Percentage === 100 || wr.WorkRequestStatus === "Cancelled";

function fillableNulls(wr) {
  if (wr.WR_Type !== "FJ" || isTerminal(wr)) return [];
  return SLA_FIELDS.filter((field) => isBlank(wr[field]));
}

function originEvidence(wr) {
  if (typeof wr.OriginatingWR_ID === "string" && wr.OriginatingWR_ID) return "follow-up (OriginatingWR_ID)";
  if (typeof wr.JobID === "string" && wr.JobID) return "created (JobID)";
  return "other";
}

// Same creation-instant rule as lib/server/fj-sla-guard.ts: trust UpdatedAt's time only
// when its date matches CreatedDate (delta re-stamps UpdatedAt to receive time).
function creationIso(wr) {
  const updated = typeof wr.UpdatedAt === "string" && wr.UpdatedAt.length >= 16 ? String(wr.UpdatedAt) : "";
  const createdDate = typeof wr.CreatedDate === "string" ? wr.CreatedDate : "";
  if (updated && createdDate && updated.slice(0, 10) === createdDate) return updated;
  if (createdDate) return `${createdDate}T12:00`;
  return updated || new Date().toISOString();
}

function fillWr(wr, config) {
  const createdAtIso = creationIso(wr);
  const trade = typeof wr.TradeName === "string" && wr.TradeName ? wr.TradeName : (typeof wr.TradeId === "string" ? wr.TradeId : "Mechanical");
  const urgencyCode = typeof wr.UrgencyCode === "string" && wr.UrgencyCode ? wr.UrgencyCode : "NORMAL";
  const sla = computeSiteLocal(config, trade, urgencyCode, createdAtIso);
  const next = { ...wr };
  if (isBlank(next.SlaTargetLabel)) next.SlaTargetLabel = sla.targetLabel;
  if (isBlank(next.SlaStartAt)) next.SlaStartAt = sla.startAt;
  if (isBlank(next.SlaDueAt)) next.SlaDueAt = sla.dueAt;
  if (isBlank(next.SlaMarginAt)) next.SlaMarginAt = sla.marginAt;
  if (isBlank(next.DueDate)) next.DueDate = slaStoredDate(sla.dueAt, sla.rule);
  if (isBlank(next.MarginDate)) next.MarginDate = slaStoredDate(sla.marginAt, sla.rule);
  if (isBlank(next.Urgency)) next.Urgency = sla.level?.label ?? urgencyCode;
  if (isBlank(next.UrgencyCode)) next.UrgencyCode = urgencyCode;
  return next;
}

function planFor(state) {
  const config = getSiteSlaConfigFromState(state, SITE);
  const fjs = (state.workRequests ?? []).filter((wr) => wr.WR_Type === "FJ");
  const groups = {};
  const toFill = [];
  for (const wr of fjs) {
    const origin = originEvidence(wr);
    groups[origin] = groups[origin] ?? { total: 0, terminalOrCancelled: 0, nullSla: 0, manualPresent: 0 };
    groups[origin].total += 1;
    if (isTerminal(wr)) { groups[origin].terminalOrCancelled += 1; continue; }
    const nulls = fillableNulls(wr);
    if (nulls.length) { groups[origin].nullSla += 1; toFill.push({ wrId: wr.WR_ID, nullFields: nulls, origin }); }
    else if (SLA_FIELDS.some((field) => !isBlank(wr[field]))) groups[origin].manualPresent += 1;
  }
  return { config, groups, toFill, filled: fjs.map((wr) => (fillableNulls(wr).length ? fillWr(wr, config) : wr)) };
}

// Test hook: when required as a module (rehearsals pin the fill math against the engine),
// export the internals instead of running the CLI.
if (!IS_CLI) {
  module.exports = { planFor, fillWr, creationIso, siteOffsetMs, computeSiteLocal, fillableNulls, isTerminal, SLA_FIELDS };
} else {
(async () => {
  console.log(`mode=${mode} site=${SITE} api=${BASE_URL} token=${TOKEN ? `${TOKEN.length} chars` : "NONE"}`);
  const st = await apiGet();
  if (st.status !== 200 || !st.json || typeof st.json.revision !== "number" || !st.json.state) {
    throw new Error(`GET failed: HTTP ${st.status}: ${String(st.text).slice(0, 200)}`);
  }
  const envelope = st.json;
  const state = envelope.state;
  const { groups, toFill } = planFor(state);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const outDir = path.resolve(__dirname, "..", "..", "cafm-state-backups", `fj-sla-backfill-${stamp}`);
  fs.mkdirSync(outDir, { recursive: true });
  const plan = {
    mode, site: SITE, api: BASE_URL, fetchedAt: new Date().toISOString(), revision: envelope.revision,
    slaFieldPolicy: "fill ONLY null fields; terminal (Percentage 27/100) and Cancelled FJs never touched; manual non-null values preserved",
    groups, toFill,
  };
  const planFile = path.join(outDir, "plan.json");
  fs.writeFileSync(planFile, JSON.stringify(plan, null, 2));
  console.log(`revision=${envelope.revision} FJ groups:`);
  for (const [origin, g] of Object.entries(groups)) console.log(`  ${origin}: total=${g.total} terminalOrCancelled=${g.terminalOrCancelled} nullSla=${g.nullSla} manualPresent=${g.manualPresent}`);
  console.log(`fillable null-SLA FJs: ${toFill.length} -> plan written to ${planFile}`);

  if (mode === "report") { console.log("report mode: read-only, nothing was POSTed."); return; }

  // apply: own timestamped backup first, then one normal revision-checked delta POST.
  const backupFile = path.join(outDir, `${SITE}-pre-backfill-rev${envelope.revision}.json`);
  fs.writeFileSync(backupFile, JSON.stringify(envelope, null, 2));
  console.log(`local backup written: ${backupFile}`);
  if (!ASSUME_YES) {
    console.error("apply requires --yes (interactive confirm is not available in this shell). Nothing was POSTed.");
    process.exit(2);
  }
  const { filled } = planFor(state);
  const changed = filled.filter((wr) => JSON.stringify(wr) !== JSON.stringify((state.workRequests ?? []).find((x) => x.WR_ID === wr.WR_ID)));
  console.log(`FJs to modify: ${changed.length} (idempotent: only null fields filled)`);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const fresh = await apiGet();
    if (fresh.status !== 200 || !fresh.json || typeof fresh.json.revision !== "number") throw new Error(`re-read failed: HTTP ${fresh.status}`);
    const rev = fresh.json.revision;
    const replanned = planFor(fresh.json.state);
    const delta = { workRequests: replanned.filled, deletedWrIds: [], collections: {} };
    const res = await apiPost(JSON.stringify({ revision: rev, delta }));
    if (res.status === 200) {
      console.log(`apply OK on revision ${rev} -> new revision ${res.json?.revision}; modified=${replanned.toFill.length}`);
      const after = await apiGet();
      const remaining = planFor(after.json.state).toFill.length;
      console.log(`idempotency check: null-SLA non-terminal FJs remaining after apply = ${remaining}`);
      return;
    }
    if (res.status === 409) { console.log(`409 on revision ${rev} (attempt ${attempt}/3): re-reading fresh base and retrying`); continue; }
    throw new Error(`POST failed: HTTP ${res.status}: ${String(res.text).slice(0, 200)}`);
  }
  throw new Error("apply did not succeed after 3 attempts.");
})().catch((error) => { console.error(`FAIL: ${error instanceof Error ? error.message : String(error)}`); process.exit(1); });
}
