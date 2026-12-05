"use client";

import React, { useMemo, useState } from "react";
import { useActiveUserPermissions, useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import type { RoomCategoryRecord } from "@/lib/cafm-data";

// V122 (Section 171): admin CRUD for the managed room category list
// (roomCategories kind, generic store path). Starter list is seeded on demand;
// add / rename / remove / reorder are plain setData writes.

export const ROOM_CATEGORY_STARTERS = ["office", "workshop", "laboratory", "kitchen", "toilet", "corridor", "storage", "meeting room", "technical room", "sanitary"];

export function RoomCategoriesAdmin({ admin }: { admin: boolean }) {
  const { data, setData } = useCafmStore();
  const { activeSiteId } = useSiteContext();
  const { profile } = useActiveUserPermissions();
  const [newLabel, setNewLabel] = useState("");
  const [error, setError] = useState("");
  const categories = useMemo(() => (data.roomCategories ?? [])
    .filter((entry) => entry.siteId === activeSiteId)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0) || a.label.localeCompare(b.label)), [data.roomCategories, activeSiteId]);

  const write = (next: RoomCategoryRecord[]) => setData((current) => ({
    ...current,
    roomCategories: [...(current.roomCategories ?? []).filter((entry) => entry.siteId !== activeSiteId), ...next],
  }));

  const seedStarters = () => write(ROOM_CATEGORY_STARTERS.map((label, index) => ({ id: crypto.randomUUID(), siteId: activeSiteId, label, sortOrder: index + 1 })));

  const add = () => {
    const label = newLabel.trim();
    if (!label) { setError("Enter a category label."); return; }
    if (categories.some((entry) => entry.label.toLowerCase() === label.toLowerCase())) { setError("This category already exists."); return; }
    setError("");
    write([...categories, { id: crypto.randomUUID(), siteId: activeSiteId, label, sortOrder: categories.length + 1 }]);
    setNewLabel("");
  };

  const rename = (id: string, label: string) => {
    const trimmed = label.trim();
    if (!trimmed) return;
    if (categories.some((entry) => entry.id !== id && entry.label.toLowerCase() === trimmed.toLowerCase())) return;
    write(categories.map((entry) => entry.id === id ? { ...entry, label: trimmed } : entry));
  };

  const remove = (id: string) => write(categories.filter((entry) => entry.id !== id));

  const move = (id: string, direction: -1 | 1) => {
    const index = categories.findIndex((entry) => entry.id === id);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= categories.length) return;
    const next = [...categories];
    [next[index], next[target]] = [next[target], next[index]];
    write(next.map((entry, position) => ({ ...entry, sortOrder: position + 1 })));
  };

  if (!admin) return <p className="p-4 text-sm">Site admin or super admin role required. (Signed in as {profile?.personName ?? "unknown"}.)</p>;

  return (
    <div className="space-y-3 p-4 text-sm">
      <p className="text-xs text-slate-500">Managed room categories for site {activeSiteId}. Rooms keep any old free-text category until edited; the Category dropdown in the location editor offers this list plus a free-text fallback.</p>
      {categories.length === 0 && (
        <button onClick={seedStarters} className="rounded bg-blue-600 px-3 py-1.5 text-white">Load starter list ({ROOM_CATEGORY_STARTERS.length} categories)</button>
      )}
      <div className="flex gap-2">
        <input value={newLabel} onChange={(event) => setNewLabel(event.target.value)} placeholder="New category label"
          className="w-64 rounded border px-2 py-1 text-sm" aria-label="New category label" />
        <button onClick={add} className="rounded bg-blue-600 px-3 py-1 text-white">Add</button>
      </div>
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
      <div className="overflow-auto rounded-lg border bg-white">
        <table className="w-full text-sm">
          <thead className="bg-slate-50"><tr><th className="px-2 py-1 text-left">#</th><th className="px-2 py-1 text-left">Label</th><th className="px-2 py-1 text-left">Actions</th></tr></thead>
          <tbody>
            {categories.length === 0 && <tr><td colSpan={3} className="px-2 py-2 text-xs text-slate-500">No categories yet.</td></tr>}
            {categories.map((entry, index) => (
              <tr key={entry.id} className="border-t">
                <td className="px-2 py-1 text-xs text-slate-500">{index + 1}</td>
                <td className="px-2 py-1">
                  <input defaultValue={entry.label} key={entry.id} onBlur={(event) => rename(entry.id, event.target.value)}
                    className="w-full rounded border px-1 py-0.5" aria-label={`Rename ${entry.label}`} />
                </td>
                <td className="px-2 py-1">
                  <div className="flex gap-1">
                    <button onClick={() => move(entry.id, -1)} disabled={index === 0} className="rounded border px-2 py-0.5 text-xs disabled:opacity-40" aria-label={`Move ${entry.label} up`}>↑</button>
                    <button onClick={() => move(entry.id, 1)} disabled={index === categories.length - 1} className="rounded border px-2 py-0.5 text-xs disabled:opacity-40" aria-label={`Move ${entry.label} down`}>↓</button>
                    <button onClick={() => remove(entry.id)} className="rounded bg-rose-600 px-2 py-0.5 text-xs text-white" aria-label={`Remove ${entry.label}`}>Remove</button>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
