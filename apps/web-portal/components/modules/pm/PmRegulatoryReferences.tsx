"use client";

// V147 (Section 196): read-only display of the optional regulatory references carried by
// a PM work request (copied from the blueprint at generation). Pure metadata: kind badge,
// label, reference text, external link when a URL is present. Empty renders null.
// No approval/compliance workflow (assessment decision).
import React from "react";

import type { RegulatoryReference } from "@cafm/shared-schema";

const KIND_TONE: Record<RegulatoryReference["kind"], string> = {
  Regulation: "bg-red-100 text-red-800",
  Standard: "bg-blue-100 text-blue-800",
  "Internal Procedure": "bg-violet-100 text-violet-800",
  Other: "bg-slate-200 text-slate-700",
};

export function PmRegulatoryReferences({ references }: { references?: RegulatoryReference[] }) {
  if (!references?.length) return null;
  return (
    <section aria-label="Regulatory references" className="rounded-lg border border-slate-200 bg-white p-3">
      <h4 className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Regulatory references</h4>
      <ul className="space-y-1.5">
        {references.map((entry) => (
          <li key={entry.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
            <span className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${KIND_TONE[entry.kind]}`}>{entry.kind}</span>
            <span className="font-semibold text-slate-900">{entry.label}</span>
            <span className="font-mono text-[11px] text-slate-600">{entry.reference}</span>
            {entry.url && <a href={entry.url} target="_blank" rel="noreferrer" className="text-blue-700 underline">link ↗</a>}
          </li>
        ))}
      </ul>
    </section>
  );
}
