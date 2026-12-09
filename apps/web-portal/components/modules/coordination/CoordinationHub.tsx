"use client";

import { useMemo, useState } from "react";

import { useCafmStore } from "@/lib/cafm-store";

import { useSiteContext } from "@/lib/contexts/SiteContext";

import { buildCoordinationItems } from "@/lib/pm-coordination";

import { PmAlignmentHub } from "@/components/modules/PmAlignmentHub";

import { PmCoordinationWorkspace } from "@/components/modules/PmCoordinationWorkspace";

import { OutageCalendar } from "./OutageCalendar";

// V144 (Section 193): the Coordination Hub top-level page. Two views with a toggle:
// LIST = the existing PmAlignmentHub (single source of truth, imported - not forked;
// the Work Requests PM tab keeps working unchanged), CALENDAR = the shared outage
// calendar (OutageCalendar) with mission bands. Both open the same PmCoordinationWorkspace
// drawer for an item.

export function CoordinationHub({ onOpenWR }: { onOpenWR?: (wrId: string) => void }) {
  const { data } = useCafmStore();
  const { activeSiteId } = useSiteContext();
  const [view, setView] = useState<"list" | "calendar">("list");
  const [selectedKey, setSelectedKey] = useState("");
  const items = useMemo(() => buildCoordinationItems(data, 120), [data]);
  const missionEvents = useMemo(() => (data.missionEvents ?? []).filter((event) => event.siteId === activeSiteId), [data.missionEvents, activeSiteId]);
  const teams = useMemo(() => (data.stakeholderTeams ?? []).filter((team) => team.siteId === activeSiteId).map((team) => ({ id: team.id, code: team.code })), [data.stakeholderTeams, activeSiteId]);
  const selected = items.find((item) => item.key === selectedKey);

  return <div className="space-y-6 p-6">
    <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Coordination hub view">
      <h1 className="text-xl font-bold">Coordination Hub</h1>
      <span className="ml-auto flex gap-2">
        <button type="button" aria-pressed={view === "list"} onClick={() => setView("list")} className={`rounded px-3 py-2 text-sm ${view === "list" ? "bg-blue-600 text-white" : "border bg-white"}`}>List</button>
        <button type="button" aria-pressed={view === "calendar"} onClick={() => setView("calendar")} className={`rounded px-3 py-2 text-sm ${view === "calendar" ? "bg-blue-600 text-white" : "border bg-white"}`}>Calendar</button>
      </span>
    </div>
    {view === "list"
      ? <PmAlignmentHub onOpenWR={onOpenWR} />
      : <OutageCalendar items={items} missionEvents={missionEvents} teams={teams} tradeOf={(item) => item.wr?.TradeName ?? data.blueprints.find((bp) => bp.ChecklistCode === item.schedule.ChecklistCode && (!bp.SiteId || bp.SiteId === item.schedule.SiteId))?.TradeName ?? ""} onOpenItem={(item) => setSelectedKey(item.key)} />}
    {selected && view === "calendar" && <div className="fixed inset-0 z-[70] flex justify-end bg-black/40" onClick={() => setSelectedKey("")}>
      <aside role="dialog" aria-modal="true" aria-label="Coordination and Discussion Drawer" className="h-full w-full max-w-3xl overflow-auto bg-slate-50 p-4 shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-lg font-bold">Coordination &amp; Discussion</h2>
          <span className="flex gap-2">{selected.wrId && onOpenWR && <button type="button" className="rounded border bg-white px-3 py-1" onClick={() => onOpenWR(selected.wrId!)}>Open WR</button>}<button type="button" className="rounded border bg-white px-3 py-1" onClick={() => setSelectedKey("")}>Close</button></span></div>
        <PmCoordinationWorkspace item={selected} onClose={() => setSelectedKey("")} />
      </aside>
    </div>}
  </div>;
}
