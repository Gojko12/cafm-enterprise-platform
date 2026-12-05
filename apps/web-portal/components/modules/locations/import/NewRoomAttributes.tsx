"use client";

import React from "react";
import type { DiffNewRoom } from "@/lib/floor-import/types";
import type { NewRoomAttributes } from "@/lib/floor-import/apply";

// V121 (Section 170): light attributes table for NEW rooms only - code, name
// and area are read-only; Unit and Category are free text in this phase
// (managed category list arrives in V122).

export function NewRoomAttributesPanel({ entries, attributes, categorySuggestions, onChange }: {
  entries: DiffNewRoom[];
  attributes: Record<string, NewRoomAttributes>;
  categorySuggestions: string[];
  onChange: (code: string, patch: NewRoomAttributes) => void;
}) {
  if (entries.length === 0) return <p className="text-xs text-slate-500">No new rooms selected - nothing to attribute.</p>;
  return (
    <div className="overflow-auto rounded-lg border bg-white">
      <table className="w-full text-xs">
        <thead className="bg-slate-50">
          <tr>
            <th className="px-2 py-1 text-left">Code</th>
            <th className="px-2 py-1 text-left">Name</th>
            <th className="px-2 py-1 text-left">Area</th>
            <th className="px-2 py-1 text-left">Unit</th>
            <th className="px-2 py-1 text-left">Category</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const attr = attributes[entry.code] ?? {};
            return (
              <tr key={entry.code} className="border-t">
                <td className="px-2 py-1 font-mono font-semibold">{entry.code}</td>
                <td className="px-2 py-1">{entry.incoming.Name}</td>
                <td className="px-2 py-1">{entry.incoming.NetAreaM2} m²</td>
                <td className="px-2 py-1">
                  <input value={attr.Unit ?? ""} onChange={(event) => onChange(entry.code, { ...attr, Unit: event.target.value })} placeholder="e.g. AHU room" className="w-full rounded border px-1 py-0.5" aria-label={`Unit for ${entry.code}`} />
                </td>
                <td className="px-2 py-1">
                  <input value={attr.RoomCategory ?? ""} onChange={(event) => onChange(entry.code, { ...attr, RoomCategory: event.target.value })} list="import-room-categories" placeholder="e.g. technical room" className="w-full rounded border px-1 py-0.5" aria-label={`Category for ${entry.code}`} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <datalist id="import-room-categories">
        {categorySuggestions.map((value) => <option key={value} value={value} />)}
      </datalist>
    </div>
  );
}
