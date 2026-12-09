"use client";

import { useMemo, useState } from "react";

import { IMPACT_CLASS_LABELS, IMPACT_CLASS_PILL, missionWindowDays } from "@cafm/shared-schema";

import type { MissionEvent } from "@cafm/shared-schema";

import { buildingIdOf, impactClassOf } from "@/lib/pm-coordination";

import type { CoordinationItem } from "@/lib/pm-coordination";

import { GatePill } from "@/components/modules/PmCoordinationWorkspace";

// V144 (Section 193): shared outage calendar - one month grid where every day lists
// that day's coordination items as compact chips (trade, building, impact pill, gate
// pill; chip border colored by impact class) and Mission Control ops windows render as
// labeled colored bands across the days they span. Clicking a chip opens the item's
// PmCoordinationWorkspace. Date-only comparisons on targetDate (YYYY-MM-DD).

const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const pad2 = (n: number) => String(n).padStart(2, "0");
const isoOf = (year: number, month: number, day: number) => `${year}-${pad2(month)}-${pad2(day)}`;
const daysInMonth = (year: number, month: number) => new Date(Date.UTC(year, month, 0)).getDate();
const firstWeekdayMondayFirst = (year: number, month: number) => (new Date(Date.UTC(year, month - 1, 1)).getUTCDay() + 6) % 7;
const shiftMonth = (view: { year: number; month: number }, delta: number) => {
  const total = view.year * 12 + (view.month - 1) + delta;
  return { year: Math.floor(total / 12), month: (total % 12) + 1 };
};

const IMPACT_BORDER = ["border-slate-400", "border-amber-500", "border-orange-500", "border-rose-500", "border-red-600"];
const CRITIC_BAND: Record<string, string> = { Critical: "bg-red-600", High: "bg-orange-500", Standard: "bg-sky-500" };

const select = "rounded border px-2 py-1 text-sm";

export function OutageCalendar({ items, missionEvents, teams, tradeOf, onOpenItem }: {
  items: CoordinationItem[];
  missionEvents: MissionEvent[];
  teams: { id: string; code: string }[];
  tradeOf: (item: CoordinationItem) => string;
  onOpenItem: (item: CoordinationItem) => void;
}) {
  const now = new Date();
  const [view, setView] = useState({ year: now.getFullYear(), month: now.getMonth() + 1 });
  const [building, setBuilding] = useState("");
  const [trade, setTrade] = useState("");
  const [impact, setImpact] = useState("all");
  const [team, setTeam] = useState("");
  const [gate, setGate] = useState("all");
  const [search, setSearch] = useState("");

  const buildings = useMemo(() => [...new Set(items.map((item) => buildingIdOf(item)).filter(Boolean))].sort(), [items]);
  const trades = useMemo(() => [...new Set(items.map(tradeOf).filter(Boolean))].sort(), [items]);

  const filtered = useMemo(() => items.filter((item) =>
    (!building || buildingIdOf(item) === building) &&
    (!trade || tradeOf(item) === trade) &&
    (impact === "all" || impactClassOf(item) === Number(impact)) &&
    (!team || item.teamIds.includes(team)) &&
    (gate === "all" || item.gate.state === gate) &&
    (!search.trim() || `${item.equipment} ${item.pmsId} ${item.wrId ?? ""} ${item.location}`.toLowerCase().includes(search.trim().toLowerCase()))
  ), [items, building, trade, impact, team, gate, search]);

  const byDay = useMemo(() => {
    const map = new Map<string, CoordinationItem[]>();
    for (const item of filtered) {
      const day = item.targetDate.slice(0, 10);
      map.set(day, [...(map.get(day) ?? []), item]);
    }
    return map;
  }, [filtered]);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, MissionEvent[]>();
    for (const event of missionEvents) {
      const window = missionWindowDays(event);
      // cap the band at the displayed month edges; iterate days of the window (bounded)
      const cursor = new Date(`${window.from}T00:00:00Z`);
      const end = new Date(`${window.to}T00:00:00Z`);
      for (let guard = 0; guard < 370 && cursor <= end; guard++) {
        const day = isoOf(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, cursor.getUTCDate());
        map.set(day, [...(map.get(day) ?? []), event]);
        cursor.setUTCDate(cursor.getUTCDate() + 1);
      }
    }
    return map;
  }, [missionEvents]);

  const cells = useMemo(() => {
    const { year, month } = view;
    const offset = firstWeekdayMondayFirst(year, month);
    const count = daysInMonth(year, month);
    const arr: (number | null)[] = [...Array<null>(offset).fill(null), ...Array.from({ length: count }, (_, i) => i + 1)];
    while (arr.length % 7 !== 0) arr.push(null);
    return arr;
  }, [view]);

  const todayIso = isoOf(now.getFullYear(), now.getMonth() + 1, now.getDate());

  return <section className="space-y-3" aria-label="Shared outage calendar">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-lg font-bold">Outage Calendar</h2>
      <span className="ml-auto flex items-center gap-2">
        <button type="button" aria-label="Previous month" className="rounded border bg-white px-2 py-1 hover:bg-slate-50" onClick={() => setView((v) => shiftMonth(v, -1))}>‹</button>
        <strong>{MONTH_NAMES[view.month - 1]} {view.year}</strong>
        <button type="button" aria-label="Next month" className="rounded border bg-white px-2 py-1 hover:bg-slate-50" onClick={() => setView((v) => shiftMonth(v, 1))}>›</button>
        <button type="button" className="rounded border bg-white px-2 py-1 hover:bg-slate-50" onClick={() => setView({ year: now.getFullYear(), month: now.getMonth() + 1 })}>Today</button>
      </span>
    </div>
    <div className="flex flex-wrap gap-2">
      <input aria-label="Search equipment PMS or WR" className={`${select} min-w-40`} placeholder="Search equipment / PMS / WR…" value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label="Calendar filter building" className={select} value={building} onChange={(event) => setBuilding(event.target.value)}><option value="">All buildings</option>{buildings.map((b) => <option key={b}>{b}</option>)}</select>
      <select aria-label="Calendar filter trade" className={select} value={trade} onChange={(event) => setTrade(event.target.value)}><option value="">All trades</option>{trades.map((t) => <option key={t}>{t}</option>)}</select>
      <select aria-label="Calendar filter impact class" className={select} value={impact} onChange={(event) => setImpact(event.target.value)}><option value="all">All impact classes</option>{[0, 1, 2, 3, 4].map((v) => <option key={v} value={v}>{v} · {IMPACT_CLASS_LABELS[v]}</option>)}</select>
      <select aria-label="Calendar filter team" className={select} value={team} onChange={(event) => setTeam(event.target.value)}><option value="">All teams</option>{teams.map((t) => <option key={t.id} value={t.id}>{t.code}</option>)}</select>
      <select aria-label="Calendar filter gate" className={select} value={gate} onChange={(event) => setGate(event.target.value)}><option value="all">All gate statuses</option>{["None", "Action", "Discussion", "Postpone", "Cleared"].map((g) => <option key={g} value={g}>{g}</option>)}</select>
    </div>
    <div className="overflow-auto rounded border bg-white">
      <div className="grid grid-cols-7 border-b bg-slate-50 text-center text-[10px] font-semibold uppercase text-slate-500">
        {WEEKDAYS.map((d) => <div key={d} className="p-1">{d}</div>)}
      </div>
      <div className="grid grid-cols-7">
        {cells.map((day, index) => {
          if (day === null) return <div key={`empty-${index}`} className="min-h-24 border-b border-r bg-slate-50/50" />;
          const iso = isoOf(view.year, view.month, day);
          const dayItems = byDay.get(iso) ?? [];
          const dayEvents = eventsByDay.get(iso) ?? [];
          return <div key={iso} className={`min-h-24 border-b border-r p-1 align-top ${iso === todayIso ? "bg-blue-50" : ""}`}>
            {dayEvents.map((event) => <div key={event.id} title={`${event.missionRef} · ${event.missionName} · ${event.eventType} · ${event.criticality} · ${event.facilityConstraint.replace(/_/g, " ")}`} className={`truncate rounded px-1 text-[10px] font-semibold text-white ${CRITIC_BAND[event.criticality] ?? "bg-slate-500"}`}>{event.missionRef}</div>)}
            <div className={`text-xs ${iso === todayIso ? "font-bold text-blue-800" : "text-slate-500"}`}>{day}</div>
            <div className="mt-0.5 space-y-0.5">
              {dayItems.map((item) => {
                const impactClass = impactClassOf(item);
                return <button key={item.key} type="button" onClick={() => onOpenItem(item)}
                  title={`${item.source === "WR" ? `WR ${item.wrId}` : `PMS ${item.pmsId}`} · ${formatDateSafe(item.targetDate)} · ${item.equipment} · ${item.location} · impact ${impactClass} (${IMPACT_CLASS_LABELS[impactClass]}) · gate ${item.gate.state}`}
                  className={`flex w-full items-center gap-1 truncate rounded border-l-4 bg-white px-1 py-0.5 text-left text-[10px] hover:bg-slate-50 ${IMPACT_BORDER[impactClass]}`}>
                  <span className={`rounded-full border px-1 font-bold ${IMPACT_CLASS_PILL[impactClass]}`}>{impactClass}</span>
                  <span className="truncate">{tradeOf(item) || "—"} · {buildingIdOf(item)}</span>
                  <span className="ml-auto"><GatePill state={item.gate.state} /></span>
                </button>;
              })}
            </div>
          </div>;
        })}
      </div>
    </div>
    <p className="text-xs text-slate-500">{filtered.length} of {items.length} coordination items match the calendar filters · mission bands: red = Critical, orange = High, blue = Standard ops window</p>
  </section>;
}

const formatDateSafe = (iso: string) => iso.slice(0, 10);
