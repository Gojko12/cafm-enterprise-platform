"use client";

// V148 (Section 197): occurrence exception manager for one PM schedule. Lists the upcoming
// occurrences (derived rhythm via tickDates) with exception markers - moved (amber,
// original -> new date), cancelled (strikethrough), restored (green) - and lets an
// authorized user (canDefinePMSchedule, the same schedule-edit gate as the smart-pm page)
// Move / Cancel / Restore one occurrence with a MANDATORY reason and a consequence preview.
// All writes go through the pure libs (pm-occurrence-exceptions / pm-restore) into one setData.
import React, { useMemo, useState } from "react";
import { X } from "lucide-react";

import { formatDateDDMMYYYY, pmTargetKey } from "@cafm/shared-schema";
import type { BaseWorkRequest, OccurrenceException, PM_Schedule } from "@cafm/shared-schema";

import { useCafmStore, useActiveUserPermissions } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { shiftDays, tickDates, occurrenceKey } from "@/lib/pm-suppression";
import {
  cancelOccurrence, findOccurrenceWr, latestExceptions, moveOccurrenceWithWr,
  restoreCancelledOccurrence, type PlannedOccurrence,
} from "@/lib/pm-occurrence-exceptions";
import { applyExceptionToPlan } from "@/lib/pm-occurrence-exceptions";

const button = "rounded border bg-white px-2 py-1 text-xs disabled:opacity-40";

interface Row {
  equipmentCode: string;
  dueDate: string;
  effectiveDueDate: string;
  exception?: OccurrenceException;
  wr?: BaseWorkRequest;
}

export function PmOccurrenceExceptionsModal({ order, onClose }: { order: PM_Schedule; onClose: () => void }) {
  const { data, setData } = useCafmStore();
  const { permissions } = useActiveUserPermissions();
  const { activeSiteId, activePerson } = useSiteContext();
  const canEdit = !!permissions?.canDefinePMSchedule;
  const [reason, setReason] = useState("");
  const [newDate, setNewDate] = useState("");
  const [action, setAction] = useState<"moved" | "cancelled" | "restored">("moved");
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  const today = new Date().toISOString().slice(0, 10);
  const rows = useMemo<Row[]>(() => {
    const targets = order.EquipmentCodes.length ? order.EquipmentCodes : [pmTargetKey(order)];
    let dates: string[] = [];
    try { dates = tickDates(order, today, shiftDays(today, 183), data.schedules); } catch { dates = []; }
    const planned = targets.flatMap((equipmentCode) => dates.map((dueDate) => ({ schedule: order, equipmentCode, dueDate })));
    const exceptioned = applyExceptionToPlan(planned) as PlannedOccurrence[];
    const ledger = latestExceptions(order);
    const all = targets.flatMap((equipmentCode) => dates.map((dueDate): Row => {
      const key = occurrenceKey({ schedule: order, equipmentCode, dueDate });
      const item = exceptioned.find((entry) => occurrenceKey(entry) === key);
      return {
        equipmentCode, dueDate,
        effectiveDueDate: item ? item.dueDate : dueDate,
        exception: ledger.get(key),
        wr: findOccurrenceWr(data.workRequests, order, equipmentCode, dueDate),
      };
    }));
    return all.sort((a, b) => a.effectiveDueDate.localeCompare(b.effectiveDueDate) || a.equipmentCode.localeCompare(b.equipmentCode));
  }, [order, data.schedules, data.workRequests, today]);

  const selected = rows.find((row) => occurrenceKey({ schedule: order, equipmentCode: row.equipmentCode, dueDate: row.dueDate }) === selectedKey) ?? null;

  const consequence = useMemo(() => {
    if (!selected) return "";
    const parts: string[] = [];
    if (action === "moved") {
      if (!newDate) return "Pick the new date.";
      parts.push(selected.wr
        ? `WR ${selected.wr.WR_ID} (${selected.wr.Percentage}%) ${selected.wr.DueDate?.slice(0, 10)} -> ${newDate} (unstarted only; started/completed WRs are refused).`
        : `No WR yet - generation will create exactly one WR due ${newDate}, cycle key keeps ${selected.dueDate}.`);
    } else if (action === "cancelled") {
      parts.push(selected.wr
        ? `REFUSED when confirmed: WR ${selected.wr.WR_ID} exists - handle the WR first.`
        : `No WR will ever be generated for ${selected.dueDate}; the ledger records the cancellation.`);
    } else {
      parts.push(`Occurrence ${selected.dueDate} plans again at ${selected.effectiveDueDate}; generation creates exactly one WR (dedupe by cycle key holds).`);
    }
    parts.push(`Reason is mandatory and stored in the ledger (actor ${activePerson}).`);
    return parts.join(" ");
  }, [selected, action, newDate, activePerson]);

  const confirm = () => {
    if (!selected || !canEdit) return;
    setBusy(true); setMessage("");
    const actor = { id: activePerson, name: activePerson, role: "" };
    const now = new Date().toISOString();
    let result;
    if (action === "moved") {
      result = moveOccurrenceWithWr({ schedule: order, equipmentCode: selected.equipmentCode, originalDueDate: selected.dueDate, newDueDate: newDate, reason, actor, now, workRequests: data.workRequests });
    } else if (action === "cancelled") {
      result = cancelOccurrence({ schedule: order, equipmentCode: selected.equipmentCode, originalDueDate: selected.dueDate, reason, actor, now, workRequests: data.workRequests });
    } else {
      result = restoreCancelledOccurrence({ schedule: order, equipmentCode: selected.equipmentCode, originalDueDate: selected.dueDate, reason, actor, now });
    }
    setBusy(false);
    if (!result.ok) { setMessage(result.error); return; }
    setData((state) => ({
      ...state,
      schedules: state.schedules.map((item) => item.SiteId === result.schedule.SiteId && item.ScheduleId === result.schedule.ScheduleId ? result.schedule : item),
      workRequests: result.workRequests,
    }));
    setMessage(`Done: ${result.entry.type} entry recorded for ${selected.dueDate} (${result.entry.id.slice(0, 8)}…).`);
    setSelectedKey(null); setReason(""); setNewDate("");
  };

  return (
    <div role="dialog" aria-modal="true" aria-label={`Occurrence exceptions for PMS ${order.ScheduleId}`}
      className="fixed inset-0 z-[110] flex items-center justify-center bg-black/50 p-2">
      <div className="flex max-h-[90vh] w-[95vw] max-w-3xl flex-col rounded-2xl bg-white shadow-2xl">
        <header className="flex items-start justify-between border-b p-4">
          <div>
            <h2 className="text-lg font-bold">Occurrence exceptions · PMS {order.ScheduleId} {order.Title ?? ""}</h2>
            <p className="text-xs text-slate-500">Derived rhythm is untouched - the ledger holds exceptions only; latest entry per occurrence wins. Permission: canDefinePMSchedule {canEdit ? "✓" : "✗ (read-only)"}.</p>
          </div>
          <button aria-label="Close" onClick={onClose} className="rounded p-1 hover:bg-slate-100"><X size={16} /></button>
        </header>
        <div className="min-h-0 flex-1 space-y-2 overflow-auto p-4">
          {message && <p role="status" className="rounded bg-emerald-50 p-2 text-xs text-emerald-800">{message}</p>}
          <table className="w-full text-xs">
            <thead><tr className="border-b text-left text-[10px] font-semibold uppercase text-slate-500">
              <th className="px-2 py-1">Occurrence</th><th className="px-2 py-1">Effective</th><th className="px-2 py-1">Marker</th><th className="px-2 py-1">WR</th><th className="px-2 py-1">Action</th>
            </tr></thead>
            <tbody>
              {rows.map((row) => {
                const key = occurrenceKey({ schedule: order, equipmentCode: row.equipmentCode, dueDate: row.dueDate });
                const isSel = selectedKey === key;
                return (
                  <tr key={key} className={`border-b ${isSel ? "bg-blue-50" : ""}`}>
                    <td className={`px-2 py-1 ${row.exception?.type === "cancelled" ? "line-through text-slate-400" : "font-semibold"}`}>{formatDateDDMMYYYY(row.dueDate)}</td>
                    <td className="px-2 py-1">{row.effectiveDueDate !== row.dueDate ? `${formatDateDDMMYYYY(row.effectiveDueDate)} (moved)` : formatDateDDMMYYYY(row.effectiveDueDate)}</td>
                    <td className="px-2 py-1">
                      {row.exception?.type === "moved" && <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">moved</span>}
                      {row.exception?.type === "cancelled" && <span className="rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-bold text-rose-800">cancelled</span>}
                      {row.exception?.type === "restored" && <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-bold text-emerald-800">restored</span>}
                    </td>
                    <td className="px-2 py-1">{row.wr ? `${row.wr.WR_ID} · ${row.wr.Percentage}%` : "—"}</td>
                    <td className="px-2 py-1">
                      <button type="button" className={button} disabled={!canEdit} onClick={() => { setSelectedKey(isSel ? null : key); setAction(row.exception?.type === "cancelled" ? "restored" : row.exception?.type === "moved" ? "moved" : "cancelled"); setNewDate(row.effectiveDueDate); }}>
                        {isSel ? "selected" : "select"}
                      </button>
                    </td>
                  </tr>
                );
              })}
              {!rows.length && <tr><td colSpan={5} className="px-2 py-4 text-center text-slate-400">No upcoming occurrences in the next 6 months.</td></tr>}
            </tbody>
          </table>
          {selected && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-xs">
              <div className="flex flex-wrap items-end gap-2">
                <label>Action
                  <select value={action} onChange={(e) => setAction(e.target.value as typeof action)} className="ml-1 rounded border p-1">
                    <option value="moved">Move to new date…</option>
                    <option value="cancelled">Cancel occurrence</option>
                    <option value="restored">Restore occurrence</option>
                  </select>
                </label>
                {action === "moved" && <label>New date<input type="date" value={newDate} onChange={(e) => setNewDate(e.target.value)} className="ml-1 rounded border p-1" aria-label="New due date" /></label>}
                <label className="min-w-56 flex-1">Reason *
                  <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="mandatory reason (stored in the ledger)" className="mt-0.5 w-full rounded border p-1" />
                </label>
                <button type="button" className={`${button} border-blue-600 bg-blue-600 text-white`} disabled={busy || !reason.trim() || !canEdit} onClick={confirm}>Confirm</button>
              </div>
              <p className="mt-2 text-slate-700">Consequence preview: {consequence}</p>
            </div>
          )}
        </div>
        <footer className="border-t bg-slate-50 p-3 text-right">
          <button type="button" className={button} onClick={onClose}>Close</button>
        </footer>
      </div>
    </div>
  );
}
