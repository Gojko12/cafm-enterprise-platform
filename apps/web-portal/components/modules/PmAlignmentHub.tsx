"use client";

import { useMemo, useState } from "react";
import { IMPACT_CLASS_LABELS, IMPACT_CLASS_PILL, PM_GATE_LABELS, detectMissionConflicts, formatDateDDMMYYYY, formatDateTimeDDMMYYYY, missionConstraintSeverity } from "@cafm/shared-schema";
import type { PmGateState } from "@cafm/shared-schema";
import { useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { buildingIdOf, buildCoordinationItems, impactClassOf, needsAction } from "@/lib/pm-coordination";
import type { CoordinationItem } from "@/lib/pm-coordination";
import { GatePill, PmCoordinationWorkspace, TeamBadge } from "@/components/modules/PmCoordinationWorkspace";
import { StakeholderCatalogButton } from "@/components/modules/StakeholderCatalog";
import { SmartDataGrid } from "@/components/common/SmartDataGrid";
import type { SmartGridColumn } from "@/components/common/SmartDataGrid";

const select = "rounded border px-2 py-1 text-sm";
type GateFilter = "all" | "action" | "postpone" | "discussion" | "cleared";
const GATE_FILTERS: Array<{ value: GateFilter; label: string; states: PmGateState[] }> = [
  { value: "all", label: "All gate statuses", states: ["None", "Action", "Discussion", "Postpone", "Cleared"] },
  { value: "action", label: "Action Needed", states: ["Action"] },
  { value: "postpone", label: "Postpone/Freeze Requested", states: ["Postpone"] },
  { value: "discussion", label: "Pending Discussion", states: ["Discussion"] },
  { value: "cleared", label: "Cleared", states: ["Cleared"] },
];

export function useCoordinationActionCount(horizonDays = 90) {
  const { data } = useCafmStore();
  return useMemo(() => buildCoordinationItems(data, horizonDays).filter(needsAction).length, [data, horizonDays]);
}

export function PmAlignmentHub({ onOpenWR, initialTeam = "", initialRequirement = "" }: { onOpenWR?: (wrId: string) => void; initialTeam?: string; initialRequirement?: string }) {
  const { data } = useCafmStore();
  const { activeSiteId } = useSiteContext();
  const [horizon, setHorizon] = useState(30);
  const [team, setTeam] = useState(initialTeam);
  const [requirement, setRequirement] = useState(initialRequirement);
  const [gate, setGate] = useState<GateFilter>("all");
  const [building, setBuilding] = useState("");
  const [impact, setImpact] = useState("all");
  const [conflictFilter, setConflictFilter] = useState("all");
  const [selectedKey, setSelectedKey] = useState("");
  const teams = (data.stakeholderTeams ?? []).filter((item) => item.siteId === activeSiteId);
  const requirements = (data.coordinationRequirements ?? []).filter((item) => item.siteId === activeSiteId);
  const items = useMemo(() => buildCoordinationItems(data, horizon), [data, horizon]);
  // V144 (Section 193): mission conflict map keyed by item key (warnings only, never blocking).
  const conflictsByKey = useMemo(() => detectMissionConflicts(items.map((item) => ({ key: item.key, targetDate: item.targetDate, buildingId: buildingIdOf(item) })), (data.missionEvents ?? []).filter((event) => event.siteId === activeSiteId)), [items, data.missionEvents, activeSiteId]);
  const rows = items.filter((item) => (!team || item.teamIds.includes(team)) && (!requirement || item.requirementIds.includes(requirement)) &&
    (!building || item.schedule.bl_id === building || item.wr?.bl_id === building || item.location.startsWith(building)) &&
    (impact === "all" || impactClassOf(item) === Number(impact)) && (conflictFilter !== "conflicts" || conflictsByKey.has(item.key)) &&
    GATE_FILTERS.find((entry) => entry.value === gate)!.states.includes(item.gate.state));
  const kpi = {
    total: items.length,
    awaiting: items.filter((item) => item.gate.pendingTeams.length > 0 && item.gate.state !== "Cleared").length,
    notices: items.filter((item) => item.gate.pendingRequirements.length > 0 && item.gate.state !== "Cleared").length,
    postpone: items.filter((item) => item.gate.state === "Postpone").length,
    cleared: items.filter((item) => item.gate.state === "Cleared").length,
  };
  const selected = items.find((item) => item.key === selectedKey);
  const buildings = [...new Set(data.buildings.filter((item) => item.SiteId === activeSiteId).map((item) => String(item.bl_id)))];
  const card = (label: string, value: number, tone: string) => <div className={`rounded border p-3 ${tone}`}><div className="text-2xl font-bold">{value}</div><div className="text-xs">{label}</div></div>;

  const plannedSchedule = (item: CoordinationItem) => {
    const slot = item.wr?.CraftpersonAssignments?.find((entry) => entry.assignedStartDateTime);
    if (slot?.assignedStartDateTime && slot.assignedEndDateTime) return `${formatDateTimeDDMMYYYY(slot.assignedStartDateTime)} – ${formatDateTimeDDMMYYYY(slot.assignedEndDateTime)}`;
    if (item.wr?.StartDate_DateToPerform) return formatDateDDMMYYYY(item.wr.StartDate_DateToPerform);
    return "";
  };
  const tradeOf = (item: CoordinationItem) => item.wr?.TradeName ?? data.blueprints.find((bp) => bp.ChecklistCode === item.schedule.ChecklistCode && (!bp.SiteId || bp.SiteId === item.schedule.SiteId))?.TradeName ?? "";
  const clearanceLabel = (item: CoordinationItem) => item.teamIds.map((id) => teams.find((entry) => entry.id === id)?.code ?? id).join(", ");
  const columns: Array<SmartGridColumn<CoordinationItem>> = [
    { id: "due", label: "Due Date", defaultWidth: 130, value: (item) => formatDateDDMMYYYY(item.targetDate), sortValue: (item) => item.targetDate,
      render: (item) => <span className="whitespace-nowrap">{formatDateDDMMYYYY(item.targetDate)} <span className={`rounded px-1 text-xs ${item.daysUntil < 0 ? "bg-rose-100 text-rose-800" : item.daysUntil <= 7 ? "bg-amber-100 text-amber-900" : "bg-slate-100"}`}>T{item.daysUntil >= 0 ? "-" : "+"}{Math.abs(item.daysUntil)}d</span></span> },
    { id: "source", label: "Source", defaultWidth: 130, value: (item) => item.source === "WR" ? `WR ${item.wrId}` : `Forecast PMS ${item.pmsId}` },
    { id: "substatus", label: "Work Request Substatus (% + label)", defaultWidth: 180, sortValue: (item) => item.wr?.Percentage ?? -1,
      value: (item) => item.wr ? `${item.wr.Percentage}% ${item.wr.WorkRequestSubstatus}` : "Forecast · not yet generated" },
    { id: "status", label: "Status", defaultWidth: 110, value: (item) => item.wr?.WorkRequestStatus ?? "Forecast" },
    { id: "type", label: "WR Type", defaultWidth: 70, value: (item) => item.wr?.WR_Type ?? "PM" },
    { id: "trade", label: "Trade", defaultWidth: 100, value: tradeOf },
    { id: "equipment", label: "Equipment", defaultWidth: 200, value: (item) => item.equipment },
    { id: "location", label: "Building / Room", defaultWidth: 160, value: (item) => item.location },
    { id: "planned", label: "Planned Schedule", defaultWidth: 160, value: (item) => plannedSchedule(item) || "—" },
    { id: "impact", label: "Impact", defaultWidth: 180, value: (item) => item.impact || "—" },
    { id: "impactClass", label: "Impact class", defaultWidth: 150, sortValue: (item) => impactClassOf(item), value: (item) => String(impactClassOf(item)),
      render: (item) => { const value = impactClassOf(item); return <span title={IMPACT_CLASS_LABELS[value]} className={`inline-flex items-center rounded-full border px-2 py-0.5 text-xs font-semibold ${IMPACT_CLASS_PILL[value]}`}>{value}</span>; } },
    { id: "conflicts", label: "Mission conflicts", defaultWidth: 150, value: (item) => (conflictsByKey.get(item.key) ?? []).map((c) => c.missionRef).join(", "),
      render: (item) => { const list = conflictsByKey.get(item.key) ?? []; return list.length ? <span className="flex flex-wrap gap-1">{list.map((conflict) => { const severity = missionConstraintSeverity(conflict.constraint); const resolved = item.record?.missionResolutions?.[conflict.missionRef]; return <span key={conflict.missionRef} title={`${conflict.missionName} · ${conflict.constraint.replace(/_/g, " ")}: ${severity.message}${resolved ? ` Resolved: ${resolved.note}` : ""}`} className={`rounded-full border px-2 py-0.5 text-xs font-semibold ${resolved ? "border-emerald-400 bg-emerald-50 text-emerald-800" : severity.level === "error" ? "border-rose-500 bg-rose-100 text-rose-900" : severity.level === "warning" ? "border-amber-400 bg-amber-100 text-amber-900" : "border-sky-400 bg-sky-100 text-sky-900"}`}>{resolved ? "✓" : "⚠"} {conflict.missionRef}</span>; })}</span> : <span className="text-slate-400">—</span>; } },
    { id: "teams", label: "Required Clearances / Teams", defaultWidth: 200, value: clearanceLabel,
      render: (item) => <span className="flex flex-wrap gap-1">{item.teamIds.map((id) => {
        const entry = teams.find((candidate) => candidate.id === id);
        if (!entry) return null;
        const status = item.record?.teamStatuses[id]?.status ?? "Pending";
        const ok = status === "Approved" || status === "Conditional" || !entry.requiresApproval;
        return <span key={id} title={`${entry.name}: ${status.replace(/_/g, " ")}`} className={`rounded-full border px-2 text-xs font-semibold ${status === "Postpone_Requested" ? "border-rose-400 bg-rose-50 text-rose-800" : ok ? "border-emerald-400 bg-emerald-50 text-emerald-800" : "border-amber-400 bg-amber-50 text-amber-800"}`}>{status === "Postpone_Requested" ? "⛔" : ok ? "✓" : "…"} {entry.code}</span>;
      })}</span> },
    { id: "notice", label: "Notice", defaultWidth: 160,
      value: (item) => item.requirementIds.map((id) => requirements.find((entry) => entry.id === id)?.code ?? id).join(", "),
      render: (item) => <span className="flex flex-wrap gap-1">{item.requirementIds.map((id) => {
        const entry = requirements.find((candidate) => candidate.id === id);
        if (!entry) return null;
        const status = item.record?.requirementStatuses[id]?.status ?? "Not_Started";
        return <span key={id} className="inline-flex items-center gap-1"><TeamBadge item={entry} small /><span className="text-xs">{status === "Published_Done" ? "Sent" : status === "Drafted" ? "Drafted" : "Not started"}</span></span>;
      })}</span> },
    { id: "gate", label: "Overall gate", defaultWidth: 110, value: (item) => item.gate.state, render: (item) => <GatePill state={item.gate.state} /> },
  ];

  return <section className="space-y-3" aria-label="Team Alignment and Newsflash Hub">
    <div className="flex flex-wrap items-center gap-2">
      <h2 className="text-lg font-bold">Team Alignment &amp; Newsflash Hub</h2>
      {conflictsByKey.size > 0 && <span className="rounded-full bg-rose-100 px-2 py-0.5 text-xs font-bold text-rose-800" aria-label="Mission conflict count">⚠ {conflictsByKey.size} mission conflict{conflictsByKey.size === 1 ? "" : "s"}</span>}
      <span className="ml-auto flex flex-wrap items-center gap-2">
        <label className="text-sm">Horizon <select aria-label="Forecast horizon" className={select} value={horizon} onChange={(event) => setHorizon(Number(event.target.value))}>{[14, 30, 60, 90].map((days) => <option key={days} value={days}>{days} days</option>)}</select></label>
        <StakeholderCatalogButton />
      </span>
    </div>
    <div className="grid grid-cols-2 gap-2 md:grid-cols-5">
      {card("Coordinated PMs in Horizon", kpi.total, "bg-white")}
      {card("Awaiting Team Clearance", kpi.awaiting, "bg-amber-50 text-amber-900")}
      {card("Newsflashes Pending", kpi.notices, "bg-amber-50 text-amber-900")}
      {card("Postpone / Freeze Requested", kpi.postpone, "bg-rose-50 text-rose-900")}
      {card("100% Cleared", kpi.cleared, "bg-emerald-50 text-emerald-900")}
    </div>
    <div className="flex flex-wrap gap-2">
      <select aria-label="Filter by team" className={select} value={team} onChange={(event) => setTeam(event.target.value)}><option value="">All teams</option>{teams.map((item) => <option key={item.id} value={item.id}>{item.code}</option>)}</select>
      <select aria-label="Filter by requirement" className={select} value={requirement} onChange={(event) => setRequirement(event.target.value)}><option value="">All notices</option>{requirements.map((item) => <option key={item.id} value={item.id}>{item.code}</option>)}</select>
      <select aria-label="Filter by gate status" className={select} value={gate} onChange={(event) => setGate(event.target.value as GateFilter)}>{GATE_FILTERS.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}</select>
      <select aria-label="Filter by building" className={select} value={building} onChange={(event) => setBuilding(event.target.value)}><option value="">All buildings</option>{buildings.map((item) => <option key={item}>{item}</option>)}</select>
      <select aria-label="Filter by impact class" className={select} value={impact} onChange={(event) => setImpact(event.target.value)}><option value="all">All impact classes</option>{[0, 1, 2, 3, 4].map((value) => <option key={value} value={value}>{value} · {IMPACT_CLASS_LABELS[value]}</option>)}</select>
      <select aria-label="Filter by mission conflicts" className={select} value={conflictFilter} onChange={(event) => setConflictFilter(event.target.value)}><option value="all">All items</option><option value="conflicts">⚠ Mission conflicts only</option></select>
    </div>
    <SmartDataGrid
      tableId="team-alignment-hub"
      columns={columns}
      rows={rows}
      rowKey={(item) => item.key}
      onRowClick={(item) => setSelectedKey(item.key)}
      countLabel={`coordinated PMs in the next ${horizon} days`}
      emptyText={`No coordinated PMs match the current filters in the next ${horizon} days.`}
    />
    <p className="text-xs text-slate-500">{rows.length} of {items.length} coordinated PMs shown · gate legend: {Object.values(PM_GATE_LABELS).slice(1).join(" · ")}</p>
    {selected && <div className="fixed inset-0 z-[70] flex justify-end bg-black/40" onClick={() => setSelectedKey("")}>
      <aside role="dialog" aria-modal="true" aria-label="Coordination and Discussion Drawer" className="h-full w-full max-w-3xl overflow-auto bg-slate-50 p-4 shadow-2xl" onClick={(event) => event.stopPropagation()}>
        <div className="mb-3 flex items-center justify-between gap-2"><h2 className="text-lg font-bold">Coordination &amp; Discussion</h2>
          <span className="flex gap-2">{selected.wrId && onOpenWR && <button type="button" className="rounded border bg-white px-3 py-1" onClick={() => onOpenWR(selected.wrId!)}>Open WR</button>}<button type="button" className="rounded border bg-white px-3 py-1" onClick={() => setSelectedKey("")}>Close</button></span></div>
        <PmCoordinationWorkspace item={selected} onClose={() => setSelectedKey("")} />
      </aside>
    </div>}
  </section>;
}
