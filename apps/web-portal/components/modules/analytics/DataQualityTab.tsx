"use client";

// V146 (Section 195): Data Quality tab - live data health per building, the continuation
// of the Dec-2026 cleanup round. Building selector (default: all buildings of the active
// site), a health-score HBar per building, then issue groups with counts, severity tones,
// a documented "what to do" hint and an expandable item list per group. The BIM coverage
// check uses the /api/bim-models catalogue (bundled + uploaded, V143) fetched client-side;
// buildings without a model are not flagged. Read-only over the store; no automatic actions.
import React, { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";

import type { DemoData } from "@/lib/cafm-data";
import { dataQualityReport, toCsv, type BuildingQuality, type DqIssueGroup, type DqSeverity } from "@/lib/analytics-engine";
import { fetchBimModels } from "@/components/common/LocateInBim";
import { HBarRow, KpiCard, Section } from "./analytics-ui";

const SEVERITY_TONE: Record<DqSeverity, string> = {
  high: "bg-rose-100 text-rose-800",
  medium: "bg-amber-100 text-amber-800",
  low: "bg-slate-200 text-slate-700",
};

// V143/V100 pattern: unpack a model entry (bundled /bim/ file or durable bucket URL) and
// collect the quoted strings of every IFCSPACE line (Name / Description / LongName / ...).
async function fetchIfcSpaceCodes(entry: { url: string; compressed?: boolean }): Promise<Set<string>> {
  const res = await fetch(entry.url, { cache: "no-store" });
  if (!res.ok) throw new Error(`Model fetch failed: ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = entry.compressed
    ? await (typeof DecompressionStream === "undefined"
        ? Promise.reject(new Error("This browser cannot unpack the model file."))
        : new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"))).text())
    : new TextDecoder().decode(bytes);
  const codes = new Set<string>();
  for (const line of text.split("\n")) {
    if (!line.includes("IFCSPACE(")) continue;
    for (const match of line.matchAll(/'([^']*)'/g)) {
      const value = match[1].trim();
      if (value && value.length <= 64 && /^[\x21-\x7E]+$/.test(value)) codes.add(value);
    }
  }
  return codes;
}

export function DataQualityTab({ data, siteId, registerExport }: {
  data: DemoData;
  siteId: string;
  registerExport: (build: () => { name: string; csv: string }) => void;
}) {
  const [selectedBuilding, setSelectedBuilding] = useState<string>("");
  const [bimCodes, setBimCodes] = useState<Record<string, Set<string>>>({});
  const [bimState, setBimState] = useState<"loading" | "ready" | "unavailable">("loading");

  // BIM coverage: catalogue -> model files -> IFC space codes per building.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const models = await fetchBimModels(siteId).catch(() => []);
        const entries = models.filter((model) => model.buildingId && model.url);
        const out: Record<string, Set<string>> = {};
        await Promise.all(entries.map(async (model) => {
          try { out[model.buildingId] = await fetchIfcSpaceCodes({ url: model.url as string, compressed: model.compressed }); } catch { /* model unreadable: building not flagged */ }
        }));
        if (!cancelled) { setBimCodes(out); setBimState("ready"); }
      } catch {
        if (!cancelled) setBimState("unavailable");
      }
    })();
    return () => { cancelled = true; };
  }, [siteId]);

  const report = useMemo(() => dataQualityReport({
    siteId,
    buildings: data.buildings,
    rooms: data.rooms,
    equipment: data.equipment,
    schedules: data.schedules,
    blueprints: data.blueprints,
    people: data.cifmPeople ?? [],
    bimCodesByBuilding: bimCodes,
    // V152 (Section 201): site-level PMS integrity detectors (observe-only).
    workRequests: data.workRequests,
    floors: data.floors,
    suppressedPmOccurrences: data.suppressedPmOccurrences ?? [],
  }), [data, siteId, bimCodes]);

  const shown = useMemo(() => {
    if (!selectedBuilding) return report.buildings;
    return report.buildings.filter((building) => building.buildingId === selectedBuilding);
  }, [report, selectedBuilding]);

  useEffect(() => {
    registerExport(() => ({
      name: "analytics-data-quality.csv",
      csv: toCsv(
        ["Scope", "Building", "Issue", "Severity", "Count", "Items"],
        [
          ...report.siteIssues.map((group) => ["site", "—", group.label, group.severity, group.count, group.items.map((item) => item.id).join(" | ")] as Array<string | number>),
          ...report.buildings.flatMap((building) =>
            building.issues.map((group) => [building.buildingId, group.label, group.severity, group.count, group.items.map((item) => item.id).join(" | ")] as Array<string | number>)),
        ],
      ),
    }));
  }, [registerExport, report]);

  const totalIssues = report.buildings.reduce((sum, building) => sum + building.totalIssues, 0);
  const maxScore = Math.max(1, ...report.buildings.map((building) => building.score));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="grid grid-cols-2 gap-3 md:grid-cols-3">
          <KpiCard tone="slate" label="Buildings on site" value={report.buildings.length} />
          <KpiCard tone={totalIssues > 0 ? "amber" : "green"} label="Total issues" value={totalIssues}
            sub="every number expands to a list" />
          <KpiCard tone="blue" label="BIM coverage" value={bimState === "loading" ? "…" : bimState === "ready" ? `${Object.keys(bimCodes).length} model(s)` : "unavailable"} sub="/api/bim-models catalogue" />
        </div>
        <label className="ml-auto text-xs font-medium text-gray-700 no-print">
          Building
          <select value={selectedBuilding} onChange={(event) => setSelectedBuilding(event.target.value)}
            className="ml-1.5 rounded border border-gray-300 bg-white px-2 py-1.5 text-xs">
            <option value="">All buildings</option>
            {report.buildings.map((building) => <option key={building.buildingId} value={building.buildingId}>{building.buildingId} · {building.name}</option>)}
          </select>
        </label>
      </div>

      {/* Health score per building */}
      <Section title="Building health score (100 − weighted issues; weights documented in lib/analytics/data-quality.ts)">
        {report.buildings.length === 0 && <p className="py-6 text-center text-xs text-gray-500">No buildings on this site.</p>}
        <div className="space-y-1">
          {report.buildings.map((building) => (
            <HBarRow key={building.buildingId}
              label={`${building.buildingId} · ${building.name}`}
              value={building.score} max={maxScore}
              color={building.score >= 90 ? "#10b981" : building.score >= 70 ? "#f59e0b" : "#dc2626"}
              display={`${building.score} (${building.totalIssues} issue${building.totalIssues === 1 ? "" : "s"})`}
              sub={selectedBuilding === building.buildingId ? "selected" : "Click to filter this building"}
              onClick={() => setSelectedBuilding((current) => (current === building.buildingId ? "" : building.buildingId))} />
          ))}
        </div>
      </Section>

      {/* V152 (Section 201): site-level PMS integrity groups (observe-only, drilldown links) */}
      {report.siteIssues.length > 0 && <SiteIssues groups={report.siteIssues} />}

      {/* Issue groups per shown building */}
      {shown.map((building) => <BuildingIssues key={building.buildingId} building={building} />)}
      {shown.length === 0 && <p className="py-6 text-center text-xs text-gray-500">No buildings match.</p>}
    </div>
  );
}

// V152 (Section 201): site-level PMS integrity section - same group UI as buildings, plus
// observe-only drilldown links (WR popup / Smart PM / equipment registry / locations).
function SiteIssues({ groups }: { groups: DqIssueGroup[] }) {
  const router = useRouter();
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpenGroups((current) => ({ ...current, [id]: !current[id] }));
  const total = groups.reduce((sum, group) => sum + group.count, 0);
  return (
    <Section title={`Site-level PMS integrity — ${total} finding${total === 1 ? "" : "s"} (observe-only; V150 pre-flight will gate on the high groups)`}>
      <div className="space-y-2">
        {groups.map((group) => (
          <div key={group.id} className="rounded-lg border border-gray-200">
            <button type="button" onClick={() => toggle(group.id)} aria-expanded={!!openGroups[group.id]}
              className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-gray-50">
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${SEVERITY_TONE[group.severity]}`}>{group.severity}</span>
              <span className="text-xs font-bold text-gray-900">{group.label}</span>
              <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-gray-700">{group.count}</span>
              <span className="text-[11px] text-gray-500">{openGroups[group.id] ? "▾ hide list" : "▸ show list"}</span>
            </button>
            <p className="px-3 pb-1 text-[11px] italic text-gray-500">{group.hint}</p>
            {openGroups[group.id] && (
              <ul className="max-h-48 divide-y divide-gray-100 overflow-y-auto border-t">
                {group.items.map((item) => (
                  <li key={item.id} className="px-3 py-1 text-[11px] text-gray-700">
                    <span className="font-semibold text-gray-900">{item.label}</span>
                    <span className="text-gray-400"> · {item.id}</span>
                    {item.sub && <span className="text-gray-500"> · {item.sub}</span>}
                    {item.link && (
                      <button type="button" className="ml-2 text-blue-700 underline"
                        onClick={() => router.push(item.link!.href)}>{item.link.label}</button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}

function BuildingIssues({ building }: { building: BuildingQuality }) {
  const [openGroups, setOpenGroups] = useState<Record<string, boolean>>({});
  const toggle = (id: string) => setOpenGroups((current) => ({ ...current, [id]: !current[id] }));
  return (
    <Section title={`${building.buildingId} · ${building.name} — score ${building.score} (${building.totalIssues} issues)`}>
      {building.issues.length === 0 && <p className="py-4 text-center text-xs text-gray-500">No issues found for this building. Clean.</p>}
      <div className="space-y-2">
        {building.issues.map((group) => (
          <div key={group.id} className="rounded-lg border border-gray-200">
            <button type="button" onClick={() => toggle(group.id)} aria-expanded={!!openGroups[group.id]}
              className="flex w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-gray-50">
              <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${SEVERITY_TONE[group.severity]}`}>{group.severity}</span>
              <span className="text-xs font-bold text-gray-900">{group.label}</span>
              <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] font-semibold tabular-nums text-gray-700">{group.count}</span>
              <span className="text-[11px] text-gray-500">{openGroups[group.id] ? "▾ hide list" : "▸ show list"}</span>
            </button>
            <p className="px-3 pb-1 text-[11px] italic text-gray-500">{group.hint}</p>
            {openGroups[group.id] && (
              <ul className="max-h-48 divide-y divide-gray-100 overflow-y-auto border-t">
                {group.items.map((item) => (
                  <li key={item.id} className="px-3 py-1 text-[11px] text-gray-700">
                    <span className="font-semibold text-gray-900">{item.label}</span>
                    <span className="text-gray-400"> · {item.id}</span>
                    {item.sub && <span className="text-gray-500"> · {item.sub}</span>}
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>
    </Section>
  );
}
