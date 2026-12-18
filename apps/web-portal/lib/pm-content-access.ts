/**
 * V156 (Section 205): PM content access control - the two levels BELOW the module key
 * "module.preventiveMaintenance" (which stays the master switch, V154). Three levels, all
 * default-allowed and DENY-ONLY (two-state Default/Denied, no grant state: the default is
 * already full access, and per-tab edit grants would bypass the role laws):
 *
 * - pmView.queue / pmView.hub            which of the two PM views the person sees;
 * - pmTab.<key> (8 keys)                  visibility of the 8 popup tabs;
 * - pmTabEdit.<key> (8 keys)             that tab renders read-only for the person.
 *
 * All keys live in the existing profile.permissionExceptions added/removed string arrays
 * (no schema change). SuperAdmin is never restricted - callers get undefined exceptions for
 * SuperAdmins exactly like useApp.moduleAccessDenied does. Enforcement is client-side until
 * identity exists (V173 / ESA SSO) - see MASTER_SPEC Section 205.
 */
import { useMemo } from "react";

import type { UserAccessProfile } from "@cafm/shared-schema";

import { useCafmStore } from "@/lib/cafm-store";

import { useSiteContext } from "@/lib/contexts/SiteContext";

import { resolveActiveProfile } from "@/lib/access-profiles";

// Moved here from PMWorkRequestPopup.tsx (V156) so the popup stays under its 600-line cap;
// the popup only imports them.
export const TABS = [
  "Work request details",
  "Labor, parts & Completion",
  "SLA, Costs & KPIs",
  "Attached Documents",
  "PM Follow-up",
  "AuditLog",
  "Checklist - Smart PM",
  "Team Alignment & Notices",
] as const;

export type PmTab = (typeof TABS)[number];

export const STATUS_CHOICES = [
  { key: "50", label: "50% Issued", percentage: 50 },
  { key: "55-access", label: "55% On Hold for Access", percentage: 55, reason: "Access" },
  { key: "55-labor", label: "55% On Hold for Labor", percentage: 55, reason: "Labor" },
  { key: "55-parts", label: "55% On Hold for Parts", percentage: 55, reason: "Parts" },
  { key: "78", label: "78% Technically Completed", percentage: 78 },
  { key: "27", label: "27% Cancelled", percentage: 27 },
  { key: "100", label: "100% Completed", percentage: 100 },
] as const;

export type StatusChoice = (typeof STATUS_CHOICES)[number];

export type PmViewKey = "queue" | "hub";

export const PM_VIEW_CATALOG: Array<{ key: PmViewKey; label: string }> = [
  { key: "queue", label: "PM Work Requests Queue" },
  { key: "hub", label: "Team Alignment & Newsflash Hub" },
];

export const PM_TAB_CATALOG: Array<{ key: string; tab: PmTab; label: string }> = [
  { key: "details", tab: "Work request details", label: "Work request details" },
  { key: "laborPartsCompletion", tab: "Labor, parts & Completion", label: "Labor, parts & Completion" },
  { key: "slaCostsKpis", tab: "SLA, Costs & KPIs", label: "SLA, Costs & KPIs" },
  { key: "attachedDocuments", tab: "Attached Documents", label: "Attached Documents" },
  { key: "pmFollowUp", tab: "PM Follow-up", label: "PM Follow-up" },
  { key: "auditLog", tab: "AuditLog", label: "AuditLog" },
  { key: "checklist", tab: "Checklist - Smart PM", label: "Checklist - Smart PM" },
  { key: "teamAlignment", tab: "Team Alignment & Notices", label: "Team Alignment & Notices" },
];

export const pmViewExceptionKey = (view: PmViewKey) => `pmView.${view}`;
export const pmTabExceptionKey = (key: string) => `pmTab.${key}`;
export const pmTabEditExceptionKey = (key: string) => `pmTabEdit.${key}`;

export const pmTabKeyForTab = (tab: PmTab): string | undefined =>
  PM_TAB_CATALOG.find((entry) => entry.tab === tab)?.key;

type Exceptions = NonNullable<UserAccessProfile["permissionExceptions"]>;

/** Which PM views the person may see (deny-only: removed key hides the view). */
export function resolvePmViews(exceptions: Exceptions | undefined): Record<PmViewKey, boolean> {
  return {
    queue: !exceptions?.removed.includes(pmViewExceptionKey("queue")),
    hub: !exceptions?.removed.includes(pmViewExceptionKey("hub")),
  };
}

/** The visible popup tabs, in TABS order (deny-only: removed key hides the tab). */
export function resolvePmTabs(exceptions: Exceptions | undefined): PmTab[] {
  return PM_TAB_CATALOG.filter((entry) => !exceptions?.removed.includes(pmTabExceptionKey(entry.key)))
    .map((entry) => entry.tab);
}

/** Whether the given tab renders read-only. DENY-ONLY: an added key is a documented no-op. */
export function isPmTabEditDenied(exceptions: Exceptions | undefined, key: string): boolean {
  return !!exceptions?.removed.includes(pmTabEditExceptionKey(key));
}

/**
 * Hook form for components: resolves the ACTIVE person's exceptions (undefined for
 * SuperAdmins - never restricted) and exposes the memoized view/tab resolutions.
 */
export function usePmContentAccess() {
  const { data } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const activeProfile = resolveActiveProfile(data.userAccessProfiles.filter((item) => item.siteId === activeSiteId), activePerson);
  const exceptions = activeProfile && !activeProfile.isSuperAdmin ? activeProfile.permissionExceptions : undefined;
  const views = useMemo(() => resolvePmViews(exceptions), [exceptions]);
  const tabs = useMemo(() => resolvePmTabs(exceptions), [exceptions]);
  return {
    exceptions,
    views,
    tabs,
    isTabEditDenied: (key: string) => isPmTabEditDenied(exceptions, key),
  };
}
