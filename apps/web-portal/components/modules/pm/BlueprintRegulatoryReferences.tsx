"use client";

// V147 (Section 196): optional "Regulatory references" editor section for the blueprint
// editor (ChecklistBuilder). Add/remove rows: kind select + label + reference text +
// optional URL. Purely optional metadata - absent stays absent, never blocks save.
import React from "react";
import { Plus, Trash2 } from "lucide-react";

import type { RegulatoryReference } from "@cafm/shared-schema";
import { REGULATORY_REFERENCE_KINDS } from "@cafm/shared-schema";

const KINDS = REGULATORY_REFERENCE_KINDS;

export function BlueprintRegulatoryReferences({ value, onChange }: {
  value: RegulatoryReference[];
  onChange: (next: RegulatoryReference[]) => void;
}) {
  const update = (id: string, patch: Partial<RegulatoryReference>) =>
    onChange(value.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)));
  const remove = (id: string) => onChange(value.filter((entry) => entry.id !== id));
  const add = () => onChange([...value, {
    id: `ref-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    kind: "Regulation", label: "", reference: "",
  }]);
  return (
    <section aria-label="Regulatory references" className="space-y-2 rounded border border-slate-200 bg-slate-50 p-3">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-slate-800">Regulatory references <span className="font-normal text-slate-500">(optional)</span></h3>
        <button type="button" onClick={add} className="inline-flex items-center gap-1 rounded border bg-white px-2 py-1 text-xs font-semibold hover:bg-slate-100">
          <Plus size={12} /> Add reference
        </button>
      </div>
      {value.length === 0 && <p className="text-xs text-slate-500">No regulatory references. They are copied onto every generated PM work request and shown during execution.</p>}
      {value.map((entry) => (
        <div key={entry.id} className="grid gap-2 rounded border border-slate-200 bg-white p-2 sm:grid-cols-[140px_1fr_1fr_1fr_auto]">
          <select aria-label="Reference kind" value={entry.kind} onChange={(event) => update(entry.id, { kind: event.target.value as RegulatoryReference["kind"] })}
            className="rounded border p-1 text-xs">
            {KINDS.map((kind) => <option key={kind}>{kind}</option>)}
          </select>
          <input aria-label="Reference label" placeholder="Label (e.g. Pressure Equipment Directive)" value={entry.label}
            onChange={(event) => update(entry.id, { label: event.target.value })} className="rounded border p-1 text-xs" />
          <input aria-label="Reference text" placeholder="Reference (e.g. 2014/68/EU Art. 13)" value={entry.reference}
            onChange={(event) => update(entry.id, { reference: event.target.value })} className="rounded border p-1 text-xs" />
          <input aria-label="Reference URL (optional)" placeholder="https://… (optional)" value={entry.url ?? ""}
            onChange={(event) => update(entry.id, { url: event.target.value || undefined })} className="rounded border p-1 text-xs" />
          <button type="button" aria-label="Remove reference" onClick={() => remove(entry.id)}
            className="rounded border bg-white px-1.5 py-1 text-xs text-red-700 hover:bg-red-50"><Trash2 size={12} /></button>
        </div>
      ))}
    </section>
  );
}
