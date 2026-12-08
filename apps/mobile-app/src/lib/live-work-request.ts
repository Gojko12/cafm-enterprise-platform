import { z } from "zod";
import { BaseWorkRequestSchema } from "@cafm/shared-schema";
import type { BaseWorkRequest } from "@cafm/shared-schema";

// V138 (Section 187): the server-side record truth is looser than the compile-time
// BaseWorkRequestSchema (the state route validates WR records with a catchall record):
// phone-flushed Fast Jobs can be stored with CreatedBy missing, and Activity entries
// can lack actorName/actorRole. The V49 bundle validated every synced WR with the strict
// schema, so one such record rejected the whole workRequests array and every sync died
// with "The portal returned invalid synchronization data." Validate against the live
// truth instead: normalize only the drifted fields, then run the full strict schema.
const normalizeLiveWorkRequest = (value: unknown): unknown => {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const wr = value as Record<string, unknown>;
  const activity = Array.isArray(wr.Activity)
    ? wr.Activity.map((entry) => (entry && typeof entry === "object" && !Array.isArray(entry)
      ? { actorName: "", actorRole: "", ...(entry as Record<string, unknown>) }
      : entry))
    : wr.Activity;
  return {
    ...wr,
    CreatedBy: typeof wr.CreatedBy === "string" && wr.CreatedBy.length > 0 ? wr.CreatedBy : "unknown",
    Activity: activity,
  };
};

export const liveWorkRequestSchema = z.custom<BaseWorkRequest>((value) => BaseWorkRequestSchema.safeParse(normalizeLiveWorkRequest(value)).success);

// Diagnostic helper: first strict-schema issue of a single WR, for sync error logs.
export function firstWorkRequestIssue(value: unknown): string | null {
  const parsed = BaseWorkRequestSchema.safeParse(normalizeLiveWorkRequest(value));
  if (parsed.success) return null;
  const issue = parsed.error.issues[0];
  return `${issue.path.join(".") || "(root)"}: ${issue.message}`;
}

// V138 (Section 187): build the "invalid synchronization data" error, naming the first
// offending work request in the console log so future drift is diagnosable on the phone.
export function syncParseError(data: unknown, parsed: { error?: z.ZodError }): Error {
  const wrs = (data as { state?: { workRequests?: unknown[] } })?.state?.workRequests;
  const offender = Array.isArray(wrs) ? wrs.find((wr) => !liveWorkRequestSchema.safeParse(wr).success) : undefined;
  console.warn("CAFM sync rejected the portal response at", parsed.error?.issues[0]?.path.join("."),
    offender ? `; first bad WR ${String((offender as Record<string, unknown>).WR_ID)} -> ${firstWorkRequestIssue(offender)}` : "");
  return new Error("The portal returned invalid synchronization data.");
}
