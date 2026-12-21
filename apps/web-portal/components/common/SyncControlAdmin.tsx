"use client";

// V127 (Section 176): SuperAdmin sync control panel. Sets the per-site or
// global ("*") control record through /api/cafm-sync-control; every client
// picks the control up with its next /api/cafm-state response (one poll cycle,
// 1-15 s). Read-only freezes saves with a 409 maintenance message; reload bumps
// the epoch so every client discards drafts and resyncs exactly once.
import React, { useCallback, useEffect, useState } from "react";
import { PLATFORM_SITE_IDS, SITE_LABELS } from "@cafm/shared-schema";
import { apiAuthHeaders } from "@/lib/api-auth";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { PortalCacheStatus } from "./PortalCacheStatus";

const GLOBAL = "*";
type Mode = "normal" | "readonly" | "reload";
interface HistoryEntry { at: string; by: string; mode: Mode; message: string; reloadEpoch: number; }
interface ControlRecord {
  siteId: string; mode: Mode; reloadEpoch: number; message: string;
  updatedAt: string; updatedBy: string; history: HistoryEntry[];
}

const MODE_LABELS: Record<Mode, string> = {
  normal: "Normal (read & write)",
  readonly: "Read-only (freeze edits)",
  reload: "Force reload (discard drafts + resync)",
};

function siteLabel(siteId: string): string {
  return siteId === GLOBAL ? "ALL SITES (global *)" : (SITE_LABELS as Record<string, string>)[siteId] ?? siteId;
}

// House rule: dates are strictly DD-MM-YYYY in all UI.
function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${pad(d.getDate())}-${pad(d.getMonth() + 1)}-${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function SyncControlAdmin() {
  const { activeSiteId, activePerson } = useSiteContext();
  const [records, setRecords] = useState<ControlRecord[]>([]);
  const [selected, setSelected] = useState<string>(GLOBAL);
  const [mode, setMode] = useState<Mode>("normal");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const headers = useCallback(() => apiAuthHeaders({
    "X-CAFM-Site-Id": activeSiteId, "X-CAFM-Person": activePerson, "X-CAFM-Actor-Id": activePerson,
  }), [activeSiteId, activePerson]);

  const refresh = useCallback(async () => {
    const response = await fetch("/api/cafm-sync-control", { headers: headers(), cache: "no-store" });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
    setRecords((body?.controls ?? []) as ControlRecord[]);
  }, [headers]);

  useEffect(() => { refresh().catch((e) => setError(e instanceof Error ? e.message : "Could not load the sync control.")); }, [refresh]);

  // A site without its own record inherits the global one.
  const effective = records.find((r) => r.siteId === selected)
    ?? (selected !== GLOBAL ? records.find((r) => r.siteId === GLOBAL) : undefined);

  useEffect(() => {
    setMode(effective?.mode ?? "normal");
    setMessage(effective?.message ?? "");
  }, [selected, effective?.siteId, effective?.mode, effective?.message, effective?.updatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    const effect = mode === "readonly"
      ? "every client will refuse to save (HTTP 409 maintenance message) within one poll cycle; reading and navigation continue"
      : mode === "reload"
        ? "every client will discard unsaved drafts and reload from the saved server state within one poll cycle (once per epoch)"
        : "saving resumes for all clients";
    const confirmed = window.confirm(
      `Apply sync control "${MODE_LABELS[mode]}" for ${siteLabel(selected)}?\n\n` +
      `Effect: ${effect}.${message ? `\n\nMessage shown to users: "${message}"` : ""}`
    );
    if (!confirmed) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/cafm-sync-control", {
        method: "POST",
        headers: { ...headers(), "Content-Type": "application/json" },
        body: JSON.stringify({ siteId: selected, mode, message }),
      });
      const body = await response.json().catch(() => null);
      if (!response.ok) throw new Error(body?.error ?? `HTTP ${response.status}`);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not set the sync control.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4 p-4 pt-0">
      {error && <div role="alert" className="bg-red-100 p-2 text-sm text-red-900">Sync control: {error}</div>}
      <div className="rounded border p-3 space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm font-semibold">Scope:</label>
          <select value={selected} onChange={(e) => setSelected(e.target.value)} className="rounded border px-2 py-1 text-sm">
            <option value={GLOBAL}>ALL SITES (global *)</option>
            {PLATFORM_SITE_IDS.map((id) => <option key={id} value={id}>{siteLabel(id)}</option>)}
          </select>
          <span className="text-xs text-gray-600">
            Effective now: {MODE_LABELS[effective?.mode ?? "normal"]} (epoch {effective?.reloadEpoch ?? 0})
            {effective?.updatedBy ? ` - set by ${effective.updatedBy}${effective.updatedAt ? ` on ${fmtDate(effective.updatedAt)}` : ""}` : ""}
          </span>
        </div>
        <div className="flex flex-wrap items-center gap-4">
          {(Object.keys(MODE_LABELS) as Mode[]).map((m) => (
            <label key={m} className="flex items-center gap-1 text-sm">
              <input type="radio" name="sync-control-mode" checked={mode === m} onChange={() => setMode(m)} />
              {MODE_LABELS[m]}
            </label>
          ))}
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <label className="text-sm font-semibold">Message to users:</label>
          <input
            type="text"
            value={message}
            maxLength={500}
            onChange={(e) => setMessage(e.target.value)}
            placeholder="e.g. Planned maintenance - saving paused until 18:00"
            className="min-w-[280px] flex-1 rounded border px-2 py-1 text-sm"
          />
          <button type="button" disabled={busy} onClick={submit} className="rounded bg-blue-600 px-3 py-1 text-sm font-semibold text-white disabled:opacity-50">
            {busy ? "Applying..." : "Apply control"}
          </button>
        </div>
      </div>
      <PortalCacheStatus key={selected} scope={selected} />
      <div className="rounded border p-3">
        <h2 className="text-sm font-bold">Stored control records</h2>
        {records.length === 0 && <p className="text-sm text-gray-600">No records yet - all sites run in normal mode.</p>}
        <ul className="mt-2 space-y-1 text-sm">
          {records.map((r) => (
            <li key={r.siteId} className="flex flex-wrap gap-2">
              <span className="font-semibold">{siteLabel(r.siteId)}</span>
              <span>{MODE_LABELS[r.mode]}</span>
              <span className="text-gray-600">epoch {r.reloadEpoch}</span>
              {r.message && <span className="text-gray-600">"{r.message}"</span>}
              <span className="text-gray-500">{r.updatedBy}{r.updatedAt ? ` - ${fmtDate(r.updatedAt)}` : ""}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="rounded border p-3">
        <h2 className="text-sm font-bold">Audit trail - {siteLabel(selected)} (latest first, capped at 50)</h2>
        {(!effective || effective.history.length === 0) && <p className="text-sm text-gray-600">No changes recorded yet.</p>}
        <ul className="mt-2 max-h-[40vh] space-y-1 overflow-y-auto text-sm">
          {[...(effective?.history ?? [])].reverse().map((h, index) => (
            <li key={`${h.at}-${index}`} className="flex flex-wrap gap-2">
              <span className="text-gray-500">{fmtDate(h.at)}</span>
              <span className="font-semibold">{h.by}</span>
              <span>{MODE_LABELS[h.mode]}</span>
              <span className="text-gray-600">epoch {h.reloadEpoch}</span>
              {h.message && <span className="text-gray-600">"{h.message}"</span>}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
