"use client";

import React from "react";
import type { BaseWorkRequest } from "@cafm/shared-schema";
import { canApproveWorkRequestAt90, canCloseWorkRequestAt100 } from "@/lib/wr-transition-rules";

// V141 (Section 190): FJ status transition row with DIRECTION coloring so the user sees
// at a glance whether a click moves the FJ forward or backward. Palette: BEHIND (percent
// < current) = amber outline + "Moves this Fast Job back to X%." tooltip; CURRENT
// (===) = blue-600 with ring + dot marker; AHEAD (>) = the normal forward slate look.
// All V140 disabled/permission/tooltip rules are unchanged - only the grouping is added.
export function FJStatusTransitions({ wr, transitionsLocked, canCompleteWR78, canCloseWR100, onTransition }: {
  wr: BaseWorkRequest;
  transitionsLocked: boolean;
  canCompleteWR78: boolean;
  canCloseWR100: boolean;
  onTransition: (percentage: number, label: string) => void;
}) {
  const rows: Array<[string, number]> = [
    ["Cancel WR (27%)", 27], ["On Hold (55%)", 55], ["Technically Completed (78%)", 78], ["Team Leader Approved (90%)", 90], ["Complete (100%)", 100],
  ];
  return (
    <div className="flex flex-wrap gap-2" aria-label="Status transitions">
      {rows.map(([label, percent]) => {
        // Cancel (27) and On Hold (55) are backward actions at any percentage (R68:
        // "backward-neutral"), so they always get the behind styling unless current.
        const direction = percent === wr.Percentage ? "current" : percent < wr.Percentage || percent === 27 || percent === 55 ? "behind" : "ahead";
        const ruleTitle = percent === 90 && !canApproveWorkRequestAt90(wr)
          ? "Team Leader Approved (90%) is only available at Technically Completed (78%)."
          : percent === 100 && !canCloseWorkRequestAt100(wr)
            ? "Complete (100%) is only available after Team Leader Approved (90%)."
            : undefined;
        const title = direction === "behind"
          ? `${ruleTitle ? `${ruleTitle} ` : ""}${percent < wr.Percentage ? `Moves this Fast Job back to ${percent}%.` : "Backward action (cancel / hold)."}`
          : direction === "current"
            ? `${ruleTitle ? `${ruleTitle} ` : ""}Current status (${percent}%).`
            : ruleTitle;
        const palette = direction === "behind"
          ? "rounded border border-amber-400 bg-amber-100 px-3 py-2 text-sm font-semibold text-amber-900 disabled:opacity-40"
          : direction === "current"
            ? "rounded bg-blue-600 px-3 py-2 text-sm font-semibold text-white ring-2 ring-blue-300 ring-offset-1 disabled:opacity-40"
            : "rounded bg-slate-700 px-3 py-2 text-sm font-semibold text-white disabled:opacity-40";
        return (
          <button key={label} type="button" data-direction={direction} title={title}
            disabled={transitionsLocked || (percent === 78 && !canCompleteWR78) || (percent === 90 && !canCloseWR100) || (percent === 100 && (!canCloseWR100 || !canCloseWorkRequestAt100(wr)))}
            onClick={() => onTransition(percent, label)} className={palette}>
            {label}{direction === "current" ? " ●" : ""}
          </button>
        );
      })}
    </div>
  );
}
