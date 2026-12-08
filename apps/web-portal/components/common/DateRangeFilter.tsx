"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";

import { formatDateDDMMYYYY, parseDateDDMMYYYY } from "@cafm/shared-schema";

// V142 (Section 191): reusable date-range filter for the overview grids (WRDataGrid
// due/margin/created columns). Plain React + Tailwind only, no date library.
// UX contract (Gregor's spec): calendar icon in the header cell opens a month-grid
// popup; FIRST day click = From (applied immediately, popup stays open); SECOND day
// click = To (swapped if earlier, popup closes); outside click with only From chosen
// = single-date filter (that calendar day only); Esc closes and keeps the current
// filter; From/To text fields (DD-MM-YYYY) commit on Enter/blur with the house red
// hint "Enter a valid date as DD-MM-YYYY."; Clear removes both dates.
// from/to are ISO YYYY-MM-DD strings; "" = not set. from-only means that one day.

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAY_INITIALS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const isoOf = (year: number, month: number, day: number) => `${year}-${pad2(month)}-${pad2(day)}`;
const partsOf = (iso: string): [number, number, number] | null => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
};
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getDate();
const firstWeekdayMondayFirst = (year: number, month: number) => (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
const shiftMonth = (view: { year: number; month: number }, delta: number) => {
  const total = view.year * 12 + (view.month - 1) + delta;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
};

export interface DateRangeFilterProps {
  label: string;
  from: string;
  to: string;
  onChange: (from: string, to: string) => void;
}

export function DateRangeFilter({ label, from, to, onChange }: DateRangeFilterProps) {
  const [open, setOpen] = useState(false);
  const now = new Date();
  const [view, setView] = useState<{ year: number; month: number }>(() => {
    const parts = partsOf(from);
    return parts ? { year: parts[0], month: parts[1] } : { year: now.getFullYear(), month: now.getMonth() + 1 };
  });
  const [draftFrom, setDraftFrom] = useState(formatDateDDMMYYYY(from));
  const [draftTo, setDraftTo] = useState(formatDateDDMMYYYY(to));
  const [error, setError] = useState("");
  const rootRef = useRef<HTMLSpanElement>(null);
  // Mirror of the applied filter so a blur-commit followed by a day click in the
  // same event sequence still sees the latest values (props lag one render).
  const appliedRef = useRef({ from, to });
  appliedRef.current = { from, to };

  useEffect(() => {
    if (!open) return;
    setDraftFrom(formatDateDDMMYYYY(from));
    setDraftTo(formatDateDDMMYYYY(to));
    setError("");
    const parts = partsOf(from);
    if (parts) setView({ year: parts[0], month: parts[1] });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onMouseDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onMouseDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onMouseDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const clickDay = (day: number) => {
    const iso = isoOf(view.year, view.month, day);
    const current = appliedRef.current;
    setError("");
    if (current.from && current.to) {
      appliedRef.current = { from: iso, to: "" };
      onChange(iso, ""); // restart: first click of a new range, applies immediately
    } else if (current.from && !current.to) {
      if (iso < current.from) {
        appliedRef.current = { from: iso, to: current.from };
        onChange(iso, current.from); // swapped so the range stays well ordered
      } else {
        appliedRef.current = { from: current.from, to: iso };
        onChange(current.from, iso);
      }
      setOpen(false); // range complete
    } else {
      appliedRef.current = { from: iso, to: "" };
      onChange(iso, ""); // From only: single-date filter until a To is chosen
    }
  };

  const commitText = () => {
    const fromIso = draftFrom.trim() ? parseDateDDMMYYYY(draftFrom) : "";
    const toIso = draftTo.trim() ? parseDateDDMMYYYY(draftTo) : "";
    if (draftFrom.trim() && !fromIso) { setError("Enter a valid date as DD-MM-YYYY."); return; }
    if (draftTo.trim() && !toIso) { setError("Enter a valid date as DD-MM-YYYY."); return; }
    setError("");
    let nextFrom = fromIso ?? "";
    let nextTo = toIso ?? "";
    if (nextFrom && nextTo && nextTo < nextFrom) { const swap = nextFrom; nextFrom = nextTo; nextTo = swap; }
    setDraftFrom(formatDateDDMMYYYY(nextFrom));
    setDraftTo(formatDateDDMMYYYY(nextTo));
    appliedRef.current = { from: nextFrom, to: nextTo };
    onChange(nextFrom, nextTo);
  };

  const cells = useMemo(() => {
    const { year, month } = view;
    const offset = firstWeekdayMondayFirst(year, month);
    const count = daysInMonth(year, month);
    const arr: (number | null)[] = [...Array<null>(offset).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
    while (arr.length % 7 !== 0) arr.push(null);
    return arr;
  }, [view]);

  const todayIso = isoOf(now.getFullYear(), now.getMonth() + 1, now.getDate());
  const active = Boolean(from || to);
  const summary = !active ? "" : from && !to ? formatDateDDMMYYYY(from) : `${formatDateDDMMYYYY(from)} → ${formatDateDDMMYYYY(to)}`;

  return (
    <span ref={rootRef} className="relative ml-1 inline-block align-middle">
      <button type="button" aria-label={`Date range filter for ${label}`} aria-expanded={open}
        title={active ? `${label} date range: ${summary}` : `Filter ${label} by date range`}
        onClick={() => setOpen((current) => !current)}
        className={`rounded border px-1 py-0.5 text-xs leading-none ${active ? "border-blue-600 bg-blue-600 text-white" : "bg-white text-slate-600 hover:bg-slate-50"}`}>▦</button>
      {open && (
        <span role="dialog" aria-label={`Date range for ${label}`} className="absolute left-0 top-full z-30 mt-1 block w-64 rounded border bg-white p-2 text-left text-xs shadow-lg">
          <span className="flex items-center justify-between">
            <button type="button" aria-label="Previous month" className="rounded border bg-white px-1.5 py-0.5 hover:bg-slate-50" onClick={() => setView((v) => shiftMonth(v, -1))}>‹</button>
            <strong>{MONTH_NAMES[view.month - 1]} {view.year}</strong>
            <button type="button" aria-label="Next month" className="rounded border bg-white px-1.5 py-0.5 hover:bg-slate-50" onClick={() => setView((v) => shiftMonth(v, 1))}>›</button>
          </span>
          <span className="mt-1 grid grid-cols-7 gap-0.5 text-center text-[10px] text-slate-500">
            {WEEKDAY_INITIALS.map((d) => <span key={d} className="py-0.5">{d}</span>)}
            {cells.map((day, index) => day === null ? <span key={`empty-${index}`} /> : (
              <button key={day} type="button" aria-label={formatDateDDMMYYYY(isoOf(view.year, view.month, day))}
                onClick={() => clickDay(day)}
                className={`rounded py-0.5 ${isoOf(view.year, view.month, day) === todayIso ? "ring-1 ring-slate-400" : ""} ${from && isoOf(view.year, view.month, day) === from || to && isoOf(view.year, view.month, day) === to ? "bg-blue-600 font-semibold text-white" : from && to && isoOf(view.year, view.month, day) > from && isoOf(view.year, view.month, day) < to ? "bg-blue-100 text-blue-900" : "hover:bg-slate-100"}`}>{day}</button>
            ))}
          </span>
          <label className="mt-2 block text-[10px] text-slate-500">From
            <input aria-label={`From date for ${label}`} placeholder="DD-MM-YYYY" inputMode="numeric" autoComplete="off" value={draftFrom}
              onChange={(event) => { setDraftFrom(event.target.value); if (error) setError(""); }}
              onBlur={commitText}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitText(); } }}
              className={`mt-0.5 w-full rounded border px-1 py-1 ${error && draftFrom.trim() && !parseDateDDMMYYYY(draftFrom) ? "border-red-600" : ""}`} />
          </label>
          <label className="mt-1 block text-[10px] text-slate-500">To
            <input aria-label={`To date for ${label}`} placeholder="DD-MM-YYYY" inputMode="numeric" autoComplete="off" value={draftTo}
              onChange={(event) => { setDraftTo(event.target.value); if (error) setError(""); }}
              onBlur={commitText}
              onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); commitText(); } }}
              className={`mt-0.5 w-full rounded border px-1 py-1 ${error && draftTo.trim() && !parseDateDDMMYYYY(draftTo) ? "border-red-600" : ""}`} />
          </label>
          {error && <span role="alert" className="mt-1 block rounded bg-red-50 px-2 py-1 text-xs text-red-700">{error}</span>}
          <span className="mt-2 flex justify-end">
            <button type="button" onClick={() => { setDraftFrom(""); setDraftTo(""); setError(""); appliedRef.current = { from: "", to: "" }; onChange("", ""); }}
              className="rounded border bg-white px-2 py-1 text-slate-700 hover:bg-slate-50">Clear</button>
          </span>
        </span>
      )}
    </span>
  );
}

// Compact read-only summary for the grid's filter row: replaces the generic "Filter"
// text input on date columns and offers a small ✕ to clear the active range.
export function DateRangeFilterSummary({ label, from, to, onClear }: { label: string; from: string; to: string; onClear: () => void }) {
  if (!from && !to) return <span className="block truncate px-1 py-1 text-slate-400">Filter</span>;
  const text = from && !to ? formatDateDDMMYYYY(from) : `${formatDateDDMMYYYY(from)} → ${formatDateDDMMYYYY(to)}`;
  return (
    <span className="flex items-center gap-1">
      <span className="min-w-0 flex-1 truncate rounded bg-blue-50 px-1 py-1 text-blue-900" title={`${label}: ${text}`}>{text}</span>
      <button type="button" aria-label={`Clear date filter for ${label}`} title={`Clear ${label} date filter`} onClick={onClear}
        className="shrink-0 rounded border bg-white px-1 text-xs text-slate-600 hover:bg-slate-50">✕</button>
    </span>
  );
}
