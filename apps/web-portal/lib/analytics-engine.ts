/**
 * Facade for the Executive BI analytics engine. Domain calculators live in `./analytics/*`;
 * every public function and type is re-exported here so callers never change.
 */
export { DAY_MS, filterWorkRequests, startOfDayMs, endOfDayMs, dayString, addDaysIso, createdMs, isCancelled, completionMs, dueMs, marginMs, isActiveAt, isOverdueAt, isOverMarginAt, median, average, yearStartMs, yearStartIso } from "./analytics/core";
export type { AnalyticsFilters } from "./analytics/core";
export * from "./analytics/breach";
export * from "./analytics/long-jobs";
export * from "./analytics/audit-findings";
export * from "./analytics/technician";
export * from "./analytics/bad-actors";
export * from "./analytics/sla-format";
// V146 (Section 195): Analytics 2.0 - timeseries, PM compliance/coordination stats,
// data-quality scorecard and the deterministic executive narrative.
export * from "./analytics/timeseries";
export * from "./analytics/pm-compliance";
export * from "./analytics/data-quality";
export * from "./analytics/pm-integrity";
export * from "./analytics/summary";
