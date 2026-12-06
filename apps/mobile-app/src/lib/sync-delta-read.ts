import { z } from "zod";
import { BaseWorkRequestSchema } from "@cafm/shared-schema";
import type { IDBPDatabase } from "idb";
import type { MobileAppDB } from "./db";

// V126 (Section 175): mobile side of the delta READ. When the 15s poll detects
// a revision change, the app pulls GET /api/cafm-state?since=<known> and patches
// only the changed WR rows (plus small whole collections) into the local DB
// instead of downloading the full ~3 MB state. App start keeps the full GET.

export const deltaReadSchema = z.object({
  since: z.number().int().nonnegative(),
  changedKinds: z.array(z.string()),
  changedWrIds: z.array(z.string()),
  deletedWrIds: z.array(z.string()).optional(),
  workRequests: z.array(z.record(z.string(), z.unknown())),
  collections: z.record(z.string(), z.unknown()),
  complete: z.boolean().optional(),
});
export type DeltaRead = z.infer<typeof deltaReadSchema>;

// State kinds the mobile app actually stores locally; other small kinds in the
// envelope (e.g. cadPlans) are simply not mirrored on the device.
const storeByKind: Record<string, "workRequests" | "buildings" | "floors" | "rooms" | "equipment" | "checklists" | "schedules"> = {
  workRequests: "workRequests",
  buildings: "buildings",
  floors: "floors",
  rooms: "rooms",
  equipment: "equipment",
  blueprints: "checklists",
  schedules: "schedules",
};

/** Applies a complete delta envelope to the local IndexedDB stores. */
export async function applyDeltaRead(db: IDBPDatabase<MobileAppDB>, site: string, revision: number, delta: DeltaRead): Promise<void> {
  const tx = db.transaction(["workRequests", "buildings", "floors", "rooms", "equipment", "checklists", "schedules", "syncMetadata"], "readwrite");
  const requests = tx.objectStore("workRequests");
  for (const row of delta.workRequests) {
    const parsed = BaseWorkRequestSchema.safeParse(row);
    if (parsed.success && parsed.data.SiteId === site) await requests.put(parsed.data);
  }
  for (const id of delta.deletedWrIds ?? []) await requests.delete(id);
  for (const [kind, payload] of Object.entries(delta.collections ?? {})) {
    const store = storeByKind[kind];
    if (store && Array.isArray(payload)) {
      for (const row of payload) await tx.objectStore(store).put(row as never);
    }
  }
  await tx.objectStore("syncMetadata").put({ key: `revision:${site}`, value: String(revision), updatedAt: new Date().toISOString() });
  await tx.done;
}
