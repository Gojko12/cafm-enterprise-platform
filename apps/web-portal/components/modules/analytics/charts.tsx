"use client";

// V146 (Section 195): hand-rolled pure-SVG chart kit for Analytics 2.0. NO new
// dependencies (no recharts/d3 - bundle weight + no internet-at-build risk).
// House styling: gray-200 (#e5e7eb) grid/borders, text-[11px]/text-xs labels,
// tabular numbers. All charts are deterministic; hover tooltips use <title>,
// and every segment/bar/point accepts a click callback that feeds the existing
// DrilldownDrawer. ColumnChart/HBarRow stay in analytics-ui.tsx untouched.

import React from "react";

const GRID = "#e5e7eb";
const AXIS_TEXT = "#6b7280";

// ---------------------------------------------------------------------------
// Sparkline: inline 12-point trend for KpiCard
// ---------------------------------------------------------------------------

export function Sparkline({ points, width = 96, height = 26, color = "#2563eb" }: {
  points: number[];
  width?: number;
  height?: number;
  color?: string;
}) {
  if (!points.length) return null;
  const max = Math.max(1, ...points);
  const min = Math.min(0, ...points);
  const span = max - min || 1;
  const stepX = points.length > 1 ? width / (points.length - 1) : 0;
  const yOf = (value: number) => height - 2 - ((value - min) / span) * (height - 4);
  const line = points.map((value, index) => `${(index * stepX).toFixed(1)},${yOf(value).toFixed(1)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${width} ${height}`} width={width} height={height} className="mt-1 inline-block" role="img" aria-label="12-month trend">
      <polyline fill="none" stroke={color} strokeWidth={1.8} points={line} strokeLinejoin="round" strokeLinecap="round" />
      {points.map((value, index) => (
        <circle key={index} cx={index * stepX} cy={yOf(value)} r={1.8} fill={color}>
          <title>{value}</title>
        </circle>
      ))}
    </svg>
  );
}

// ---------------------------------------------------------------------------
// LineChart: multi-series (2-3) with y grid, x labels, optional area fill
// ---------------------------------------------------------------------------

export interface LineSeries {
  name: string;
  color: string;
  values: number[];
  /** Fill the area under this series (used for backlog). */
  area?: boolean;
}

export function LineChart({ labels, series, height = 230, onPointClick, emptyText }: {
  labels: string[];
  series: LineSeries[];
  height?: number;
  onPointClick?: (index: number, label: string) => void;
  emptyText?: string;
}) {
  const width = 760;
  const margin = { top: 14, right: 12, bottom: 34, left: 36 };
  const innerW = width - margin.left - margin.right;
  const innerH = height - margin.top - margin.bottom;
  const maxValue = Math.max(1, ...series.flatMap((entry) => entry.values));
  const count = Math.max(labels.length, ...series.map((entry) => entry.values.length));
  if (!count || !series.some((entry) => entry.values.some((value) => value > 0))) {
    return <p className="py-8 text-center text-xs text-gray-500">{emptyText ?? "No data for the current filters."}</p>;
  }
  const slot = innerW / Math.max(count, 1);
  const xOf = (index: number) => margin.left + slot * index + slot / 2;
  const yOf = (value: number) => margin.top + innerH - (value / maxValue) * innerH;
  const labelEvery = Math.ceil(count / 12);
  return (
    <div className="relative">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full" role="img">
        {[0, 0.25, 0.5, 0.75, 1].map((fraction) => {
          const y = margin.top + innerH - fraction * innerH;
          return (
            <g key={fraction}>
              <line x1={margin.left} y1={y} x2={width - margin.right} y2={y} stroke={GRID} strokeWidth={1} />
              <text x={margin.left - 5} y={y + 3} textAnchor="end" fontSize={9} fill={AXIS_TEXT}>{Math.round(fraction * maxValue)}</text>
            </g>
          );
        })}
        {series.map((entry) => entry.area && entry.values.length > 1 ? (
          <polygon key={`area-${entry.name}`}
            points={`${xOf(0)},${yOf(entry.values[0] ?? 0)} ${entry.values.map((value, index) => `${xOf(index)},${yOf(value)}`).join(" ")} ${xOf(entry.values.length - 1)},${margin.top + innerH}`}
            fill={entry.color} opacity={0.12} stroke="none" />
        ) : null)}
        {series.map((entry) => (
          <polyline key={entry.name} fill="none" stroke={entry.color} strokeWidth={2}
            points={entry.values.map((value, index) => `${xOf(index)},${yOf(value)}`).join(" ")} strokeLinejoin="round" />
        ))}
        {series.flatMap((entry) => entry.values.map((value, index) => (
          <circle key={`${entry.name}-${index}`} cx={xOf(index)} cy={yOf(value)} r={2.6} fill={entry.color}>
            <title>{`${labels[index] ?? index} — ${entry.name}: ${value}`}</title>
          </circle>
        )))}
        {labels.map((label, index) => (index % labelEvery === 0 || index === labels.length - 1) ? (
          <text key={label + index} x={xOf(index)} y={height - 8} textAnchor="middle" fontSize={8.5} fill={AXIS_TEXT}
            transform={count > 14 ? `rotate(-38 ${xOf(index)} ${height - 8})` : undefined}>{label}</text>
        ) : null)}
        {onPointClick && labels.map((label, index) => (
          <rect key={`hit-${index}`} x={margin.left + slot * index} y={margin.top} width={slot} height={innerH}
            fill="transparent" className="cursor-pointer" onClick={() => onPointClick(index, label)}>
            <title>{`Drill down: ${label}`}</title>
          </rect>
        ))}
      </svg>
      <div className="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-gray-600">
        {series.map((entry) => (
          <span key={entry.name} className="inline-flex items-center gap-1">
            <span className="inline-block h-0.5 w-4" style={{ background: entry.color }} /> {entry.name}
          </span>
        ))}
      </div>
      {onPointClick && <p className="mt-0.5 text-[10px] text-blue-600">Click a month to drill down</p>}
    </div>
  );
}

// ---------------------------------------------------------------------------
// DonutChart: categorical share with center total, legend, clickable segments
// ---------------------------------------------------------------------------

export interface DonutSegment {
  name: string;
  value: number;
  color: string;
  onClick?: () => void;
}

export function DonutChart({ segments, size = 190, thickness = 26, centerLabel = "Total", emptyText }: {
  segments: DonutSegment[];
  size?: number;
  thickness?: number;
  centerLabel?: string;
  emptyText?: string;
}) {
  const total = segments.reduce((sum, segment) => sum + segment.value, 0);
  if (!total) return <p className="py-8 text-center text-xs text-gray-500">{emptyText ?? "No data for the current filters."}</p>;
  const radius = (size - thickness) / 2;
  const circumference = 2 * Math.PI * radius;
  let offset = 0;
  return (
    <div className="flex flex-wrap items-center gap-4">
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label="Donut chart">
        <circle cx={size / 2} cy={size / 2} r={radius} fill="none" stroke={GRID} strokeWidth={thickness} />
        {segments.filter((segment) => segment.value > 0).map((segment) => {
          const length = (segment.value / total) * circumference;
          const node = (
            <circle key={segment.name} cx={size / 2} cy={size / 2} r={radius} fill="none"
              stroke={segment.color} strokeWidth={thickness}
              strokeDasharray={`${length} ${circumference - length}`}
              strokeDashoffset={-offset}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
              className={segment.onClick ? "cursor-pointer" : undefined}
              onClick={segment.onClick}>
              <title>{`${segment.name}: ${segment.value} (${((segment.value / total) * 100).toFixed(1)}%)`}</title>
            </circle>
          );
          offset += length;
          return node;
        })}
        <text x={size / 2} y={size / 2 - 4} textAnchor="middle" fontSize={20} fontWeight={700} fill="#111827">{total}</text>
        <text x={size / 2} y={size / 2 + 14} textAnchor="middle" fontSize={10} fill={AXIS_TEXT}>{centerLabel}</text>
      </svg>
      <div className="space-y-1 text-[11px] text-gray-700">
        {segments.map((segment) => (
          <button key={segment.name} type="button" onClick={segment.onClick}
            className={`flex w-full items-center gap-1.5 rounded px-1 py-0.5 text-left ${segment.onClick ? "hover:bg-blue-50" : ""}`}>
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ background: segment.color }} />
            <span className="flex-1 font-medium">{segment.name}</span>
            <span className="tabular-nums font-semibold text-gray-900">{segment.value}</span>
            <span className="tabular-nums text-gray-500">({total ? ((segment.value / total) * 100).toFixed(0) : 0}%)</span>
          </button>
        ))}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// HeatmapCalendar: GitHub-style 12-month day grid, one metric at a time
// ---------------------------------------------------------------------------

export interface HeatDay {
  /** YYYY-MM-DD (UTC) */
  date: string;
  value: number;
}

const HEAT_COLORS = ["#ebedf0", "#9be9a8", "#40c463", "#30a14e", "#216e39"];

export function heatColor(value: number, max: number): string {
  if (value <= 0 || max <= 0) return HEAT_COLORS[0];
  const ratio = value / max;
  const index = ratio <= 0.25 ? 1 : ratio <= 0.5 ? 2 : ratio <= 0.75 ? 3 : 4;
  return HEAT_COLORS[index];
}

export function HeatmapCalendar({ days, now, cell = 12, gap = 3, emptyText }: {
  days: readonly HeatDay[];
  now: Date;
  cell?: number;
  gap?: number;
  emptyText?: string;
}) {
  const byDate = new Map(days.map((day) => [day.date, day.value]));
  const max = Math.max(0, ...days.map((day) => day.value));
  // Start on the Monday of the week containing (today - 364 days) -> ~53 columns.
  const todayMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const startMs = todayMs - 364 * 86_400_000;
  const startDow = (new Date(startMs).getUTCDay() + 6) % 7; // Monday-first
  const firstMonday = startMs - startDow * 86_400_000;
  const columnCount = Math.ceil((todayMs - firstMonday) / (7 * 86_400_000)) + 1;
  const width = 14 + columnCount * (cell + gap);
  const height = 14 + 7 * (cell + gap) + 18;
  const todayIso = new Date(todayMs).toISOString().slice(0, 10);
  if (!days.length) return <p className="py-8 text-center text-xs text-gray-500">{emptyText ?? "No activity in the last 12 months."}</p>;

  const monthLabels: { x: number; label: string }[] = [];
  let lastMonth = -1;
  const cells: React.ReactNode[] = [];
  for (let column = 0; column < columnCount; column++) {
    for (let row = 0; row < 7; row++) {
      const dayMs = firstMonday + (column * 7 + row) * 86_400_000;
      if (dayMs > todayMs) continue;
      const iso = new Date(dayMs).toISOString().slice(0, 10);
      const value = byDate.get(iso) ?? 0;
      const x = 14 + column * (cell + gap);
      const y = 14 + row * (cell + gap);
      const month = Number(iso.slice(5, 7));
      if (row === 0 && month !== lastMonth) {
        lastMonth = month;
        monthLabels.push({ x, label: iso.slice(0, 7) });
      }
      cells.push(
        <rect key={iso} x={x} y={y} width={cell} height={cell} rx={2}
          fill={heatColor(value, max)} stroke={iso === todayIso ? "#2563eb" : "transparent"} strokeWidth={iso === todayIso ? 1.6 : 0}>
          <title>{`${iso}: ${value}`}</title>
        </rect>,
      );
    }
  }
  return (
    <svg viewBox={`0 0 ${width} ${height}`} className="w-full max-w-full overflow-x-auto" role="img" aria-label="Activity heatmap, last 12 months">
      {monthLabels.map((entry) => (
        <text key={entry.label} x={entry.x} y={9} fontSize={9} fill={AXIS_TEXT}>{entry.label}</text>
      ))}
      {cells}
      <g fontSize={8.5} fill={AXIS_TEXT}>
        {[0, 2, 4, 6].map((row) => <text key={row} x={0} y={14 + row * (cell + gap) + cell - 2}>{["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"][row]}</text>)}
      </g>
      <g>
        {HEAT_COLORS.map((color, index) => (
          <rect key={color} x={width - 14 - (HEAT_COLORS.length - index) * (cell + gap) + 0} y={height - 12} width={cell} height={cell} rx={2} fill={color} />
        ))}
        <text x={width - 14 - HEAT_COLORS.length * (cell + gap) - 4} y={height - 3} fontSize={8.5} fill={AXIS_TEXT} textAnchor="end">less</text>
        <text x={width - 10} y={height - 3} fontSize={8.5} fill={AXIS_TEXT}>more</text>
      </g>
    </svg>
  );
}
