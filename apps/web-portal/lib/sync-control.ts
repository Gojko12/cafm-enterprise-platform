// V127 (Section 176) client side of the admin sync control. Every
// /api/cafm-state response carries `syncControl`; the store feeds it here via
// stateRequest. A reloadEpoch increase (or a "reload" mode) runs the V93
// reload flow exactly once per epoch per browser: local drafts are discarded
// and the page re-hydrates from the saved server state. Readonly mode makes
// POSTs fail locally with the same 409 maintenance message the server sends.
import type { SiteId } from "@cafm/shared-schema";

export type SyncControlMode = "normal" | "readonly" | "reload";

export interface SyncControlInfo {
  mode: SyncControlMode;
  reloadEpoch: number;
  message: string;
}

// Storage prefixes shared with cafm-store (single source of truth here).
export const STORAGE_KEY = "cafm-demo-data-v24";
export const PENDING_KEY = "cafm-demo-pending-v1";
// v2 baselines keep only `{ revision }` metadata; v1 baselines duplicated the whole state
// snapshot per site and pushed multi-site setups over Chrome's 5 MB localStorage quota.
export const BASE_KEY = "cafm-demo-base-v2";

export function stateStorageKeys(site: string): string[] {
  return [`${STORAGE_KEY}:${site}`, `${PENDING_KEY}:${site}`, `${BASE_KEY}:${site}`];
}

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
export function applySyncControlEnvelope(site: string, control: SyncControlInfo): void {
  if (typeof window === "undefined") return;
  let seen = 0;
  try { seen = Number(window.localStorage.getItem(RELOAD_EPOCH_KEY(site)) ?? "0") || 0; } catch { /* storage unavailable */ }
  // "reload" mode always arrives with a bumped epoch, so the epoch check alone
  // gives exactly one reload per epoch per browser.
  if (control.reloadEpoch <= seen) return;
  try {
    window.localStorage.setItem(RELOAD_EPOCH_KEY(site), String(control.reloadEpoch));
    if (control.message) window.localStorage.setItem(RESYNC_NOTICE_KEY(site), control.message);
    for (const key of stateStorageKeys(site)) window.localStorage.removeItem(key);
  } catch { /* storage unavailable: the reload still re-hydrates from the server */ }
  window.location.reload();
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
