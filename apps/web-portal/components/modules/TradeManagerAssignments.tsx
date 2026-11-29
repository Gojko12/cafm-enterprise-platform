"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import {
  CLASSICAL_TRADES,
  LJRoleEnum,
  AssignmentLevelSchema,
  SiteIdSchema,
  SiteRoleAssignmentSchema,
  SiteRoleAssignmentTradeSchema,
  PLATFORM_SITE_IDS,
} from "@cafm/shared-schema";
import type { SiteId, SiteRoleAssignment, SiteRoleAssignmentTrade } from "@cafm/shared-schema";
import { OverviewTable } from "@/components/common/TableColumns";
import type { TableColumn } from "@/components/common/TableColumns";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { useActiveUserPermissions, useCafmStore } from "@/lib/cafm-store";
import { QAInspectorSettings } from "@/components/modules/QASettings";
import { isPersonProfile } from "@/lib/access-profiles";
import { ROLE_NAMES } from "@/lib/assignment-filters";
import { useAssignmentFilters } from "./long-jobs/AssignmentFilters";

// V82 (Section 132): the Trades: Main & Deputy assignments table now works
// like the Equipment Registry: a per-column header filter row, column
// show/hide/reorder/resize, column-header sorting and a built-in Excel
// export (all from the shared OverviewTable), plus the ⚙ Filters dropdown
// with field filters and the advanced AND/OR condition list (V82 filter
// engine in lib/assignment-filters.ts + the hook in long-jobs/
// AssignmentFilters.tsx). Clicking a row opens the assignment details on
// the right side: the list and the details each scroll on their own with
// the column headers staying visible, so a selection made at row 100 keeps
// the details visible at the top of the right pane. Edit, the notification
// toggle and delete moved into the details panel (with a remove
// confirmation, the V78 pattern); the Add Assignment form is unchanged.

const TRADES: SiteRoleAssignmentTrade[] = [...CLASSICAL_TRADES, "All"];
const SITES: SiteId[] = [...PLATFORM_SITE_IDS];
const blankAssignment = (siteId: SiteId): Omit<SiteRoleAssignment, "AssignmentId"> => ({
  SiteId: siteId,
  PersonName: "",
  RoleCode: "ESA_TM",
  Trade: "Mechanical",
  AssignmentLevel: "Main",
  ReceiveNotifications: true,
});

const assignmentColumns: TableColumn<SiteRoleAssignment>[] = [
  { id: "site", label: "Site", value: (assignment) => assignment.SiteId, render: (assignment) => <span className="font-semibold">{assignment.SiteId}</span> },
  { id: "person", label: "Person", value: (assignment) => assignment.PersonName },
  { id: "role", label: "Role", value: (assignment) => ROLE_NAMES[assignment.RoleCode] },
  { id: "roleCode", label: "Role code", value: (assignment) => assignment.RoleCode },
  { id: "trade", label: "Trade", value: (assignment) => assignment.Trade },
  { id: "level", label: "Level", value: (assignment) => assignment.AssignmentLevel,
    render: (assignment) => <span className={`whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-semibold ${assignment.AssignmentLevel === "Main" ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-900"}`}>{assignment.AssignmentLevel}</span> },
  { id: "notifications", label: "Receive Notifications", value: (assignment) => assignment.ReceiveNotifications ? "Yes" : "No" },
  { id: "assignmentId", label: "Assignment ID", value: (assignment) => assignment.AssignmentId },
];

export function TradeManagerAssignments() {
  const { activeSiteId } = useSiteContext();
  const { data, setData } = useCafmStore();
  const { governance } = useActiveUserPermissions();
  const [siteFilter, setSiteFilter] = useState<SiteId | "All">(activeSiteId);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<SiteRoleAssignment | null>(null);
  const [draft, setDraft] = useState<Omit<SiteRoleAssignment, "AssignmentId">>(blankAssignment(activeSiteId));
  const [formOpen, setFormOpen] = useState(false);
  const [error, setError] = useState("");

  const siteAssignments = useMemo(() => data.siteRoleAssignments.filter((assignment) =>
    siteFilter === "All" || assignment.SiteId === siteFilter),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data.siteRoleAssignments, siteFilter]);
  const filters = useAssignmentFilters(siteAssignments);
  const shown = useMemo(() => siteAssignments.filter(filters.matches),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [siteAssignments, filters.signature]);
  const item = selected ? data.siteRoleAssignments.find((assignment) => assignment.AssignmentId === selected) ?? null : null;
  // Below lg the details stack under the list: jump to the fresh panel so a
  // selection made deep down the table does not hide the details below the fold.
  const detailsRef = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    if (item && window.matchMedia("(max-width: 1023px)").matches) detailsRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item?.AssignmentId]);
  useEffect(() => { setSelected(null); }, [activeSiteId]);

  const openNew = () => {
    if (!governance("canManageRoleAssignments")) { setError("Site governance does not permit managing role assignments."); return; }
    setEditing(null);
    setDraft(blankAssignment(siteFilter === "All" ? activeSiteId : siteFilter));
    setError("");
    setFormOpen(true);
  };
  const openEdit = (assignment: SiteRoleAssignment) => {
    if (!governance("canManageRoleAssignments")) { setError("Site governance does not permit managing role assignments."); return; }
    setEditing(assignment);
    setDraft({
      SiteId: assignment.SiteId,
      PersonName: assignment.PersonName,
      RoleCode: assignment.RoleCode,
      Trade: assignment.Trade,
      AssignmentLevel: assignment.AssignmentLevel,
      ReceiveNotifications: assignment.ReceiveNotifications,
    });
    setError("");
    setFormOpen(true);
  };
  const save = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!governance("canManageRoleAssignments")) { setError("Site governance does not permit managing role assignments."); return; }
    if (draft.SiteId !== activeSiteId) { setError("Switch to the target site before editing its assignments."); return; }
    const parsed = SiteRoleAssignmentSchema.safeParse({
      ...draft,
      AssignmentId: editing?.AssignmentId ?? crypto.randomUUID(),
    });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "The assignment is invalid.");
      return;
    }
    setData((current) => ({
      ...current,
      siteRoleAssignments: editing
        ? current.siteRoleAssignments.map((assignment) => assignment.AssignmentId === editing.AssignmentId ? parsed.data : assignment)
        : [...current.siteRoleAssignments, parsed.data],
    }));
    setEditing(null);
    setFormOpen(false);
  };
  const toggleNotifications = (assignment: SiteRoleAssignment) => { if (!governance("canManageRoleAssignments")) { setError("Site governance does not permit managing role assignments."); return; } setError(""); setData((current) => ({
    ...current,
    siteRoleAssignments: current.siteRoleAssignments.map((entry) => entry.AssignmentId === assignment.AssignmentId
      ? { ...entry, ReceiveNotifications: !entry.ReceiveNotifications }
      : entry),
  })); };
  // V78 pattern: deleting always asks first, with the assignment spelled out.
  const remove = (assignment: SiteRoleAssignment) => {
    if (!governance("canManageRoleAssignments")) { setError("Site governance does not permit managing role assignments."); return; }
    if (!window.confirm(`Delete the assignment for ${assignment.PersonName} (${ROLE_NAMES[assignment.RoleCode]}, ${assignment.Trade}) at ${assignment.SiteId}?`)) return;
    setError("");
    setData((current) => ({
      ...current,
      siteRoleAssignments: current.siteRoleAssignments.filter((entry) => entry.AssignmentId !== assignment.AssignmentId),
    }));
    setSelected((current) => current === assignment.AssignmentId ? null : current);
  };

  return <div className="space-y-4">
    <header className="flex flex-wrap items-center justify-between gap-3">
      <div>
        <h2 className="text-lg font-bold text-slate-900">Long Job Main / Deputy Managers by Trade</h2>
        <p className="mt-1 text-sm text-slate-600">Manage Main and Deputy workflow roles and notification recipients by site and trade. Click a row to open its details.</p>
      </div>
      <button type="button" disabled={!governance("canManageRoleAssignments")} onClick={openNew} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-40">Add Assignment</button>
    </header>

    <div className="flex flex-wrap items-center gap-2">
      {filters.toggle}
      <label className="text-xs font-semibold text-slate-600">Site
        <select value={siteFilter} onChange={(event) => setSiteFilter(event.target.value as SiteId | "All")} className="mt-1 w-full rounded-lg border bg-white px-3 py-1.5 text-sm sm:w-auto">
          <option value="All">All sites</option>{SITES.map((site) => <option key={site} value={site}>{site}</option>)}
        </select>
      </label>
      {filters.toolbar}
    </div>
    {error && <p role="alert" className="rounded bg-red-100 p-2 text-sm text-red-700">{error}</p>}

    <div className="flex flex-col gap-4 lg:flex-row">
      <div className={`min-w-0 ${item ? "lg:w-[58%]" : "w-full"}`}>
        <OverviewTable preferenceKey="trade-assignments" exportName="trade-assignments"
          defaultVisibleIds={["site", "person", "role", "trade", "level", "notifications"]}
          columns={assignmentColumns} rows={shown} rowKey={(assignment) => assignment.AssignmentId}
          onRow={(assignment) => setSelected(assignment.AssignmentId)}
          rowClassName={(assignment) => assignment.AssignmentId === selected ? "bg-blue-100 border-l-4 border-l-blue-600 font-semibold" : "cursor-pointer"}
          viewportClassName="overflow-auto rounded-lg border bg-white lg:max-h-[calc(100vh-14rem)]" />
      </div>
      {item && (
        <div ref={detailsRef} className="min-w-0 lg:h-[calc(100vh-14rem)] lg:flex-1 lg:overflow-y-auto">
          <AssignmentDetails key={item.AssignmentId} item={item}
            onEdit={() => openEdit(item)} onRemove={() => remove(item)}
            onToggle={() => toggleNotifications(item)} onClose={() => setSelected(null)}
            onSelect={(id) => setSelected(id)} />
        </div>
      )}
    </div>

    {formOpen && <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-4">
      <form onSubmit={save} className="w-full max-w-xl space-y-4 rounded-xl bg-white p-6 shadow-xl">
        <div className="flex items-center justify-between"><h2 className="text-lg font-bold">{editing ? "Edit Site Role Assignment" : "Add Site Role Assignment"}</h2>
          <button type="button" onClick={() => { setEditing(null); setFormOpen(false); setError(""); }} aria-label="Close assignment form" className="rounded px-2 py-1 text-xl hover:bg-slate-100">×</button></div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="text-sm">Site<select required value={draft.SiteId} onChange={(event) => setDraft({ ...draft, SiteId: SiteIdSchema.parse(event.target.value) })} className="mt-1 w-full rounded border px-3 py-2">{SITES.map((site) => <option key={site} value={site}>{site}</option>)}</select></label>
          <label className="text-sm">Person<select required value={draft.PersonName} onChange={(event) => setDraft({ ...draft, PersonName: event.target.value })} className="mt-1 w-full rounded border px-3 py-2"><option value="">Select person</option>{data.userAccessProfiles.filter((person) => person.siteId === activeSiteId && isPersonProfile(person)).map((person) => <option key={person.id} value={person.personName}>{person.fullName}</option>)}</select></label>
          <label className="text-sm">Role<select value={draft.RoleCode} onChange={(event) => setDraft({ ...draft, RoleCode: LJRoleEnum.parse(event.target.value) })} className="mt-1 w-full rounded border px-3 py-2">{LJRoleEnum.options.map((role) => <option key={role} value={role}>{ROLE_NAMES[role]} ({role})</option>)}</select></label>
          <label className="text-sm">Trade<select value={draft.Trade} onChange={(event) => setDraft({ ...draft, Trade: SiteRoleAssignmentTradeSchema.parse(event.target.value) })} className="mt-1 w-full rounded border px-3 py-2">{TRADES.map((trade) => <option key={trade} value={trade}>{trade}</option>)}</select></label>
          <label className="text-sm">Assignment Level<select value={draft.AssignmentLevel} onChange={(event) => setDraft({ ...draft, AssignmentLevel: AssignmentLevelSchema.parse(event.target.value) })} className="mt-1 w-full rounded border px-3 py-2">{AssignmentLevelSchema.options.map((level) => <option key={level} value={level}>{level}</option>)}</select></label>
          <div className="self-end pb-2">
            <p className="text-sm">Receive notifications</p>
            <button type="button" role="switch" aria-checked={draft.ReceiveNotifications}
              onClick={() => setDraft({ ...draft, ReceiveNotifications: !draft.ReceiveNotifications })}
              className={`mt-1 inline-flex h-6 w-11 items-center rounded-full transition-colors ${draft.ReceiveNotifications ? "bg-emerald-600" : "bg-slate-300"}`}>
              <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${draft.ReceiveNotifications ? "translate-x-6" : "translate-x-1"}`} />
            </button>
            <span className="ml-2 text-xs text-slate-600">{draft.ReceiveNotifications ? "Yes" : "No"}</span>
          </div>
        </div>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        <div className="flex justify-end gap-2"><button type="button" onClick={() => { setEditing(null); setFormOpen(false); setError(""); }} className="rounded border px-4 py-2 text-sm">Cancel</button><button type="submit" className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white">Save Assignment</button></div>
      </form>
    </div>}
    <QAInspectorSettings />
  </div>;
}

function AssignmentDetails({ item, onEdit, onRemove, onToggle, onClose, onSelect }: {
  item: SiteRoleAssignment; onEdit: () => void; onRemove: () => void; onToggle: () => void; onClose: () => void; onSelect: (assignmentId: string) => void;
}) {
  const { data } = useCafmStore();
  const others = data.siteRoleAssignments.filter((entry) => entry.PersonName === item.PersonName && entry.AssignmentId !== item.AssignmentId);
  return <div className="rounded-lg border bg-white p-4 shadow-sm">
    <div className="flex items-start justify-between gap-2">
      <div>
        <h3 className="text-lg font-bold text-slate-900">{item.PersonName}</h3>
        <p className="text-sm text-slate-600">{ROLE_NAMES[item.RoleCode]} <span className="text-xs text-slate-500">({item.RoleCode})</span></p>
      </div>
      <button type="button" onClick={onClose} aria-label="Close details" className="rounded px-2 py-1 text-xl hover:bg-slate-100">×</button>
    </div>
    <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
      <div><dt className="text-xs font-semibold uppercase text-slate-500">Site</dt><dd className="font-medium">{item.SiteId}</dd></div>
      <div><dt className="text-xs font-semibold uppercase text-slate-500">Trade</dt><dd className="font-medium">{item.Trade}</dd></div>
      <div><dt className="text-xs font-semibold uppercase text-slate-500">Assignment level</dt>
        <dd><span className={`rounded-full px-2.5 py-1 text-xs font-semibold ${item.AssignmentLevel === "Main" ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-900"}`}>{item.AssignmentLevel}</span></dd></div>
      <div><dt className="text-xs font-semibold uppercase text-slate-500">Assignment ID</dt><dd className="font-mono text-xs">{item.AssignmentId}</dd></div>
    </dl>
    <div className="mt-4 flex items-center justify-between rounded-lg border bg-slate-50 p-3">
      <div>
        <p className="text-sm font-medium">Receive notifications</p>
        <p className="text-xs text-slate-600">Include this person in trade notification emails.</p>
      </div>
      <div className="flex items-center gap-2">
        <button type="button" role="switch" aria-checked={item.ReceiveNotifications} onClick={onToggle}
          aria-label={`Receive notifications for ${item.PersonName}`}
          className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${item.ReceiveNotifications ? "bg-emerald-600" : "bg-slate-300"}`}>
          <span className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${item.ReceiveNotifications ? "translate-x-6" : "translate-x-1"}`} />
        </button><span className="text-xs text-slate-600">{item.ReceiveNotifications ? "Yes" : "No"}</span>
      </div>
    </div>
    <div className="mt-4 flex gap-2">
      <button type="button" onClick={onEdit} className="rounded bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800">Edit</button>
      <button type="button" onClick={onRemove} className="rounded border border-red-300 px-4 py-2 text-sm font-semibold text-red-700 hover:bg-red-50">Delete</button>
    </div>
    {others.length > 0 && <div className="mt-5 border-t pt-3">
      <h4 className="text-xs font-semibold uppercase text-slate-500">Other assignments for this person ({others.length})</h4>
      <ul className="mt-2 space-y-1">
        {others.slice(0, 8).map((entry) => <li key={entry.AssignmentId}>
          <button type="button" onClick={() => onSelect(entry.AssignmentId)}
            className="w-full rounded border bg-white px-2 py-1.5 text-left text-xs hover:bg-blue-50">
            <span className="font-semibold">{entry.SiteId}</span> · {ROLE_NAMES[entry.RoleCode]} · {entry.Trade}
            <span className={`ml-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${entry.AssignmentLevel === "Main" ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-900"}`}>{entry.AssignmentLevel}</span>
          </button>
        </li>)}
        {others.length > 8 && <li className="px-2 text-xs text-slate-500">+ {others.length - 8} more</li>}
      </ul>
    </div>}
  </div>;
}
