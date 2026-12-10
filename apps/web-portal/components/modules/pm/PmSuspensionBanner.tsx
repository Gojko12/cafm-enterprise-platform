"use client";

// V147 (Section 196): banner on a PM work request whose equipment is currently suspended
// (status in SUSPENDING_EQUIPMENT_STATUSES or an open suspension window on the WR's
// schedule). Existing WRs are NEVER cancelled or modified - this only informs.
import React from "react";

import type { BaseWorkRequest, Equipment, PM_Schedule } from "@cafm/shared-schema";
import { formatDateDDMMYYYY } from "@cafm/shared-schema";
import { isEquipmentPmSuspended, openSuspensionFor } from "@/lib/pm-equipment-suspension";

export function PmSuspensionBanner({ workRequest, equipment, schedules }: {
  workRequest: BaseWorkRequest;
  equipment: Equipment[];
  schedules: PM_Schedule[];
}) {
  if (workRequest.WR_Type !== "PM") return null;
  const schedule = schedules.find((item) => item.SiteId === workRequest.SiteId && item.ScheduleId === workRequest.ScheduleId);
  const suspended = workRequest.EquipmentCodes
    .map((code) => {
      const item = equipment.find((entry) => entry.SiteId === workRequest.SiteId && entry.EquipmentCode === code);
      if (!item) return null;
      const statusSuspends = isEquipmentPmSuspended(item.Status);
      const window = schedule ? openSuspensionFor(schedule, code) : undefined;
      if (!statusSuspends && !window) return null;
      return {
        code,
        status: item.Status,
        since: window ? window.suspendedAt : undefined,
        reason: window?.reason,
        by: window?.suspendedByName,
      };
    })
    .filter((entry) => entry !== null);
  if (!suspended.length) return null;
  return (
    <div role="status" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-900">
      <p className="font-bold">PM suspended for inactive equipment</p>
      <ul className="mt-1 space-y-0.5">
        {suspended.map((entry) => (
          <li key={entry.code}>
            <span className="font-mono font-semibold">{entry.code}</span> is <span className="font-semibold">{entry.status}</span>
            {entry.since && <> since {formatDateDDMMYYYY(entry.since)}</>}
            {entry.by && <> (by {entry.by})</>}
            {entry.reason ? ` — ${entry.reason}` : ""}. No new PM work requests are generated for it while suspended; this existing work request is untouched.
          </li>
        ))}
      </ul>
    </div>
  );
}
