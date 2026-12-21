// V127 (Section 176) client side of the admin sync control. Every
// /api/cafm-state response carries `syncControl`; the store feeds it here via
// stateRequest. A reloadEpoch increase (or a "reload" mode) runs the V93
// reload flow exactly once per epoch per browser: local drafts are discarded
// and the page re-hydrates from the saved server state. Readonly mode makes
// POSTs fail locally with the same 409 maintenance message the server sends.
import type { SiteId } from "@cafm/shared-schema";
import { cachedReloadEpoch, clearPortalCache } from "./portal-cache";

export type SyncControlMode = "normal" | "readonly" | "reload";

export interface SyncControlInfo {
  mode: SyncControlMode;
  reloadEpoch: number;
  message: string;
}

export { STORAGE_KEY, PENDING_KEY, BASE_KEY, stateStorageKeys } from "./portal-cache-legacy";

const reloading = new Set<string>();
export const isReloading = (site: string) => reloading.has(site);

const RELOAD_EPOCH_KEY = (site: string) => `cafm-reload-epoch:${site}`;
const RESYNC_NOTICE_KEY = (site: string) => `cafm-resync-notice:${site}`;

const controls = new Map<string, SyncControlInfo>();
const listeners = new Map<string, Set<() => void>>();

export function getSyncControl(site: string): SyncControlInfo {
  // Cache the default so useSyncExternalStore getSnapshot returns a stable reference.
  let control = controls.get(site);
  if (!control) { control = { mode: "normal", reloadEpoch: 0, message: "" }; controls.set(site, control); }
  return control;
}

export function subscribeSyncControl(site: string, listener: () => void): () => void {
  let set = listeners.get(site);
  if (!set) { set = new Set(); listeners.set(site, set); }
  set.add(listener);
  return () => { set.delete(listener); };
}

export function setSyncControl(site: string, control: SyncControlInfo): void {
  const previous = controls.get(site);
  if (previous && previous.mode === control.mode && previous.reloadEpoch === control.reloadEpoch && previous.message === control.message) return;
  controls.set(site, control);
  listeners.get(site)?.forEach((listener) => listener());
}

/** Loose parse of the envelope field (defensive like the V114 sync-parse fix). */
export function parseSyncControl(value: unknown): SyncControlInfo | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  if (record.mode !== "normal" && record.mode !== "readonly" && record.mode !== "reload") return null;
  if (typeof record.reloadEpoch !== "number" || !Number.isFinite(record.reloadEpoch) || record.reloadEpoch < 0) return null;
  return { mode: record.mode, reloadEpoch: record.reloadEpoch, message: typeof record.message === "string" ? record.message : "" };
}

export function maintenanceMessage(control: SyncControlInfo): string {
  return `Maintenance mode: editing is paused by the administrator${control.message ? `: ${control.message}` : ""}.`;
}

/**
 * Apply a control envelope that arrived with a state response. A reloadEpoch
 * the browser has not seen yet triggers the V93 flow once per epoch: remember
 * the epoch, leave a one-time notice, drop the local draft keys and reload.
 */
export async function applySyncControlEnvelope(site: string, control: SyncControlInfo): Promise<void> {
  if (typeof window === "undefined" || !control.reloadEpoch) return;
  if (isReloading(site)) throw new Error("Administrator reload in progress.");
  const key = RELOAD_EPOCH_KEY(site);
  let seen = cachedReloadEpoch(site);
  try { seen = Math.max(seen, Number(window.localStorage.getItem(key)) || 0); }
  catch { /* The IndexedDB stamp also tracks completed reloads. */ }
  if (control.reloadEpoch <= seen) return;
  reloading.add(site);
  try {
    await clearPortalCache(site, control.reloadEpoch);
    try { window.localStorage.setItem(key, String(control.reloadEpoch)); }
    catch (error) { if (cachedReloadEpoch(site) < control.reloadEpoch) throw error; }
    if (control.message) {
      try { window.localStorage.setItem(RESYNC_NOTICE_KEY(site), control.message); }
      catch { /* The notice is optional. */ }
    }
  } catch (error) {
    reloading.delete(site);
    throw error;
  }
  window.location.reload();
  // Never apply the response, or push a recovered draft during navigation.
  throw new Error("Administrator reload in progress.");
}

/** One-time banner text left by the reload flow, cleared on read. */
export function readResyncNotice(site: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const notice = window.localStorage.getItem(RESYNC_NOTICE_KEY(site));
    if (notice) window.localStorage.removeItem(RESYNC_NOTICE_KEY(site));
    return notice;
  } catch { return null; }
}

export type { SiteId };
