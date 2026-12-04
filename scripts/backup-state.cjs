#!/usr/bin/env node
// V103 (Section 153): read-only full-state backup of every CAFM site through
// the state API. Run before every preparation-program deploy:
//   node scripts\backup-state.cjs
// Writes one JSON file per site (envelope with revision + full state) plus a
// MANIFEST.txt with revisions, byte sizes and SHA-256 checksums into
// C:\Projects\cafm-state-backups\full-backup-<timestamp>\.
// The script never POSTs anything; it cannot modify the server state.
// Once the API requires a token (V103), set CAFM_SYNC_TOKEN in the environment
// or pass it as the first argument.
const fs = require("node:fs");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");

// V112 (Section 161): CAFM_STATE_API optionally points the backup at another
// deployment of the same API - the local POC stack (http://localhost/api/cafm-state
// with the .env POC token in CAFM_SYNC_TOKEN). Unset = the live Render API,
// exactly as before.
const API = process.env.CAFM_STATE_API || "https://cafm-enterprise-platform.onrender.com/api/cafm-state";
const SITES = ["01-ESTEC", "02-ESOC", "03-HQ", "04-ESRIN", "05-ESAC"];
const token = (process.env.CAFM_SYNC_TOKEN || process.argv[2] || "").trim();
if (token) console.log(`token: provided, ${token.length} chars (trimmed)`);
if (!token) console.warn("token: NOT provided; the live API requires one since V103 (set CAFM_SYNC_TOKEN or pass it as an argument).");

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

const outDir = path.resolve(__dirname, "..", "..", "cafm-state-backups",
  `full-backup-${new Date().toISOString().replace(/[:.]/g, "-")}`);
fs.mkdirSync(outDir, { recursive: true });

(async () => {
  const manifest = [`source: ${API}`, `fetchedAt: ${new Date().toISOString()}`, `token: ${token ? "yes" : "none (API still open or dev)"}`, ""];
  let failed = false;
  for (const site of SITES) {
    const headers = { "X-CAFM-Site-Id": site, ...(token ? { Authorization: `Bearer ${token}` } : {}) };
    try {
      const response = await httpJson(API, { headers });
      if (response.status !== 200) throw new Error(`HTTP ${response.status}: ${response.body.slice(0, 160)}`);
      const envelope = JSON.parse(response.body);
      if (typeof envelope.revision !== "number" || !envelope.state) throw new Error("Incomplete envelope (no revision/state).");
      const file = path.join(outDir, `${site}.json`);
      fs.writeFileSync(file, JSON.stringify(envelope, null, 2));
      const sha = crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex");
      manifest.push(`${site}: revision ${envelope.revision}, ${Buffer.byteLength(JSON.stringify(envelope.state))} state bytes, ${sha}`);
      console.log(`OK  ${site} revision ${envelope.revision}`);
    } catch (error) {
      failed = true;
      manifest.push(`${site}: FAILED ${error.message}`);
      console.error(`FAIL ${site}: ${error.message}`);
    }
  }
  fs.writeFileSync(path.join(outDir, "MANIFEST.txt"), manifest.join("\r\n") + "\r\n");
  console.log(`\nbackup folder: ${outDir}`);
  if (failed) {
    console.error("At least one site failed; do NOT deploy until every site is backed up.");
    if (!token) console.error("No token was set. Since V103 the live API requires one: $env:CAFM_SYNC_TOKEN = \"<token>\" (PowerShell) or pass it as an argument. Use the same token as the Render environment.");
    if (manifest.some((line) => line.includes("HTTP 401"))) console.error("The 401 failures mean the request had no valid CAFM_SYNC_TOKEN, not that the API is down.");
    process.exit(1);
  }
})();
