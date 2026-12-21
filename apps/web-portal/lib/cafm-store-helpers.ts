// Normalize incoming data and prepare a local edit together with its sync metadata.
import { logChecklistCorrections, type SiteId } from "@cafm/shared-schema";
import { reconcileAssurance } from "./assurance-workflow";
import { stampChangedWorkRequests } from "./state-merge";
import { appendChangeLog, diffChangeLog } from "./change-log";
import { ensureFjSurveys } from "./fj-satisfaction";
import type { DemoData } from "./cafm-data";
import { ahuTemplate } from "./equipment-inspection";
import { migrateWorkRequestIdsTo10Digits } from "./wr-id-migration";
import { scopeData, withAccessProfileDefaults, seedData } from "./demo-seed";

export function normalizeServerState(state: DemoData, site: SiteId): DemoData {
  const remoteData = { ...seedData(), suppressedPmOccurrences: [], auditCampaigns: [], auditFindings: [], auditInspections: [], auditTemplates: [], auditAssurance: { checkpointTemplates: [ahuTemplate], equipmentInspections: [] }, ...state,
    roleDefinitions: "roleDefinitions" in state ? state.roleDefinitions : undefined,
    userAccessProfiles: "userAccessProfiles" in state ? state.userAccessProfiles : undefined } as DemoData;
  return ensureFjSurveys(scopeData(migrateWorkRequestIdsTo10Digits(withAccessProfileDefaults(remoteData, site)), site));
}

export function prepareUserEdit(previous: DemoData, updated: DemoData, site: SiteId, person: string,
  dirtyWrIds: Set<string>, dirtyFields: Set<string>): DemoData {
  let next = reconcileAssurance(updated);
  const now = new Date().toISOString();
  next = { ...next, workRequests: next.workRequests.map((wr) => {
    const old = previous.workRequests.find((item) => item.WR_ID === wr.WR_ID && item.SiteId === wr.SiteId);
    return old && old !== wr ? logChecklistCorrections(old, wr, person, now) : wr;
  }) };
  const workRequests = stampChangedWorkRequests(previous.workRequests, next.workRequests);
  for (const key of Object.keys(next) as (keyof DemoData)[]) {
    if (JSON.stringify(previous[key]) !== JSON.stringify(next[key])) dirtyFields.add(key);
  }
  const previousById = new Map(previous.workRequests.map((wr) => [wr.WR_ID, wr]));
  for (const wr of next.workRequests) {
    const old = previousById.get(wr.WR_ID);
    if (!old || JSON.stringify(old) !== JSON.stringify(wr)) dirtyWrIds.add(wr.WR_ID);
  }
  const nextIds = new Set(next.workRequests.map((wr) => wr.WR_ID));
  for (const wr of previous.workRequests) if (!nextIds.has(wr.WR_ID)) dirtyWrIds.add(wr.WR_ID);
  const finalNext = workRequests === next.workRequests ? next : { ...next, workRequests };
  // V62 (Section 112): record important changes into the change log in the SAME atomic setData.
  const logEntries = diffChangeLog(previous, finalNext, site, person, now, finalNext.changeLogSettings);
  return appendChangeLog(finalNext, logEntries);
}
