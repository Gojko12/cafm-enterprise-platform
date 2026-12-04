#!/usr/bin/env node
// V110 (Section 159): WP-5 migration rehearsal, step 1 - export every site's
// state from the LIVE deployment (read-only GET through the state API, the
// same path as backup-state.cjs) and import it into the fresh local POC stack
// through the same cafm_save_state rpc the app itself uses. The source
// revision is PRESERVED (p_new_revision = source revision), so this is a raw
// data move: no app-route merge, no audit re-stamping, no renumbering.
// Step 2 is scripts/reconcile-report.cjs; the runbook is docs/REHEARSAL.md.
//
// Usage (PowerShell, local stack already up per docs/DOCKER-START.md):
//   $env:CAFM_SYNC_TOKEN = "<live Render token>"
//   node scripts\migrate-rehearsal.cjs            # skips sites already present
//   node scripts\migrate-rehearsal.cjs --force    # re-import, replacing present sites
// Destination PostgREST: $env:CAFM_REHEARSAL_DEST (default http://127.0.0.1:3100,
// the loopback-only compose port). SAFETY: this script WRITES - it refuses to
// run against anything but localhost/127.0.0.1, and the source is GET-only,
// so the live deployment can never be written.

const SITES = ["01-ESTEC", "02-ESOC", "03-HQ", "04-ESRIN", "05-ESAC"];
const SOURCE_API = "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const DEFAULT_DEST = "http://127.0.0.1:3100";

const force = process.argv.includes("--force");
const token = (process.env.CAFM_SYNC_TOKEN || process.argv.slice(2).find((arg) => !arg.startsWith("--")) || "").trim();
const dest = (process.env.CAFM_REHEARSAL_DEST || DEFAULT_DEST).replace(/\/+$/, "");

if (!token) {
  console.error("CAFM_SYNC_TOKEN is not set (the live Render token, same as backup-state.cjs).");
  process.exit(1);
}
let destHost = "";
try {
  destHost = new URL(dest).hostname;
} catch {
  console.error(`Invalid CAFM_REHEARSAL_DEST: ${dest}`);
  process.exit(1);
}
if (!["localhost", "127.0.0.1", "::1"].includes(destHost)) {
  console.error(`Refusing to run: CAFM_REHEARSAL_DEST (${dest}) is not loopback. This script writes; keep it pointed at the local POC stack.`);
  process.exit(1);
}
console.log(`source:      ${SOURCE_API} (GET only)`);
console.log(`destination: ${dest}/rest/v1 (cafm_save_state rpc)${force ? " [FORCE]" : ""}\n`);

async function getJson(url, headers) {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(240000) });
  const body = await response.text();
  return { status: response.status, body };
}

(async () => {
  let failed = false;
  for (const site of SITES) {
    try {
      // 1. Export from the live deployment (read-only).
      const source = await getJson(SOURCE_API, { "X-CAFM-Site-Id": site, Authorization: `Bearer ${token}` });
      if (source.status !== 200) throw new Error(`source GET HTTP ${source.status}: ${source.body.slice(0, 160)}`);
      const envelope = JSON.parse(source.body);
      if (typeof envelope.revision !== "number" || !envelope.state || typeof envelope.state !== "object") {
        throw new Error("source envelope has no revision/state.");
      }
      const kinds = Object.keys(envelope.state);
      const stateBytes = Buffer.byteLength(JSON.stringify(envelope.state));

      // 2. Check what the destination already holds.
      const present = await getJson(`${dest}/rest/v1/cafm_site_revision?select=revision&site_id=eq.${encodeURIComponent(site)}`, {});
      if (present.status !== 200) throw new Error(`destination revision read HTTP ${present.status}: ${present.body.slice(0, 160)}`);
      const rows = JSON.parse(present.body || "[]");
      let expected = 0;
      if (Array.isArray(rows) && rows.length) {
        if (!force) {
          console.log(`SKIP ${site}: already present (revision ${rows[0].revision}); use --force to re-import.`);
          continue;
        }
        expected = rows[0].revision;
      }

      // 3. Import through the app's own rpc, preserving the source revision.
      const save = await fetch(`${dest}/rest/v1/rpc/cafm_save_state`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          p_site_id: site,
          p_expected_revision: expected,
          p_new_revision: envelope.revision,
          p_blocks: envelope.state,
        }),
        signal: AbortSignal.timeout(240000),
      });
      const saveText = await save.text();
      if (save.status === 409 || saveText.includes("State has changed; reload and resolve the conflict.")) {
        throw new Error("destination revision changed during the import (409); re-run.");
      }
      if (save.status !== 200) throw new Error(`cafm_save_state HTTP ${save.status}: ${saveText.slice(0, 160)}`);

      // 4. Verify: revision parity + one block row per top-level collection.
      const verify = await getJson(`${dest}/rest/v1/cafm_site_revision?select=revision&site_id=eq.${encodeURIComponent(site)}`, {});
      const verifyRows = JSON.parse(verify.body || "[]");
      if (verify.status !== 200 || !verifyRows.length || verifyRows[0].revision !== envelope.revision) {
        throw new Error(`post-import revision mismatch (expected ${envelope.revision}, got ${JSON.stringify(verifyRows)}).`);
      }
      const blocks = await getJson(`${dest}/rest/v1/cafm_blocks?select=kind&site_id=eq.${encodeURIComponent(site)}`, {});
      const blockRows = JSON.parse(blocks.body || "[]");
      if (blocks.status !== 200 || blockRows.length !== kinds.length) {
        throw new Error(`post-import block count mismatch (expected ${kinds.length}, got ${blockRows.length}).`);
      }

      console.log(`OK   ${site}: revision ${envelope.revision}, ${kinds.length} blocks, ${stateBytes} state bytes`);
    } catch (error) {
      failed = true;
      console.error(`FAIL ${site}: ${error.message}`);
    }
  }
  if (failed) {
    console.error("\nAt least one site failed; fix and re-run (imported sites are skipped, or use --force).");
    process.exit(1);
  }
  console.log("\nAll sites imported. Next: node scripts\\reconcile-report.cjs");
})();
