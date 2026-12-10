// V151 (Section 198): mobile FJ SLA parity. The ONE SLA engine lives in
// @cafm/shared-schema (computeFjSla); this helper only wires the locally synced site
// config (with defaultSiteSlaConfig fallback when nothing synced yet) and returns the
// exact web field list buildFastJobWR populates, so a mobile-created FJ is equivalent
// to the same FJ created on the web. Urgency is defaulted to NORMAL (no mobile urgency
// picker - same default as the web form).
import { computeFjSla, getSiteSlaConfigFromState, slaStoredDate } from "@cafm/shared-schema";
import type { BaseWorkRequest, SiteSlaConfig } from "@cafm/shared-schema";

export type MobileFjSlaFields = Pick<
  BaseWorkRequest,
  "Urgency" | "UrgencyCode" | "SlaTargetLabel" | "SlaStartAt" | "SlaDueAt" | "SlaMarginAt" | "DueDate" | "MarginDate"
>;

export function mobileFjSlaFields(
  siteSlaConfig: SiteSlaConfig | undefined,
  siteId: string,
  trade: string,
  createdAtIso: string,
): MobileFjSlaFields {
  const config = getSiteSlaConfigFromState({ siteSlaConfig }, siteId);
  const sla = computeFjSla(config, trade, "NORMAL", createdAtIso, {});
  return {
    Urgency: sla.level?.label ?? "NORMAL",
    UrgencyCode: "NORMAL",
    SlaTargetLabel: sla.targetLabel,
    SlaStartAt: sla.startAt,
    SlaDueAt: sla.dueAt,
    SlaMarginAt: sla.marginAt,
    DueDate: slaStoredDate(sla.dueAt, sla.rule),
    MarginDate: slaStoredDate(sla.marginAt, sla.rule),
  };
}
