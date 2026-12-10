// V151 (Section 198): the FJ SLA engine moved to @cafm/shared-schema so web and mobile
// share ONE authoritative implementation. This file stays as a pure re-export facade
// (module-map rule: split modules keep their original path so callers never change).
export {
  WEEKEND_HOLIDAY_WARNING,
  toLocalIso,
  isHoliday,
  isWeekend,
  isBusinessDay,
  nextBusinessMorning,
  describeRule,
  findSlaRule,
  computeFjSla,
  slaStoredDate,
  getSiteSlaConfigFromState,
} from "@cafm/shared-schema";
export type { SlaComputation } from "@cafm/shared-schema";
