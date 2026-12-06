// V127 (Section 176) mobile side of the admin sync control. Every
// /api/cafm-state response carries `syncControl`; portal-sync feeds it here.
// A reloadEpoch this device has not seen discards PENDING drafts (syncQueue +
// photoQueue), drops the known revision so the next poll is a full GET, and
// raises a one-time toast. Readonly mode makes POSTs fail locally with the
// same 409 maintenance message the server sends (the pre-check lives in
// portal-sync.ts request(), which owns SyncRequestError).
import type { SiteId } from "@cafm/shared-schema";
import type { IDBPDatabase } from "idb";
import type { MobileAppDB } from "./db";
import { notify } from "./toast";

export type SyncControlMode = "normal" | "readonly" | "reload";

export interface MobileSyncControl {
  mode: SyncControlMode;
  reloadEpoch: number;
  message: string;
}

const controls = new Map<string, MobileSyncControl>();

export function getMobileSyncControl(site: string): MobileSyncControl {
  let control = controls.get(site);
  if (!control) { control = { mode: "normal", reloadEpoch: 0, message: "" }; controls.set(site, control); }
  return control;
}

export function setMobileSyncControl(site: string, control: MobileSyncControl): void {
  controls.set(site, control);
}

/**
 * Cache + apply the syncControl of a state response in one call (portal-sync
 * keeps its line budget by delegating here). Returns true when a new
 * reloadEpoch was seen and the resync ran.
 */
export async function applyResponseSyncControl(db: IDBPDatabase<MobileAppDB>, site: SiteId, control: MobileSyncControl | undefined): Promise<boolean> {
  if (!control) return false;
  setMobileSyncControl(site, control);
  return applyMobileSyncControl(db, site, control);
}

export function maintenanceMessage(control: MobileSyncControl): string {
  return `Maintenance mode: editing is paused by the administrator${control.message ? `: ${control.message}` : ""}.`;
}

/**
 * Apply a control envelope that arrived with a state response. Returns true
 * when this device saw a new reloadEpoch and ran the resync (drafts discarded);
 * the caller then drops the known revision so the next poll is a full GET.
 * Exactly one resync per epoch per device (the seen epoch lives in syncMetadata).
 */
export async function applyMobileSyncControl(db: IDBPDatabase<MobileAppDB>, site: SiteId, control: MobileSyncControl): Promise<boolean> {
  const metaTx = db.transaction("syncMetadata", "readwrite");
  const metaStore = metaTx.objectStore("syncMetadata");
  const key = `reloadEpoch:${site}`;
  const row = await metaStore.get(key);
  const seen = Number((row as { value?: unknown } | undefined)?.value ?? 0) || 0;
  if (control.reloadEpoch <= seen) return false;
  await metaStore.put({ key, value: String(control.reloadEpoch), updatedAt: new Date().toISOString() });
  await metaTx.done;
  // V93-equivalent flow: discard pending drafts, then resync from the server.
  const queueTx = db.transaction(["syncQueue", "photoQueue"], "readwrite");
  for (const storeName of ["syncQueue", "photoQueue"] as const) {
    const store = queueTx.objectStore(storeName);
    for (const entry of await store.getAll()) {
      if (entry.SyncStatus === "PENDING") await store.delete(entry.QueueId);
    }
  }
  await queueTx.done;
  notify(control.message
    ? `Resynced by the administrator (${control.message}). Unsaved drafts on this device were discarded.`
    : "Resynced by the administrator. Unsaved drafts on this device were discarded.");
  return true;
}
