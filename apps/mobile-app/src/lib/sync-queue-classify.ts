import type { SiteId } from "@cafm/shared-schema";
import type { OfflinePhotoQueueEntry, SyncQueueEntry } from "./db";

// V96 (Section 146): queue classification runs on LOCAL data only, before any
// server contact, so a backend outage can never keep undrainable items PENDING
// forever. Every item ends up either selected (drainable for this site) or
// marked FAILED with a human-readable reason; nothing is silently skipped.

export interface QueueClassification {
  selected: SyncQueueEntry[];
  selectedPhotos: OfflinePhotoQueueEntry[];
  failedEntries: Map<string, SyncQueueEntry | OfflinePhotoQueueEntry>;
  failedMessages: Map<string, string>;
  undrainable: number;
}

export function classifyQueuedItems(
  localById: ReadonlyMap<string, { SiteId?: string }>,
  site: SiteId,
  queued: SyncQueueEntry[],
  photos: OfflinePhotoQueueEntry[],
): QueueClassification {
  const failedMessages = new Map<string, string>();
  const failedEntries = new Map<string, SyncQueueEntry | OfflinePhotoQueueEntry>();
  const markFailed = (item: SyncQueueEntry | OfflinePhotoQueueEntry, error: unknown) => {
    const message = error instanceof Error ? error.message : "Invalid legacy synchronization item.";
    console.error(`Skipping malformed mobile sync item ${item.QueueId}:`, error);
    failedEntries.set(item.QueueId, item);
    failedMessages.set(item.QueueId, message);
  };
  const selected: SyncQueueEntry[] = [];
  const selectedPhotos: OfflinePhotoQueueEntry[] = [];
  let undrainable = 0; // malformed items are counted as failed in the result so they are never invisible
  for (const item of queued) {
    if (!item || typeof item.QueueId !== "string" || !item.QueueId) {
      console.error("Skipping malformed mobile sync item with no queue ID:", item);
      undrainable++;
      continue;
    }
    if (!item.Payload || typeof item.Payload !== "object" || Array.isArray(item.Payload)) {
      markFailed(item, new Error("Queued mutation has an invalid payload."));
      continue;
    }
    if (item.MutationType === "AUDIT_FINDING" || item.MutationType === "EQUIPMENT_INSPECTION") {
      if (typeof item.Payload.siteId !== "string") markFailed(item, new Error("Queued mutation has no site ID."));
      else if (item.Payload.siteId === site) selected.push(item);
      else markFailed(item, new Error(`Queued change belongs to site ${item.Payload.siteId} but this device syncs ${site}; it has been kept and flagged.`));
      continue;
    }
    const wrId = item.Payload.WR_ID;
    if (typeof wrId !== "string") { markFailed(item, new Error("Queued mutation has no work request ID.")); continue; }
    const itemSite = item.MutationType === "WR_UPDATE" ? item.Payload.SiteId : localById.get(wrId)?.SiteId;
    if (typeof itemSite !== "string") { markFailed(item, new Error("Cannot determine the site of queued mutation.")); continue; }
    if (itemSite === site) selected.push(item);
    else markFailed(item, new Error(`Queued change belongs to site ${itemSite} but this device syncs ${site}; it has been kept and flagged.`));
  }
  for (const photo of photos) {
    if (!photo || typeof photo.QueueId !== "string" || !photo.QueueId) {
      console.error("Skipping malformed mobile photo item with no queue ID:", photo);
      undrainable++;
      continue;
    }
    if (typeof photo.WR_ID !== "string" || typeof photo.CompressedDataUrl !== "string" ||
        typeof photo.CreatedAt !== "string" || !Number.isFinite(photo.CompressedSizeKB)) {
      markFailed(photo, new Error("Queued photo has an invalid payload."));
      continue;
    }
    const itemSite = localById.get(photo.WR_ID)?.SiteId;
    if (!itemSite) { markFailed(photo, new Error("Cannot determine the site of queued photo.")); continue; }
    if (itemSite === site) selectedPhotos.push(photo);
    else markFailed(photo, new Error(`Queued photo belongs to site ${itemSite} but this device syncs ${site}; it has been kept and flagged.`));
  }
  return { selected, selectedPhotos, failedEntries, failedMessages, undrainable };
}
