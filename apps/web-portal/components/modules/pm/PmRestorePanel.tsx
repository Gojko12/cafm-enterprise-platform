"use client";

// V148 (Section 197), assessment item 4: "Restore / Create replacement PM" action on a
// CANCELLED PM work request. Mandatory reason; builds the replacement via the pure
// restoreCancelledOccurrence (original PM_CycleKey kept, replacesWrId + restorationReason
// set, "restored" ledger entry). The original cancelled WR stays byte-identical in history.
// Renders null for anything that is not a cancelled PM WR.
import React, { useState } from "react";

import { pmTargetKey, type BaseWorkRequest } from "@cafm/shared-schema";

import { useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { restoreCancelledOccurrence } from "@/lib/pm-restore";

export function PmRestorePanel({ workRequest }: { workRequest: BaseWorkRequest }) {
  const { data, setData } = useCafmStore();
  const { activePerson } = useSiteContext();
  const [reason, setReason] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);

  if (workRequest.WR_Type !== "PM" || workRequest.Percentage !== 27) return null;
  const schedule = data.schedules.find((item) => item.SiteId === workRequest.SiteId && item.ScheduleId === workRequest.ScheduleId);

  const restore = () => {
    if (!schedule) { setMessage("Schedule not found for this WR."); return; }
    setBusy(true); setMessage("");
    const result = restoreCancelledOccurrence({
      schedule,
      equipmentCode: workRequest.EquipmentCodes[0] ?? pmTargetKey(schedule),
      originalDueDate: (workRequest.DueDate ?? "").slice(0, 10),
      cancelledWr: workRequest,
      workRequests: data.workRequests,
      deletedWorkRequests: data.deletedWorkRequests,
      blueprints: data.blueprints,
      schedules: data.schedules,
      reason,
      actor: { id: activePerson, name: activePerson, role: "" },
      now: new Date(),
    });
    setBusy(false);
    if (!result.ok) { setMessage(result.error); return; }
    setData((state) => ({ ...state, workRequests: result.workRequests, schedules: result.schedules }));
    setMessage(`Replacement PM ${result.replacement.WR_ID} created (replaces ${workRequest.WR_ID}, original cycle key kept). The cancelled original is untouched.`);
    setReason("");
  };

  return (
    <section aria-label="Restore cancelled PM" className="rounded-lg border border-emerald-300 bg-emerald-50 p-3 text-xs">
      <p className="font-bold text-emerald-900">Cancelled PM occurrence — safe restoration</p>
      <p className="mt-0.5 text-emerald-800">Create a replacement PM WR for this occurrence. The cancelled WR stays in history, untouched; the replacement keeps the original cycle key and is deduped by it.</p>
      <div className="mt-2 flex flex-wrap items-end gap-2">
        <label className="min-w-56 flex-1">Reason *
          <input value={reason} onChange={(event) => setReason(event.target.value)} placeholder="mandatory reason" className="mt-0.5 w-full rounded border p-1" />
        </label>
        <button type="button" disabled={busy || !reason.trim()} onClick={restore}
          className="rounded border border-emerald-700 bg-emerald-700 px-2 py-1 font-semibold text-white disabled:opacity-40">
          Restore / Create replacement PM
        </button>
      </div>
      {message && <p role="status" className="mt-2 rounded bg-white p-1.5 text-emerald-900">{message}</p>}
    </section>
  );
}
