"use client";

// V146 (Section 195): "PM & Coordination" analytics tab. Section 1: PM adherence per
// blueprint (on-time vs late vs open-overdue, drilldown-enabled). Section 2: the V144
// coordination picture - gate-state donut, impact-class donut, mission conflicts
// (open vs acknowledged via detectMissionConflicts) and the postponed list.
// Read-only over the store; empty-state text when no coordination records exist yet.
import React, { useEffect, useMemo } from "react";

import type { BaseWorkRequest } from "@cafm/shared-schema";

import type { DemoData } from "@/lib/cafm-data";
import {
  coordinationStats, pmAdherence, postponedItems, suppressionImpact, toCsv,
  type CoordinationStats,
} from "@/lib/analytics-engine";
import { formatDateDDMMYYYY } from "@cafm/shared-schema";
import { DonutChart } from "./charts";
import { KpiCard, Section, type DrilldownRequest } from "./analytics-ui";

const GATE_COLORS: Record<string, string> = {
  Action: "#dc2626", Postpone: "#f59e0b", Discussion: "#2563eb", None: "#94a3b8", Cleared: "#10b981",
};
const IMPACT_COLORS = ["#94a3b8", "#38bdf8", "#facc15", "#fb923c", "#dc2626"];

export function PmCoordinationTab({ data, siteId, wrs, now, onDrilldown, onOpenWr, registerExport }: {
  data: DemoData;
  siteId: string;
  wrs: BaseWorkRequest[];
  now: Date;
  onDrilldown: (request: DrilldownRequest) => void;
  onOpenWr: (wr: BaseWorkRequest) => void;
  registerExport: (build: () => { name: string; csv: string }) => void;
}) {
  const adherence = useMemo(() => pmAdherence(wrs, data.schedules, data.blueprints, now), [wrs, data.schedules, data.blueprints, now]);
  const suppression = useMemo(() => suppressionImpact(data), [data]);
  const coord: CoordinationStats = useMemo(() => coordinationStats(data, 180), [data]);
  const postponed = useMemo(() => postponedItems(coord.items), [coord.items]);

  const wrById = useMemo(() => new Map<string, BaseWorkRequest>(data.workRequests.map((wr) => [`${wr.SiteId}|${wr.WR_ID}`, wr])), [data.workRequests]);
  const gateSegments = useMemo(() => coord.gateDistribution
    .filter((entry) => entry.count > 0)
    .map((entry) => ({
      name: entry.label, value: entry.count, color: GATE_COLORS[entry.state] ?? "#94a3b8",
      onClick: () => {
        const list = entry.wrIds.map((id) => wrById.get(`${siteId}|${id}`)).filter(Boolean) as BaseWorkRequest[];
        onDrilldown({ title: `Coordination items in gate "${entry.label}"`, subtitle: `${entry.count} item(s), ${entry.wrIds.length} linked to a WR`, wrs: list });
      },
    })), [coord.gateDistribution, onDrilldown, wrById, siteId]);
  const impactSegments = useMemo(() => coord.impactDistribution
    .filter((entry) => entry.count > 0)
    .map((entry) => ({ name: entry.label, value: entry.count, color: IMPACT_COLORS[entry.impactClass] ?? "#94a3b8" })),
    [coord.impactDistribution]);

  useEffect(() => {
    registerExport(() => ({
      name: "analytics-pm-adherence.csv",
      csv: toCsv(
        ["Blueprint", "Title", "Total PM WRs", "On time", "Late", "On-time %", "Open overdue", "Open on track"],
        adherence.perBlueprint.map((row) => [row.blueprintCode, row.title, row.total, row.onTime, row.late,
          row.onTimePct === null ? "" : row.onTimePct.toFixed(1), row.openOverdue, row.openOnTrack]),
      ),
    }));
  }, [registerExport, adherence]);

  const hasCoordination = (data.pmCoordination ?? []).length > 0 || coord.items.length > 0;

  return (
    <div className="space-y-4">
      {/* 1. PM adherence */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <KpiCard tone={adherence.overallOnTimePct !== null && adherence.overallOnTimePct < 80 ? "amber" : "green"}
          label="PM on-time %" value={adherence.overallOnTimePct === null ? "—" : `${adherence.overallOnTimePct.toFixed(1)}%`}
          sub="closed PM WRs at/before DueDate" />
        <KpiCard tone="red" label="Overdue PMs (open)" value={adherence.overduePms.length}
          onClick={() => onDrilldown({ title: "Open overdue PM work requests", wrs: adherence.overduePms })} />
        <KpiCard tone="slate" label="Suppressed PM occurrences" value={suppression.suppressedCount}
          sub="SmartPM suppression log" />
        <KpiCard tone="amber" label="Postponements requested/held" value={suppression.postponementCount}
          sub="Postpone_Requested or Hold_Postponed" />
      </div>

      <Section title="PM adherence per blueprint">
        {adherence.perBlueprint.length === 0 && <p className="py-6 text-center text-xs text-gray-500">No PM work requests match the current filters.</p>}
        {adherence.perBlueprint.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b text-left text-[11px] font-semibold uppercase tracking-wide text-gray-500">
                  <th className="px-2 py-1.5">Blueprint</th><th className="px-2 py-1.5">Title</th><th className="px-2 py-1.5 text-right">Total</th>
                  <th className="px-2 py-1.5 text-right">On-time %</th><th className="px-2 py-1.5 text-right">Late</th>
                  <th className="px-2 py-1.5 text-right">Open overdue</th><th className="px-2 py-1.5 text-right">Open on track</th>
                </tr>
              </thead>
              <tbody>
                {adherence.perBlueprint.map((row) => (
                  <tr key={row.blueprintCode} className="border-b last:border-0 hover:bg-blue-50">
                    <td className="px-2 py-1.5 font-semibold text-blue-700">{row.blueprintCode}</td>
                    <td className="max-w-56 truncate px-2 py-1.5" title={row.title}>{row.title}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">{row.total}</td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      <button type="button" className="underline hover:text-blue-800"
                        onClick={() => onDrilldown({ title: `${row.blueprintCode} on-time PM WRs`, wrs: row.onTimeWrs })}>
                        {row.onTimePct === null ? "—" : `${row.onTimePct.toFixed(1)}%`}
                      </button>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      <button type="button" className="text-red-700 underline hover:text-red-900"
                        onClick={() => onDrilldown({ title: `${row.blueprintCode} late PM WRs`, wrs: row.lateWrs })}>{row.late}</button>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums">
                      <button type="button" className="text-amber-700 underline hover:text-amber-900"
                        onClick={() => onDrilldown({ title: `${row.blueprintCode} open overdue PM WRs`, wrs: row.openOverdueWrs })}>{row.openOverdue}</button>
                    </td>
                    <td className="px-2 py-1.5 text-right tabular-nums text-gray-500">{row.openOnTrack}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Section>

      {/* 2. Coordination (V144) */}
      <Section title="Coordination gates, impact & mission conflicts (next 180 days)">
        {!hasCoordination && (
          <p className="py-6 text-center text-xs text-gray-500">
            No coordination records yet. Tag a PM schedule with stakeholder teams or requirements (PM admin) and the gate donuts appear here.
          </p>
        )}
        {hasCoordination && (
          <div className="grid gap-4 lg:grid-cols-2">
            <div>
              <h4 className="mb-2 text-xs font-bold text-gray-900">Gate state distribution</h4>
              <DonutChart segments={gateSegments} centerLabel="Items" emptyText="No tagged coordination items in the horizon." />
            </div>
            <div>
              <h4 className="mb-2 text-xs font-bold text-gray-900">Impact class (coordination records)</h4>
              <DonutChart segments={impactSegments} centerLabel="Records" emptyText="No coordination records yet." />
            </div>
          </div>
        )}
        {hasCoordination && (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <div className="rounded-lg border border-gray-200 p-3">
              <h4 className="text-xs font-bold text-gray-900">Mission conflicts</h4>
              <p className="mt-1 text-xs text-gray-600">
                {coord.conflictCount} conflict(s): <span className="font-semibold text-emerald-700">{coord.acknowledgedConflicts} acknowledged</span>,{" "}
                <span className="font-semibold text-red-700">{coord.openConflicts} open</span> (detectMissionConflicts, evidence only - never blocking).
              </p>
              {coord.conflictedItems.length > 0 && (
                <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-[11px]">
                  {coord.conflictedItems.map((entry) => (
                    <li key={entry.item.key} className="rounded border border-gray-100 px-2 py-1">
                      <button type="button" className="font-semibold text-blue-700 underline"
                        onClick={() => { const wr = entry.item.wrId ? wrById.get(`${siteId}|${entry.item.wrId}`) : undefined; if (wr) onOpenWr(wr); }}>
                        {entry.item.pmsId} · {formatDateDDMMYYYY(entry.item.targetDate)}
                      </button>{" "}
                      <span className="text-gray-500">{entry.item.location}</span>
                      {entry.conflicts.map((conflict) => (
                        <span key={conflict.missionRef} className={`ml-1 rounded px-1 py-0.5 text-[10px] font-bold ${conflict.acknowledged ? "bg-emerald-100 text-emerald-800" : "bg-rose-100 text-rose-800"}`}>
                          {conflict.missionRef} {conflict.acknowledged ? "✓ acknowledged" : "open"}
                        </span>
                      ))}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="rounded-lg border border-gray-200 p-3">
              <h4 className="text-xs font-bold text-gray-900">Postponed items ({postponed.length})</h4>
              {postponed.length === 0 && <p className="mt-1 text-xs text-gray-500">No item is in the Postpone gate state.</p>}
              <ul className="mt-2 max-h-40 space-y-1 overflow-y-auto text-[11px]">
                {postponed.map((item) => (
                  <li key={item.key}>
                    <button type="button" className="font-semibold text-blue-700 underline"
                      onClick={() => { const wr = item.wrId ? wrById.get(`${siteId}|${item.wrId}`) : undefined; if (wr) onOpenWr(wr); }}>
                      {item.pmsId} · {formatDateDDMMYYYY(item.targetDate)}
                    </button>{" "}
                    <span className="text-gray-500">{item.location} · {item.equipment}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        )}
      </Section>
    </div>
  );
}
