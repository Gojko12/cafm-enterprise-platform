const STRICT_WR_ID = /^2026\d{6}$/;

export function isStrictWorkRequestId(value: unknown): value is string {
  return typeof value === "string" && STRICT_WR_ID.test(value);
}

export interface WorkRequestIdAllocationContext {
  /** Deleted / tombstoned WRs whose IDs must never be reissued (synced deletedWorkRequests). */
  deleted?: Iterable<unknown>;
}

const MAX_NORMAL_SEQUENCE = 989999;
const MAX_SEQUENCE = 999999;

function collectUsed(items: Iterable<unknown> | undefined, used: Set<string>) {
  for (const item of items ?? []) {
    const id = typeof item === "string" ? item
      : item !== null && typeof item === "object" && "WR_ID" in item ? item.WR_ID
        : undefined;
    if (isStrictWorkRequestId(id)) used.add(id);
  }
}

// V140 (Section 189) unified rule, identical to the web's wr-id-migration allocator:
// allocate ABOVE the high-watermark of live + deleted IDs - never a low gap (gaps are
// reserved, seed-owned or tombstoned, which is what made phone-created FJs vanish).
export function allocateWorkRequestId(existing: Iterable<unknown>, context?: WorkRequestIdAllocationContext): string {
  const used = new Set<string>();
  collectUsed(existing, used);
  collectUsed(context?.deleted, used);
  let watermark = 0;
  for (const id of used) {
    const sequence = Number(id.slice(4));
    if (sequence <= MAX_NORMAL_SEQUENCE && sequence > watermark) watermark = sequence;
  }
  let sequence = watermark + 1;
  while (sequence <= MAX_NORMAL_SEQUENCE && used.has(`2026${String(sequence).padStart(6, "0")}`)) sequence++;
  if (sequence <= MAX_NORMAL_SEQUENCE) return `2026${String(sequence).padStart(6, "0")}`;
  for (let candidate = 1; candidate <= MAX_SEQUENCE; candidate++) {
    const id = `2026${String(candidate).padStart(6, "0")}`;
    if (!used.has(id)) return id;
  }
  throw new Error("No unused 2026 work request IDs remain.");
}
