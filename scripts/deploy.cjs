#!/usr/bin/env node
/**
 * One-command deploy helper (Section 140): typecheck, code health, cloud build,
 * git add, big-file guard, commit, push. Stops at the first failed step so the
 * same problems surface here instead of on Render.
 *
 * Usage (from the repo root):
 *   node scripts\deploy.cjs "V90 Section 140 single upload and plan panel fixes"
 */
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.resolve(__dirname, "..");
const PORTAL = path.join(ROOT, "apps", "web-portal");

/** Files above this size must never be committed silently. */
const BIG_FILE_LIMIT = 2 * 1024 * 1024; // 2 MB
/** Extensions that never belong in the repo. */
const NEVER_COMMIT = [/\.dxf$/i, /\.zip$/i, /\.bak$/i, /\.sqlite$/i, /\.dump$/i, /\.cjs\.orig$/i];

const message = process.argv.slice(2).join(" ").trim();
if (!message) {
  console.error("Usage: node scripts\\deploy.cjs \"commit message\"");
  console.error('Example: node scripts\\deploy.cjs "V90 Section 140 single upload and plan panel fixes"');
  process.exit(1);
}

/** Run one shell command, stream its output, stop the pipeline if it fails. */
function run(step, command, cwd) {
  console.log("\n" + step + " " + command);
  const result = spawnSync(command, {
    shell: true,
    cwd: cwd || ROOT,
    stdio: "inherit",
  });
  if (result.status !== 0) {
    console.error("\n[deploy] STOP: step failed, nothing was committed or pushed.");
    process.exit(result.status || 1);
  }
}

/** Changed files after `git add -A`; renames resolved to the new path. */
function stagedPaths() {
  const out = spawnSync("git status --porcelain", { shell: true, cwd: ROOT, encoding: "utf8" });
  if (out.status !== 0) process.exit(1);
  return out.stdout
    .split("\n")
    .filter((line) => line.length > 3)
    .map((line) => (line.includes(" -> ") ? line.split(" -> ").pop() : line.slice(3)))
    .map((p) => p.replace(/\r$/, ""))
    .filter((p) => p.length > 0);
}

console.log("[deploy] commit message: " + message);

run("[1/7]", "npm run typecheck", PORTAL);
run("[2/7]", "node scripts/check-code-health.cjs");
run("[3/7]", "node scripts/build-cloud.cjs");
run("[4/7]", "git add -A");

// Guard: show what is being committed and refuse obviously wrong payloads.
const paths = stagedPaths();
if (paths.length === 0) {
  console.log("\n[deploy] Nothing to commit. Done.");
  process.exit(0);
}
const problems = [];
for (const rel of paths) {
  const full = path.join(ROOT, rel);
  if (!fs.existsSync(full)) continue; // deleted file
  const size = fs.statSync(full).size;
  if (NEVER_COMMIT.some((re) => re.test(rel))) problems.push(rel + " (forbidden file type)");
  else if (size > BIG_FILE_LIMIT) problems.push(rel + " (" + (size / 1024 / 1024).toFixed(1) + " MB)");
}
if (problems.length > 0) {
  console.error("\n[deploy] STOP: these staged files look wrong, commit manually if intentional:");
  for (const p of problems) console.error("  " + p);
  process.exit(1);
}
console.log("\n[5/7] staged " + paths.length + " file(s), all below " + BIG_FILE_LIMIT / 1024 / 1024 + " MB:");

const quoted = '"' + message.replace(/"/g, '\\"') + '"';
run("[6/7]", "git commit -m " + quoted);
run("[7/7]", "git push");

console.log("\n[deploy] Pushed. Render build starts automatically.");
console.log("[deploy] Wait ~5 minutes, then Ctrl+F5 and check the version in the sidebar.");
