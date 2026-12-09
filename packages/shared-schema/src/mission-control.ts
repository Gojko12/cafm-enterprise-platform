import { z } from "zod";
import { SiteIdSchema } from "./locations.js";
import { LocalDateTimeSchema } from "./dispatch.js";

export const MissionEventTypeSchema = z.enum([
  "LEOP",
  "Launch Window",
  "Critical Pass",
  "Maneuver",
  "Collision Avoidance",
  "Commissioning",
  "Special Event",
]);
export type MissionEventType = z.infer<typeof MissionEventTypeSchema>;

export const MissionCriticalitySchema = z.enum(["Critical", "High", "Standard"]);
export type MissionCriticality = z.infer<typeof MissionCriticalitySchema>;

export const MissionFacilityConstraintSchema = z.enum(["TOTAL_LOCKDOWN", "PLANNED_ONLY", "COORDINATE_FIRST"]);
export type MissionFacilityConstraint = z.infer<typeof MissionFacilityConstraintSchema>;

export const MissionEventSchema = z.object({
  id: z.string().min(1),
  siteId: SiteIdSchema,
  missionRef: z.string().trim().min(1),
  missionName: z.string().trim().min(1),
  eventType: MissionEventTypeSchema,
  criticality: MissionCriticalitySchema,
  startDateTime: LocalDateTimeSchema,
  endDateTime: LocalDateTimeSchema,
  buildingIds: z.array(z.string().trim().min(1)).min(1),
  floorIds: z.array(z.string().trim().min(1)).optional(),
  roomIds: z.array(z.string().trim().min(1)).optional(),
  facilityConstraint: MissionFacilityConstraintSchema,
  missionLead: z.string().trim().min(1),
  remarks: z.string().trim().default(""),
  freezeId: z.string().min(1).optional(),
}).superRefine((entry, context) => {
  if (entry.endDateTime <= entry.startDateTime) context.addIssue({ code: "custom", path: ["endDateTime"], message: "The ops window must end after it starts." });
  if (entry.roomIds?.length && !entry.floorIds?.length) context.addIssue({ code: "custom", path: ["roomIds"], message: "Selected rooms require their parent floors." });
});
export type MissionEvent = z.output<typeof MissionEventSchema>;

// V144 (Section 193): conflict detection between coordination items and mission ops
// windows. Pure function, evidence only - it NEVER blocks anything (warnings +
// documented resolutions, consistent with the ESOC coordination concept).
export interface MissionConflictInput {
  key: string;
  targetDate: string; // YYYY-MM-DD
  buildingId?: string | null;
}

export interface MissionConflict {
  missionRef: string;
  missionName: string;
  eventType: MissionEventType;
  criticality: MissionCriticality;
  constraint: MissionFacilityConstraint;
}

/** Calendar days (inclusive) covered by an ops window. */
export function missionWindowDays(event: Pick<MissionEvent, "startDateTime" | "endDateTime">): { from: string; to: string } {
  return { from: event.startDateTime.slice(0, 10), to: event.endDateTime.slice(0, 10) };
}

/**
 * A conflict = the item's targetDate falls inside the mission window's calendar days
 * AND the item's building is listed in the event's buildingIds. Returns a map from the
 * item key to its conflicts (items without conflicts are absent).
 */
export function detectMissionConflicts<T extends MissionConflictInput>(items: readonly T[], events: readonly MissionEvent[]): Map<string, MissionConflict[]> {
  const out = new Map<string, MissionConflict[]>();
  for (const item of items) {
    const day = item.targetDate.slice(0, 10);
    const conflicts: MissionConflict[] = [];
    for (const event of events) {
      const window = missionWindowDays(event);
      if (day < window.from || day > window.to) continue;
      if (!item.buildingId || !event.buildingIds.includes(item.buildingId)) continue;
      conflicts.push({ missionRef: event.missionRef, missionName: event.missionName, eventType: event.eventType, criticality: event.criticality, constraint: event.facilityConstraint });
    }
    if (conflicts.length) out.set(item.key, conflicts);
  }
  return out;
}

export type MissionConflictSeverity = "error" | "warning" | "info";

/** Severity per facilityConstraint: TOTAL_LOCKDOWN = red hard conflict, COORDINATE_FIRST = amber, PLANNED_ONLY = blue note. */
export function missionConstraintSeverity(constraint: MissionFacilityConstraint): { level: MissionConflictSeverity; message: string } {
  switch (constraint) {
    case "TOTAL_LOCKDOWN": return { level: "error", message: "No maintenance during this ops window (total lockdown)." };
    case "COORDINATE_FIRST": return { level: "warning", message: "Mission lead must be consulted first." };
    case "PLANNED_ONLY": return { level: "info", message: "Only planned work allowed in this window." };
  }
}
