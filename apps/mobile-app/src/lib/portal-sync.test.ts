import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseWorkRequest, Building, Floor, Room, Equipment, SiteId } from "@cafm/shared-schema";
import { clearAllData, getDB } from "./db";
import { OfflineEngine } from "./offline-engine";
import { getKnownRevision, pushWorkRequestDelta, synchronizePortal } from "./portal-sync";
import { applySyncDelta, type SyncDelta } from "../../../web-portal/lib/sync-delta";
import { ESOC_BUILDINGS, ESOC_FLOORS, ESOC_ROOMS, ESOC_EQUIPMENT, SAMPLE_WORK_REQUESTS } from "../../../web-portal/lib/seed-data";

const original: BaseWorkRequest = {
  WR_ID: "WR-1", WR_Type: "PM", ESAWorkType: "Preventive Maintenance",
  Description: "Inspect", SiteId: "SITE-01", bl_id: "BL-1", LevelName: "L1", RoomCode: "R1",
  EquipmentCodes: [], TotalTimeMinutes: 0, CreatedDate: "2026-01-01",
  WorkRequestStatus: "Issued", WorkRequestSubstatus: "Issued", Percentage: 50,
  CreatedBy: "planner", AssignedCraftpersonIds: [], AssignedUserIds: [],
  IsFrozen: false, StartDateTBD: false, RequiresSAT: false, RequiresDrawingUpdate: false,
  RequiresInventoryUpdate: false, AcceptanceGates: [],
};
const makeState = () => ({
  sites: ["SITE-01"], buildings: [] as Building[], floors: [] as Floor[], rooms: [] as Room[],
  desks: [], equipment: [] as Equipment[],
  blueprints: [], schedules: [], craftspeople: [], siteRoleAssignments: [],
  users: [], tradeRoleMappings: [], siteRoleMappings: [], workRequests: [structuredClone(original)],
  deletedWorkRequests: [] as BaseWorkRequest[],
  mobileMutationIds: [] as string[],
});

describe("portal synchronization", () => {
  let state: ReturnType<typeof makeState>;
  let revision: number;
  let postCount: number;
  let loseResponse: boolean;
  let deltaPostCount: number;
  let lastPost: unknown;
  let forceDelta409: boolean;
  let includeRevisionIn409: boolean;
  let deltaRead: unknown;
  let fullGetCount: number;

  beforeEach(async () => {
    await clearAllData();
    vi.stubEnv("VITE_CAFM_SYNC_TOKEN", "local-test-token-with-at-least-32-characters");
    vi.stubGlobal("localStorage", { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    state = makeState();
    revision = 1;
    postCount = 0;
    loseResponse = false;
    deltaPostCount = 0;
    lastPost = undefined;
    forceDelta409 = false;
    includeRevisionIn409 = true; // the real route's 409 reply carries { revision }
    deltaRead = null;
    fullGetCount = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      expect(init.headers).toMatchObject({ "X-CAFM-Person": "TECH-001" });
      if (init.method === "POST") {
        postCount++;
        const payload = JSON.parse(String(init.body)) as { revision: number; state?: typeof state; delta?: SyncDelta };
        lastPost = payload;
        if (payload.delta) deltaPostCount++;
        if (payload.revision !== revision || forceDelta409) {
          forceDelta409 = false;
          const body409 = { error: "State changed", ...(includeRevisionIn409 ? { revision } : {}) };
          return { ok: false, status: 409, json: async () => body409, text: async () => JSON.stringify(body409) };
        }
        if (payload.delta) {
          state = applySyncDelta(state, payload.delta) as typeof state;
        } else if (payload.state) {
          state = payload.state;
        }
        revision++;
        if (loseResponse) {
          loseResponse = false;
          throw new Error("Connection lost after commit");
        }
      }
      if (init.method !== "POST") {
        const url = String(_url);
        // V126: a GET with ?since= answers the delta envelope when the test armed one.
        if (url.includes("since=") && deltaRead !== null) {
          const body = { revision, state: null, unchanged: false, delta: deltaRead };
          return { ok: true, status: 200, json: async () => structuredClone(body), text: async () => JSON.stringify(body) };
        }
        fullGetCount++;
      }
      return { ok: true, status: 200, json: async () => structuredClone({ revision, state }), text: async () => JSON.stringify({ revision, state }) };
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("pushes requests, evidence and work sessions and pulls the persisted result", async () => {
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, Description: "Updated offline" });
    await engine.queueMutation("STEP_COMPLETE", {
      WR_ID: "WR-1", AuditId: "audit-1", StepId: "step-1", Action: "FAIL",
      Result: false, TechnicianId: "TECH-001", Timestamp: "2026-01-02T10:00:00Z",
      ImmutableChecksum: "checksum", TechnicianComment: "Needs repair",
    });

    await engine.queueMutation("SESSION_LOG", {
      WR_ID: "WR-1", SessionId: "session-1", TechnicianId: "TECH-001",
      StartedAt: "2026-01-02T10:00:00Z", StoppedAt: "2026-01-02T10:15:00Z",
      Status: "STOPPED", TotalTimeMinutes: 15,
    });
    await engine.queuePhotoUpload("WR-1", "data:image/webp;base64,abc", 2, 1, "step-1");

    expect(await engine.syncNow()).toMatchObject({ synced: 4, pending: 0 });
    const synced = await db.get("workRequests", "WR-1");
    expect(synced).toMatchObject({
      Description: "Updated offline", TotalTimeMinutes: 15,
      ChecklistResults: [{ stepId: "step-1", passed: false, comment: "Needs repair", photoPaths: ["data:image/webp;base64,abc"] }],
      MobileWorkSessions: [{ SessionId: "session-1", TotalTimeMinutes: 15 }],
      Attachments: [{ dataUrl: "data:image/webp;base64,abc" }],
    });
    expect(state.workRequests[0]).toEqual(synced);
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
    expect(await db.getAllFromIndex("photoQueue", "by-status", "PENDING")).toHaveLength(0);
  });

  it("preserves per-person assignment times when synchronizing mobile edits", async () => {
    const assigned = { ...original, AssignedCraftpersonIds: ["TECH-001"], CraftpersonAssignments: [{ craftpersonId: "TECH-001", assignedStartDateTime: "2026-11-09T08:00", assignedEndDateTime: "2026-11-09T11:30" }] };
    state.workRequests = [assigned];
    const db = await getDB();
    await db.put("workRequests", assigned);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...assigned, Description: "Mobile update" });
    expect(await engine.syncNow()).toMatchObject({ pending: 0 });
    expect(state.workRequests[0].CraftpersonAssignments).toEqual(assigned.CraftpersonAssignments);
    expect((await db.get("workRequests", "WR-1"))?.CraftpersonAssignments).toEqual(assigned.CraftpersonAssignments);
  });

  it("preserves archived request histories when mobile pushes another request", async () => {
    const archived = { ...original, WR_ID: "DELETED-1", Activity: [{
      id: "delete-1", kind: "log" as const, actorId: "admin", actorName: "Admin",
      actorRole: "SiteAdministrator", createdAt: "2026-01-03", text: "Work request deleted",
    }] };
    state.deletedWorkRequests = [archived];
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, Description: "Mobile update" });
    await engine.syncNow();
    expect(state.deletedWorkRequests).toEqual([archived]);
  });

  it("preserves portal absence records when a mobile edit is synchronized", async () => {
    const absence = { id: "leave-1", siteId: "SITE-01", craftpersonId: "craft-1", absenceType: "Vacation", startDate: "2026-11-06", endDate: "2026-11-07", isFullDay: true, unavailableHoursPerDay: 8, status: "Approved", notes: "" };
    Object.assign(state, { craftpersonAbsences: [absence] });
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, Description: "Mobile update" });
    await engine.syncNow();
    expect(state).toMatchObject({ craftpersonAbsences: [absence] });
  });

  it("preserves location freezes while synchronizing mobile mutations", async () => {
    const freeze = { id: "freeze-1", siteId: "SITE-01", buildingId: "BL-1", title: "Access restriction", description: "Testing", responsiblePerson: "Mark", startDateTime: "2026-11-06T08:00", endDateTime: "2026-11-07T18:00", allowPM: false, allowFJ: true, allowLJ: false };
    Object.assign(state, { locationFreezes: [freeze] });
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, Description: "Mobile update" });
    await engine.syncNow();
    expect(state).toMatchObject({ locationFreezes: [freeze] });
  });

  it("normalizes legacy equipment statuses when pulling portal state", async () => {
    const equipment = { ...ESOC_EQUIPMENT[0], Status: "Under Repair" };
    vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ revision, state: { ...state, equipment: [equipment] } }) })));
    await new OfflineEngine().syncNow();
    expect(await (await getDB()).get("equipment", equipment.EquipmentCode)).toMatchObject({ Status: "Repair" });
  });

  it("retains queued changes when the portal edited the same request", async () => {
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, Description: "Mobile" });
    state.workRequests[0].Description = "Portal";

    await expect(engine.syncNow()).rejects.toThrow("changed on the portal");
    expect(postCount).toBe(0);
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(1);
    expect((await db.get("workRequests", "WR-1"))?.Description).toBe("Mobile");
  });

  it("retains a step mutation if the portal changed that step", async () => {
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.queueMutation("STEP_COMPLETE", {
      WR_ID: "WR-1", AuditId: "audit-1", StepId: "step-1", Action: "FAIL",
      TechnicianId: "TECH-001", Timestamp: "2026-01-02T10:00:00Z", ImmutableChecksum: "checksum",
    });
    state.workRequests[0].ChecklistResults = [{
      stepId: "step-1", passed: true, value: "pass", completedAt: "2026-01-02T09:00:00Z",
    }];
    await expect(engine.syncNow()).rejects.toThrow("Checklist step step-1 changed");
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(1);
    expect(postCount).toBe(0);
  });

  it("does not save a stale work request editor over a newer local copy", async () => {
    const db = await getDB();
    await db.put("workRequests", { ...original, Description: "Newer copy" });
    const engine = new OfflineEngine();
    await expect(engine.saveWorkRequest({ ...original, Description: "Stale edit" }, original))
      .rejects.toThrow("changed while it was being edited");
    expect((await db.get("workRequests", "WR-1"))?.Description).toBe("Newer copy");
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
  });

  it("does not apply an already committed mutation twice after a lost response", async () => {
    const db = await getDB();
    await db.put("workRequests", original);
    const engine = new OfflineEngine();
    await engine.queueMutation("SESSION_LOG", {
      WR_ID: "WR-1", SessionId: "session-1", StartedAt: "2026-01-02T10:00:00Z",
      StoppedAt: "2026-01-02T10:15:00Z", Status: "STOPPED", TotalTimeMinutes: 15,
    });

    loseResponse = true;
    await expect(engine.syncNow()).rejects.toThrow("Connection lost");
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(1);

    await engine.syncNow();
    expect(postCount).toBe(1);
    expect(state.workRequests[0].TotalTimeMinutes).toBe(15);
    expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
  });

  it("pulls real portal seed records", async () => {
    state.buildings = ESOC_BUILDINGS;
    state.floors = ESOC_FLOORS;
    state.rooms = ESOC_ROOMS;
    state.equipment = ESOC_EQUIPMENT;
    state.workRequests = SAMPLE_WORK_REQUESTS.filter((item) => item.SiteId === "SITE-01");
    const engine = new OfflineEngine();
    await engine.syncNow();
    const db = await getDB();
    expect(await db.getAll("buildings")).toHaveLength(ESOC_BUILDINGS.length);
    expect(await db.getAll("workRequests")).toHaveLength(state.workRequests.length);
  });

  it("does not upload another site's pending work", async () => {
    const db = await getDB();
    const engine = new OfflineEngine();
    await engine.saveWorkRequest({ ...original, WR_ID: "SITE-02-WR", SiteId: "SITE-02" });
    expect(await engine.syncNow()).toMatchObject({ synced: 0, pending: 1 });
    expect(postCount).toBe(0);
    expect(await db.get("workRequests", "SITE-02-WR")).toMatchObject({ SiteId: "SITE-02" });
  });

  it("uses the localhost development token without configuration", async () => {
    vi.stubEnv("VITE_CAFM_SYNC_TOKEN", "");
    vi.stubEnv("DEV", true);
    await new OfflineEngine().syncNow();
    expect(fetch).toHaveBeenCalledWith(
      "http://localhost:3000/api/cafm-state",
      expect.objectContaining({ headers: expect.objectContaining({
        Authorization: "Bearer cafm-local-development-sync-token-2026",
      }) }),
    );
  });

  describe("V116 single-WR delta fast path", () => {
    const prime = async () => {
      const engine = new OfflineEngine();
      engine.configureSync("SITE-01" as SiteId, "TECH-001");
      const db = await getDB();
      await db.put("workRequests", original);
      // Establish a known revision through the public delta export (the full sync needs
      // the real server round-trip); this also proves the export's wire shape.
      await pushWorkRequestDelta("SITE-01" as SiteId, "TECH-001", revision, original as unknown as Record<string, unknown>, ["seed-1"]);
      return { engine, db };
    };

    it("pushes a single-WR answer as a delta POST and marks the queue item synced", async () => {
      const { engine, db } = await prime();
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(2);
      await engine.saveWorkRequest({ ...original, Description: "Answered on phone" });
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(2); // prime + the answer push
      const body = lastPost as { revision: number; state?: unknown; delta?: SyncDelta };
      expect(body.delta).toBeDefined();
      expect(body.state).toBeUndefined();
      expect(body.delta!.workRequests).toHaveLength(1);
      expect(body.delta!.workRequests[0].Description).toBe("Answered on phone");
      expect(body.delta!.deletedWrIds).toEqual([]);
      expect(body.delta!.collections.mobileMutationIds).toHaveLength(1);
      expect(status).toMatchObject({ synced: 1, failed: 0, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(3); // updated from the delta response
      expect(state.workRequests[0].Description).toBe("Answered on phone");
    });

    it("retries the delta once with the server's fresh revision on 409 (no full sync)", async () => {
      const { engine, db } = await prime();
      await engine.saveWorkRequest({ ...original, Description: "Concurrent" });
      revision = 5; // another client saved in between; the 409 body reports revision 5
      forceDelta409 = true;
      const fullSpy = vi.spyOn(engine, "syncNow");
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(3); // prime + rejected + retried
      expect((lastPost as { revision: number }).revision).toBe(5);
      expect(fullSpy).not.toHaveBeenCalled();
      expect(status).toMatchObject({ synced: 1, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(6);
      expect(state.workRequests[0].Description).toBe("Concurrent");
    });

    it("falls back to the full sync when the delta POST is rejected (409) and keeps the queue", async () => {
      const { engine, db } = await prime();
      await engine.saveWorkRequest({ ...original, Description: "Conflict" });
      includeRevisionIn409 = false; // 409 without a fresh revision -> no retry possible
      forceDelta409 = true;
      const fullSpy = vi.spyOn(engine, "syncNow").mockResolvedValue({ synced: 0, failed: 0, pending: 1, lastSyncTime: null });
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(2); // prime + the rejected delta
      expect(fullSpy).toHaveBeenCalledWith("WR-1");
      expect(status.pending).toBe(1);
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(1);
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(2); // failed push must not advance it
    });

    it("V132: rides a pending photo for the same WR inside the delta POST (no full sync)", async () => {
      const { engine, db } = await prime();
      await engine.saveWorkRequest({ ...original, Description: "x" });
      await engine.queuePhotoUpload("WR-1", "data:image/webp;base64,abc", 2, 1);
      const fullSpy = vi.spyOn(engine, "syncNow");
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(2); // prime + one delta carrying WR row + photo
      expect(fullSpy).not.toHaveBeenCalled();
      const body = lastPost as { delta?: SyncDelta };
      const wr = body.delta!.workRequests[0] as Record<string, unknown>;
      expect((wr.Attachments as { dataUrl: string }[])[0].dataUrl).toBe("data:image/webp;base64,abc");
      expect(status).toMatchObject({ synced: 2, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
      expect(await db.getAllFromIndex("photoQueue", "by-status", "PENDING")).toHaveLength(0);
    });

    it("V132: pushes several queued WRs in ONE delta POST (no full sync)", async () => {
      const { engine, db } = await prime();
      await engine.saveWorkRequest({ ...original, Description: "x" });
      await engine.saveWorkRequest({ ...original, WR_ID: "WR-2", Description: "y" });
      const fullSpy = vi.spyOn(engine, "syncNow");
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(2); // prime + one multi-WR delta
      expect(fullSpy).not.toHaveBeenCalled();
      const body = lastPost as { delta?: SyncDelta };
      expect(body.delta!.workRequests).toHaveLength(2);
      expect(status).toMatchObject({ synced: 2, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
    });

    it("keeps the full-path behavior while offline (no delta POST)", async () => {
      const { engine } = await prime();
      engine.configureSync("SITE-01" as SiteId, "TECH-001", true);
      await engine.saveWorkRequest({ ...original, Description: "x" });
      const fullSpy = vi.spyOn(engine, "syncNow").mockRejectedValue(new Error("Device is offline. Changes remain on this device."));
      await expect(engine.syncAfterChanges("WR-1")).rejects.toThrow("Device is offline");
      expect(fullSpy).toHaveBeenCalledWith("WR-1");
      expect(deltaPostCount).toBe(1);
    });

    it("delta-pushes even without a stored revision (the 409 body carries the real one)", async () => {
      const db = await getDB();
      await db.put("workRequests", { ...original, SiteId: "02-ESOC" });
      const engine = new OfflineEngine();
      engine.configureSync("02-ESOC" as SiteId, "TECH-001"); // never primed in this file
      await engine.saveWorkRequest({ ...original, SiteId: "02-ESOC", Description: "x" });
      const fullSpy = vi.spyOn(engine, "syncNow");
      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(2); // revision 0 -> 409 {revision:1} -> retry with 1
      expect((lastPost as { revision: number }).revision).toBe(1);
      expect(fullSpy).not.toHaveBeenCalled();
      expect(status).toMatchObject({ synced: 1, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
      expect(getKnownRevision("02-ESOC" as SiteId)).toBe(2);
    });
  });

  describe("V126 delta read", () => {
    // Call synchronizePortal directly (not OfflineEngine.syncNow) so the tests
    // do not depend on the known WP-7 memory-db shim gap (tx.store.index).
    const prime = async () => {
      const db = await getDB();
      await db.put("workRequests", original);
      await pushWorkRequestDelta("SITE-01" as SiteId, "TECH-001", revision, original as unknown as Record<string, unknown>, ["seed-1"]);
      return db;
    };

    it("applies a delta read when the poll detects a newer revision", async () => {
      const db = await prime();
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(2);
      const answered = { ...original, Description: "Answered on second device" };
      revision = 3;
      deltaRead = { since: 2, changedKinds: ["workRequests"], changedWrIds: ["WR-1"], deletedWrIds: [], workRequests: [answered], collections: {}, complete: true };
      const status = await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      expect(status).toMatchObject({ synced: 0, pending: 0 });
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(3);
      expect((await db.get("workRequests", "WR-1"))?.Description).toBe("Answered on second device");
      expect(fullGetCount).toBe(0); // no full-state GET happened
    });

    it("falls back to the full GET when the delta is incomplete", async () => {
      const db = await prime();
      revision = 3;
      state.workRequests = [{ ...original, Description: "Full-state change" }];
      deltaRead = { since: 2, changedKinds: ["workRequests", "equipment"], changedWrIds: ["WR-1"], deletedWrIds: [], workRequests: [], collections: {}, complete: false };
      const status = await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      expect(status).toMatchObject({ pending: 0 });
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(3);
      expect((await db.get("workRequests", "WR-1"))?.Description).toBe("Full-state change");
      expect(fullGetCount).toBe(1);
    });

    it("keeps the full GET on first load (no stored revision -> no since param)", async () => {
      const db = await getDB();
      await db.put("workRequests", original);
      await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      expect(fullGetCount).toBe(1);
      expect((await db.get("workRequests", "WR-1"))?.Description).toBe("Inspect");
    });
  });

  describe("V129 delta apply value fix (D.4 regression)", () => {
    // Live bug 06-12: an answer corrected on one phone (Yes -> No) reached the second
    // mobile PWA as a correction log entry but the displayed VALUE stayed "Yes".
    // The delta apply must replace the answer value, not just the correction metadata.
    const primeAnswered = async () => {
      const db = await getDB();
      const wr = {
        ...original,
        ChecklistResults: [{ stepId: "s1", passed: true, value: "Yes", completedAt: "2026-12-06T10:00:00.000Z" }],
      };
      await db.put("workRequests", wr);
      await pushWorkRequestDelta("SITE-01" as SiteId, "TECH-001", revision, wr as unknown as Record<string, unknown>, ["seed-1"]);
      return db;
    };

    it("delta read replaces the checklist answer VALUE (and the correction metadata) on the second client", async () => {
      const db = await primeAnswered();
      const corrected = {
        ...original,
        ChecklistResults: [{ stepId: "s1", passed: false, value: "No", previousValue: "Yes", lastCorrectedBy: "Gregor GOJKOŠEK", lastCorrectedAt: "2026-12-06T11:00:00.000Z", completedAt: "2026-12-06T10:00:00.000Z" }],
      };
      revision = 3;
      deltaRead = { since: 2, changedKinds: ["workRequests"], changedWrIds: ["WR-1"], deletedWrIds: [], workRequests: [corrected], collections: {}, complete: true };
      await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      const stored = await db.get("workRequests", "WR-1");
      const answer = stored?.ChecklistResults?.find((r) => r.stepId === "s1");
      expect(answer?.value).toBe("No");
      expect(answer?.previousValue).toBe("Yes");
      expect(answer?.lastCorrectedBy).toBe("Gregor GOJKOŠEK");
    });
  });

  describe("V131 photo attachment regression (whole-WR put with Attachments)", () => {
    // Live bug 06-12: a photo + comment saved on the phone (ExecutionHub whole-WR put)
    // showed the "Added 1 photo." log line on web but no attachment link. The whole-WR
    // put must carry Attachments to the server, and they must survive BOTH the delta
    // read and the full-state read on the web side.
    const photo = { id: "ph-1", name: "photo-1.jpg", type: "image/jpeg", dataUrl: "data:image/jpeg;base64," + "A".repeat(200000) };

    it("whole-WR put with Attachments reaches the server state and both web read paths", async () => {
      const db = await getDB();
      await db.put("workRequests", original);
      const engine = new OfflineEngine();
      // ExecutionHub path: one whole-WR save carrying Attachments + the log line
      await engine.saveWorkRequest({ ...original, Attachments: [photo], Activity: [...(original.Activity ?? []), { id: "log-photo", kind: "log", actorId: "TECH-001", actorName: "Tech", actorRole: "MobileTechnician", createdAt: "2026-12-06T10:00:00Z", text: "Added 1 photo." }] } as unknown as BaseWorkRequest);
      // drain through synchronizePortal directly (dodges the known WP-7 tx.store.index shim gap)
      const queued = await db.getAll("syncQueue");
      await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", queued, []);
      // server state carries the attachment
      const serverWr = state.workRequests.find((w) => w.WR_ID === "WR-1");
      expect(serverWr?.Attachments?.[0]?.dataUrl).toBe(photo.dataUrl);
      expect(serverWr?.Activity?.some((a) => a.text === "Added 1 photo.")).toBe(true);
      // delta read path (web GET ?since=): changed WR row carries Attachments
      const withPhoto = { ...original, Attachments: [photo] };
      deltaRead = { since: revision - 1, changedKinds: ["workRequests"], changedWrIds: ["WR-1"], deletedWrIds: [], workRequests: [withPhoto], collections: {}, complete: true };
      await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      const afterDelta = await db.get("workRequests", "WR-1");
      expect(afterDelta?.Attachments?.[0]?.dataUrl).toBe(photo.dataUrl);
      // full-state read path: server state carries Attachments into the local db
      state.workRequests = [withPhoto];
      deltaRead = null;
      fullGetCount = 0;
      await synchronizePortal(db, "SITE-01" as SiteId, "TECH-001", [], []);
      expect(fullGetCount).toBe(1);
      const afterFull = await db.get("workRequests", "WR-1");
      expect(afterFull?.Attachments?.[0]?.dataUrl).toBe(photo.dataUrl);
    });
  });

  describe("V132 multi-WR delta push with photos in one payload", () => {
    // V132 (Section 181): the delta fast path now drains ALL queued WR_UPDATE /
    // WR_ASSIGNMENT items in ONE delta POST (the server deltaPayloadSchema takes the
    // array and applySyncDelta merges by WR_ID), and pending photos ride inside the WR
    // rows (Attachments + ChecklistResults photoPaths) instead of forcing the full sync.
    it("pushes two WRs plus a photo in a single small delta and drains the queue", async () => {
      const second = { ...original, WR_ID: "WR-2", Description: "Second WR" } as unknown as BaseWorkRequest;
      state.workRequests = [original, second];
      const db = await getDB();
      await db.put("workRequests", original);
      await db.put("workRequests", second);
      const engine = new OfflineEngine();
      engine.configureSync("SITE-01" as SiteId, "TECH-001");
      await pushWorkRequestDelta("SITE-01" as SiteId, "TECH-001", revision, original as unknown as Record<string, unknown>, ["seed-1"]);
      expect(getKnownRevision("SITE-01" as SiteId)).toBe(2);
      const postsBefore = deltaPostCount;

      await engine.saveWorkRequest({ ...original, Description: "Answer A on phone", ChecklistResults: [{ stepId: "step-1", passed: false, value: "", completedAt: "2026-01-02T10:00:00Z" }] });
      await engine.saveWorkRequest({ ...second, Description: "Answer B on phone" });
      await engine.queuePhotoUpload("WR-1", "data:image/webp;base64,PHOTO", 2, 1, "step-1");

      const status = await engine.syncAfterChanges("WR-1");
      expect(deltaPostCount).toBe(postsBefore + 1); // ONE delta POST for everything
      const body = lastPost as { revision: number; state?: unknown; delta?: SyncDelta };
      expect(body.delta).toBeDefined();
      expect(body.state).toBeUndefined();
      expect(body.delta!.workRequests).toHaveLength(2); // both WRs in the array
      const wr1 = body.delta!.workRequests.find((w) => w.WR_ID === "WR-1") as Record<string, unknown>;
      const wr2 = body.delta!.workRequests.find((w) => w.WR_ID === "WR-2") as Record<string, unknown>;
      expect(wr1.Description).toBe("Answer A on phone");
      expect(wr2.Description).toBe("Answer B on phone");
      // the photo rode inside the WR row
      expect((wr1.Attachments as { dataUrl: string }[])[0].dataUrl).toBe("data:image/webp;base64,PHOTO");
      expect(((wr1.ChecklistResults as { stepId: string; photoPaths?: string[] }[])[0].photoPaths ?? [])).toContain("data:image/webp;base64,PHOTO");
      expect(body.delta!.collections.mobileMutationIds).toHaveLength(2);
      expect(status).toMatchObject({ synced: 3, failed: 0, pending: 0 });
      expect(await db.getAllFromIndex("syncQueue", "by-status", "PENDING")).toHaveLength(0);
      expect(await db.getAllFromIndex("photoQueue", "by-status", "PENDING")).toHaveLength(0);
      // server side (mock applies the delta exactly like the route's applySyncDelta)
      expect(state.workRequests.find((w) => w.WR_ID === "WR-1")?.Description).toBe("Answer A on phone");
      expect(state.workRequests.find((w) => w.WR_ID === "WR-2")?.Description).toBe("Answer B on phone");
      expect((state.workRequests.find((w) => w.WR_ID === "WR-1")?.Attachments ?? [])[0]?.dataUrl).toBe("data:image/webp;base64,PHOTO");
    });

    it("still skips the fast path when a non-WR mutation is queued (full-sync fallback)", async () => {
      const db = await getDB();
      await db.put("workRequests", original);
      const engine = new OfflineEngine();
      engine.configureSync("SITE-01" as SiteId, "TECH-001");
      await pushWorkRequestDelta("SITE-01" as SiteId, "TECH-001", revision, original as unknown as Record<string, unknown>, ["seed-1"]);
      const postsBefore = deltaPostCount;
      await engine.saveWorkRequest({ ...original, Description: "WR edit" });
      await engine.queueMutation("STEP_COMPLETE", {
        WR_ID: "WR-1", AuditId: "a-1", StepId: "step-1", Action: "PASS",
        Result: true, TechnicianId: "TECH-001", Timestamp: "2026-01-02T10:00:00Z", ImmutableChecksum: "c",
      });
      // tryDeltaPush itself must decline (returns null -> caller does the full sync);
      // called directly to dodge the known WP-7 tx.store.index shim gap in syncNow.
      const fast = await (engine as unknown as { tryDeltaPush(): Promise<unknown> }).tryDeltaPush();
      expect(fast).toBeNull();
      expect(deltaPostCount).toBe(postsBefore); // no delta push happened
    });
  });
});
