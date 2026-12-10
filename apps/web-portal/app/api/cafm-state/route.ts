import { randomUUID } from "node:crypto";
import { allowDemoReset, authorizeSyncRequest } from "@/lib/server-auth";
import { open, readFile, unlink } from "node:fs/promises";
import path from "node:path";
import { loadSupabaseRaw, persistenceError, replaceDatabase, resolveBackend, supabaseRequest, type Backend } from "@/lib/server/database";

import { saveSitePartial } from "@/lib/server/partial-save";
// V133 (Section 182): read-side cache (keyed by revision signature) + one-line-per-write [cafm-save]/[cafm-save-conflict] loggers.
import { fetchRevisionRows, getCachedDatabase, invalidateStateCache, noteSiteSaved, setCachedDatabase, signatureOf, type RevisionRow } from "@/lib/server/state-cache";
// V134 (Section 183): field-level WR patches; whole-record (mobile) deltas translated to patches.
import { applyDeltaPatches, type PatchDelta } from "@/lib/wr-patches"; import { PmAutoGenerationSettingsSchema } from "@/lib/pm-auto-generation";
import { conflictLogLine, requestSource, saveLogLine } from "@/lib/server/save-log";
import { createPhaseTracker, saveRejectionOf, withSiteSaveQueue } from "@/lib/server/save-guard"; import { applyFjSlaGuard } from "@/lib/server/fj-sla-guard";
import { NextResponse } from "next/server";
import { z } from "zod";
// Bypass Next's optimized barrel cache, which can retain an outdated export table.
import { QAInspectorAssignmentSchema } from "@cafm/shared-schema/qa-inspector";
import { AuditCampaignSchema, AuditFindingSchema, AuditInspectionSchema, AuditSettingsSchema, AuditTemplateSchema, AuditImportSchema } from "@/lib/audit-assurance-types";
import { reconcileAssurance } from "@/lib/assurance-workflow";
import { AuditAssuranceSchema } from "@/lib/equipment-inspection";
import { SiteStakeholderTeamSchema, SiteSlaConfigSchema, CifmPersonSchema, OnboardingRequestSchema, PLATFORM_SITE_IDS, normalizeSiteId, migrateLegacySiteIds, SiteCoordinationRequirementSchema, PmCoordinationRecordSchema, PM_LegacyChecklistStandardSchema, PM_LegacyScheduleSchema, SuppressedPmOccurrenceSchema, BlueprintAuditEntrySchema, PMTargetFields, ChangeLogEntrySchema, ChangeLogSettingsSchema, SplatShowcaseSchema } from "@cafm/shared-schema";
import { migratePmState, uniquePmsOrdersAcrossSites } from "@/lib/pm-orders";
import { recordBlueprintRevisions } from "@/lib/pm-revisions";
import { duplicateRoomMessage, roomsPkeyConflictMessage } from "@/lib/room-identity";
import { appendSyncLog, buildStateDelta, computeSyncLogEntry, getSyncLogMode, readSyncLog } from "@/lib/server/sync-log";
import { getSyncControlCached, refreshSyncControl } from "@/lib/server/sync-control";
import { migrateWorkRequestIdsTo10Digits } from "@/lib/wr-id-migration";
import { sanitizeStateForSite } from "@/lib/site-state-sanitize";
import { acquireWriteLock } from "@/lib/state-write-lock";
import { migrateFeatureMatrix } from "@/lib/feature-migration";
import { migrateWorkRequestTargetKeys } from "@/lib/wr-target-repair";
import { hasInvalidLockedOverrides, validateGovernance } from "@/lib/wr-governance";
// V112 (Section 161): structured logging + observe-mode EquipmentSchema drift detection.
import { log } from "@/lib/server/logging";
import { observeEquipmentState } from "@/lib/server/equipment-check";
import { observeReadActor, resolveRequestActor } from "@/lib/server/actor";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const allowedOrigins = new Set(["http://localhost:3000", "http://localhost:3001",
  ...(process.env.CAFM_ALLOWED_ORIGINS ?? "").split(",").map((value) => value.trim()).filter(Boolean)]);
function allowedOrigin(request: Request, origin: string) {
  if (allowedOrigins.has(origin)) return true;
  let host: URL;
  try { host = new URL(origin); } catch { return false; }
  const forwarded = request.headers.get("x-forwarded-host")?.split(",")[0]?.trim();
  const own = [new URL(request.url).host, request.headers.get("host"), forwarded].filter(Boolean);
  if (own.includes(host.host)) return true;
  const name = host.hostname;
  return name === "localhost" || name === "127.0.0.1";
}
function cors(request: Request) {
  const origin = request.headers.get("origin");
  return {
    ...(origin && allowedOrigin(request, origin) ? { "Access-Control-Allow-Origin": origin } : {}),
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-CAFM-Site-Id, X-CAFM-Person, X-CAFM-Actor-Id, X-CAFM-Revision",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}
const siteSchema = z.enum(PLATFORM_SITE_IDS);
const tradeSchema = z.enum(["Mechanical", "Electrical", "Civil", "MultiTechnic", "Cleaning", "HeavyGang", "Catering"]);
const permissionsSchema = z.object({
  canGeneratePM_WR: z.boolean(), canOpenFollowUpFJ: z.boolean(), canCreateFJ: z.boolean(), canCreateLJ: z.boolean(),
  canClaimUnassignedWR: z.boolean(), canCompleteWR78: z.boolean(), canCloseWR100: z.boolean(),
  canEditSlaDates: z.boolean().optional(), canReopenCancelledWR: z.boolean().optional(), canChangeIssuedWRChecklist: z.boolean().optional(), canDefineChecklistPM: z.boolean(),
  canDefineChecklistFJ: z.boolean(), canDefineChecklistLJ: z.boolean(), canDefinePMSchedule: z.boolean(), canAssignPMPToEQ: z.boolean(),
  canManageEquipment: z.boolean(), auditTrades: z.array(tradeSchema), auditWRTypes: z.array(z.enum(["PM", "FJ"])),
  canAuditChooseWRs: z.boolean(), canAuditDoInspection: z.boolean(), canAuditReopenWR: z.boolean(), canManageFailureReasons: z.boolean(),
  canScheduleCraftperson: z.boolean(), canOverwriteLaborTime: z.boolean(), canManageShiftsAndLeaves: z.boolean(), canManageLocationFreezes: z.boolean(),
  canManageMissionEvents: z.boolean().optional(),
});
const UserAccessProfileSchema = z.object({
  id: z.string().min(1), siteId: siteSchema, personName: z.string().min(1), fullName: z.string().min(1),
  email: z.string().email().optional(), linkedCraftpersonId: z.string().min(1).optional(),
  username: z.string().min(1).optional(), phone: z.string().optional(), department: z.string().optional(),
  siteAccess: z.array(siteSchema).optional(), isHelpdesk: z.boolean().optional(), isHrAdmin: z.boolean().optional(),
  primaryRole: z.enum(["Craftperson", "TeamLeader", "QAInspector", "TechnicalOfficer", "SiteAdministrator", "SuperAdmin", "Helpdesk", "HRAdmin"]),
  isTeamLeader: z.boolean(), isCraftperson: z.boolean(), isQAInspector: z.boolean(), isSiteAdmin: z.boolean(),
  isSuperAdmin: z.boolean().optional(), managedSiteIds: z.array(siteSchema).optional(),
  siteAdminGovernance: z.object({ canManageUsersAndVPA: z.boolean(), canManageRoleAssignments: z.boolean(), canManageAuditQuotas: z.boolean(), canManageFreezesAndShifts: z.boolean(), canResetOrExportSiteData: z.boolean() }).optional(),
  vpaTrades: z.array(tradeSchema), vpaBuildingIds: z.array(z.string().min(1)), permissions: permissionsSchema,
  assignedRoleIds: z.array(z.string().min(1)).optional(),
  // V66 (Section 116): per-person exceptions on top of the role defaults (see shared-schema).
  permissionExceptions: z.object({
    added: z.array(z.string().min(1)), removed: z.array(z.string().min(1)),
    updatedBy: z.string().min(1).optional(), updatedAt: z.string().min(1).optional(),
  }).optional(),
});
const roleDefinitionSchema = z.object({
  id: z.string().min(1), name: z.string().trim().min(1), description: z.string(),
  badgeColor: z.enum(["amber", "purple", "blue", "emerald", "cyan", "slate", "rose"]),
  baseRoleType: z.enum(["Craftperson", "TeamLeader", "QAInspector", "TechnicalOfficer", "SiteAdministrator", "SuperAdmin", "Helpdesk", "HRAdmin"]),
  parentRoleId: z.string().min(1).optional(), isCustomVariant: z.boolean().optional(), permissions: permissionsSchema,
});
const localTime = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const localDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/)
  .refine((value) => z.iso.date().safeParse(value.slice(0, 10)).success, "Invalid local date and time");
const CraftpersonAbsenceSchema = z.object({
  id: z.string().min(1), siteId: siteSchema, craftpersonId: z.string().min(1),
  absenceType: z.enum(["Vacation", "SickLeave", "Training", "PublicHoliday", "OtherAbsence"]),
  startDate: z.iso.date(), endDate: z.iso.date(), isFullDay: z.boolean(),
  startTime: localTime.optional(), endTime: localTime.optional(), unavailableHoursPerDay: z.number().nonnegative().default(8),
  status: z.enum(["Approved", "Pending", "Cancelled"]), notes: z.string(),
}).superRefine((entry, context) => {
  if (entry.startDate > entry.endDate) context.addIssue({ code: "custom", path: ["endDate"], message: "End date must not precede start date." });
  if (!entry.isFullDay && ((entry.startTime && !entry.endTime) || (!entry.startTime && entry.endTime) || (entry.startTime && entry.endTime && entry.startTime >= entry.endTime)))
    context.addIssue({ code: "custom", path: ["endTime"], message: "Provide a start and end time with end after start." });
});
const LocationFreezeSchema = z.preprocess((value) => {
  if (value && typeof value === "object" && "buildingIds" in value && Array.isArray(value.buildingIds) && !("buildingId" in value)) return { ...value, buildingId: value.buildingIds[0] };
  return value;
}, z.object({
  id: z.string().min(1), siteId: siteSchema, buildingId: z.string().min(1), floorId: z.string().min(1).optional(), roomId: z.string().min(1).optional(),
  buildingIds: z.array(z.string().min(1)).min(1).optional(), floorIds: z.array(z.string().min(1)).optional(), roomIds: z.array(z.string().min(1)).optional(),
  title: z.string().trim().min(1), description: z.string().trim().min(1), responsiblePerson: z.string().trim().min(1),
  startDateTime: localDateTime, endDateTime: localDateTime, allowPM: z.boolean(), allowFJ: z.boolean(), allowLJ: z.boolean(),
}).superRefine((entry, context) => {
  if (entry.roomId && !entry.floorId) context.addIssue({ code: "custom", path: ["roomId"], message: "A room requires a floor." });
  if (entry.buildingIds && !entry.buildingIds.includes(entry.buildingId)) context.addIssue({ code: "custom", path: ["buildingId"], message: "The legacy building must be included in the selected buildings." });
  if (entry.roomIds?.length && !entry.floorIds?.length) context.addIssue({ code: "custom", path: ["floorIds"], message: "Selected rooms require their parent floors." });
  if (entry.endDateTime <= entry.startDateTime) context.addIssue({ code: "custom", path: ["endDateTime"], message: "End must be after start." });
}));
const MissionEventSchema = z.object({
  id: z.string().min(1), siteId: siteSchema,
  missionRef: z.string().trim().min(1), missionName: z.string().trim().min(1),
  eventType: z.enum(["LEOP", "Launch Window", "Critical Pass", "Maneuver", "Collision Avoidance", "Commissioning", "Special Event"]),
  criticality: z.enum(["Critical", "High", "Standard"]),
  startDateTime: localDateTime, endDateTime: localDateTime,
  buildingIds: z.array(z.string().trim().min(1)).min(1),
  floorIds: z.array(z.string().trim().min(1)).optional(),
  roomIds: z.array(z.string().trim().min(1)).optional(),
  facilityConstraint: z.enum(["TOTAL_LOCKDOWN", "PLANNED_ONLY", "COORDINATE_FIRST"]),
  missionLead: z.string().trim().min(1), remarks: z.string().trim().default(""),
  freezeId: z.string().min(1).optional(),
}).superRefine((entry, context) => {
  if (entry.endDateTime <= entry.startDateTime) context.addIssue({ code: "custom", path: ["endDateTime"], message: "The ops window must end after it starts." });
});
const records = z.array(z.record(z.string(), z.unknown()));
const qaStagedVerdictSchema = z.object({
  verdict: z.enum(["Pass", "Fail"]), inspector: z.string().min(1), stagedAt: z.string().min(1),
  failureReason: z.string().optional(), additionalNotes: z.string().optional(), issueDescription: z.string().optional(),
  reopenTo50: z.boolean(), spawnFollowUpFJ: z.boolean(),
  previousStatus: z.enum(["None", "SelectedForAudit", "ToBeInspected", "QA_Staged_Pass", "QA_Staged_Fail", "QA_Passed", "QA_Failed_ActionRequired", "QA_Corrected", "QA_Verified"]).optional(),
});
const qaChallengeSchema = z.object({
  id: z.string().min(1), wrId: z.string().min(1), teamLeaderName: z.string().min(1), createdAt: z.string().min(1),
  challengeReason: z.string().trim().min(1), isReadByInspector: z.boolean(),
  readByInspectorAt: z.string().optional(), readByInspectorName: z.string().optional(),
  resolutionStatus: z.enum(["Pending", "Accepted_ReopenCancelled", "Rejected_ReworkRequired"]),
  inspectorResponse: z.string().optional(), resolvedAt: z.string().optional(),
});
const qaReportSchema = z.object({
  id: z.string().min(1), siteId: siteSchema, createdAt: z.string().min(1), inspector: z.string().min(1),
  executiveSummary: z.string(), recipients: z.array(z.string().trim().min(1)),
  totalInspected: z.number().int().nonnegative(), passedCount: z.number().int().nonnegative(), failedCount: z.number().int().nonnegative(),
  tradeStats: z.array(z.object({ trade: z.string(), inspected: z.number().int().nonnegative(), passed: z.number().int().nonnegative(), failed: z.number().int().nonnegative(), passRate: z.number().min(0).max(100) })),
  items: z.array(z.object({ wrId: z.string().min(1), wrType: z.enum(["PM", "FJ"]), trade: z.string(), buildingId: z.string(), craftperson: z.string(), verdict: z.enum(["Pass", "Fail"]), issueDescription: z.string().optional(), reopenedTo50: z.boolean().optional(), followUpWrId: z.string().optional() })),
});
const technicianFieldUpdateSchema = z.object({
  id: z.string().min(1), wrId: z.string().min(1), craftpersonId: z.string().min(1), craftpersonName: z.string().min(1),
  createdAt: z.string().min(1),
  reasonCategory: z.enum(["NeedAccess", "NeedTools", "WaitingForParts", "PreviousJobRanLate", "TechnicalIssue", "FinishedEarlyOrLate", "Other"]),
  urgency: z.enum(["InfoOnly", "ActionToday", "UrgentBlocked"]), message: z.string().trim().min(1),
  status: z.enum(["Open", "Acknowledged", "Resolved"]), teamLeaderReply: z.string().optional(),
  resolvedBy: z.string().optional(), resolvedAt: z.string().optional(),
});
const workRequestRecord = z.object({
  ...PMTargetFields,
  WR_ID: z.string().min(1),
  pmsId: z.string().regex(/^(?!00000)\d{5}$/).optional(),
  ParentPM_WR_ID: z.string().min(1).optional(),
  ParentWR_ID: z.string().min(1).optional(),
  parentWrId: z.string().min(1).optional(),
  sourcePmWrId: z.string().min(1).optional(),
  OriginWR_ID: z.string().min(1).optional(),
  FollowUpFJIds: z.array(z.string().min(1)).optional(),
  originatingChecklistStepId: z.string().min(1).optional(),
  originatingChecklistStepLabel: z.string().min(1).optional(),
  updatedAt: z.string().optional(),
  pmFrequency: z.string().optional(),
  absorbedFrequencies: z.array(z.string()).optional(),
  suppressionGroupName: z.string().optional(),
  suppressedByWrId: z.string().optional(),
  QA_AuditStatus: z.enum(["None", "SelectedForAudit", "ToBeInspected", "QA_Staged_Pass", "QA_Staged_Fail", "QA_Passed", "QA_Failed_ActionRequired", "QA_Corrected", "QA_Verified"]).optional(),
  qaStagedVerdict: qaStagedVerdictSchema.optional(),
  qaTeamLeaderChallenges: z.array(qaChallengeSchema).optional(),
  qaReinspectionCount: z.number().int().nonnegative().optional(),
  technicianFieldUpdates: z.array(technicianFieldUpdateSchema).optional(),
}).catchall(z.unknown()).refine((wr) => !wr.technicianFieldUpdates?.some((update) => update.wrId !== wr.WR_ID), { path: ["technicianFieldUpdates"], message: "Field update WR ID must match its work request." })
  .refine((wr) => !wr.qaTeamLeaderChallenges?.some((challenge) => challenge.wrId !== wr.WR_ID), { path: ["qaTeamLeaderChallenges"], message: "Challenge WR ID must match its work request." });
const stateSchema = z.object({
  pmModelVersion: z.literal(60).optional(),
  pmMigrationNotes: z.array(z.string()).optional(),
  pmsOrderHighWatermark: z.number().int().min(0).max(99999).optional(),
  blueprintHighWatermark: z.number().int().min(0).max(9999).optional(),
  blueprintAuditLog: z.array(BlueprintAuditEntrySchema).default([]),
  sites: z.array(z.enum(PLATFORM_SITE_IDS)).min(1),
  buildings: records,
  floors: records,
  rooms: records,
  desks: records,
  equipment: records,
  blueprints: z.array(PM_LegacyChecklistStandardSchema),
  schedules: z.array(PM_LegacyScheduleSchema),
  suppressedPmOccurrences: z.array(SuppressedPmOccurrenceSchema).optional(),
  craftspeople: records,
  userAccessProfiles: z.array(UserAccessProfileSchema).optional(),
  roleDefinitions: z.array(roleDefinitionSchema).optional(),
  craftpersonAbsences: z.array(CraftpersonAbsenceSchema).optional(),
  locationFreezes: z.array(LocationFreezeSchema).optional(),
  missionEvents: z.array(MissionEventSchema).optional(),
  stakeholderTeams: z.array(SiteStakeholderTeamSchema).optional(),
  coordinationRequirements: z.array(SiteCoordinationRequirementSchema).optional(),
  pmCoordination: z.array(PmCoordinationRecordSchema).optional(),
  ljStageMatrix: z.record(z.string().regex(/^\d{1,3}:[A-Z_]+$/), z.enum(["act", "notify", "none", "P", "O"])).optional(),
  featurePermissionOverrides: z.record(z.string().regex(/^[A-Za-z_]+\|[A-Za-z]+\.[A-Za-z]+$/), z.boolean()).optional(),
  featureMatrixVersion: z.number().int().nonnegative().optional(),
  siteSlaConfig: SiteSlaConfigSchema.optional(), pmAutoGeneration: PmAutoGenerationSettingsSchema.optional(), // V153 (Sec 202): optional per-site unattended PM generation settings
  cifmPeople: z.array(CifmPersonSchema).optional(),
  onboardingRequests: z.array(OnboardingRequestSchema).optional(),
  fjNotifications: z.array(z.object({
    id: z.string().min(1), wrId: z.string().min(1), recipient: z.string().min(1), createdAt: z.string().min(1),
    kind: z.literal("FJ_DISSATISFACTION"), message: z.string(), read: z.boolean().optional(),
  })).optional(),
  locationRenameLog: z.array(z.object({
    id: z.string().min(1), at: z.string().min(1), actor: z.string().min(1), siteId: z.string().min(1),
    kind: z.enum(["building", "floor", "room"]), from: z.string().min(1), to: z.string().min(1),
    impact: z.array(z.object({ label: z.string().min(1), count: z.number().int().nonnegative() })),
  })).optional(),
  changeLog: z.array(ChangeLogEntrySchema).optional(),
  changeLogSettings: ChangeLogSettingsSchema.optional(),
  splatShowcases: z.array(SplatShowcaseSchema).optional(),
  siteRoleAssignments: records,
  qaInspectorAssignments: z.array(QAInspectorAssignmentSchema).optional(),
  qaFailureReasons: z.array(z.string().min(1)).optional(),
  qaAuditReports: z.array(qaReportSchema).optional(),
  auditCampaigns: z.array(AuditCampaignSchema).optional(),
  auditFindings: z.array(AuditFindingSchema).optional(),
  auditInspections: z.array(AuditInspectionSchema).optional(),
  auditSettings: AuditSettingsSchema.optional(),
  auditAssurance: AuditAssuranceSchema.optional(),
  auditTemplates: z.array(AuditTemplateSchema).optional(),
  auditImports: z.array(AuditImportSchema).optional(),
  workRequests: z.array(workRequestRecord),
  deletedWorkRequests: z.array(workRequestRecord).optional(),
  users: records,
  tradeRoleMappings: records,
  siteRoleMappings: records,
  mobileMutationIds: z.array(z.string().min(1)).optional(),
  bimElementLinks: z.record(z.string(), z.object({
    equipmentCode: z.string().min(1), buildingId: z.string().min(1), updatedAt: z.string().min(1), updatedBy: z.string().min(1),
  })).optional(),
  // V76 (Section 126): equipment side-links for shared assets (V59 lesson: declare here or saves fail).
  equipmentAssociations: z.array(z.object({
    id: z.string().min(1), siteId: z.string().min(1), fromCode: z.string().min(1), toCode: z.string().min(1),
    kind: z.enum(["serves", "feeds", "cools", "backsup"]), note: z.string().optional(),
    createdBy: z.string().min(1), createdAt: z.string().min(1),
  })).optional(),
  // V83 (Section 133): CAD plan metadata rides the synced state blob (files live in Storage).
  cadPlans: z.array(z.object({
    id: z.string().min(1), siteId: z.string().min(1), buildingId: z.string().min(1), levelName: z.string().min(1),
    format: z.enum(["dxf", "pdf", "png", "jpg"]), fileName: z.string().min(1),
    storagePath: z.string().min(1), publicUrl: z.string().min(1).optional(), sizeBytes: z.number().nonnegative(),
    uploadedBy: z.string().min(1), uploadedAt: z.string().min(1),
    transform: z.object({ offsetX: z.number(), offsetY: z.number(), scale: z.number().positive() }),
    status: z.enum(["active", "superseded"]),
  })).optional(),
  cadPlanAuditLog: z.array(z.object({
    id: z.string().min(1), planId: z.string().min(1), siteId: z.string().min(1),
    action: z.string().min(1), fileName: z.string().min(1),
    actor: z.string().min(1), at: z.string().min(1),
    // V121 (Section 170): import summary counts + guard renames, backward compatible.
    summary: z.object({ added: z.number().int().nonnegative(), updated: z.number().int().nonnegative(), flaggedMissing: z.number().int().nonnegative(), desks: z.number().int().nonnegative() }).optional(),
    renamedCodes: z.array(z.string()).optional(),
  })).optional(),
  eduQuestions: records.optional(), eduIdeas: records.optional(), // V102 (Section 152) educational feedback kinds ride the generic store path.
  roomCategories: records.optional(), // V122 (Section 171) managed room category list rides the same generic store path.
}).strict().transform((state, context) => {
  try { return migrateFeatureMatrix(migrateWorkRequestIdsTo10Digits(migrateWorkRequestTargetKeys(migratePmState(state)))); }
  catch (error) { context.addIssue({ code: "custom", message: error instanceof Error ? error.message : "Invalid blueprint family configuration." }); return z.NEVER; }
});
const governanceProofSchema = z.object({ wrId: z.string().min(1), kind: z.enum(["pm-reactivation", "lj-override"]), reason: z.string(),
  confirmed1At: z.string(), confirmed2At: z.string() });
const payloadSchema = z.preprocess(migrateLegacySiteIds, z.object({
  revision: z.number().int().nonnegative(), state: stateSchema,
  governanceProof: governanceProofSchema.optional(),
}));
// Stage B (Section 96): a delta POST carries only changed collections/WRs; full-state POSTs unchanged.
// V134 (Section 183): a delta may also carry wrPatches - per-WR field-level edits.
const wrPatchSchema = z.object({
  wrId: z.string().min(1),
  set: z.record(z.string(), z.object({ value: z.unknown(), at: z.number() })).optional(),
  append: z.record(z.string(), z.array(z.unknown())).optional(),
});
const deltaPayloadSchema = z.object({
  revision: z.number().int().nonnegative(),
  delta: z.object({
    workRequests: z.array(z.record(z.string(), z.unknown())),
    wrPatches: z.array(wrPatchSchema).optional(),
    collectionRecords: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))).optional(), // V134.1: changed records only
    deletedWrIds: z.array(z.string().min(1)),
    collections: z.record(z.string(), z.union([z.array(z.unknown()), z.record(z.string(), z.unknown()), z.string(), z.number(), z.boolean()])),
  }),
  governanceProof: governanceProofSchema.optional(),
});
const envelopeSchema = z.object({ revision: z.number().int().positive(), state: stateSchema });
const databaseSchema = z.preprocess(migrateLegacySiteIds, z.object({
  sites: z.partialRecord(siteSchema, envelopeSchema),
})).transform((database) => {
  const entries = Object.entries(database.sites).sort(([a], [b]) => a.localeCompare(b));
  const states = uniquePmsOrdersAcrossSites(entries.map(([, entry]) => entry.state));
  return { sites: Object.fromEntries(entries.map(([site, entry], index) => [site, { ...entry, state: states[index] }])) };
});
type Database = z.infer<typeof databaseSchema>;
type StoredDatabase = { database: Database; version: string | null };
declare global {
  var __CAFM_CLOUD_STATE__: Database | undefined;
}
const maxBytes = 32 * 1024 * 1024;

function reply(request: Request, body: unknown, status = 200) {
  // V127 (Section 176): EVERY response carries the effective syncControl (freeze/reload within one poll).
  const control = getSyncControlCached(scope(request));
  const payload = body && typeof body === "object" && !Array.isArray(body)
    ? { ...(body as Record<string, unknown>), syncControl: { mode: control.mode, reloadEpoch: control.reloadEpoch, message: control.message },
      // V129 (Section 178): degraded-mode marker - "memory" = sync_log write path failed, deltas served in-memory.
      syncLogMode: getSyncLogMode() }
    : body;
  return NextResponse.json(payload, { status, headers: { ...cors(request), "X-CAFM-SyncLog": getSyncLogMode() } });
}

function stamp(wr: Record<string, unknown>) {
  const value = Math.max(Date.parse(String(wr.updatedAt ?? "")) || 0, Date.parse(String(wr.UpdatedAt ?? "")) || 0);
  return value;
}

// Keeps the stored copy of any WR that is strictly newer than the incoming one, so a stale tab or device cannot clobber newer work.
function mergeNewerWorkRequests(existing: z.infer<typeof stateSchema>, incoming: z.infer<typeof stateSchema>): z.infer<typeof stateSchema> {
  const stored = new Map(existing.workRequests.map((wr) => [String(wr.WR_ID), wr as Record<string, unknown>]));
  const workRequests = incoming.workRequests.map((wr) => {
    const server = stored.get(String(wr.WR_ID));
    return server && stamp(server) > stamp(wr as Record<string, unknown>) ? (server as typeof wr) : wr;
  });
  return { ...incoming, workRequests };
}

function scope(request: Request) {
  const header = request.headers.get("x-cafm-site-id");
  const query = new URL(request.url).searchParams.get("siteId");
  const site = siteSchema.safeParse(normalizeSiteId(query ?? header));
  return site.success ? site.data : siteSchema.parse("02-ESOC");
}

// Returns the exact failing field, or null when valid; orphaned links/freezes/suppressions are repaired, not rejected.
function validateSite(state: z.infer<typeof stateSchema>, site: string): string | null {
  if (state.sites.length !== 1 || state.sites[0] !== site) return "sites";
  const scoped = ["buildings", "floors", "rooms", "desks", "equipment", "schedules", "craftspeople", "siteRoleAssignments", "workRequests", "tradeRoleMappings", "siteRoleMappings"] as const;
  for (const key of scoped) if (state[key].some((item) => item.SiteId !== site)) return key;
  if (state.blueprints.some((item) => item.SiteId !== undefined && item.SiteId !== site)) return "blueprints";
  if (state.blueprintAuditLog.some((item) => item.siteId !== site)) return "blueprintAuditLog";
  if (state.schedules.some((order) => !state.blueprints.some((bp) => bp.ChecklistCode === order.ChecklistCode) ||
      !state.buildings.some((building) => building.bl_id === order.bl_id) ||
      order.targetType === "equipment" && !state.equipment.some((asset) => asset.EquipmentCode === order.EquipmentCodes[0]) ||
      (order.targetType === "floor" || order.targetType === "room") && !state.floors.some((floor) => floor.bl_id === order.bl_id && floor.LevelName === order.LevelName) ||
      order.targetType === "room" && !state.rooms.some((room) => room.bl_id === order.bl_id && room.LevelName === order.LevelName && room.RoomCode === order.RoomCode))) return "schedules";
  if (state.suppressedPmOccurrences?.some((item) => item.siteId !== site)) return "suppressedPmOccurrences";
  if (state.qaInspectorAssignments?.some((item) => item.siteId !== site)) return "qaInspectorAssignments";
  if (state.onboardingRequests?.some((item) => item.stationedSiteId !== site)) return "onboardingRequests";
  if (state.qaAuditReports?.some((item) => item.siteId !== site)) return "qaAuditReports";
  if (state.auditCampaigns?.some((item) => item.siteId !== site)) return "auditCampaigns";
  if (state.auditFindings?.some((item) => item.siteId !== site || !state.auditCampaigns?.some((campaign) => campaign.id === item.campaignId))) return "auditFindings";
  if (state.auditInspections?.some((item) => item.siteId !== site || !state.auditCampaigns?.some((campaign) => campaign.id === item.campaignId))) return "auditInspections";
  if ((state.auditAssurance?.equipmentInspections ?? []).some((sheet) => sheet.siteId !== site || !state.auditCampaigns?.some((campaign) => campaign.id === sheet.campaignId && campaign.selectedEquipmentIds.includes(sheet.equipmentId)) || !state.equipment.some((asset) => asset.SiteId === site && asset.EquipmentCode === sheet.equipmentId && asset.bl_id === sheet.buildingId && asset.RoomCode === sheet.roomId))) return "auditAssurance.equipmentInspections";
  if (state.auditTemplates?.some((item) => item.siteId !== site)) return "auditTemplates";
  if (state.auditImports?.some((item) => item.siteId !== site || !state.auditCampaigns?.some((campaign) => campaign.id === item.campaignId))) return "auditImports";
  if (state.userAccessProfiles?.some((item) => item.siteId !== site)) return "userAccessProfiles";
  if (state.deletedWorkRequests?.some((item) => item.SiteId !== site)) return "deletedWorkRequests";
  if (state.stakeholderTeams?.some((item) => item.siteId !== site)) return "stakeholderTeams";
  if (state.coordinationRequirements?.some((item) => item.siteId !== site)) return "coordinationRequirements";
  if (state.pmCoordination?.some((item) => item.siteId !== site)) return "pmCoordination";
  if (state.craftpersonAbsences?.some((item) => item.siteId !== site || !state.craftspeople.some((person) => person.id === item.craftpersonId && person.SiteId === site))) return "craftpersonAbsences";
  // Location freezes may reference floors/rooms that are still syncing from BIM; only the site scope is enforced.
  if (state.locationFreezes?.some((item) => item.siteId !== site)) return "locationFreezes";
  if (state.missionEvents?.some((item) => item.siteId !== site)) return "missionEvents";
  if (state.users.some((user) => !Array.isArray(user.AssignedSiteIds) || user.AssignedSiteIds.length !== 1 || user.AssignedSiteIds[0] !== site)) return "users";
  // A BIM link may point at equipment that is not created yet; only the building-scoped key shape is enforced.
  if (state.bimElementLinks && Object.entries(state.bimElementLinks).some(([key, link]) => !key.startsWith(`${link.buildingId}:`))) return "bimElementLinks";
  // V125 (Section 174): room codes are unique per SITE (rooms_pkey); a duplicate would kill the save with the raw DB error, so reject it here BEFORE the save.
  const roomConflict = duplicateRoomMessage(state.rooms, site);
  if (roomConflict) return roomConflict;
  return null;
}


// V105 (Section 155): backend resolution, the Supabase PostgREST transport, atomic file replacement and the error mapping now live in lib/server/database.ts (the WP-3 database seam: a future PgAdapter implements the same interface without touching this route).
async function load(storage: Backend, revisionRows?: RevisionRow[]): Promise<StoredDatabase> {
  if (storage.kind === "supabase") {
    // V133 (Section 182): the revision rows are the cache signature; a hit skips the full load.
    const rows = revisionRows ?? await fetchRevisionRows(storage);
    const signature = signatureOf(rows);
    const hit = getCachedDatabase(signature);
    if (hit) return { database: hit as Database, version: null };
    const database = databaseSchema.parse(await loadSupabaseRaw(storage));
    setCachedDatabase(signature, database as unknown as Parameters<typeof setCachedDatabase>[1]);
    return { database, version: null };
  }
  try {
    return { database: databaseSchema.parse(JSON.parse(await readFile(storage.filename, "utf8"))), version: null };
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return { database: storage.kind === "temporary" && globalThis.__CAFM_CLOUD_STATE__ ? databaseSchema.parse(globalThis.__CAFM_CLOUD_STATE__) : { sites: {} }, version: null };
    }
    throw error;
  }
}

export async function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: cors(request) });
}

export async function GET(request: Request) {
  const site = scope(request);
  if (!authorizeSyncRequest(request)) return reply(request, { error: "The CAFM sync API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);
  try {
    const storage = await resolveBackend();
    // V127 (Section 176): refresh the sync control so even fast paths carry the freeze/reload signal.
    await refreshSyncControl(storage, site);
    // V94 fast path: an idle client offering its current revision gets the tiny unchanged envelope.
    let revisionRows: RevisionRow[] | undefined;
    if (storage.kind === "supabase") {
      // V133 (Section 182): one cheap revision query serves the fast path AND the cache signature.
      revisionRows = await fetchRevisionRows(storage);
      const known = Number(request.headers.get("x-cafm-revision"));
      const currentRevision = revisionRows.find((row) => row.site_id === site)?.revision;
      if (known > 0 && currentRevision !== undefined && currentRevision === known) {
        const unchanged = reply(request, { revision: currentRevision, state: null, unchanged: true });
        unchanged.headers.set("X-CAFM-Storage", storage.kind);
        unchanged.headers.set("X-CAFM-Unchanged", "1");
        return unchanged;
      }
    }
    const { database } = await load(storage, revisionRows);
    const current = database.sites[site];
    // V104 (Section 154): read-side observe logging; enforcement stays write-only so token-only scripts keep working.
    observeReadActor(request, site, current?.state);
    // Stage C: an already-current client gets the tiny `unchanged` envelope instead of the full state.
    const known = Number(request.headers.get("x-cafm-revision"));
    if (current && known === current.revision) {
      const response = reply(request, { revision: current.revision, state: null, unchanged: true });
      response.headers.set("X-CAFM-Storage", storage.kind);
      response.headers.set("X-CAFM-Unchanged", "1");
      return response;
    }
    // V126 (Section 175): delta read - in-window revision gets a small envelope; else full state as today.
    const sinceParam = new URL(request.url).searchParams.get("since");
    const since = sinceParam !== null && /^\d+$/.test(sinceParam) ? Number(sinceParam) : null;
    if (since !== null && current && since > 0 && since < current.revision) {
      const logEntries = await readSyncLog(storage, site);
      if (logEntries && logEntries.length) {
        const delta = buildStateDelta(current.state as Record<string, unknown>, since, logEntries);
        if (delta && delta.complete) {
          const response = reply(request, { revision: current.revision, state: null, unchanged: false, delta });
          response.headers.set("X-CAFM-Storage", storage.kind);
          response.headers.set("X-CAFM-Delta", "1");
          response.headers.set("X-CAFM-Delta-Bytes", String(Buffer.byteLength(JSON.stringify(delta))));
          return response;
        }
      }
    }
    const highWatermark = Math.max(0, ...Object.values(database.sites).flatMap((entry) => [entry.state.pmsOrderHighWatermark ?? 0, ...entry.state.schedules.map((order) => Number(order.ScheduleId))]));
    const blueprintHighWatermark = Math.max(0, ...Object.values(database.sites).flatMap((entry) => [entry.state.blueprintHighWatermark ?? 0, ...entry.state.blueprints.map((bp) => Number(/^CB-(\d{4})-/.exec(bp.ChecklistCode)?.[1] ?? 0))]));
    const response = reply(request, current ? { ...current, state: { ...current.state, pmsOrderHighWatermark: highWatermark, blueprintHighWatermark } } : { revision: 0, state: null });
    response.headers.set("X-CAFM-Storage", storage.kind);
    if (current) response.headers.set("X-CAFM-State-Bytes", String(Buffer.byteLength(JSON.stringify(current.state))));
    return response;
  } catch (error) {
    log.error("Could not read CAFM state", { error: error instanceof Error ? error.message : String(error) }, request);
    return reply(request, { error: "Could not read the persisted CAFM state." }, 500);
  }
}

export async function POST(request: Request) {
  const site = scope(request);
  if (!authorizeSyncRequest(request)) return reply(request, { error: "The CAFM sync API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);
  let releaseLock: (() => Promise<void>) | undefined;
  let temporary: string | undefined;
  // V125 (Section 174): state kept for the catch block so a rooms_pkey error can name the exact locations.
  let pendingRooms: z.infer<typeof stateSchema>["rooms"] | undefined;
  const requestStartedAt = Date.now();
  // V136 (Section 185): phase tracker so the failure line names WHERE the time went.
  const phase = createPhaseTracker(requestStartedAt);
  try {
    const text = await request.text();
    if (Buffer.byteLength(text) > maxBytes) return reply(request, { error: "State exceeds 32 MB." }, 413);
    let json: unknown;
    try { json = JSON.parse(text); } catch { return reply(request, { error: "Invalid JSON." }, 400); }
    const storage = await resolveBackend();
    // V127 (Section 176): freeze editing fleet-wide within one poll cycle; reads continue, only saves are refused.
    phase.enter("control-read"); const control = await refreshSyncControl(storage, site);
    if (control.mode === "readonly") {
      return reply(request, { error: `Maintenance mode: editing is paused by the administrator: ${control.message}` }, 409);
    }
    if (storage.kind !== "supabase") {
      releaseLock = (await acquireWriteLock(storage.lockFile)) ?? undefined;
      if (!releaseLock) return reply(request, { error: "Another state write is in progress." }, 503);
    }
    phase.enter("state-load"); const { database } = await load(storage);
    const current = database.sites[site];
    // V133 (Section 182): actor resolved up front for the [cafm-save-conflict] line; stale payloads still answer 409 before 403.
    const actor = resolveRequestActor(request, site, current?.state, database.sites);
    const actorName = actor.auditName || actor.actorId;
    const source = requestSource(request);
    // Stage B: resolve a full-state or a delta payload onto one validated state.
    let parsed: { data: { revision: number; state: z.infer<typeof stateSchema>; governanceProof?: z.infer<typeof governanceProofSchema> } };
    if (json && typeof json === "object" && !Array.isArray(json) && "delta" in json && !("state" in json)) {
      const delta = deltaPayloadSchema.safeParse(json);
      if (!delta.success) return reply(request, { error: "Invalid delta or revision.", details: delta.error.issues }, 400);
      if (!current) return reply(request, { error: "This site has no stored state yet; upload one full state first." }, 409);
      // V134 (Section 183): field patches + whole-record translation merge by server receive time.
      const mergedState = stateSchema.safeParse(applyDeltaPatches(current.state as Record<string, unknown>, delta.data.delta as PatchDelta, requestStartedAt));
      if (!mergedState.success) return reply(request, { error: "Invalid delta state.", details: mergedState.error.issues }, 400);
      parsed = { data: { revision: delta.data.revision, state: mergedState.data, governanceProof: delta.data.governanceProof } };
    } else {
      const full = payloadSchema.safeParse(json);
      if (!full.success) return reply(request, { error: "Invalid state or revision.", details: full.error.issues }, 400);
      parsed = { data: { revision: full.data.revision, state: full.data.state, governanceProof: full.data.governanceProof } };
    }
    if (parsed.data.state.featurePermissionOverrides && hasInvalidLockedOverrides(parsed.data.state.featurePermissionOverrides))
      return reply(request, { error: "Admin-only feature permissions are locked." }, 403);
    parsed.data.state = sanitizeStateForSite(parsed.data.state, site);
    const invalidField = validateSite(parsed.data.state, site);
    // V125: a room-code conflict is rejected 422-style; other validation failures stay a 400 field key.
    if (invalidField) return reply(request, { error: invalidField.startsWith("Room code ") ? invalidField : `State validation failed: ${invalidField}` }, invalidField.startsWith("Room code ") ? 422 : 400);
    if (parsed.data.revision !== (current?.revision ?? 0)) {
      // V133 (Section 182): one [cafm-save-conflict] line per refused save (no log per read).
      log.info(conflictLogLine(site, actorName, parsed.data.revision, current?.revision ?? 0), { site }, request);
      // V134 (Section 183): a refused save must never touch the cache - drop it so the next read re-hydrates from the DB.
      invalidateStateCache();
      return reply(request, { error: "State has changed; reload and resolve the conflict.", revision: current?.revision ?? 0 }, 409);
    }
    const existing = new Set((current?.state.workRequests ?? []).map((wr) => wr.WR_ID));
    const otherIds = new Set(Object.entries(database.sites).filter(([id]) => id !== site).flatMap(([, envelope]) => envelope.state.workRequests.map((wr) => wr.WR_ID)));
    const duplicate = parsed.data.state.workRequests.find((wr) => typeof wr.OriginatingWR_ID === "string" && !existing.has(wr.WR_ID) && otherIds.has(wr.WR_ID));
    if (duplicate) return reply(request, { error: `Follow-up work request ID ${String(duplicate.WR_ID)} is already in use at another site.` }, 409);
    const forceReset = new URL(request.url).searchParams.get("reset") === "1" || (json as { forceReset?: unknown } | null)?.forceReset === true;
    // V103 (Section 153): the seed-overwriting demo reset is off by default on the server.
    if (forceReset && !allowDemoReset()) return reply(request, { error: "Demo reset is disabled on this server (CAFM_ALLOW_DEMO_RESET)." }, 403);
    if (forceReset) {
      const otherStates = Object.entries(database.sites).filter(([id]) => id !== site).map(([, entry]) => entry.state);
      parsed.data.state = uniquePmsOrdersAcrossSites([...otherStates, parsed.data.state]).at(-1)!;
    }
    const otherOrders = new Set(Object.entries(database.sites).filter(([id]) => id !== site).flatMap(([, entry]) => entry.state.schedules.map((order) => order.ScheduleId)));
    const existingOrders = new Set(current?.state.schedules.map((order) => order.ScheduleId) ?? []);
    const collision = parsed.data.state.schedules.find((order) => !existingOrders.has(order.ScheduleId) && otherOrders.has(order.ScheduleId));
    if (collision) return reply(request, { error: `PMS #${collision.ScheduleId} was allocated at another site. Refresh site data and retry the assignment.` }, 409);
    const otherBlueprints = new Set(Object.entries(database.sites).filter(([id]) => id !== site).flatMap(([, entry]) => entry.state.blueprints.map((bp) => bp.ChecklistCode.slice(0, 7))));
    const blueprintCollision = parsed.data.state.blueprints.find((bp) => otherBlueprints.has(bp.ChecklistCode.slice(0, 7)));
    if (blueprintCollision) return reply(request, { error: `Blueprint ${blueprintCollision.ChecklistCode} is in use at another site. Refresh site data and retry.` }, 409);
    if (!forceReset && current) {
      const changed = parsed.data.state.blueprints.find((bp) => current.state.blueprints.some((old) =>
        old.ChecklistCode === bp.ChecklistCode && old.SiteId === bp.SiteId && old.frequencyCode !== bp.frequencyCode));
      if (changed) return reply(request, { error: `Blueprint ${changed.ChecklistCode} has a locked frequency. Create a new blueprint instead.` }, 400);
    }
    const merged = applyFjSlaGuard(forceReset || !current ? parsed.data.state : mergeNewerWorkRequests(current.state, parsed.data.state), site, request); // V151 (Sec 198): FJ SLA guard, fill-only, never blocks; logic in lib/server/fj-sla-guard.ts
    // V104 (Section 154): the write actor is resolved server-side through the auth adapter; unverified actors are logged until CAFM_STRICT_ACTOR=1 rejects them.
    if (actor.rejection) return reply(request, { error: actor.rejection, details: { site, actorId: actor.actorId } }, 403);
    const { actorId, globalActor } = actor;
    if (current && !forceReset) {
      const violation = validateGovernance(current.state, merged, site, actorId, parsed.data.governanceProof, globalActor);
      if (violation) {
        log.warn("Governance rejection", { site, actorId, violation, revision: current.revision }, request);
        return reply(request, { error: violation, details: { site, revision: current.revision, actorId } }, 403);
      }
    }
    const next = { revision: (current?.revision ?? 0) + 1, state: reconcileAssurance(recordBlueprintRevisions(current?.state, merged, actor.auditName)) };
    pendingRooms = next.state.rooms;
    // V112 (Section 161): observe-mode strict equipment validation on the state about to be persisted (logged, never rejected).
    const equipmentDrift = observeEquipmentState(next.state);
    if (equipmentDrift.length) log.warn("Equipment schema drift (observe mode)", { site, count: equipmentDrift.length, sample: equipmentDrift.slice(0, 3) }, request);
    if (current && !forceReset) {
      const violation = validateGovernance(current.state, next.state, site, actorId, parsed.data.governanceProof, globalActor);
      if (violation) {
        log.warn("Governance rejection after merge", { site, actorId, violation, revision: current.revision }, request);
        return reply(request, { error: violation, details: { site, revision: current.revision, actorId } }, 403);
      }
    }
    // V126/V132/V133: the sync-log entry rides the save RPC in the SAME txn; the best-effort append runs after (V134: ignore-duplicates).
    const logEntry = computeSyncLogEntry(current?.state as Record<string, unknown> | undefined, next.state as Record<string, unknown>, next.revision);
    if (storage.kind === "supabase") {
      // V132 (Section 181) + V136 (Section 185): only changed kinds go to the partial RPC (legacy DB falls back
      // to cafm_save_state); the per-site in-process queue serializes same-site saves before the RPC.
      const saveStartedAt = phase.enter("save-rpc");
      const queued = await withSiteSaveQueue(site, () => saveSitePartial(storage, site, current?.revision ?? 0, next.revision, next.state as Record<string, unknown>, logEntry, actorName, source));
      if (queued.busy) return reply(request, { error: "Another save for this site is still running; the state was not changed. Please retry shortly." }, 503);
      const result = queued.busy ? undefined : queued.value;
      if (!result) {
        log.info(conflictLogLine(site, actorName, current?.revision ?? 0, "unknown"), { site }, request);
        invalidateStateCache();
        return reply(request, { error: "State changed during save; reload and resolve the conflict." }, 409);
      }
      const saved = z.object({ revision: z.number().int().positive() }).safeParse(result);
      if (!saved.success) throw new Error("Unexpected response from the CAFM database save function.");
      // One [cafm-save] line per write; adopt the confirmed revision into the read-side cache.
      noteSiteSaved(site, next.revision, next.state);
      log.info(saveLogLine(site, actorName, source, current?.revision ?? 0, next.revision, logEntry.changedKinds, logEntry.changedWrIds.length + logEntry.deletedWrIds.length, Buffer.byteLength(text), Date.now() - saveStartedAt), { site }, request);
      appendSyncLog(storage, site, logEntry)
        .catch((error) => log.warn("Could not append sync change log", { site, revision: next.revision, error: error instanceof Error ? error.message : String(error) }, request));
    } else {
      database.sites[site] = next;
      temporary = path.join(storage.directory, `cafm-db-${randomUUID()}.tmp`);
      const file = await open(temporary, "wx", 0o600);
      try {
        await file.writeFile(JSON.stringify(database), "utf8");
        await file.sync();
      } finally {
        await file.close();
      }
      await replaceDatabase(temporary, storage.filename);
      temporary = undefined;
      if (storage.kind === "temporary") globalThis.__CAFM_CLOUD_STATE__ = database;
    }
    const response = reply(request, next);
    response.headers.set("X-CAFM-Storage", storage.kind);
    // Stage B observability: request payload size on the wire vs the full state size (X-CAFM-State-Bytes on GET).
    response.headers.set("X-CAFM-Upload-Bytes", String(Buffer.byteLength(text)));
    return response;
  } catch (error) {
    // V134 (Section 183): ANY failed save invalidates the cache - the next read must come from the DB.
    invalidateStateCache();
    // V137.1 (Section 186 hotfix): a save the DATABASE rejected (not a revision conflict) keeps
    // 409 but names the SQLSTATE + constraint in the response and the log line.
    const rejection = saveRejectionOf(error);
    if (rejection) {
      log.info(`[cafm-save-rejected] site=${site} sqlstate=${rejection.sqlstate} constraint=${rejection.constraint}`, { site }, request);
      return reply(request, { error: `Save rejected by the database: ${rejection.sqlstate} ${rejection.message}`, details: rejection.details }, 409);
    }
    // V133 (Section 182) + V136 (Section 185): the failure line gains site+phase+phaseMs+ms; lock-busy -> 503, timeout -> 504.
    const failStatus = error instanceof Error && "status" in error ? (error as { status?: unknown }).status : undefined;
    const failBody = error instanceof Error && "body" in error ? String((error as { body?: unknown }).body ?? "") : "";
    log.error("Could not persist CAFM state", { site, phase: phase.name, phaseMs: Date.now() - phase.startedAt, ms: Date.now() - requestStartedAt, error: error instanceof Error ? error.message : String(error) }, request);
    if (failStatus === 503 && failBody.includes("cafm save lock busy")) {
      return reply(request, { error: "Another save for this site is still running; the state was not changed. Please retry shortly." }, 503);
    }
    if (error instanceof Error && error.name === "TimeoutError") {
      return reply(request, { error: "The database did not answer within the time limit; the save was not applied. Please retry." }, 504);
    }
    // V125 (Section 174): if the DB still raised rooms_pkey (e.g. a racing
    // writer), translate it to the same readable message, not a generic 500.
    const roomConflict = roomsPkeyConflictMessage(error, pendingRooms);
    return reply(request, { error: roomConflict ?? persistenceError(error) }, 500);
  } finally {
    if (temporary) await unlink(temporary).catch((error) => log.error("Could not remove temporary state file", { error: error instanceof Error ? error.message : String(error) }, request));
    if (releaseLock) {
      try {
        await releaseLock();
      } catch (error) {
        log.error("Could not release CAFM state write lock", { error: error instanceof Error ? error.message : String(error) }, request);
      }
    }
  }
}
