"use client";

import { useState } from "react";
import { inspectPortalCache } from "@/lib/portal-cache";

type CacheRows = Awaited<ReturnType<typeof inspectPortalCache>>;

function size(bytes: number) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KiB`;
  return `${(bytes / 1024 ** 2).toFixed(2)} MiB`;
}

export function PortalCacheStatus({ scope }: { scope: string }) {
  const [rows, setRows] = useState<CacheRows | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  async function inspect() {
    setBusy(true);
    setFailed(false);
    try {
      setRows(await inspectPortalCache(scope));
    } catch {
      setRows(null);
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="space-y-2 rounded border p-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="font-bold">Local cache</h2>
        <button type="button" onClick={inspect} disabled={busy}
          className="rounded border border-blue-600 px-3 py-1 font-semibold text-blue-700 disabled:opacity-50">
          {busy ? "Inspecting..." : rows ? "Refresh" : "Inspect cache"}
        </button>
      </div>
      <p className="text-xs text-gray-600">
        Measures only the cached JSON in this browser on this device for {scope === "*" ? "all sites" : scope}. Sizes use UTF-8 bytes.
      </p>
      {failed && <p role="alert" className="text-red-800">Could not read the local cache. Check browser storage access and try again.</p>}
      {rows && <p role="status" className="font-semibold tabular-nums">
        {rows.length ? `Total cached JSON · ${size(rows.reduce((sum, row) => sum + row.bytes, 0))}` : "No cached sites in this scope."}
      </p>}
      {rows?.map((row) => (
        <details key={row.site} className="border-t pt-2">
          <summary className="cursor-pointer">
            <span className="font-semibold">{row.site}</span>
            <span className="mx-3 tabular-nums">{size(row.bytes)}</span>
            <span className="mr-3 text-gray-600">Revision {row.revision ?? "unknown"}</span>
            <span className={row.pending ? "text-amber-800" : "text-gray-600"}>{row.pending ? "Draft pending" : "No pending draft"}</span>
          </summary>
          <h3 className="mt-2 text-xs font-semibold text-gray-600">Largest JSON fields</h3>
          <dl className="mt-1 max-w-md text-xs">
            {row.largest.map((field) => (
              <div key={field.name} className="flex justify-between gap-3 py-0.5">
                <dt className="break-all">{field.name}</dt>
                <dd className="whitespace-nowrap tabular-nums">{size(field.bytes)}</dd>
              </div>
            ))}
          </dl>
        </details>
      ))}
    </section>
  );
}
