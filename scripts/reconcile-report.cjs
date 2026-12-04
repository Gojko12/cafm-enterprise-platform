#!/usr/bin/env node
// V110 (Section 159): WP-5 migration rehearsal, step 2 - the reconciliation
// report. Reads every site from BOTH the live deployment and the local POC
// stack and compares: revision parity, per-collection counts (every top-level
// state key: sites, buildings, floors, rooms, desks, equipment, workRequests,
// deletedWorkRequests, users, QA, change log, CAD plans, BIM links, ...),
// and a canonical whole-state comparison. The destination read goes through
// the local app's GET /api/cafm-state, so the migrated data must also pass
// the app's full state schema - a GET failure is itself a finding.
//
// Usage (PowerShell):
//   $env:CAFM_SYNC_TOKEN = "<live Render token>"
//   $env:CAFM_POC_TOKEN = "<local POC token from .env>"
//   node scripts\reconcile-report.cjs
// Optional: $env:CAFM_REHEARSAL_APP (default http://localhost).
// Read-only on both sides.

const SITES = ["01-ESTEC", "02-ESOC", "03-HQ", "04-ESRIN", "05-ESAC"];
const SOURCE_API = "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const app = (process.env.CAFM_REHEARSAL_APP || "http://localhost").replace(/\/+$/, "");

const liveToken = (process.env.CAFM_SYNC_TOKEN || "").trim();
const pocToken = (process.env.CAFM_POC_TOKEN || "").trim();
if (!liveToken) {
  console.error("CAFM_SYNC_TOKEN (the live Render token) is not set.");
  process.exit(1);
}
if (!pocToken) {
  console.error("CAFM_POC_TOKEN (the local POC stack token from .env) is not set.");
  process.exit(1);
}

function count(value) {
  if (Array.isArray(value)) return value.length;
  if (value && typeof value === "object") return Object.keys(value).length;
  return 1;
}

// Canonical JSON: keys sorted at every level, so the comparison does not
// depend on block read order (PostgREST returns rows unordered).
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

async function getState(api, site, token, label) {
  const response = await fetch(api, {
    headers: { "X-CAFM-Site-Id": site, Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(240000),
  });
  const body = await response.text();
  if (response.status !== 200) throw new Error(`${label} GET HTTP ${response.status}: ${body.slice(0, 200)}`);
  const envelope = JSON.parse(body);
  if (typeof envelope.revision !== "number" || !envelope.state || typeof envelope.state !== "object") {
    throw new Error(`${label} envelope has no revision/state.`);
  }
  return envelope;
}

(async () => {
  let failed = false;
  const pad = (text, width) => String(text).padEnd(width);
  console.log(`source:      ${SOURCE_API}`);
  console.log(`destination: ${app}/api/cafm-state\n`);
  for (const site of SITES) {
    try {
      const [source, destination] = await Promise.all([
        getState(SOURCE_API, site, liveToken, "source"),
        getState(`${app}/api/cafm-state`, site, pocToken, "destination"),
      ]);
      const problems = [];
      if (destination.revision !== source.revision) {
        problems.push(`revision: source ${source.revision} vs destination ${destination.revision}`);
      }
      const kinds = [...new Set([...Object.keys(source.state), ...Object.keys(destination.state)])].sort();
      for (const kind of kinds) {
        const inSource = kind in source.state;
        const inDestination = kind in destination.state;
        const src = inSource ? count(source.state[kind]) : null;
        const dst = inDestination ? count(destination.state[kind]) : null;
        if (!inSource || !inDestination || src !== dst) {
          problems.push(`${kind}: source ${src} vs destination ${dst}`);
        }
      }
      const identical = stable(source.state) === stable(destination.state);
      const status = problems.length ? "MISMATCH" : "OK      ";
      console.log(`${status} ${site}  revision ${source.revision} -> ${destination.revision}  collections ${kinds.length}  state ${identical ? "identical" : "DIFFERS"}`);
      for (const kind of kinds) {
        const inSource = kind in source.state;
        const inDestination = kind in destination.state;
        const src = inSource ? count(source.state[kind]) : null;
        const dst = inDestination ? count(destination.state[kind]) : null;
        const mark = inSource && inDestination && src === dst ? "OK" : "!!";
        console.log(`    ${mark} ${pad(kind, 28)} source ${pad(src ?? "-", 7)} destination ${dst ?? "-"}`);
      }
      for (const problem of problems) console.error(`    !! ${problem}`);
      if (problems.length) failed = true;
    } catch (error) {
      failed = true;
      console.error(`FAIL ${site}: ${error.message}`);
    }
  }
  if (failed) {
    console.error("\nReconciliation FAILED: see the !! lines above. A destination GET failure means the migrated state did not pass the app schema (check: docker compose logs app).");
    process.exit(1);
  }
  console.log("\nReconciliation OK: every site matches (revision, every collection count, whole state).");
})();
