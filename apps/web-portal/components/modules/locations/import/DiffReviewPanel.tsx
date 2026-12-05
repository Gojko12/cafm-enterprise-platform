"use client";

import React from "react";
import type { FloorDiff } from "@/lib/floor-import/types";

// V121 (Section 170): the heart of the import wizard - the three diff panels
// (new / missing / changed) with counts and checkboxes. Missing rooms are
// kept by default and only flagged; their action links point at the Room
// Registry (decommission wizard, V87 remove-CAD-rooms card). Rename hints are
// display-only and never auto-applied.

export function DiffReviewPanel({ diff, selectedNew, selectedChanged, onToggleNew, onToggleChanged, registryHref }: {
  diff: FloorDiff;
  selectedNew: ReadonlySet<string>;
  selectedChanged: ReadonlySet<string>;
  onToggleNew: (code: string) => void;
  onToggleChanged: (code: string) => void;
  registryHref: string;
}) {
  const section = (title: string, count: number, children: React.ReactNode) => (
    <section className="rounded-lg border bg-white">
      <header className="flex items-center justify-between border-b px-3 py-2">
        <h3 className="text-sm font-semibold">{title}</h3>
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs">{count}</span>
      </header>
      <div className="max-h-56 space-y-1 overflow-y-auto p-2">{children}</div>
    </section>
  );
  const row = (checked: boolean, onToggle: () => void, cells: React.ReactNode) => (
    <label className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 px-2 py-1 text-xs">
      <input type="checkbox" checked={checked} onChange={onToggle} />
      {cells}
    </label>
  );
  return (
    <div className="space-y-2">
      {section(`New rooms (import)`, diff.newRooms.length, diff.newRooms.length === 0 ? <p className="px-1 py-1 text-xs text-slate-500">No new rooms in this drawing.</p> : diff.newRooms.map((entry) => row(
        selectedNew.has(entry.code), () => onToggleNew(entry.code),
        <>
          <span className="font-mono font-semibold">{entry.code}</span>
          {entry.code !== entry.incoming.RoomCode && <span className="text-amber-700">renamed from {entry.incoming.RoomCode}</span>}
          <span className="flex-1 truncate">{entry.incoming.Name}</span>
          <span className="text-slate-500">{entry.incoming.NetAreaM2 ?? "?"} m²</span>
        </>,
      )))}
      {section(`Missing from drawing (kept + flagged)`, diff.missingRooms.length, diff.missingRooms.length === 0 ? <p className="px-1 py-1 text-xs text-slate-500">Every CAFM room of this floor is in the drawing.</p> : diff.missingRooms.map((entry) => (
        <div key={entry.room.RoomCode} className="rounded border border-amber-200 bg-amber-50 px-2 py-1 text-xs">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono font-semibold">{entry.room.RoomCode}</span>
            <span className="flex-1 truncate">{entry.room.Name}</span>
            <span className="text-slate-500">{entry.room.NetAreaM2 ?? "?"} m²</span>
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-amber-800">will be flagged missing</span>
          </div>
          {entry.renameHint && <p className="mt-0.5 text-amber-800">Possible rename (suggestion only, not applied): {entry.room.Name} → {entry.renameHint}</p>}
          <p className="mt-0.5 text-slate-500">Kept as is. To decommission or remove it: <a className="text-blue-700 underline" href={registryHref} target="_blank" rel="noreferrer">open the Room Registry</a>.</p>
        </div>
      )))}
      {section(`Changed rooms (update)`, diff.changedRooms.length, diff.changedRooms.length === 0 ? <p className="px-1 py-1 text-xs text-slate-500">No area or name changes beyond tolerance.</p> : diff.changedRooms.map((entry) => row(
        selectedChanged.has(entry.code), () => onToggleChanged(entry.code),
        <>
          <span className="font-mono font-semibold">{entry.code}</span>
          <span className="flex-1 truncate">{entry.nameChanged ? <>{entry.room.Name} → {entry.incoming.Name}</> : entry.incoming.Name}</span>
          <span className="text-slate-500">{entry.room.NetAreaM2 ?? "?"} → {entry.incoming.NetAreaM2 ?? "?"} m²{entry.room.NetAreaM2 != null && entry.incoming.NetAreaM2 != null ? ` (Δ ${entry.areaDelta.toFixed(2)})` : ""}</span>
        </>,
      )))}
    </div>
  );
}
