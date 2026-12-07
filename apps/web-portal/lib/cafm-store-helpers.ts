// V133 (Section 182): helpers extracted from lib/cafm-store.tsx so the store stays
// under the modular file cap (the V133 push-visibility / rebase additions pushed
// it over). Behavior identical - pure moves.
import { ensureFjSurveys } from "./fj-satisfaction";

import type { DemoData } from "./cafm-data";

import { ahuTemplate } from "./equipment-inspection";

import { migrateWorkRequestIdsTo10Digits } from "./wr-id-migration";

import { scopeData, withAccessProfileDefaults, seedData } from "./demo-seed";

import { BASE_KEY } from "./sync-control";

import type { SiteId } from "@cafm/shared-schema";

export function normalizeServerState(state: DemoData, site: SiteId): DemoData {
  const remoteData = { ...seedData(), suppressedPmOccurrences: [], auditCampaigns: [], auditFindings: [], auditInspections: [], auditTemplates: [], auditAssurance: { checkpointTemplates: [ahuTemplate], equipmentInspections: [] }, ...state,
    roleDefinitions: "roleDefinitions" in state ? state.roleDefinitions : undefined,
    userAccessProfiles: "userAccessProfiles" in state ? state.userAccessProfiles : undefined } as DemoData;
  return ensureFjSurveys(scopeData(migrateWorkRequestIdsTo10Digits(withAccessProfileDefaults(remoteData, site)), site));
}

export function pruneLegacyBackups(storage: Storage) {
  for (let index = storage.length - 1; index >= 0; index--) {
    const key = storage.key(index);
    if (key && /^cafm[-_]/i.test(key) && (/backup|prev/i.test(key) || key.startsWith("cafm-demo-legacy-pending:") ||
      key.startsWith("cafm-demo-base-") && !key.startsWith(`${BASE_KEY}:`))) storage.removeItem(key);
  }
}
