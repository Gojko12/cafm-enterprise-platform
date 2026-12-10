import type { BaseWorkRequest, Building, CraftpersonAbsence, CraftpersonShift, Equipment, Floor, LocationFreeze, MissionEvent, PM_ChecklistStandard, PM_Schedule, QAInspectorAssignment, QAAuditReport, Room, ShiftType, SiteId, SiteRoleAssignment, UserAccess, UserAccessProfile, RoleDefinition } from "@cafm/shared-schema";
import type { AuditCampaign, AuditFinding, AuditInspection, AuditSettings, AuditTemplate, AuditImport } from "./audit-assurance-types";
import type { AuditAssurance } from "./equipment-inspection";
import type { SuppressedPmOccurrence, BlueprintAuditEntry, SiteStakeholderTeam, SiteCoordinationRequirement, PmCoordinationRecord, SiteSlaConfig, CifmPerson, ChangeLogEntry, ChangeLogSettings, SplatShowcase } from "@cafm/shared-schema";
import type { EduIdea, EduQuestion } from "./education";
import type { PmAutoGenerationSettings } from "./pm-auto-generation";

type AssignmentRole = "ESA_TM" | "ESA_CCM" | "TRADE_TM" | "TRADE_CM" | "ESA_TO" | "ESA_LJM" | "ESA_DO" | "ESA_IM";
export interface TradeRoleMapping {
  SiteId: SiteId;
  Trade: string;
  assignments: Partial<Record<AssignmentRole, string>>;
}
export interface SiteRoleMapping {
  SiteId: SiteId;
  assignments: Partial<Record<AssignmentRole, string>>;
}
export interface ExtractedDesk {
  id: string;
  SiteId: SiteId;
  bl_id: string;
  LevelName: string;
  RoomCode: string;
  centerX: number;
  centerY: number;
  widthM?: number | null;
  heightM?: number | null;
  name?: string | null;
  deskType: string;
  isPermanent: boolean;
}
export interface BimElementLink {
  equipmentCode: string;
  buildingId: string;
  updatedAt: string;
  updatedBy: string;
}
export interface LocationRenameLogEntry {
  id: string;
  at: string;
  actor: string;
  siteId: string;
  kind: "building" | "floor" | "room";
  from: string;
  to: string;
  impact: { label: string; count: number }[];
}
/** V76 (Section 126): many-to-many equipment side-links. Some assets serve
 *  several installations at once; the strict parent-child hierarchy cannot
 *  express that, so these links live in their own collection (blob kind
 *  "equipmentAssociations", persisted like fjNotifications). */
export interface EquipmentAssociation {
  id: string;
  siteId: string;
  fromCode: string;
  toCode: string;
  kind: "serves" | "feeds" | "cools" | "backsup";
  note?: string;
  createdBy: string;
  createdAt: string;
}
export interface CadPlan {
  id: string;
  siteId: string;
  buildingId: string;
  levelName: string;
  format: "dxf" | "pdf" | "png" | "jpg";
  fileName: string;
  storagePath: string;
  /** V108 (Section 157): retired public bucket URL; only pre-2b records still carry it (fallback). */
  publicUrl?: string;
  sizeBytes: number;
  uploadedBy: string;
  uploadedAt: string;
  transform: { offsetX: number; offsetY: number; scale: number };
  status: "active" | "superseded";
}
/** V122 (Section 171): one managed room category (admin-editable, per site). */
export interface RoomCategoryRecord {
  id: string;
  siteId: string;
  label: string;
  sortOrder?: number;
}
export interface CadPlanAuditEntry {
  id: string;
  planId: string;
  siteId: string;
  action: string;
  fileName: string;
  actor: string;
  at: string;
  /** V121 (Section 170): import summary counts; absent on pre-V121 entries. */
  summary?: { added: number; updated: number; flaggedMissing: number; desks: number };
  /** V121 (Section 170): site-unique-code renames applied by the V91 guard during this import. */
  renamedCodes?: string[];
}
export interface DemoData {
  pmModelVersion?: 60;
  pmMigrationNotes?: string[];
  pmsOrderHighWatermark?: number;
  blueprintHighWatermark?: number;
  blueprintAuditLog?: BlueprintAuditEntry[];
  sites: SiteId[];
  buildings: Building[];
  floors: Floor[];
  rooms: Room[];
  desks: ExtractedDesk[];
  equipment: Equipment[];
  blueprints: PM_ChecklistStandard[];
  schedules: PM_Schedule[];
  suppressedPmOccurrences?: SuppressedPmOccurrence[];
  workRequests: BaseWorkRequest[];
  deletedWorkRequests?: BaseWorkRequest[];
  users: UserAccess[];
  userAccessProfiles: UserAccessProfile[];
  roleDefinitions: RoleDefinition[];
  craftspeople: { id: string; Name: string; LastName: string; username?: string; Trade: string; HourlyRate: number; ShiftHours: number; SiteId: SiteId; SkillLevel: number; shiftStart?: string; shiftEnd?: string; baseShiftType?: ShiftType; shiftOverrides?: Record<string, CraftpersonShift>; secondaryTradeIds?: string[]; Activity?: NonNullable<BaseWorkRequest["Activity"]> }[];
  craftpersonAbsences: CraftpersonAbsence[];
  locationFreezes: LocationFreeze[];
  missionEvents?: MissionEvent[];
  stakeholderTeams?: SiteStakeholderTeam[];
  coordinationRequirements?: SiteCoordinationRequirement[];
  pmCoordination?: PmCoordinationRecord[];
  ljStageMatrix?: Record<string, "act" | "notify" | "none" | "P" | "O">;
  featurePermissionOverrides?: Record<string, boolean>;
  featureMatrixVersion?: number;
  siteSlaConfig?: SiteSlaConfig;
  /** V153 (Section 202): per-site unattended PM generation settings (optional, absent = disabled, zod strip-safe). */
  pmAutoGeneration?: PmAutoGenerationSettings;
  cifmPeople?: CifmPerson[];
  onboardingRequests?: import("@cafm/shared-schema").OnboardingRequest[];
  /** V102 (Section 152): educational-mode feedback, saved through the generic store path. */
  eduQuestions?: EduQuestion[];
  eduIdeas?: EduIdea[];
  /** V122 (Section 171): managed room category list (admin page), rides the generic store path. */
  roomCategories?: RoomCategoryRecord[];
  fjNotifications?: { id: string; wrId: string; recipient: string; createdAt: string; kind: "FJ_DISSATISFACTION"; message: string; read?: boolean }[];
  /** V59 (Section 109): optional audit trail of applied location renames, oldest-first, capped at 100 entries. */
  locationRenameLog?: LocationRenameLogEntry[];
  /** V62 (Section 112): dedicated change log, newest-first, capped at CHANGE_LOG_CAP entries (record table public.change_log). */
  changeLog?: ChangeLogEntry[];
  /** V62 (Section 112): per-site SuperAdmin-editable list of which change types are logged (blob kind). */
  changeLogSettings?: ChangeLogSettings;
  /** V68 (Section 118): embedded Gaussian-splat showcase / capture library (blob kind). */
  splatShowcases?: SplatShowcase[];
  tradeRoleMappings: TradeRoleMapping[];
  siteRoleMappings: SiteRoleMapping[];
  siteRoleAssignments: SiteRoleAssignment[];
  qaInspectorAssignments?: QAInspectorAssignment[];
  qaFailureReasons?: string[];
  qaAuditReports?: QAAuditReport[];
  auditCampaigns?: AuditCampaign[];
  auditFindings?: AuditFinding[];
  auditInspections?: AuditInspection[];
  auditSettings?: AuditSettings;
  auditTemplates?: AuditTemplate[];
  auditImports?: AuditImport[];
  auditAssurance?: AuditAssurance;
  /** BIM linkage keyed by `${buildingId}:${ifcGlobalId}` — manual EQ ID assignments made in the 3D viewer. */
  bimElementLinks?: Record<string, BimElementLink>;
  // V76 (Section 126): equipment side-links (shared assets).
  equipmentAssociations?: EquipmentAssociation[];
  // V83 (Section 133): CAD plan metadata only (plan FILES live in Supabase Storage).
  cadPlans?: CadPlan[];
  cadPlanAuditLog?: CadPlanAuditEntry[];
  mobileMutationIds: string[];
}
