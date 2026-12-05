"use client";

import React, { useState } from "react";
import { formatDateDDMMYYYY } from "@cafm/shared-schema";
import type { BaseWorkRequest } from "@cafm/shared-schema";
import type { MoveWrChoice } from "@/lib/equipment-move";

// V120 Section 169: prompt shown between clicking Save and the actual write
// when an equipment move has open referencing work requests. Exactly three
// options and no cancel: move all (default), leave all, decide per WR
// (inline checkbox list up to 5 candidates; above 5 a count with Move all /
// Leave all plus an expandable individual list). Terminal WRs (27/29/100)
// are never listed here.

const PER_WR_INLINE_LIMIT = 5;

type Mode = "moveAll" | "leave" | "perWr";

export function EquipmentMoveWrPrompt({ equipmentCode, equipmentName, fromLabel, toLabel, candidates, onConfirm }: {
  equipmentCode: string;
  equipmentName: string;
  fromLabel: string;
  toLabel: string;
  candidates: BaseWorkRequest[];
  onConfirm: (choice: MoveWrChoice) => void;
}) {
  const [mode, setMode] = useState<Mode>("moveAll");
  const [checked, setChecked] = useState<ReadonlySet<string>>(() => new Set(candidates.map((wr) => wr.WR_ID)));
  const [showIndividual, setShowIndividual] = useState(false);
  const many = candidates.length > PER_WR_INLINE_LIMIT;
  const toggle = (id: string) => setChecked((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const confirm = () => {
    if (mode === "leave") onConfirm({ mode: "leave" });
    else if (mode === "moveAll") onConfirm({ mode: "moveAll" });
    else onConfirm({ mode: "perWr", movedIds: [...checked] });
  };
  const option = (value: Mode, label: string, hint: string) => (
    <label className={`flex cursor-pointer items-start gap-2 rounded-lg border p-2 ${mode === value ? "border-blue-600 bg-blue-50" : "border-slate-200"}`}>
      <input type="radio" name="move-wr-choice" className="mt-0.5" checked={mode === value} onChange={() => setMode(value)} />
      <span><span className="block font-medium">{label}</span><span className="block text-xs text-slate-500">{hint}</span></span>
    </label>
  );
  const wrRow = (wr: BaseWorkRequest) => (
    <label key={wr.WR_ID} className="flex cursor-pointer items-center gap-2 rounded border border-slate-200 px-2 py-1 text-xs">
      <input type="checkbox" checked={checked.has(wr.WR_ID)} onChange={() => toggle(wr.WR_ID)} />
      <span className="font-mono font-semibold">{wr.WR_ID}</span>
      <span className="flex-1 truncate">{wr.Description}</span>
      <span className="text-slate-500">{wr.WorkRequestStatus} · {wr.Percentage}%</span>
      <span className="text-slate-500">{formatDateDDMMYYYY(wr.DueDate) || "—"}</span>
    </label>
  );
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="flex max-h-[85vh] w-full max-w-xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        <div className="border-b px-4 py-3">
          <h2 className="text-base font-semibold">Work requests on this equipment</h2>
          <p className="mt-1 text-xs text-slate-600">
            {equipmentCode}{equipmentName ? ` (${equipmentName})` : ""} is moving from <strong>{fromLabel}</strong> to <strong>{toLabel}</strong>.
            {" "}{candidates.length} open work {candidates.length === 1 ? "request references" : "requests reference"} this equipment. What should happen to {candidates.length === 1 ? "it" : "them"}?
          </p>
        </div>
        <div className="flex-1 space-y-2 overflow-y-auto px-4 py-3 text-sm">
          {option("moveAll", `Move the open work request${candidates.length === 1 ? "" : "s"} with the equipment`, "Recommended: their location follows the equipment.")}
          {option("leave", "Leave them in the old room", `The equipment moves; the work requests stay at ${fromLabel}.`)}
          {option("perWr", "Decide per work request", many ? `${candidates.length} open work requests reference this equipment.` : "Pick which ones move with the equipment.")}
          {mode === "perWr" && !many && <div className="space-y-1 pl-2">{candidates.map(wrRow)}</div>}
          {mode === "perWr" && many && (
            <div className="space-y-2 pl-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button className="rounded border bg-white px-2 py-0.5" onClick={() => setChecked(new Set(candidates.map((wr) => wr.WR_ID)))}>Move all</button>
                <button className="rounded border bg-white px-2 py-0.5" onClick={() => setChecked(new Set<string>())}>Leave all</button>
                <button className="rounded border bg-white px-2 py-0.5" onClick={() => setShowIndividual((value) => !value)}>{showIndividual ? "Hide individual list" : "Choose individually"}</button>
                <span className="text-slate-500">{checked.size} of {candidates.length} selected</span>
              </div>
              {showIndividual && <div className="max-h-48 space-y-1 overflow-y-auto pr-1">{candidates.map(wrRow)}</div>}
            </div>
          )}
        </div>
        <div className="flex items-center justify-between border-t px-4 py-3">
          <span className="text-xs text-slate-500">{mode === "perWr" ? `${checked.size} of ${candidates.length} will move` : mode === "moveAll" ? `All ${candidates.length} will move` : "None will move"}</span>
          <button className="rounded bg-blue-700 px-3 py-1 text-white" onClick={confirm}>Apply move</button>
        </div>
      </div>
    </div>
  );
}
