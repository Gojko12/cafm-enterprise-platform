// V151 (Section 198): server-side FJ SLA guard, invoked from the cafm-state save path
// (route.ts wraps the merged state in ONE line; this module holds all logic per the
// route.ts size cap). Policy:
//  - TRUST: present (non-null) SLA values are sacred - manual adjustments are never
//    overwritten. We only validate shape and log a named line when invalid.
//  - FILL: only missing/null SLA fields on FJ work requests are recomputed with the ONE
//    shared engine (@cafm/shared-schema computeFjSla) from CreatedDate + trade + urgency
//    (fallback NORMAL) + the site SLA config in the saved state.
//  - NEVER blocks sync: no rejection, no throw; invalid shapes are logged only.
// TIMEZONE HONESTY: the engine is machine-local and the server runs UTC. A server-side
// recompute therefore runs the engine against the site-local wall clock by shifting the
// input by the site offset. Slovenia is +01:00 (CET) / +02:00 (CEST); we compute with
// BOTH offsets and accept a match with either when validating, and when filling we use
// the offset implied by the CreatedDate month (EU DST: last Sunday of March to last
// Sunday of October => +02:00, else +01:00). Known limitation, documented in MASTER_SPEC
// Section 198: the month rule can be off by a few days around the DST switch weeks; the
// client-created values are trusted as-is, so this only affects server-side fills.
import { computeFjSla, getSiteSlaConfigFromState, slaStoredDate } from "@cafm/shared-schema";
import type { SiteSlaConfig, SlaRule, UrgencyCode } from "@cafm/shared-schema";
import { log } from "./logging";

export type WrRecord = Record<string, unknown> & { WR_ID: string; WR_Type?: string };

const SLA_FIELDS = ["SlaTargetLabel", "SlaStartAt", "SlaDueAt", "SlaMarginAt", "DueDate", "MarginDate", "Urgency", "UrgencyCode"] as const;

const OFFSETS_MS = [3600000, 7200000]; // +01:00, +02:00

/** EU DST rule for the site: CEST (+02:00) from the last Sunday of March 00:00 UTC to the last Sunday of October 00:00 UTC. */
export function siteOffsetMs(createdAtIso: string): number {
  const created = new Date(createdAtIso);
  if (!Number.isFinite(created.getTime())) return 3600000;
  const year = created.getUTCFullYear();
  const lastSundayOfMarch = new Date(Date.UTC(year, 2, 31 - new Date(Date.UTC(year, 2, 31)).getUTCDay()));
  const lastSundayOfOctober = new Date(Date.UTC(year, 9, 31 - new Date(Date.UTC(year, 9, 31)).getUTCDay()));
  return created.getTime() >= lastSundayOfMarch.getTime() && created.getTime() < lastSundayOfOctober.getTime() ? 7200000 : 3600000;
}

/**
 * Runs the shared engine so its machine-local getters see the SITE wall clock,
 * independent of the machine the server runs on: the engine reads local hours, so we
 * shift the input by (siteOffset - machineOffset). On a UTC server (Render) the shift
 * is exactly the site offset; on a Europe/Ljubljana dev machine it is zero in winter.
 * Outputs are site-local wall-clock strings (exactly what clients store).
 */
function computeAtOffset(config: SiteSlaConfig, trade: string, urgencyCode: UrgencyCode, createdAtIso: string, offsetMs: number) {
  const created = new Date(createdAtIso);
  const machineOffsetMs = -new Date().getTimezoneOffset() * 60000;
  const shiftMs = offsetMs - machineOffsetMs;
  const shifted = Number.isFinite(created.getTime())
    ? new Date(created.getTime() + shiftMs).toISOString()
    : createdAtIso;
  return computeFjSla(config, trade, urgencyCode, shifted, {});
}

/**
 * Best available creation instant for a WR: UpdatedAt carries full precision on
 * full-state pushes, but the delta path re-stamps it to server receive time on insert,
 * so we only trust UpdatedAt's time-of-day when its date matches CreatedDate; otherwise
 * we fall back to CreatedDate at 12:00 (documented precision limit for server fills).
 */
function creationIso(wr: WrRecord): string {
  const updated = typeof wr.UpdatedAt === "string" && wr.UpdatedAt.length >= 16 ? String(wr.UpdatedAt) : "";
  const createdDate = typeof wr.CreatedDate === "string" ? wr.CreatedDate : "";
  if (updated && createdDate && updated.slice(0, 10) === createdDate) return updated;
  if (createdDate) return `${createdDate}T12:00`;
  return updated || new Date().toISOString();
}

function isBlank(value: unknown): boolean {
  return value === null || value === undefined || value === "";
}

/** Shape validation on present values: SlaStartAt <= SlaDueAt <= SlaMarginAt (ISO local strings compare lexicographically) plus slaStoredDate consistency. Returns a reason or null. */
export function validateFjSlaShape(wr: WrRecord, config: SiteSlaConfig): string | null {
  const start = wr.SlaStartAt, due = wr.SlaDueAt, margin = wr.SlaMarginAt;
  if (!isBlank(start) && !isBlank(due) && String(start) > String(due)) return "SlaStartAt > SlaDueAt";
  if (!isBlank(due) && !isBlank(margin) && String(due) > String(margin)) return "SlaDueAt > SlaMarginAt";
  if (!isBlank(start) && !isBlank(margin) && String(start) > String(margin)) return "SlaStartAt > SlaMarginAt";
  const trade = typeof wr.TradeName === "string" && wr.TradeName ? wr.TradeName : (typeof wr.TradeId === "string" ? wr.TradeId : "Mechanical");
  const urgencyCode = (typeof wr.UrgencyCode === "string" ? wr.UrgencyCode : "NORMAL") as UrgencyCode;
  let rule: SlaRule | undefined;
  try { rule = computeFjSla(config, trade, urgencyCode, typeof wr.CreatedDate === "string" ? `${wr.CreatedDate}T12:00` : new Date().toISOString(), {}).rule; } catch { rule = undefined; }
  if (rule) {
    if (!isBlank(due) && !isBlank(wr.DueDate) && wr.DueDate !== slaStoredDate(String(due), rule)) return "DueDate inconsistent with SlaDueAt";
    if (!isBlank(margin) && !isBlank(wr.MarginDate) && wr.MarginDate !== slaStoredDate(String(margin), rule)) return "MarginDate inconsistent with SlaMarginAt";
  }
  return null;
}

/** True when the present SLA values match the engine recomputed at EITHER accepted site offset (+01:00 / +02:00). */
function matchesEitherOffset(wr: WrRecord, config: SiteSlaConfig, createdAtIso: string): boolean {
  const trade = typeof wr.TradeName === "string" && wr.TradeName ? wr.TradeName : (typeof wr.TradeId === "string" ? wr.TradeId : "Mechanical");
  const urgencyCode = (typeof wr.UrgencyCode === "string" ? wr.UrgencyCode : "NORMAL") as UrgencyCode;
  return OFFSETS_MS.some((offset) => {
    const sla = computeAtOffset(config, trade, urgencyCode, createdAtIso, offset);
    return wr.SlaStartAt === sla.startAt && wr.SlaDueAt === sla.dueAt && wr.SlaMarginAt === sla.marginAt;
  });
}

/**
 * Applies the guard to every FJ work request in the state about to be persisted.
 * Returns a NEW state object; the input is not mutated. Pure apart from logging.
 * Generic so the route keeps its exact inferred state type.
 */
export function applyFjSlaGuard<S extends { workRequests: WrRecord[]; siteSlaConfig?: SiteSlaConfig }>(
  state: S,
  site: string,
  request?: Request,
): S {
  const config = getSiteSlaConfigFromState(state, site);
  let filled = 0;
  let invalid = 0;
  const workRequests = state.workRequests.map((wr) => {
    if (wr.WR_Type !== "FJ") return wr;
    // Same exclusion as the backfill script (M5): terminal (27/100) and cancelled FJs are never filled.
    if (wr.Percentage === 27 || wr.Percentage === 100 || wr.WorkRequestStatus === "Cancelled") return wr;
    const createdAtIso = creationIso(wr);
    const trade = typeof wr.TradeName === "string" && wr.TradeName ? wr.TradeName : (typeof wr.TradeId === "string" ? wr.TradeId : "Mechanical");
    const urgencyCode = (typeof wr.UrgencyCode === "string" ? wr.UrgencyCode : "NORMAL") as UrgencyCode;
    const shapeProblem = validateFjSlaShape(wr, config);
    if (shapeProblem) {
      invalid += 1;
      log.warn(`[cafm-fj-sla] invalid SLA shape on ${wr.WR_ID}: ${shapeProblem}`, { site, wrId: wr.WR_ID }, request);
    } else if (!isBlank(wr.SlaStartAt) && !matchesEitherOffset(wr, config, createdAtIso)) {
      // Present values that match NEITHER offset are still trusted (manual edits are sacred); we only note the divergence at debug level.
      log.debug(`[cafm-fj-sla] ${wr.WR_ID} SLA values match neither +01:00 nor +02:00 recompute; trusted as-is (manual adjustment?)`, { site, wrId: wr.WR_ID }, request);
    }
    const missing = SLA_FIELDS.filter((field) => isBlank(wr[field]));
    if (!missing.length) return wr;
    const sla = computeAtOffset(config, trade, urgencyCode, createdAtIso, siteOffsetMs(createdAtIso));
    filled += 1;
    log.info(`[cafm-fj-sla] filled missing SLA fields on ${wr.WR_ID}`, { site, wrId: wr.WR_ID, fields: missing }, request);
    return {
      ...wr,
      SlaTargetLabel: isBlank(wr.SlaTargetLabel) ? sla.targetLabel : wr.SlaTargetLabel,
      SlaStartAt: isBlank(wr.SlaStartAt) ? sla.startAt : wr.SlaStartAt,
      SlaDueAt: isBlank(wr.SlaDueAt) ? sla.dueAt : wr.SlaDueAt,
      SlaMarginAt: isBlank(wr.SlaMarginAt) ? sla.marginAt : wr.SlaMarginAt,
      DueDate: isBlank(wr.DueDate) ? slaStoredDate(sla.dueAt, sla.rule) : wr.DueDate,
      MarginDate: isBlank(wr.MarginDate) ? slaStoredDate(sla.marginAt, sla.rule) : wr.MarginDate,
      Urgency: isBlank(wr.Urgency) ? (sla.level?.label ?? urgencyCode) : wr.Urgency,
      UrgencyCode: isBlank(wr.UrgencyCode) ? urgencyCode : wr.UrgencyCode,
    };
  });
  if (filled || invalid) log.info(`[cafm-fj-sla] guard pass on site ${site}: filled=${filled} invalidShape=${invalid}`, { site }, request);
  return { ...state, workRequests: workRequests as S["workRequests"] };
}
