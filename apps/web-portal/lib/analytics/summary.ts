// V146 (Section 195): deterministic executive narrative for the Overview tab. NO runtime
// AI - honest rules assembled from the numbers; when nothing is remarkable it says so.
import type { BaseWorkRequest } from "@cafm/shared-schema";
import type { MonthlyBucket } from "./timeseries";

export interface NarrativeInput {
  buckets: MonthlyBucket[];
  openWrs: BaseWorkRequest[];
  overdueWrs: BaseWorkRequest[];
  now: Date;
}

const pctDelta = (prev: number, curr: number): number | null => (prev > 0 ? ((curr - prev) / prev) * 100 : null);

const topShare = (wrs: readonly BaseWorkRequest[], keyOf: (wr: BaseWorkRequest) => string): { key: string; count: number; share: number } | null => {
  if (!wrs.length) return null;
  const counts = new Map<string, number>();
  for (const wr of wrs) counts.set(keyOf(wr), (counts.get(keyOf(wr)) ?? 0) + 1);
  const [key, count] = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
  return { key, count, share: (count / wrs.length) * 100 };
};

/**
 * Returns the narrative as sentences. Rules (in order): month-over-month backlog delta,
 * last-month created vs closed, overdue concentration by building and trade, then an
 * honest fallback when no rule fires.
 */
export function executiveNarrative(input: NarrativeInput): string[] {
  const { buckets, openWrs, overdueWrs } = input;
  const sentences: string[] = [];
  const last = buckets[buckets.length - 1];
  const prev = buckets[buckets.length - 2];

  if (last && prev) {
    const delta = pctDelta(prev.backlogAtEnd, last.backlogAtEnd);
    if (delta !== null && Math.abs(delta) >= 5) {
      sentences.push(delta < 0
        ? `Backlog fell ${Math.abs(delta).toFixed(0)}% vs the previous month (${prev.backlogAtEnd} → ${last.backlogAtEnd} open work requests).`
        : `Backlog grew ${delta.toFixed(0)}% vs the previous month (${prev.backlogAtEnd} → ${last.backlogAtEnd} open work requests).`);
    }
    if (last.created !== last.closed) {
      sentences.push(`In ${last.label} the platform created ${last.created} and closed ${last.closed} work requests${last.created > last.closed ? " - intake outpaces closure" : " - closure keeps up with intake"}.`);
    }
  }

  if (overdueWrs.length) {
    const byBuilding = topShare(overdueWrs, (wr) => wr.bl_id ?? "—");
    const byTrade = topShare(overdueWrs, (wr) => wr.TradeName ?? wr.TradeId ?? "unassigned");
    const parts: string[] = [`${overdueWrs.length} work request(s) are currently overdue`];
    if (byBuilding && byBuilding.share >= 40) parts.push(`concentrated in building ${byBuilding.key} (${byBuilding.count}, ${byBuilding.share.toFixed(0)}%)`);
    if (byTrade && byTrade.share >= 40) parts.push(`and trade ${byTrade.key} (${byTrade.count}, ${byTrade.share.toFixed(0)}%)`);
    sentences.push(`${parts.join(" ")}.`);
  } else {
    sentences.push("Nothing is currently overdue.");
  }

  // Honest fallback: when neither the backlog delta nor the intake sentence fired.
  if (!sentences.some((s) => s.startsWith("Backlog") || s.startsWith("In "))) {
    sentences.push("Nothing remarkable this month: backlog and intake are stable within ±5%.");
  }
  if (openWrs.length) sentences.push(`Open work in view: ${openWrs.length} request(s) after the current filters.`);
  return sentences;
}
