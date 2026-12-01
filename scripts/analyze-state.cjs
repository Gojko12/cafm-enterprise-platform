#!/usr/bin/env node
// V89 rescue step 1: measure what is bloating a CAFM site state export.
// Usage: node scripts/analyze-state.cjs <path-to-exported-state.json>
// Prints every top-level key sorted by compact JSON size, with record counts,
// then for the three biggest arrays the per-field size distribution and a
// sample record, so the runaway data can be identified precisely.
const fs = require("fs");
const path = process.argv[2];
if (!path) {
  console.error("Usage: node scripts/analyze-state.cjs <state.json>");
  process.exit(1);
}
const text = fs.readFileSync(path, "utf8");
console.log("file bytes:", text.length);
let state;
try {
  state = JSON.parse(text);
} catch (error) {
  console.error("Invalid JSON:", error.message);
  process.exit(1);
}
if (!state || typeof state !== "object") {
  console.error("The export is not an object.");
  process.exit(1);
}
const rows = Object.entries(state)
  .map(([key, value]) => {
    let compact;
    try { compact = JSON.stringify(value); } catch { compact = String(value); }
    return {
      key,
      bytes: compact ? compact.length : 0,
      count: Array.isArray(value) ? value.length : (value && typeof value === "object" ? Object.keys(value).length : "-"),
      value,
    };
  })
  .sort((a, b) => b.bytes - a.bytes);
for (const row of rows.slice(0, 20)) {
  console.log(String(row.key).padEnd(28), String(Math.round(row.bytes / 1024)).padStart(9) + " KB", "count:", row.count);
}
function fieldTotals(arr) {
  const totals = new Map();
  for (const item of arr.slice(0, 2000)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    for (const [k, v] of Object.entries(item)) {
      let len = 0;
      try { len = JSON.stringify(v)?.length ?? 0; } catch { len = 0; }
      totals.set(k, (totals.get(k) ?? 0) + len);
    }
  }
  return [...totals.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8);
}
for (const row of rows.slice(0, 3)) {
  if (Array.isArray(row.value) && row.value.length) {
    console.log("\nbiggest fields inside", row.key + ":");
    for (const [field, bytes] of fieldTotals(row.value)) {
      console.log("  ", String(field).padEnd(24), Math.round(bytes / 1024) + " KB (first 2000 records)");
    }
    const first = row.value[0];
    console.log("  sample record:", JSON.stringify(first).slice(0, 400));
  }
}
