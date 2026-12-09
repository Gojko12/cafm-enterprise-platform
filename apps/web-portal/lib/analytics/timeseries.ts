// V146 (Section 195): time-series helpers for the Analytics Overview tab. Pure and
// deterministic over the filtered WR list handed in; UTC month bucketing via the
// core.ts helpers so point-in-time math matches the SLA tab exactly.
// Backlog identity (rehearsed in R86): backlogAtEnd = prior backlog + created - closed,
// with cancelled WRs (core.isCancelled) excluded from all three quantities, which keeps
// the identity exact because isCancelled is a current-state flag applied consistently.
import type { BaseWorkRequest } from "@cafm/shared-schema";
import { DAY_MS, createdMs, completionMs, isCancelled, isOverdueAt, parseStamp } from "./core";

export interface MonthlyBucket {
  /** "YYYY-MM" */
  key: string;
  /** "Jan 2026" */
  label: string;
  startMs: number;
  endMs: number;
  created: number;
  /** Completed (100/78/ClosedAt/CompletedAt) inside the month; cancelled excluded. */
  closed: number;
  /** Active and not cancelled at month end. */
  backlogAtEnd: number;
  overdueAtEnd: number;
  createdWrs: BaseWorkRequest[];
  closedWrs: BaseWorkRequest[];
  overdueWrs: BaseWorkRequest[];
}

const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** The last `months` calendar months (UTC) ending with the month of `now`. */
export function monthRange(months: number, now: Date): { key: string; label: string; startMs: number; endMs: number }[] {
  const out: { key: string; label: string; startMs: number; endMs: number }[] = [];
  for (let back = months - 1; back >= 0; back--) {
    const anchor = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const year = anchor.getUTCFullYear();
    const month = anchor.getUTCMonth();
    const startMs = Date.UTC(year, month, 1);
    const endMs = Date.UTC(year, month + 1, 1) - 1; // last ms of the month, UTC
    out.push({ key: `${year}-${String(month + 1).padStart(2, "0")}`, label: `${MONTH_SHORT[month]} ${year}`, startMs, endMs });
  }
  return out;
}

export function monthlyBuckets(wrs: readonly BaseWorkRequest[], months = 12, now = new Date()): MonthlyBucket[] {
  return monthRange(months, now).map((range) => {
    const createdWrs = wrs.filter((wr) => !isCancelled(wr) && createdMs(wr) >= range.startMs && createdMs(wr) <= range.endMs);
    const closedWrs = wrs.filter((wr) => {
      const completion = completionMs(wr);
      return !isCancelled(wr) && completion !== null && completion >= range.startMs && completion <= range.endMs;
    });
    const backlogAtEnd = wrs.filter((wr) => {
      if (isCancelled(wr)) return false;
      if (createdMs(wr) > range.endMs) return false;
      const completion = completionMs(wr);
      return completion === null || completion > range.endMs;
    }).length;
    const overdueWrs = wrs.filter((wr) => !isCancelled(wr) && isOverdueAt(wr, range.endMs));
    return {
      ...range,
      created: createdWrs.length,
      closed: closedWrs.length,
      backlogAtEnd,
      overdueAtEnd: overdueWrs.length,
      createdWrs,
      closedWrs,
      overdueWrs,
    };
  });
}

export interface AgingBucket {
  key: string;
  label: string;
  minDays: number;
  /** null = open-ended ("90+"). */
  maxDays: number | null;
  count: number;
  wrs: BaseWorkRequest[];
}

/** Age of an open WR in whole days (R86 edges: 0-7 / 8-30 / 31-90 / 90+). */
export function ageDays(wr: BaseWorkRequest, nowMs: number): number {
  return Math.floor((nowMs - createdMs(wr)) / DAY_MS);
}

/** Open = never completed and not cancelled. */
export function isOpenWr(wr: BaseWorkRequest): boolean {
  return !isCancelled(wr) && completionMs(wr) === null;
}

export function agingBuckets(openWrs: readonly BaseWorkRequest[], now = new Date()): AgingBucket[] {
  const nowMs = now.getTime();
  const defs: Array<Omit<AgingBucket, "count" | "wrs">> = [
    { key: "0-7", label: "0–7 days", minDays: 0, maxDays: 7 },
    { key: "8-30", label: "8–30 days", minDays: 8, maxDays: 30 },
    { key: "31-90", label: "31–90 days", minDays: 31, maxDays: 90 },
    { key: "90+", label: "90+ days", minDays: 91, maxDays: null },
  ];
  const buckets = defs.map((def) => ({ ...def, count: 0, wrs: [] as BaseWorkRequest[] }));
  for (const wr of openWrs) {
    if (!isOpenWr(wr)) continue;
    const age = ageDays(wr, nowMs);
    const bucket = buckets.find((entry) => age >= entry.minDays && (entry.maxDays === null || age <= entry.maxDays));
    if (bucket) { bucket.count += 1; bucket.wrs.push(wr); }
  }
  return buckets;
}

export interface ReopenTypeStats {
  type: "PM" | "FJ" | "LJ";
  reopened: number;
  /** WRs of this type that were ever completed (stamp set, >=78%, or cancelled). */
  everClosed: number;
  rate: number | null;
  wrs: BaseWorkRequest[];
}

export interface ReopenStats {
  byType: ReopenTypeStats[];
  totalReopened: number;
  totalEverClosed: number;
  rate: number | null;
}

// A reopen = the WR carries a completion stamp (ClosedAt/CompletedAt) or sits at a
// terminal percentage, yet its CURRENT percentage is below 78 and it is not cancelled -
// i.e. it was closed at some point and is open again now.
export function isReopened(wr: BaseWorkRequest): boolean {
  if (isCancelled(wr) || wr.Percentage >= 78) return false;
  return parseStamp(wr.ClosedAt) !== null || parseStamp(wr.CompletedAt) !== null;
}

export function reopenStats(wrs: readonly BaseWorkRequest[]): ReopenStats {
  const byType: ReopenTypeStats[] = (["PM", "FJ", "LJ"] as const).map((type) => {
    const ofType = wrs.filter((wr) => wr.WR_Type === type);
    const reopened = ofType.filter(isReopened);
    const everClosed = ofType.filter((wr) => wr.Percentage >= 78 || isCancelled(wr) || parseStamp(wr.ClosedAt) !== null || parseStamp(wr.CompletedAt) !== null).length;
    return { type, reopened: reopened.length, everClosed, rate: everClosed ? reopened.length / everClosed : null, wrs: reopened };
  });
  const totalReopened = byType.reduce((sum, entry) => sum + entry.reopened, 0);
  const totalEverClosed = byType.reduce((sum, entry) => sum + entry.everClosed, 0);
  return { byType, totalReopened, totalEverClosed, rate: totalEverClosed ? totalReopened / totalEverClosed : null };
}
