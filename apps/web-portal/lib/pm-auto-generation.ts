// V153 (Section 202): automatic UNATTENDED PM generation - pure planner + piggyback runner.
// Infrastructure-independent by design: no cron, no daemon, no setInterval - the only triggers
// are store data arriving/changing in a privileged browser session (PmAutoGenerationAgent) and
// the existing manual button. Pre-flight reuses the V152 detectors (pmIntegrityGroups, imported,
// never forked): unattended generation NEVER runs against a site failing cancelledPmOccupation
// or invalidPmsReferences (manual generation stays allowed - the human knowingly overrides).
// generatePMWorkRequests is WRAPPED here, never modified. All functions are pure/deterministic
// apart from runAutoGenerationOnce's single commit; zero timers, zero server calls.
import { z } from "zod";
import type { SiteId } from "@cafm/shared-schema";
import type { DemoData } from "./cafm-data";
import { generatePMWorkRequests } from "./pm-generation";
import { pmIntegrityGroups } from "./analytics/pm-integrity";
import { rephasePmAssignments, validateBlueprintFamilies } from "./pm-orders";

/** Per-site settings, riding the generic store path (optional, absent = disabled, zod strip-safe). */
export const PmAutoGenerationSettingsSchema = z.object({
  enabled: z.boolean(),
  horizonDays: z.number().int().min(1).max(365), // matches the generatePMWorkRequests horizon limit
  /** UTC date string (YYYY-MM-DD) of the last unattended run - the once-per-day stamp. */
  lastRunDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  lastResult: z.object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    generated: z.number().int().nonnegative(),
    skipped: z.number().int().nonnegative(),
    blockedReason: z.string().optional(),
  }).optional(),
});
export type PmAutoGenerationSettings = z.infer<typeof PmAutoGenerationSettingsSchema>;

export interface AutoGenerationActor { id: string; name: string; role: string }

export type AutoGenerationPlan =
  | { kind: "disabled" }
  | { kind: "already-ran" }
  | { kind: "blocked"; reason: string }
  | { kind: "ready"; next: DemoData };

/** The two V152 groups that block unattended generation (V150/V153 pre-flight gate). */
const BLOCKING_GROUPS = ["cancelledPmOccupation", "invalidPmsReferences"] as const;

/**
 * Pure planner. a. disabled when settings absent/enabled false; b. already-ran when
 * lastRunDate === today (UTC date); c. pre-flight via pmIntegrityGroups - blocked NEVER
 * returns next and NEVER stamps; d. generation via generatePMWorkRequests mode "horizon"
 * over ALL active schedules of the site (no trade filter - unattended has no user trade
 * context), wrapped in try/catch (meter-based due / malformed schedule -> blocked);
 * e. ready builds next exactly like the manual persist (workRequests, suppressions,
 * schedules merged by ScheduleId, rephasePmAssignments, validateBlueprintFamilies) and
 * stamps lastRunDate/lastResult. A 0-WR run still stamps (prevents per-request rescans).
 */
export function planAutoPmGeneration(input: {
  data: DemoData;
  siteId: SiteId;
  today: string;
  now: Date;
  actor: AutoGenerationActor;
}): AutoGenerationPlan {
  const { data, siteId, today, now, actor } = input;
  const settings = data.pmAutoGeneration;
  if (!settings || !settings.enabled) return { kind: "disabled" };
  if (settings.lastRunDate === today) return { kind: "already-ran" };
  const integrity = pmIntegrityGroups({
    siteId,
    workRequests: data.workRequests,
    schedules: data.schedules,
    blueprints: data.blueprints,
    equipment: data.equipment,
    buildings: data.buildings,
    floors: data.floors,
    rooms: data.rooms,
    suppressedPmOccurrences: data.suppressedPmOccurrences ?? [],
    today,
  });
  const blocking = integrity.filter((group) => (BLOCKING_GROUPS as readonly string[]).includes(group.id));
  if (blocking.length) {
    return { kind: "blocked", reason: `PMS integrity pre-flight failed: ${blocking.map((group) => `${group.id} (${group.count})`).join(", ")} - see the Data Quality tab (site-level PMS integrity).` };
  }
  let result: ReturnType<typeof generatePMWorkRequests>;
  try {
    result = generatePMWorkRequests({
      schedules: data.schedules.filter((schedule) => schedule.SiteId === siteId && schedule.IsActive),
      blueprints: data.blueprints,
      equipment: data.equipment,
      workRequests: data.workRequests,
      deletedWorkRequests: data.deletedWorkRequests,
      siteId,
      mode: "horizon",
      selectedIds: [],
      horizonDays: settings.horizonDays,
      now,
      actor,
      craftspeople: data.craftspeople,
      suppressedPmOccurrences: data.suppressedPmOccurrences,
    });
  } catch (error) {
    return { kind: "blocked", reason: error instanceof Error ? error.message : String(error) };
  }
  const byId = new Map(result.schedules.map((item) => [item.ScheduleId, item]));
  let next: DemoData = {
    ...data,
    workRequests: result.workRequests,
    suppressedPmOccurrences: result.suppressedPmOccurrences,
    schedules: data.schedules.map((item) => byId.get(item.ScheduleId) ?? item),
  };
  next = { ...next, schedules: rephasePmAssignments(data.schedules, next.schedules) };
  validateBlueprintFamilies(next.blueprints);
  next = { ...next, pmAutoGeneration: { ...settings, lastRunDate: today, lastResult: { date: today, generated: result.generated, skipped: result.skipped } } };
  return { kind: "ready", next };
}

/** Permission gate: only sessions with canGeneratePM_WR may run unattended generation. */
export function canAutoGenerate(permissions: { canGeneratePM_WR?: boolean } | null | undefined): boolean {
  return !!permissions?.canGeneratePM_WR;
}

/**
 * The piggyback runner the agent calls on every store-data change. Gates on the permission,
 * plans, and on "ready" performs exactly ONE commitSnapshot-style save. Any commit failure
 * (sync in progress, preview drift, revision conflict) is swallowed WITHOUT stamping - the
 * next piggyback retries. Multi-user race is safe by design: the loser either duplicate-skips
 * (PM_CycleKey) or loses the revision race and abandons unstamped.
 */
export async function runAutoGenerationOnce(input: {
  data: DemoData;
  siteId: SiteId;
  permissions: { canGeneratePM_WR?: boolean } | null | undefined;
  actor: AutoGenerationActor;
  today?: string;
  now?: Date;
  commit: (expected: DemoData, next: DemoData) => Promise<void>;
}): Promise<AutoGenerationPlan> {
  const { data, siteId, permissions, actor, commit } = input;
  if (!canAutoGenerate(permissions)) return { kind: "disabled" };
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const now = input.now ?? new Date();
  const plan = planAutoPmGeneration({ data, siteId, today, now, actor });
  if (plan.kind !== "ready") return plan;
  try {
    await commit(data, plan.next);
  } catch {
    // abandon without stamping; the next data change retries
  }
  return plan;
}
