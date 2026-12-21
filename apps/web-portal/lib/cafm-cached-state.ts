import type { SiteId } from "@cafm/shared-schema";
import { seedAccessProfiles } from "./access-profiles";
import type { DemoData } from "./cafm-data";
import { scopeData, seedData, SITE_ASSIGNMENT_ROLES, TRADE_ASSIGNMENT_ROLES, withAccessProfileDefaults } from "./demo-seed";
import { ahuTemplate } from "./equipment-inspection";
import { migrateWorkRequestIdsTo10Digits } from "./wr-id-migration";

/** Restore legacy role assignments and collection defaults before scoping the data to this site. */
export function hydrateCachedState(saved: Partial<DemoData>, site: SiteId): DemoData {
  const defaults = seedData();
  const siteRoleMappings = saved.siteRoleMappings ?? defaults.siteRoleMappings.map((mapping) => {
    const legacy = saved.tradeRoleMappings?.find((trade) => trade.SiteId === mapping.SiteId);
    if (!legacy) return mapping;
    const assignments = Object.fromEntries(SITE_ASSIGNMENT_ROLES
      .filter((role) => legacy.assignments[role] !== undefined)
      .map((role) => [role, legacy.assignments[role]]));
    return { ...mapping, assignments: { ...mapping.assignments, ...assignments } };
  });
  const tradeRoleMappings = saved.tradeRoleMappings?.map((mapping) => ({
    ...mapping,
    assignments: Object.fromEntries(TRADE_ASSIGNMENT_ROLES
      .filter((role) => mapping.assignments[role] !== undefined)
      .map((role) => [role, mapping.assignments[role]])),
  })) ?? defaults.tradeRoleMappings;
  const craftspeople = saved.craftspeople ?? defaults.craftspeople;
  const restored = withAccessProfileDefaults({
    ...defaults,
    suppressedPmOccurrences: [],
    auditCampaigns: [],
    auditFindings: [],
    auditInspections: [],
    auditTemplates: [],
    auditAssurance: { checkpointTemplates: [ahuTemplate], equipmentInspections: [] },
    ...saved,
    roleDefinitions: saved.roleDefinitions,
    locationFreezes: saved.locationFreezes ?? [],
    craftpersonAbsences: saved.craftpersonAbsences ?? [],
    tradeRoleMappings,
    siteRoleMappings,
    siteRoleAssignments: saved.siteRoleAssignments ?? defaults.siteRoleAssignments,
    craftspeople,
    userAccessProfiles: saved.userAccessProfiles ?? seedAccessProfiles([site], craftspeople, saved.users ?? defaults.users),
  } as DemoData, site);
  return scopeData(migrateWorkRequestIdsTo10Digits(restored), site);
}
