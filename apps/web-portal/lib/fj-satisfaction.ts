import type { BaseWorkRequest, SatisfactionFollowUpStatus, SatisfactionSurveyRecord, SiteSlaConfig } from "@cafm/shared-schema";
import { getSiteSlaConfigFromState } from "@cafm/shared-schema";
import type { DemoData } from "./cafm-data";
import { toLocalIso } from "./fj-sla";

export const SEEDED_DISSATISFACTION_RECIPIENTS = {
  allTrades: ["yvonne.becker@esa.example", "mark.meyer@esa.example"],
  byTrade: { Electrical: ["lukas.weber@esa.example"], Mechanical: ["claudia.fischer@esa.example"] } as Record<string, string[]>,
};

// V151 (Section 198): the lookup itself is the shared pure getSiteSlaConfigFromState;
// the web-only dissatisfaction-recipient seeding stays on this side of the facade.
export function getSiteSlaConfig(data: Pick<DemoData, "siteSlaConfig">, siteId: string): SiteSlaConfig {
  if (data.siteSlaConfig) return data.siteSlaConfig;
  const config = getSiteSlaConfigFromState(data, siteId);
  return { ...config, dissatisfactionRecipients: { allTrades: [...SEEDED_DISSATISFACTION_RECIPIENTS.allTrades], byTrade: { ...SEEDED_DISSATISFACTION_RECIPIENTS.byTrade } } };
}

// V139 (Section 188) decision: isCompletedFj KEEPS its 78% threshold (display predicate
// only); the survey path moved to fjSurveyDue, which fires only at >= 90% - the team
// leader sends the FJ to 90% and ONLY THEN the requestor survey goes out.
export const isCompletedFj = (wr: BaseWorkRequest) => wr.WR_Type === "FJ" && wr.Percentage >= 78 && wr.Percentage <= 100 && wr.WorkRequestStatus !== "Cancelled";

export const fjSurveyDue = (wr: BaseWorkRequest) => wr.WR_Type === "FJ" && wr.Percentage >= 90 && wr.Percentage <= 100 && wr.WorkRequestStatus !== "Cancelled";

// V139 (Section 188): an FJ opened as a follow-up of a PM must NEVER get a survey (the
// team leader owns those; there is no external requestor). One pass over all WRs:
// collect the PMs' FollowUpFJIds AND the FJ-side parent links that resolve to a PM
// (same rule as getParentPM in wr-signals.ts).
export function collectPmFollowUpFjIds(workRequests: BaseWorkRequest[]): Set<string> {
  const pmIds = new Set(workRequests.filter((wr) => wr.WR_Type === "PM").map((wr) => wr.WR_ID));
  const ids = new Set<string>();
  for (const wr of workRequests) {
    if (wr.WR_Type === "PM") { for (const id of wr.FollowUpFJIds ?? []) ids.add(id); continue; }
    if ([wr.ParentPM_WR_ID, wr.ParentWR_ID, wr.parentWrId, wr.sourcePmWrId, wr.OriginWR_ID, wr.OriginatingWR_ID].some((id) => !!id && pmIds.has(id))) ids.add(wr.WR_ID);
  }
  return ids;
}

export function newSurvey(wr: BaseWorkRequest, nowIso: string): SatisfactionSurveyRecord {
  return {
    token: `${wr.WR_ID}-${Math.random().toString(36).slice(2, 10)}`.toLowerCase(),
    status: "Sent_Pending", sentAt: nowIso, sentToEmail: wr.RequestorEmail, notifiedRecipients: [], followUpNotes: [],
  };
}

// Idempotent: only FJs due for a survey (>= 90%, not cancelled, NOT a PM follow-up)
// without a survey receive one; existing Satisfaction records are never touched.
export function ensureFjSurveys(data: DemoData): DemoData {
  const followUpIds = collectPmFollowUpFjIds(data.workRequests);
  const due = (wr: BaseWorkRequest) => fjSurveyDue(wr) && !followUpIds.has(wr.WR_ID) && !wr.Satisfaction;
  if (!data.workRequests.some(due)) return data;
  const now = new Date().toISOString();
  return { ...data, workRequests: data.workRequests.map((wr) => due(wr) ? { ...wr, Satisfaction: newSurvey(wr, now) } : wr) };
}

// V140 (Section 189): team-leader-chosen survey for PM follow-up FJs (and normal FJs
// with no requestor email) at the 78 -> 90 approval. Creates a normal Sent_Pending
// record addressed to the chosen recipient; idempotent (never overwrites an existing one).
export function createSurveyForRequest(data: DemoData, wrId: string, email: string, now = new Date()): DemoData {
  const target = data.workRequests.find((wr) => wr.WR_ID === wrId);
  if (!target || target.Satisfaction) return data;
  const iso = now.toISOString();
  const survey: SatisfactionSurveyRecord = { ...newSurvey(target, iso), sentToEmail: email.trim() };
  return { ...data, workRequests: data.workRequests.map((wr) => (wr.WR_ID === wrId ? { ...wr, Satisfaction: survey, UpdatedAt: iso } : wr)) };
}

export function resolveDissatisfactionRecipients(config: SiteSlaConfig, trade: string | undefined): string[] {
  const recipients = config.dissatisfactionRecipients;
  return [...new Set([...recipients.allTrades, ...(trade ? recipients.byTrade[trade] ?? [] : [])].map((item) => item.trim()).filter(Boolean))];
}

export function recipientLabel(data: Pick<DemoData, "userAccessProfiles">, email: string): string {
  const profile = data.userAccessProfiles.find((item) => item.email?.toLowerCase() === email.toLowerCase());
  return profile ? `${profile.fullName} <${email}>` : email;
}

export interface SurveyResponse { satisfied: boolean; stars: number; feedback: string }

export function submitSurveyResponse(data: DemoData, wrId: string, response: SurveyResponse, now = new Date()): DemoData {
  const target = data.workRequests.find((wr) => wr.WR_ID === wrId);
  if (!target) return data;
  const iso = now.toISOString();
  const config = getSiteSlaConfig(data, target.SiteId);
  const recipients = response.satisfied ? [] : resolveDissatisfactionRecipients(config, target.TradeName ?? target.TradeId);
  const survey = target.Satisfaction ?? newSurvey(target, iso);
  const record: SatisfactionSurveyRecord = {
    ...survey, status: "Answered", satisfactionStatus: response.satisfied ? "Satisfied" : "Dissatisfied",
    ratingStars: Math.max(1, Math.min(5, Math.round(response.stars))), feedbackText: response.feedback.trim() || undefined, feedbackAt: iso,
    followUpStatus: response.satisfied ? undefined : "Needs_Follow_Up", notifiedRecipients: recipients,
  };
  const notifications = recipients.map((recipient) => ({
    id: `fjn-${wrId}-${recipient}`, wrId, recipient, createdAt: iso, kind: "FJ_DISSATISFACTION" as const,
    message: `Requestor ${target.RequestorName ?? "unknown"} rated ${wrId} ${record.ratingStars}/5 — Service Not OK.`, read: false,
  }));
  return {
    ...data,
    workRequests: data.workRequests.map((wr) => wr.WR_ID === wrId ? { ...wr, Satisfaction: record, UpdatedAt: iso } : wr),
    fjNotifications: [...(data.fjNotifications ?? []).filter((item) => !(item.wrId === wrId && recipients.includes(item.recipient))), ...notifications],
  };
}

export function addFollowUpNote(data: DemoData, wrId: string, note: { by: string; method: "Phone Call" | "Email Sent" | "In-Person" | "Internal Note"; status: SatisfactionFollowUpStatus; text: string }): DemoData {
  const now = toLocalIso(new Date());
  return { ...data, workRequests: data.workRequests.map((wr) => wr.WR_ID !== wrId || !wr.Satisfaction ? wr : {
    ...wr, UpdatedAt: new Date().toISOString(),
    Satisfaction: { ...wr.Satisfaction, followUpStatus: note.status, followUpNotes: [...wr.Satisfaction.followUpNotes, { id: crypto.randomUUID(), at: now, ...note }] },
  }) };
}

export const isDissatisfied = (wr: BaseWorkRequest) => wr.WR_Type === "FJ" && wr.Satisfaction?.satisfactionStatus === "Dissatisfied";
