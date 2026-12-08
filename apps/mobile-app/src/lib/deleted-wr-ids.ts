import { isStrictWorkRequestId } from "@cafm/shared-schema";

// V140 (Section 189): in-memory mirror of the synced deletedWorkRequests IDs. The
// IndexedDB database name / stores / queue format must NOT change, so this lives in
// memory only and is re-read on every sync. Allocation (shared-schema
// allocateWorkRequestId with { deleted }) never reissues a tombstoned ID - the same
// rule the web applies via wr-id-migration.ts.
let deletedIds = new Set<string>();

const collect = (value: unknown): void => {
  if (!Array.isArray(value)) return;
  for (const item of value) {
    const id = item !== null && typeof item === "object" && "WR_ID" in item ? item.WR_ID : item;
    if (isStrictWorkRequestId(id)) deletedIds.add(id);
  }
};

export function rememberSyncedDeletedWrIds(state: unknown): void {
  if (!state || typeof state !== "object" || Array.isArray(state)) return;
  collect((state as { deletedWorkRequests?: unknown }).deletedWorkRequests);
}

export function getSyncedDeletedWrIds(): string[] {
  return [...deletedIds];
}
