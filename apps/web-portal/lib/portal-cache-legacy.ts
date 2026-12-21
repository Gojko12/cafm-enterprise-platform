import { LEGACY_SITE_ALIAS } from "@cafm/shared-schema";
import type { DemoData } from "./cafm-data";

export const STORAGE_KEY = "cafm-demo-data-v24";
export const PENDING_KEY = "cafm-demo-pending-v1";
export const BASE_KEY = "cafm-demo-base-v2";

export function stateStorageKeys(site: string): string[] {
  return [`${STORAGE_KEY}:${site}`, `${PENDING_KEY}:${site}`, `${BASE_KEY}:${site}`];
}

export interface PendingEdits {
  revision: number;
  userEdits: true;
  actorId: string | null;
  dirtyWrIds: string[];
  dirtyFields: string[];
}

export interface PortalRecord {
  snapshot: string;
  revision: number | null;
  pending: PendingEdits | null;
}

const requiredArrays = ["buildings", "floors", "rooms", "equipment", "blueprints", "schedules", "workRequests"];
const optionalArrays = [
  "users", "tradeRoleMappings", "siteRoleMappings", "siteRoleAssignments", "sites", "desks", "locationFreezes", "craftspeople",
];

export function parseCachedSnapshot(snapshot: string): Partial<DemoData> {
  const parsed: unknown = JSON.parse(snapshot);
  if (!parsed || typeof parsed !== "object") throw new Error("Stored data has an invalid format.");
  const data = parsed as Record<string, unknown>;
  if (requiredArrays.some((key) => !Array.isArray(data[key])) ||
      optionalArrays.some((key) => key in data && !Array.isArray(data[key]))) {
    throw new Error("Stored data has an invalid format.");
  }
  return data as Partial<DemoData>;
}

function isRevision(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function strings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function readPending(value: unknown): PendingEdits | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || !("userEdits" in value) || value.userEdits !== true ||
      !("revision" in value) || !isRevision(value.revision) ||
      !("dirtyWrIds" in value) || !strings(value.dirtyWrIds) ||
      !("dirtyFields" in value) || !strings(value.dirtyFields)) {
    // Includes pre-userEdits drafts, which must never be auto-pushed.
    throw new Error("The stored draft cannot be synchronized automatically.");
  }
  return {
    revision: value.revision, userEdits: true,
    actorId: "actorId" in value && typeof value.actorId === "string" ? value.actorId : null,
    dirtyWrIds: value.dirtyWrIds, dirtyFields: value.dirtyFields,
  };
}

export function validateRecord(record: PortalRecord): Partial<DemoData> {
  if (typeof record.snapshot !== "string" || (record.revision !== null && !isRevision(record.revision))) {
    throw new Error("Invalid local snapshot or revision.");
  }
  const pending = readPending(record.pending);
  if (pending && record.revision !== null && pending.revision !== record.revision) {
    throw new Error("The draft and snapshot revisions differ.");
  }
  return parseCachedSnapshot(record.snapshot);
}

// Older portals used both current and pre-renaming site IDs, and a shared
// unscoped key. Never delete that shared key while other sites may need it.
function candidates(site: string): string[] {
  const alias = LEGACY_SITE_ALIAS[site];
  const keys = [`${STORAGE_KEY}:${site}`];
  for (const version of [23, 22, 21, 20, 19, 16, 15, 14, 13, 12, 11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1]) {
    const key = `cafm-demo-data-v${version}`;
    keys.push(`${key}:${site}`);
    if (alias) keys.push(`${key}:${alias}`);
    keys.push(key);
  }
  return keys;
}

export function readLegacy(site: string) {
  const storage = window.localStorage;
  const [, pendingKey, baseKey] = stateStorageKeys(site);
  const pendingText = storage.getItem(pendingKey);
  const baseText = storage.getItem(baseKey);
  const pending = readPending(pendingText === null ? null : JSON.parse(pendingText));
  for (const key of candidates(site)) {
    if (pending && key !== `${STORAGE_KEY}:${site}`) break;
    const snapshot = storage.getItem(key);
    if (snapshot === null) continue;
    const base: unknown = baseText ? JSON.parse(baseText) : null;
    const baseline = base && typeof base === "object" && "revision" in base ? base.revision : null;
    if (base !== null && !isRevision(baseline)) throw new Error("Invalid legacy revision.");
    // A pending marker records the edit's own base. Old releases could
    // update the separate base key during a sync before the snapshot landed.
    const revision = pending?.revision ?? (isRevision(baseline) ? baseline : null);
    const record = { snapshot, revision, pending };
    const parsed = validateRecord(record);
    return {
      record, parsed,
      retire() {
        if (storage.getItem(key) !== snapshot || storage.getItem(baseKey) !== baseText ||
            storage.getItem(pendingKey) !== pendingText) return false;
        if (key.includes(":")) storage.removeItem(key);
        storage.removeItem(pendingKey);
        storage.removeItem(baseKey);
        return true;
      },
    };
  }
  if (pending) throw new Error("A local draft is missing its snapshot.");
  // A standalone baseline cannot justify a conditional GET.
  return null;
}

export function removeLegacy(site: string) {
  const storage = window.localStorage;
  for (const key of [...stateStorageKeys(site), ...candidates(site)]) {
    if (key.includes(":")) storage.removeItem(key);
  }
}
