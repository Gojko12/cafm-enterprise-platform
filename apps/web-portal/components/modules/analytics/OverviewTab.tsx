"use client";

// V146 (Section 195): Analytics 2.0 Overview tab - the DEFAULT landing tab of the
// Executive Analytics page. Read-only over the (already globally filtered) WR list:
// headline KPIs with a backlog sparkline, the 12-month created/closed/backlog trend,
// open-by-stage donut, aging buckets, top buildings/trades, a 12-month activity
// heatmap and a deterministic executive narrative (lib/analytics/summary.ts).
import React, { useEffect, useMemo, useState } from "react";

import type { BaseWorkRequest } from "@cafm/shared-schema";

import { DAY_MS, completionMs, createdMs, dueMs, isCancelled, isOverdueAt, median } from "@/lib/analytics-engine";
import { agingBuckets, executiveNarrative, isOpenWr, monthlyBuckets, toCsv } from "@/lib/analytics-engine";
import { DonutChart, HeatmapCalendar, LineChart, type HeatDay } from "./charts";
import { HBarRow, KpiCard, Section, type DrilldownRequest } from "./analytics-ui";

const STAGE_LABELS: Record<number, string> = {
  10: "10% New", 27: "Cancelled", 29: "Cancelled", 50: "50% Issued", 55: "55% In progress",
  78: "78% Tech. completed", 90: "90% Ready to close", 100: "100% Closed",
};
const STAGE_COLORS = ["#94a3b8", "#3b82f6", "#6366f1", "#f59e0b", "#10b981"];
const TYPE_COLORS: Record<string, string> = { PM: "#2563eb", FJ: "#10b981", LJ: "#8b5cf6" };

const HEAT_METRICS = [
  { key: "created", label: "Created" },
  { key: "closed", label: "Closed" },
  { key: "overdue", label: "Overdue" },
] as const;
type HeatMetric = (typeof HEAT_METRICS)[number]["key"];

export function OverviewTab({ wrs, now, onDrilldown, registerExport }: {
  wrs: BaseWorkRequest[];
  now: Date;
  onDrilldown: (request: DrilldownRequest) => void;
  registerExport: (build: () => { name: string; csv: string }) => void;
}) {
  const [heatMetric, setHeatMetric] = useState<HeatMetric>("created");

  const buckets = useMemo(() => monthlyBuckets(wrs, 12, now), [wrs, now]);
  const nowMs = now.getTime();
  const openWrs = useMemo(() => wrs.filter(isOpenWr), [wrs]);
  const overdueWrs = useMemo(() => wrs.filter((wr) => !isCancelled(wr) && isOverdueAt(wr, nowMs)), [wrs, nowMs]);

  // --- headline KPIs -------------------------------------------------------
  const closedLast30 = useMemo(() => wrs.filter((wr) => {
    const completion = completionMs(wr);
    return !isCancelled(wr) && completion !== null && completion > nowMs - 30 * DAY_MS && completion <= nowMs;
  }), [wrs, nowMs]);
  const breaches30 = useMemo(() => closedLast30.filter((wr) => {
    const due = dueMs(wr); const completion = completionMs(wr);
    return due !== null && completion !== null && completion > due;
  }), [closedLast30]);
  const breachPct30 = closedLast30.length ? (breaches30.length / closedLast30.length) * 100 : null;
  const lastBucket = buckets[buckets.length - 1];
  const closedThisMonth = lastBucket?.closed ?? 0;
  const medianDays = (type: "PM" | "FJ") => {
    const days = wrs.filter((wr) => wr.WR_Type === type && !isCancelled(wr) && completionMs(wr) !== null)
      .map((wr) => (completionMs(wr)! - createdMs(wr)) / DAY_MS);
    return median(days);
  };
  const medianPm = useMemo(() => medianDays("PM"), [wrs]);
  const medianFj = useMemo(() => medianDays("FJ"), [wrs]);

  // --- breakdowns ----------------------------------------------------------
  const stageSegments = useMemo(() => {
    const counts = new Map<number, BaseWorkRequest[]>();
    for (const wr of openWrs) {
      const list = counts.get(wr.Percentage) ?? [];
      list.push(wr);
      counts.set(wr.Percentage, list);
    }
    return [...counts.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([percentage, list], index) => ({
        name: STAGE_LABELS[percentage] ?? `${percentage}%`,
        value: list.length,
        color: STAGE_COLORS[index % STAGE_COLORS.length],
        onClick: () => onDrilldown({ title: `Open WRs at ${STAGE_LABELS[percentage] ?? `${percentage}%`}`, wrs: list }),
      }));
  }, [openWrs, onDrilldown]);

  const typeRows = useMemo(() => {
    const counts = new Map<string, BaseWorkRequest[]>();
    for (const wr of openWrs) {
      const list = counts.get(wr.WR_Type) ?? [];
      list.push(wr);
      counts.set(wr.WR_Type, list);
    }
    return [...counts.entries()].sort((a, b) => b[1].length - a[1].length)
      .map(([type, list]) => ({ type, list }));
  }, [openWrs]);

  const aging = useMemo(() => agingBuckets(wrs, now), [wrs, now]);
  const topBy = (keyOf: (wr: BaseWorkRequest) => string) => {
    const counts = new Map<string, BaseWorkRequest[]>();
    for (const wr of [...openWrs, ...overdueWrs]) {
      const key = keyOf(wr);
      const list = counts.get(key) ?? [];
      list.push(wr);
      counts.set(key, list);
    }
    return [...counts.entries()].sort((a, b) => b[1].length - a[1].length).slice(0, 5)
      .map(([key, list]) => ({ key, list }));
  };
  const topBuildings = useMemo(() => topBy((wr) => wr.bl_id ?? "—"), [openWrs, overdueWrs]);
  const topTrades = useMemo(() => topBy((wr) => wr.TradeName ?? wr.TradeId ?? "unassigned"), [openWrs, overdueWrs]);

  // --- heatmap (per-day counts over the last 365 days, UTC) -----------------
  const heatDays = useMemo<HeatDay[]>(() => {
    const startMs = nowMs - 364 * DAY_MS;
    const startDay = Math.floor(startMs / DAY_MS);
    const todayDay = Math.floor(nowMs / DAY_MS);
    const map = new Map<string, number>();
    const bump = (ms: number) => {
      const key = new Date(Math.floor(ms / DAY_MS) * DAY_MS).toISOString().slice(0, 10);
      map.set(key, (map.get(key) ?? 0) + 1);
    };
    if (heatMetric === "created") for (const wr of wrs) { if (!isCancelled(wr)) bump(createdMs(wr)); }
    else if (heatMetric === "closed") for (const wr of wrs) { const c = completionMs(wr); if (!isCancelled(wr) && c !== null) bump(c); }
    else {
      for (let day = startDay; day <= todayDay; day++) {
        const atMs = day * DAY_MS + 86_399_999;
        const key = new Date(day * DAY_MS).toISOString().slice(0, 10);
        let count = 0;
        for (const wr of wrs) if (!isCancelled(wr) && isOverdueAt(wr, atMs)) count += 1;
        if (count) map.set(key, count);
      }
    }
    return [...map.entries()].map(([date, value]) => ({ date, value }));
  }, [wrs, nowMs, heatMetric]);

  const narrative = useMemo(() => executiveNarrative({ buckets, openWrs, overdueWrs, now }), [buckets, openWrs, overdueWrs, now]);

  useEffect(() => {
    registerExport(() => ({
      name: "analytics-overview-monthly.csv",
      csv: toCsv(
        ["Month", "Created", "Closed", "Backlog at month end", "Overdue at month end"],
        buckets.map((bucket) => [bucket.label, bucket.created, bucket.closed, bucket.backlogAtEnd, bucket.overdueAtEnd]),
      ),
    }));
  }, [registerExport, buckets]);

  return (
    <div className="space-y-4">
      {/* 1. Headline KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
        <KpiCard tone="blue" label="Open WRs" value={openWrs.length} sparkline={buckets.map((bucket) => bucket.backlogAtEnd)}
          sub="sparkline: backlog, last 12 months"
          onClick={() => onDrilldown({ title: "All open WRs", wrs: openWrs })} />
        <KpiCard tone="red" label="Overdue now" value={overdueWrs.length}
          onClick={() => onDrilldown({ title: "Currently overdue WRs", wrs: overdueWrs })} />
        <KpiCard tone={breachPct30 !== null && breachPct30 > 10 ? "amber" : "green"} label="SLA breach % (30d)"
          value={breachPct30 === null ? "—" : `${breachPct30.toFixed(1)}%`}
          sub={`${breaches30.length} of ${closedLast30.length} closed in 30d closed late`} />
        <KpiCard tone="slate" label="Closed this month" value={closedThisMonth} sub={lastBucket?.label ?? "—"} />
        <KpiCard tone="purple" label="Median completion (days)"
          value={medianPm === null && medianFj === null ? "—" : `PM ${medianPm === null ? "—" : medianPm.toFixed(1)} · FJ ${medianFj === null ? "—" : medianFj.toFixed(1)}`}
          sub="PM vs Fast Job" />
      </div>

      {/* 6. Executive narrative */}
      <Section title="Executive summary">
        {narrative.map((sentence, index) => <p key={index} className="text-xs leading-relaxed text-gray-700">{sentence}</p>)}
      </Section>

      {/* 2. 12-month trend */}
      <Section title="Created vs closed vs backlog — last 12 months (UTC)">
        <LineChart
          labels={buckets.map((bucket) => bucket.label)}
          series={[
            { name: "Created", color: "#2563eb", values: buckets.map((bucket) => bucket.created) },
            { name: "Closed", color: "#10b981", values: buckets.map((bucket) => bucket.closed) },
            { name: "Backlog (end of month)", color: "#8b5cf6", values: buckets.map((bucket) => bucket.backlogAtEnd), area: true },
          ]}
          onPointClick={(index, label) => {
            const bucket = buckets[index];
            if (bucket) onDrilldown({ title: `WR activity in ${label}`, subtitle: `${bucket.created} created · ${bucket.closed} closed · backlog ${bucket.backlogAtEnd}`, wrs: [...bucket.createdWrs, ...bucket.closedWrs] });
          }}
        />
      </Section>

      <div className="grid gap-4 lg:grid-cols-2">
        {/* 3a. Open by status stage */}
        <Section title="Open WRs by status stage">
          <DonutChart segments={stageSegments} centerLabel="Open WRs" emptyText="No open work requests." />
        </Section>
        {/* 3b. Open by type */}
        <Section title="Open WRs by type">
          {typeRows.length === 0 && <p className="py-6 text-center text-xs text-gray-500">No open work requests.</p>}
          <div className="space-y-1">
            {typeRows.map(({ type, list }) => (
              <HBarRow key={type} label={type} value={list.length} max={Math.max(1, ...typeRows.map((row) => row.list.length))}
                color={TYPE_COLORS[type] ?? "#2563eb"} display={`${list.length}`}
                sub="Click to drill down" onClick={() => onDrilldown({ title: `Open ${type} work requests`, wrs: list })} />
            ))}
          </div>
        </Section>
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        {/* 4a. Aging */}
        <Section title="Open WR aging">
          <div className="space-y-1">
            {aging.map((bucket) => (
              <HBarRow key={bucket.key} label={bucket.label} value={bucket.count} max={Math.max(1, ...aging.map((entry) => entry.count))}
                color="#f59e0b" onClick={() => onDrilldown({ title: `Open WRs aged ${bucket.label}`, wrs: bucket.wrs })} />
            ))}
          </div>
        </Section>
        {/* 4b. Top buildings */}
        <Section title="Top 5 buildings (open + overdue)">
          <div className="space-y-1">
            {topBuildings.map(({ key, list }) => (
              <HBarRow key={key} label={key} value={list.length} max={Math.max(1, ...topBuildings.map((row) => row.list.length))}
                color="#2563eb" onClick={() => onDrilldown({ title: `Open + overdue WRs in ${key}`, wrs: list })} />
            ))}
            {!topBuildings.length && <p className="py-6 text-center text-xs text-gray-500">No open work requests.</p>}
          </div>
        </Section>
        {/* 4c. Top trades */}
        <Section title="Top 5 trades (open + overdue)">
          <div className="space-y-1">
            {topTrades.map(({ key, list }) => (
              <HBarRow key={key} label={key} value={list.length} max={Math.max(1, ...topTrades.map((row) => row.list.length))}
                color="#0891b2" onClick={() => onDrilldown({ title: `Open + overdue WRs in trade ${key}`, wrs: list })} />
            ))}
            {!topTrades.length && <p className="py-6 text-center text-xs text-gray-500">No open work requests.</p>}
          </div>
        </Section>
      </div>

      {/* 5. Activity heatmap */}
      <Section title="Activity — last 12 months" right={
        <div className="inline-flex overflow-hidden rounded border border-gray-300 text-xs font-medium no-print">
          {HEAT_METRICS.map((metric) => (
            <button key={metric.key} onClick={() => setHeatMetric(metric.key)} aria-pressed={heatMetric === metric.key}
              className={`px-2.5 py-1.5 ${heatMetric === metric.key ? "bg-blue-600 text-white" : "bg-white text-gray-700 hover:bg-gray-100"}`}>
              {metric.label}
            </button>
          ))}
        </div>
      }>
        <HeatmapCalendar days={heatDays} now={now} />
      </Section>
    </div>
  );
}
