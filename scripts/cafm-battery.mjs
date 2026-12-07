#!/usr/bin/env node
/**
 * scripts/cafm-battery.mjs — V135 (Section 184): the LIVE battery script (test autonomy).
 *
 * Runs against the LIVE public API (the same /api/cafm-state the clients use).
 * NO service key, NO Supabase access: only the shared sync token and the public
 * route. Modes, each printing exactly ONE fenced, pasteable report block:
 *
 *   node scripts/cafm-battery.mjs probe    # read-only: revision, counts, latency,
 *                                          # conditional-GET behavior, test-string search
 *   node scripts/cafm-battery.mjs battery  # tests A-E with its OWN marked records
 *   node scripts/cafm-battery.mjs clean    # deletes only the script's own records
 *
 * Config: --url (env CAFM_API_BASE_URL, default https://cafm-enterprise-platform.onrender.com),
 *         --site (env CAFM_SITE_ID, default 02-ESOC),
 *         --token (env CAFM_SYNC_TOKEN or CAFM_API_TOKEN).
 *
 * Ownership marker: every record this script creates carries
 * cafmBatteryScript = "cafm-battery-v135" and a Description starting with
 * "SCRIPT TEST", plus a strict WR_ID (2026xxxxxx) allocated in the synthetic
 * reserved range 2026990000-2026999999 (above the normal high-watermark, so it
 * never collides with real allocations and is never remapped). clean deletes
 * exactly the tagged records (and only those) via deletedWrIds. probe never writes.
 */

const MARKER_TEXT = "SCRIPT TEST";
const SCRIPT_TAG = "cafm-battery-v135";
const ACTOR_ID = "cafm-battery-script";
const ACTOR_NAME = "CAFM Test Script";

function parseArgs(argv) {
  const args = { mode: undefined, url: undefined, site: undefined, token: undefined };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--url") args.url = argv[++i];
    else if (a === "--site") args.site = argv[++i];
    else if (a === "--token") args.token = argv[++i];
    else if (!a.startsWith("--") && !args.mode) args.mode = a;
    else usageExit(`Unknown argument: ${a}`);
  }
  return args;
}

function usageExit(msg) {
  if (msg) console.error(`Error: ${msg}\n`);
  console.error("Usage: node scripts/cafm-battery.mjs <probe|battery|clean> [--url URL] [--site SITE] [--token TOKEN]");
  console.error("Env:   CAFM_API_BASE_URL (default https://cafm-enterprise-platform.onrender.com)");
  console.error("       CAFM_SITE_ID (default 02-ESOC), CAFM_SYNC_TOKEN or CAFM_API_TOKEN");
  process.exit(msg ? 2 : 0);
}

const args = parseArgs(process.argv);
if (!["probe", "battery", "clean"].includes(args.mode ?? "")) usageExit(args.mode ? `Unknown mode: ${args.mode}` : undefined);

const BASE_URL = (args.url ?? process.env.CAFM_API_BASE_URL ?? "https://cafm-enterprise-platform.onrender.com").replace(/\/+$/, "");
const SITE = args.site ?? process.env.CAFM_SITE_ID ?? "02-ESOC";
const TOKEN = args.token ?? process.env.CAFM_SYNC_TOKEN ?? process.env.CAFM_API_TOKEN ?? "";

function endpoint() {
  return `${BASE_URL}/api/cafm-state?siteId=${encodeURIComponent(SITE)}`;
}

function baseHeaders() {
  const h = {
    "x-cafm-site-id": SITE,
    "X-CAFM-Actor-Id": ACTOR_ID,
    "X-CAFM-Person": ACTOR_NAME,
    "X-CAFM-Client": "script",
  };
  if (TOKEN) h["Authorization"] = `Bearer ${TOKEN}`;
  return h;
}

async function apiGet(knownRevision) {
  const headers = baseHeaders();
  if (knownRevision !== undefined) headers["x-cafm-revision"] = String(knownRevision);
  const started = Date.now();
  const res = await fetch(endpoint(), { headers });
  const text = await res.text();
  const ms = Date.now() - started;
  let json = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  if (res.status === 401) throw new Error("401 unauthorized: set --token or CAFM_SYNC_TOKEN (the live server requires the sync token).");
  return { status: res.status, ms, bytes: Buffer.byteLength(text), json, headers: res.headers };
}

async function apiPost(bodyText) {
  const started = Date.now();
  const res = await fetch(endpoint(), {
    method: "POST",
    headers: { ...baseHeaders(), "content-type": "application/json" },
    body: bodyText,
  });
  const text = await res.text();
  const ms = Date.now() - started;
  let json = null;
  try { json = JSON.parse(text); } catch { /* leave null */ }
  if (res.status === 401) throw new Error("401 unauthorized: set --token or CAFM_SYNC_TOKEN (the live server requires the sync token).");
  return { status: res.status, ms, bytes: Buffer.byteLength(bodyText), json };
}

// Push with the client-side rebase + transient-retry loop (what every real client
// does after V134.1 / V113): always re-read the fresh base first; a 409 means
// somebody else won, so we retry on the NEW revision; a transient 503/504 or a
// fetch-level network error waits ~2 s and retries on the fresh base too (V136,
// Section 185: the concurrent-save black hole surfaces as exactly those).
// Bounds: 6 rebase attempts, plus up to 3 transient retries per push.
// The same-base detector counts any attempt that re-sends a revision that was
// already rejected — that must never happen (every retry re-reads first).
let sameBaseRetries = 0;
let transientRetries = 0;
const transientLog = [];
const rejectedRevisions = new Set();

async function pushWithRebase(makeDelta, label) {
  let transient = 0;
  for (let attempt = 1; attempt <= 6; attempt++) {
    const st = await apiGet();
    if (!st.json || typeof st.json.revision !== "number") throw new Error(`GET did not return a revision (status ${st.status}).`);
    const rev = st.json.revision;
    if (rejectedRevisions.has(rev)) sameBaseRetries++;
    const delta = makeDelta(st.json);
    const body = JSON.stringify({ revision: rev, delta });
    let res;
    try {
      res = await apiPost(body);
    } catch (error) {
      res = { status: 0, networkError: error instanceof Error ? error.message : String(error), ms: 0, bytes: Buffer.byteLength(body), json: null };
    }
    if (res.status === 409) {
      rejectedRevisions.add(rev);
      continue; // rebase: next loop re-reads the fresh base
    }
    if ((res.status === 503 || res.status === 504 || res.networkError) && transient < 3) {
      transient++;
      transientRetries++;
      transientLog.push(`${label}: ${res.networkError ? `network(${res.networkError.slice(0, 60)})` : `status=${res.status}`} -> waited 2s, retrying on fresh base`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
      continue; // fresh base is re-read at the top of the loop
    }
    return { ...res, sentRevision: rev, label, transient };
  }
  throw new Error(`Push "${label}" did not succeed after 6 attempts.`);
}

function isOwnRecord(wr) {
  return wr && typeof wr === "object" && wr.cafmBatteryScript === SCRIPT_TAG &&
    /^2026\d{6}$/.test(String(wr.WR_ID ?? "")) && String(wr.Description ?? "").startsWith(MARKER_TEXT);
}

function ownRecords(state) {
  return (state?.workRequests ?? []).filter(isOwnRecord);
}

function findWr(state, id) {
  return (state?.workRequests ?? []).find((wr) => String(wr.WR_ID) === String(id));
}

function newWrId(state) {
  const taken = new Set((state?.workRequests ?? []).map((wr) => String(wr.WR_ID)));
  // Synthetic reserved range (strict IDs above the normal watermark 2026989999):
  // the server's 10-digit ID migration keeps these as-is.
  for (let n = 0; n < 10000; n++) {
    const candidate = `2026${String(990000 + ((Date.now() + n) % 9999)).padStart(6, "0")}`;
    if (!taken.has(candidate)) return candidate;
  }
  throw new Error("Could not allocate a battery WR_ID.");
}

function ddmmyyyy(d) {
  const p = (x) => String(x).padStart(2, "0");
  return `${p(d.getDate())}-${p(d.getMonth() + 1)}-${d.getFullYear()}`;
}

function makeWr(id, runId, state) {
  const loc = (state?.workRequests ?? []).find((wr) => typeof wr.bl_id === "string" && wr.bl_id) ?? {};
  return {
    WR_ID: id,
    SiteId: SITE,
    WR_Type: "FJ",
    ESAWorkType: "Corrective",
    Description: `${MARKER_TEXT} battery ${runId}`,
    ProblemLocation: "Battery script room",
    bl_id: loc.bl_id ?? "S01",
    LevelName: loc.LevelName ?? "Level 0",
    CreatedDate: ddmmyyyy(new Date()),
    WorkRequestStatus: "Issued",
    WorkRequestSubstatus: "Issued",
    Percentage: 50,
    EquipmentCodes: [],
    AssignedCraftpersonIds: [],
    TotalTimeMinutes: 0,
    cafmBatteryScript: SCRIPT_TAG,
    BatteryRunId: runId,
  };
}

function commentEntry(runId, suffix, text) {
  return {
    id: `btry-${runId}-${suffix}`,
    kind: "comment",
    actorId: ACTOR_ID,
    actorName: ACTOR_NAME,
    actorRole: "Script",
    createdAt: new Date().toISOString(),
    text: `${MARKER_TEXT} ${text}`,
    editHistory: [],
  };
}

function patchDelta(wrId, patch) {
  return { workRequests: [], deletedWrIds: [], collections: {}, wrPatches: [{ wrId, ...patch }] };
}

function kindCounts(state) {
  const out = {};
  for (const [key, value] of Object.entries(state ?? {})) {
    if (Array.isArray(value)) out[key] = value.length;
    else if (value && typeof value === "object") out[key] = Object.keys(value).length;
    else out[key] = typeof value;
  }
  return out;
}

function searchFamilies(state) {
  const hay = JSON.stringify(state ?? {}).toLowerCase();
  const families = ["race", "v134 test", "script test", "cafm-battery", "ghost", "btry-", "wedge"];
  const out = {};
  for (const f of families) {
    let count = 0, idx = hay.indexOf(f);
    while (idx !== -1) { count++; idx = hay.indexOf(f, idx + f.length); }
    out[f] = count;
  }
  return out;
}

function report(title, lines) {
  console.log("```");
  console.log(title);
  for (const line of lines) console.log(line);
  console.log("```");
}

async function probe() {
  const t = await apiGet();
  if (!t.json || !t.json.state) throw new Error(`Full GET failed (status ${t.status}).`);
  const rev = t.json.revision;
  const cond = await apiGet(rev);
  const condUnchanged = cond.json && cond.json.unchanged === true && cond.json.state === null;
  const stale = await apiGet(rev > 1 ? rev - 1 : 1);
  const staleFull = stale.json && stale.json.state !== null && !stale.json.unchanged;
  const since = await fetch(`${endpoint()}&since=${rev > 1 ? rev - 1 : 1}`, { headers: baseHeaders() });
  const sinceText = await since.text();
  const sinceDelta = since.headers.get("x-cafm-delta") === "1";
  const counts = kindCounts(t.json.state);
  const families = searchFamilies(t.json.state);
  const countLine = Object.entries(counts).map(([k, v]) => `${k}=${v}`).join(" ");
  const famLine = Object.entries(families).map(([k, v]) => `"${k}"=${v}`).join(" ");
  report(`CAFM PROBE REPORT v135 site=${SITE} base=${BASE_URL} at=${new Date().toISOString()}`, [
    `mode=probe revision=${rev}`,
    `GET full: status=${t.status} bytes=${t.bytes} ms=${t.ms} (X-CAFM-State-Bytes=${t.headers.get("x-cafm-state-bytes") ?? "n/a"})`,
    `conditional GET x-cafm-revision=${rev}: unchanged=${condUnchanged} status=${cond.status} bytes=${cond.bytes} ms=${cond.ms}`,
    `conditional GET x-cafm-revision=${rev > 1 ? rev - 1 : 1}: fullState=${staleFull} status=${stale.status} bytes=${stale.bytes} ms=${stale.ms}`,
    `GET ?since=${rev > 1 ? rev - 1 : 1}: deltaEnvelope=${sinceDelta} bytes=${Buffer.byteLength(sinceText)} status=${since.status}`,
    `counts: ${countLine}`,
    `test-string families in served state: ${famLine}`,
    `probe is read-only: no writes were made.`,
  ]);
}

async function battery() {
  const runId = new Date().toISOString().replace(/[:.]/g, "-");
  const lines = [];
  const t0 = await apiGet();
  if (!t0.json?.state) throw new Error(`Full GET failed (status ${t0.status}).`);
  const R0 = t0.json.revision;
  const preOwn = ownRecords(t0.json.state).map((wr) => wr.WR_ID);

  // Setup: create this run's own marked WR.
  const id = newWrId(t0.json.state);
  const created = await pushWithRebase(() => ({ workRequests: [makeWr(id, runId, t0.json.state)], deletedWrIds: [], collections: {} }), "setup-create");
  lines.push(`setup create own WR ${id}: ${created.status === 200 ? "PASS" : "FAIL"} rev ${R0}->${created.json?.revision} bytes=${created.bytes} ms=${created.ms}`);

  // A: comment save via patch envelope; verify bytes/ms/revision/re-read.
  const commentA = commentEntry(runId, "a", `comment A ${runId}`);
  const a = await pushWithRebase(() => patchDelta(id, { append: { Activity: [commentA] } }), "A-comment");
  const aRead = await apiGet();
  const aWr = findWr(aRead.json?.state, id);
  const aFound = !!(aWr && Array.isArray(aWr.Activity) && aWr.Activity.some((e) => e && e.id === commentA.id));
  const aPass = a.status === 200 && aFound && typeof a.json?.revision === "number" && a.json.revision > a.sentRevision;
  lines.push(`A comment-patch push: ${aPass ? "PASS" : "FAIL"} sentBase=${a.sentRevision} rev ${a.sentRevision}->${a.json?.revision} bytes=${a.bytes} ms=${a.ms} reread comment present=${aFound}`);

  // B: second save on the same WR right after — must use the fresh base.
  const bMarker = `${MARKER_TEXT} B ${runId}`;
  const b = await pushWithRebase(() => patchDelta(id, { set: { ProblemLocation: { value: bMarker, at: Date.now() } } }), "B-second");
  const bFresh = b.sentRevision === a.json?.revision && b.sentRevision !== R0;
  const bPass = b.status === 200 && bFresh;
  lines.push(`B fresh-base second push: ${bPass ? "PASS" : "FAIL"} sentBase=${b.sentRevision} (stale base would be ${R0}; fresh=${bFresh}) rev ${b.sentRevision}->${b.json?.revision} bytes=${b.bytes} ms=${b.ms}`);

  // C: legacy whole-record (V49-shaped) push on the same WR; the comment must survive.
  const cState = await apiGet();
  const cCur = findWr(cState.json?.state, id) ?? makeWr(id, runId, cState.json?.state);
  const legacy = { ...cCur };
  delete legacy.Activity; // legacy client that never saw the comment
  legacy.Description = `${MARKER_TEXT} battery ${runId} [C-legacy]`;
  legacy.UpdatedAt = new Date().toISOString();
  const c = await pushWithRebase(() => ({ workRequests: [legacy], deletedWrIds: [], collections: {} }), "C-legacy");
  const cRead = await apiGet();
  const cWr = findWr(cRead.json?.state, id);
  const cCommentSurvived = !!(cWr && Array.isArray(cWr.Activity) && cWr.Activity.some((e) => e && e.id === commentA.id));
  const cDesc = !!(cWr && String(cWr.Description).includes("[C-legacy]"));
  const cPass = c.status === 200 && cCommentSurvived && cDesc;
  lines.push(`C legacy whole-record push: ${cPass ? "PASS" : "FAIL"} rev ${c.sentRevision}->${c.json?.revision} bytes=${c.bytes} ms=${c.ms} commentA survived=${cCommentSurvived} description updated=${cDesc}`);

  // D: the race — two concurrent pushes (patch + legacy) on the same WR.
  const dState = await apiGet();
  const dRev0 = dState.json.revision;
  const dCur = findWr(dState.json?.state, id) ?? cWr;
  const dPatchMarker = `${MARKER_TEXT} D-patch ${runId}`;
  const dLegacy = { ...dCur };
  delete dLegacy.Activity;
  delete dLegacy.ProblemLocation; // keep the two racing pushes on disjoint fields (per-field last-writer-wins is expected)
  dLegacy.Description = `${MARKER_TEXT} battery ${runId} [D-legacy]`;
  const [d1, d2] = await Promise.all([
    pushWithRebase(() => patchDelta(id, { set: { ProblemLocation: { value: dPatchMarker, at: Date.now() } } }), "D-patch"),
    pushWithRebase(() => ({ workRequests: [dLegacy], deletedWrIds: [], collections: {} }), "D-legacy"),
  ]);
  const dRead = await apiGet();
  const dWr = findWr(dRead.json?.state, id);
  const dRev1 = dRead.json?.revision;
  const dBoth = !!(dWr && String(dWr.ProblemLocation ?? "").includes("D-patch") && String(dWr.Description ?? "").includes("[D-legacy]"));
  const dNoLoss = !!(dWr && Array.isArray(dWr.Activity) && dWr.Activity.some((e) => e && e.id === commentA.id));
  const dAdv = dRev1 === dRev0 + 2;
  const dPass = d1.status === 200 && d2.status === 200 && dBoth && dNoLoss && dAdv;
  lines.push(`D concurrent patch+legacy race: ${dPass ? "PASS" : "FAIL"} rev ${dRev0}->${dRev1} (advanced exactly 2: ${dAdv}) both markers present=${dBoth} zero loss (commentA intact)=${dNoLoss} statuses=${d1.status}/${d2.status}`);

  // E1: same-field sequential posts — later wins everywhere on re-read.
  await pushWithRebase(() => patchDelta(id, { set: { TradeName: { value: "E-first", at: Date.now() } } }), "E1-first");
  await pushWithRebase(() => patchDelta(id, { set: { TradeName: { value: "E-second", at: Date.now() } } }), "E1-second");
  const e1Read = await apiGet();
  const e1Wr = findWr(e1Read.json?.state, id);
  const e1Pass = e1Wr?.TradeName === "E-second";
  lines.push(`E1 same-field sequential later-wins: ${e1Pass ? "PASS" : "FAIL"} re-read TradeName=${JSON.stringify(e1Wr?.TradeName)}`);

  // E2: different-fields concurrent posts — both survive.
  const e2Comment = commentEntry(runId, "e2", `comment E2 ${runId}`);
  const e2Marker = `${MARKER_TEXT} E2-trade ${runId}`;
  const [e2a, e2b] = await Promise.all([
    pushWithRebase(() => patchDelta(id, { set: { TradeName: { value: e2Marker, at: Date.now() } } }), "E2-trade"),
    pushWithRebase(() => patchDelta(id, { append: { Activity: [e2Comment] } }), "E2-comment"),
  ]);
  const e2Read = await apiGet();
  const e2Wr = findWr(e2Read.json?.state, id);
  const e2Both = e2Wr?.TradeName === e2Marker && !!(Array.isArray(e2Wr?.Activity) && e2Wr.Activity.some((e) => e && e.id === e2Comment.id));
  const e2Pass = e2a.status === 200 && e2b.status === 200 && e2Both;
  lines.push(`E2 different-fields concurrent both survive: ${e2Pass ? "PASS" : "FAIL"} statuses=${e2a.status}/${e2b.status} TradeName=${JSON.stringify(e2Wr?.TradeName)} commentE2 present=${!!(e2Wr && Array.isArray(e2Wr.Activity) && e2Wr.Activity.some((e) => e && e.id === e2Comment.id))}`);

  lines.push(`same-base retries after a 409 (must be 0): ${sameBaseRetries}`);
  lines.push(`transient retries (503/504/network, max 3 per push): ${transientRetries}`);
  for (const t of transientLog) lines.push(`  rescued push: ${t}`);
  lines.push(`pre-existing own records from earlier runs: ${preOwn.length ? preOwn.join(",") : "none"}`);
  lines.push(`test WR left in place for inspection (clean removes it): ${id}`);
  lines.push(`--- paste these into the Supabase SQL editor (service role) alongside this report ---`);
  lines.push(`Q1 last 25 sync_log rows for this site: select site_id, revision, changed_kinds, changed_wr_ids, deleted_wr_ids, created_at from public.cafm_sync_log where site_id = '${SITE}' order by revision desc limit 25;`);
  lines.push(`Q2 sync_log rows covering this battery run (replace ${R0} and ${dRev1 ?? "<end>"}): select site_id, revision, changed_kinds, changed_wr_ids, deleted_wr_ids, created_at from public.cafm_sync_log where site_id = '${SITE}' and revision between ${R0} and ${dRev1 ?? R0} order by revision;`);
  report(`CAFM BATTERY REPORT v135 site=${SITE} base=${BASE_URL} run=${runId} at=${new Date().toISOString()}`, lines);
  const failed = lines.filter((l) => l.includes("FAIL")).length;
  if (failed) process.exitCode = 1;
}

async function clean() {
  const t = await apiGet();
  if (!t.json?.state) throw new Error(`Full GET failed (status ${t.status}).`);
  const own = ownRecords(t.json.state);
  const lines = [`mode=clean site=${SITE} base=${BASE_URL} at=${new Date().toISOString()}`, `own marked records found: ${own.length ? own.map((wr) => wr.WR_ID).join(",") : "none"}`];
  if (own.length) {
    const res = await pushWithRebase(() => ({ workRequests: [], deletedWrIds: own.map((wr) => String(wr.WR_ID)), collections: {} }), "clean-delete");
    const after = await apiGet();
    const remaining = ownRecords(after.json?.state).map((wr) => wr.WR_ID);
    const pass = res.status === 200 && remaining.length === 0;
    lines.push(`delete via deletedWrIds: ${pass ? "PASS" : "FAIL"} rev ${res.sentRevision}->${res.json?.revision} bytes=${res.bytes} ms=${res.ms} remaining own records: ${remaining.length ? remaining.join(",") : "0"}`);
    if (!pass) process.exitCode = 1;
  } else {
    lines.push(`delete via deletedWrIds: SKIP (nothing to delete) — PASS`);
  }
  lines.push(`transient retries (503/504/network, max 3 per push): ${transientRetries}`);
  for (const t of transientLog) lines.push(`  rescued push: ${t}`);
  lines.push(`clean only ever touches records carrying cafmBatteryScript="${SCRIPT_TAG}" + "${MARKER_TEXT}" + strict WR_ID 2026xxxxxx.`);
  report(`CAFM CLEAN REPORT v135 site=${SITE} base=${BASE_URL}`, lines);
}

const mode = args.mode;
if (mode === "probe") await probe();
else if (mode === "battery") await battery();
else await clean();
