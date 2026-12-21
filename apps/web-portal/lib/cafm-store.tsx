"use client";

import React, { createContext, useContext, useEffect, useRef, useState } from "react";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { logChecklistCorrections } from "@cafm/shared-schema";
import type { SiteId } from "@cafm/shared-schema";
import { ensureFjSurveys } from "./fj-satisfaction";
import type { DemoData } from "./cafm-data";
import { usePortalCache } from "./use-portal-cache";
import { clearPortalCache } from "./portal-cache";
import { reconcileAssurance } from "./assurance-workflow";
import { migratePmState } from "./pm-orders";
import { mergeRemoteState, mergeUserEdits } from "./state-merge";
import { migrateWorkRequestIdsTo10Digits } from "./wr-id-migration";
import { SyncControlAlerts } from "@/components/common/SyncControlAlerts";
import { isReloading } from "./sync-control";
import { applyDeltaToState, deltaIsComplete, type StateDelta } from "./sync-delta-read";
import type { GovernanceProof } from "./wr-governance-types";
import { stateRequest, StateRequestError } from "./cafm-state-request";
import { buildSyncDelta } from "./sync-delta";
import { buildPatchDelta } from "./wr-patches"; // V134 (Section 183): field-level patches, dirty WRs only
import { PollBackoff, syncLog } from "./sync-log";

import { ConflictBackoff, isConflictError } from "./conflict-backoff";
// V133 (Section 182): push visibility lines + the 409 rebase - see the two modules.
import { pushFinish, pushOk, pushStart } from "./push-visibility";
import { applyConflictRebase } from "./conflict-rebase";
import { normalizeServerState, prepareUserEdit } from "./cafm-store-helpers";
import { databaseRejectionReason, permanentPushFailure, staleSaveEscalation } from "./stuck-change";
import { StuckChangeAlert } from "@/components/common/StuckChangeAlert";
import { resolveGovernanceActor } from "./governance-actor";
import { demoResetEnabled } from "./feature-flags";
export { stateRequest } from "./cafm-state-request";
export { useActiveUserPermissions } from "./active-user-permissions";
export { getEffectiveCraftpersonShift } from "./craftperson-shifts";
// V116 (Section 165): live-watch mode - watchers mounted => 1000 ms fast-path polls instead of 2500 ms.
let liveWatchCount = 0;
export function setLiveWatch(active: boolean): void {
  liveWatchCount = Math.max(0, liveWatchCount + (active ? 1 : -1));
  syncLog("info", active ? "live-watch ON (1s polls)" : "live-watch off", { watchers: liveWatchCount });
}
export type { DemoData, ExtractedDesk, TradeRoleMapping, SiteRoleMapping } from "./cafm-data";

export { ASSIGNMENT_ROLES, TRADE_ASSIGNMENT_ROLES, SITE_ASSIGNMENT_ROLES, ROLE_LABELS, seedSiteData } from "./demo-seed";
import { scopeData, seedData } from "./demo-seed";

interface Store {
  data: DemoData;
  setData: React.Dispatch<React.SetStateAction<DemoData>>;
  reset: () => void;
  reloadFromServer: () => void;
  commitSnapshot: (expected: DemoData, next: DemoData, options?: { optimistic?: boolean; forceReset?: boolean; governanceProof?: GovernanceProof }) => Promise<void>;
  alertsMuted: boolean;
  setAlertsMuted: (muted: boolean) => void;
}

const ALERTS_MUTED_KEY = "cafm_alerts_muted_v1";

const StoreContext = createContext<Store | null>(null);

export function CafmStoreProvider({ children }: { children: React.ReactNode }) {
  const { activeSiteId, activePerson } = useSiteContext();
  return <ScopedStoreProvider key={activeSiteId} site={activeSiteId} person={activePerson}>{children}</ScopedStoreProvider>;
}

function ScopedStoreProvider({ children, site, person }: { children: React.ReactNode; site: SiteId; person: string }) {
  const [data, setData] = useState<DemoData>(() => scopeData(seedData(), site));
  const personRef = useRef(person);
  personRef.current = person;
  const actorIdRef = useRef(person);
  actorIdRef.current = resolveGovernanceActor(data, site, person)?.id ?? person;
  const cache = usePortalCache(site);
  const [ready, setReady] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  // V54 (Section 104): a permanently rejected push pauses saving until the user discards.
  const [stuckChange, setStuckChange] = useState<string | null>(null);
  const [alertsMuted, setAlertsMutedState] = useState(false);
  useEffect(() => { try { setAlertsMutedState(window.localStorage.getItem(ALERTS_MUTED_KEY) === "1"); } catch { /* private mode: alerts stay audible */ } }, []);
  const setAlertsMuted = (muted: boolean) => { setAlertsMutedState(muted); try { window.localStorage.setItem(ALERTS_MUTED_KEY, muted ? "1" : "0"); } catch { /* storage unavailable: session-only mute */ } };
  const revision = useRef(0);
  const acknowledged = useRef("");
  const current = useRef(data);
  const busy = useRef(false);
  const blocked = useRef(false);
  const connected = useRef(false);
  const initialized = useRef(false);
  const offlineEdits = useRef(false);
  const knownRevision = useRef(false);
  const dirtyWrIdsRef = useRef(new Set<string>());
  const dirtyFieldsRef = useRef(new Set<string>());
  const hasUnsavedUserEditsRef = useRef(false);
  const pendingActor = useRef<string | null>(null);
  const editVersion = useRef(0);
  const stuckRef = useRef(false);
  const conflictBackoff = useRef(new ConflictBackoff());
  const pushTimer = useRef<number | null>(null);
  const schedulePush = useRef<(delay?: number) => void>(() => {});
  const discarding = useRef(false);

  // Capture the data and its own synchronization metadata in the same turn,
  // before awaiting any browser I/O. Optimistic imports bypass this until ACK.
  function publish(value: DemoData) {
    if (discarding.current || isReloading(site)) return;
    const next = ensureFjSurveys(value);
    current.current = next;
    setData(next);
    return cache.persist(next, knownRevision.current ? revision.current : null, hasUnsavedUserEditsRef.current ? {
      revision: revision.current, userEdits: true, actorId: pendingActor.current,
      dirtyWrIds: [...dirtyWrIdsRef.current], dirtyFields: [...dirtyFieldsRef.current],
    } : null);
  }

  useEffect(() => {
    let active = true;
    async function initialize() {
      const local = await cache.restore();
      if (!active) return;
      let initial = local.data ?? current.current;
      revision.current = local.revision ?? 0;
      knownRevision.current = local.revision !== null;
      if (local.pending) {
        dirtyWrIdsRef.current = new Set(local.pending.dirtyWrIds);
        dirtyFieldsRef.current = new Set(local.pending.dirtyFields);
        hasUnsavedUserEditsRef.current = true;
        pendingActor.current = local.pending.actorId ?? actorIdRef.current;
      }
      try {
        const remote = await stateRequest(site, personRef.current, "GET");
        if (!active || isReloading(site)) return;
        if (remote.state !== null) {
          if (!remote.state || typeof remote.state !== "object" || !("workRequests" in remote.state) ||
              !Array.isArray(remote.state.workRequests)) throw new Error("Invalid server state.");
          const server = normalizeServerState(remote.state as DemoData, site);
          acknowledged.current = JSON.stringify(server);
          if (!local.pending) initial = server;
          else if (local.revision !== remote.revision) {
            initial = mergeUserEdits(initial, server, dirtyWrIdsRef.current, dirtyFieldsRef.current);
          }
        }
        revision.current = remote.revision;
        knownRevision.current = true;
        connected.current = true;
      } catch (error) {
        if (!active || isReloading(site)) return;
        setSyncError(error instanceof Error ? error.message : "Could not load server state.");
      }
      // Reading a draft in a second tab must not take ownership of it.
      // Only a server refresh or a rebase needs another write here.
      if (connected.current && (!local.pending || local.revision !== revision.current)) void publish(initial);
      else if (local.data) {
        current.current = ensureFjSurveys(initial);
        setData(current.current);
      }
      initialized.current = true;
      setReady(true);
    }
    void initialize();
    return () => { active = false; };
  }, [site]);

  useEffect(() => {
    if (!ready) return;
    let active = true;
    async function sync() {
      if (!active || !initialized.current || busy.current || blocked.current || discarding.current || isReloading(site)) return;
      busy.current = true;
      try {
        if (!connected.current) {
          // A recovered draft is not an acknowledged baseline for delta pushes.
          const known = knownRevision.current && acknowledged.current ? revision.current : undefined;
          const remote = await stateRequest(site, personRef.current, "GET", undefined, undefined, known);
          if (!active || discarding.current) return;
          if (remote.state !== null && (!remote.state || typeof remote.state !== "object" ||
              !("workRequests" in remote.state) || !Array.isArray(remote.state.workRequests))) {
            throw new Error("Invalid server state.");
          }
          const normalizedRemote = remote.state ? normalizeServerState(remote.state as DemoData, site) : null;
          const diverged = (hasUnsavedUserEditsRef.current && revision.current !== remote.revision) ||
            (offlineEdits.current && (!knownRevision.current || revision.current !== remote.revision));
          let recovered = current.current;
          if (diverged && normalizedRemote) {
            // Auto-heal + V133: no baseline on the rebase path - concurrent changes merge (server-wins Attachments union, dirty-WR kept), never throw.
            recovered = mergeUserEdits(current.current, normalizedRemote, dirtyWrIdsRef.current, dirtyFieldsRef.current);
          }
          revision.current = remote.revision;
          knownRevision.current = true;
          if (hasUnsavedUserEditsRef.current || offlineEdits.current) {
            // Stage C: an `unchanged` answer keeps the previous acknowledgment.
            acknowledged.current = normalizedRemote ? JSON.stringify(normalizedRemote) : acknowledged.current;
          } else if (normalizedRemote) {
            // Never drop locally created or edited WRs that the server does not have yet.
            const next = dirtyWrIdsRef.current.size
              ? ensureFjSurveys(scopeData(migrateWorkRequestIdsTo10Digits(mergeRemoteState(current.current, normalizedRemote, dirtyWrIdsRef.current)), site))
              : normalizedRemote;
            acknowledged.current = JSON.stringify(normalizedRemote);
            recovered = next;
          }
          connected.current = true;
          void publish(recovered);
        }
        const snapshot = ensureFjSurveys(migrateWorkRequestIdsTo10Digits(reconcileAssurance(current.current)));
        const sentVersion = editVersion.current;
        if (snapshot !== current.current) void publish(snapshot);
        let outgoing = snapshot;
        let serialized = JSON.stringify(outgoing);
        // V54 (Section 104): while an unsavable change is stuck, pushes and polls pause.
        if (hasUnsavedUserEditsRef.current && !stuckRef.current && serialized !== acknowledged.current) {
          // Merge newer server records before pushing so stale local copies never overwrite them.
          const latest = await stateRequest(site, personRef.current, "GET", undefined, undefined, knownRevision.current ? revision.current : undefined);
          const staleDraft = !sentVersion && !(await cache.canResumeDraft());
          if (!active || discarding.current) return;
          if (sentVersion !== editVersion.current) { schedulePush.current(); return; }
          if (staleDraft) {
            blocked.current = true;
            setSyncError("Another tab changed the recovered draft. Refresh this page before continuing.");
            return;
          }
          if (latest.state && latest.revision !== revision.current) {
            const remote = normalizeServerState(latest.state as DemoData, site);
            // V133 (Section 182): rebase merge without baseline - auto-heal, never throw here.
            outgoing = mergeUserEdits(snapshot, remote, dirtyWrIdsRef.current, dirtyFieldsRef.current);
            serialized = JSON.stringify(outgoing);
            revision.current = latest.revision;
            acknowledged.current = JSON.stringify(remote);
            if (current.current === snapshot) void publish(outgoing);
          }
          outgoing = scopeData(migrateWorkRequestIdsTo10Digits(outgoing), site);
          serialized = JSON.stringify(outgoing);
          const deltaBase: unknown = acknowledged.current ? JSON.parse(acknowledged.current) : null;
          // V134 (Section 183): field patches for dirty WRs only - no riders, KB-scale.
          const deltaPayload = deltaBase ? buildPatchDelta(deltaBase, outgoing, dirtyWrIdsRef.current) : null;
          const pushBody = deltaPayload ? { revision: revision.current, delta: deltaPayload } : { revision: revision.current, state: outgoing };
          const pushActor = pendingActor.current ?? personRef.current;
          const watch = pushStart(site, pushActor, revision.current, JSON.stringify(pushBody).length, deltaPayload ? [...Object.keys(deltaPayload.collections), "wrPatches"] : ["<full>"], deltaPayload ? (deltaPayload.wrPatches?.length ?? 0) + deltaPayload.workRequests.length : 0);
          let result: Awaited<ReturnType<typeof stateRequest>>;
          try {
            result = await stateRequest(site, pushActor, "POST", pushBody, pendingActor.current ?? actorIdRef.current);
          } catch (pushError) {
            pushFinish(watch);
            throw pushError;
          }
          const pushFrom = revision.current;
          try {
          revision.current = result.revision;
          if (!result.state || typeof result.state !== "object" || !("workRequests" in result.state) || !Array.isArray(result.state.workRequests)) {
            throw new Error("Server returned an invalid saved state.");
          }
          const savedState = normalizeServerState(result.state as DemoData, site);
          acknowledged.current = JSON.stringify(savedState);
          offlineEdits.current = false;
          const unchangedDuringSync = JSON.stringify(current.current) === serialized;
          const next = unchangedDuringSync ? savedState :
            mergeUserEdits(current.current, savedState, dirtyWrIdsRef.current, dirtyFieldsRef.current);
          const savedById = new Map(savedState.workRequests.map((wr) => [wr.WR_ID, wr]));
          const currentById = new Map(next.workRequests.map((wr) => [wr.WR_ID, wr]));
          for (const id of dirtyWrIdsRef.current) {
            if (JSON.stringify(currentById.get(id) ?? null) === JSON.stringify(savedById.get(id) ?? null)) dirtyWrIdsRef.current.delete(id);
          }
          if (sentVersion === editVersion.current) {
            hasUnsavedUserEditsRef.current = false;
            pendingActor.current = null;
            dirtyFieldsRef.current.clear();
            dirtyWrIdsRef.current.clear();
          }
          void publish(next);
          pushOk(watch, result.revision);
          } catch (processingError) {
            // V133: save landed but its response could not be processed - UNKNOWN: adopt nothing, re-read next sync, never re-push at the old base.
            pushFinish(watch);
            connected.current = false;
            syncLog("warn", "push response could not be processed after the server save; re-reading, not re-pushing", { site, actor: pushActor, from: pushFrom, to: result.revision, error: processingError instanceof Error ? processingError.message : String(processingError) });
            throw processingError;
          }
        } else {
          if (hasUnsavedUserEditsRef.current && serialized === acknowledged.current) {
            hasUnsavedUserEditsRef.current = false;
            pendingActor.current = null;
            dirtyFieldsRef.current.clear();
            dirtyWrIdsRef.current.clear();
            void publish(snapshot);
          }
          const known = knownRevision.current ? revision.current : undefined;
          let result = stuckRef.current ? null
            : await stateRequest(site, personRef.current, "GET", undefined, undefined, known, known);
          // V126 (Section 175): incomplete delta -> full GET; first load / out-of-window arrive with full state.
          if (result?.delta && !deltaIsComplete(result.delta)) {
            result = result.state ? { ...result, delta: undefined } : await stateRequest(site, personRef.current, "GET", undefined, undefined, known);
          }
          if (result?.unchanged) syncLog("debug", "poll unchanged", { revision: result.revision });
          if (result && !hasUnsavedUserEditsRef.current && result.revision !== revision.current && JSON.stringify(current.current) === serialized) {
            const isDelta = !!result.delta && deltaIsComplete(result.delta);
            const source = isDelta ? applyDeltaToState(current.current as unknown as Record<string, unknown>, result.delta as StateDelta) : result.state;
            if (!source || typeof source !== "object" || !("workRequests" in source) || !Array.isArray((source as DemoData).workRequests)) throw new Error("Invalid server state.");
            const next = normalizeServerState(source as DemoData, site);
            // V129 (Section 178): capture the pre-apply revision so the log line's from/to are honest.
            const fromRevision = revision.current;
            revision.current = result.revision;
            syncLog("info", isDelta ? "server revision changed, applying delta read" : "server state applied (full)", { from: fromRevision, to: result.revision, bytes: result.bytes, workRequests: next.workRequests.length, ...(isDelta ? { kinds: (result.delta as StateDelta).changedKinds, wrs: (result.delta as StateDelta).changedWrIds.length } : {}), liveWatch: liveWatchCount > 0 });
            acknowledged.current = JSON.stringify(next);
            if (active) void publish(next);
          }
        }
        if (active && !discarding.current) cache.retryFailedWrite();
        backoff.reset();
        conflictBackoff.current.reset();
        if (active) setSyncError(null);
      } catch (error) {
        if (isConflictError(error)) { // V132: jittered backoff + retry cap + one log line per conflict
          // V137.1: DB-rejected save (409 + SQLSTATE, no revision) or stale mid-save 409 >=2x = PERMANENT banner, no loop.
          const rejection = databaseRejectionReason(error) ?? staleSaveEscalation(error, conflictBackoff.current.attempts + 1);
          if (rejection) { stuckRef.current = true; if (active) { setSyncError(null); setStuckChange(rejection); } return; }
          const delay = conflictBackoff.current.next(revision.current, error); // V137: 409 body revision lands in the log line
          if (delay === null) {
            stuckRef.current = true;
            if (active) { setSyncError(null); setStuckChange("State sync kept conflicting; automatic pushes are paused. Reload from the server or discard the stuck changes."); }
            return;
          }
          // V133 (Section 182): rebase onto the fresh server revision; the re-read clears already-landed changes.
          const beforeRebase = editVersion.current;
          await applyConflictRebase({
            site, person: personRef.current, revision, knownRevision, current, acknowledged,
            stillCurrent: () => active && beforeRebase === editVersion.current && !discarding.current,
            dirtyWrIds: dirtyWrIdsRef, dirtyFields: dirtyFieldsRef, hasUnsaved: hasUnsavedUserEditsRef,
            pendingActor, publish, normalize: normalizeServerState,
          });
          await new Promise((resolve) => window.setTimeout(resolve, delay));
          connected.current = false;
          if (active) { setSyncError(null); schedulePush.current(0); }
          return;
        }
        const context = error instanceof StateRequestError ? ` (HTTP ${error.status}, site ${site})` : "";
        const message = error instanceof Error ? error.message : "State sync failed.";
        backoff.fail();
        syncLog("warn", "state sync failed", { operation: hasUnsavedUserEditsRef.current ? "push" : "poll", revision: revision.current, error: message + context });
        console.error("CAFM state sync failed", { site, person: personRef.current, actorId: actorIdRef.current, revision: revision.current, operation: hasUnsavedUserEditsRef.current ? "push" : "poll", pendingWorkRequests: [...dirtyWrIdsRef.current], pendingFields: [...dirtyFieldsRef.current], error, details: error instanceof StateRequestError ? error.details : undefined });
        // V54 (Section 104): a permanently rejected push shows the pause banner instead of retrying.
        if (hasUnsavedUserEditsRef.current && !stuckRef.current && permanentPushFailure(error)) {
          stuckRef.current = true;
          if (active) { setSyncError(null); setStuckChange(`${message}${context}`); }
          return;
        }
        if (active) setSyncError(`${message}${context}`);
      } finally {
        busy.current = false;
      }
    }
    void sync();
    // Debounced immediate push: a local mutation saves ~150ms later, not on the next poll tick.
    schedulePush.current = (delay = 150) => {
      if (pushTimer.current !== null) window.clearTimeout(pushTimer.current);
      pushTimer.current = window.setTimeout(() => {
        pushTimer.current = null;
        if (busy.current) { schedulePush.current(250); return; }
        void sync();
      }, delay);
    };
    const run = () => { if (document.visibilityState === "visible") void sync(); };
    // V116/V119: fast-path GET re-scheduled at 1000 ms in live-watch; jittered backoff on failures.
    const backoff = new PollBackoff();
    let pollTimer: number | null = null;
    const schedulePoll = () => { pollTimer = window.setTimeout(() => { run(); schedulePoll(); }, backoff.delay(liveWatchCount > 0)); };
    schedulePoll();
    window.addEventListener("focus", run);
    document.addEventListener("visibilitychange", run);
    return () => {
      active = false;
      schedulePush.current = () => {};
      if (pushTimer.current !== null) { window.clearTimeout(pushTimer.current); pushTimer.current = null; }
      if (pollTimer !== null) { window.clearTimeout(pollTimer); pollTimer = null; }
      window.removeEventListener("focus", run);
      document.removeEventListener("visibilitychange", run);
    };
  }, [ready, site]);

  // Complete the site-scoped discard before navigating. Old writers are
  // fenced out by the generation saved with the deletion.
  async function discardStuckChanges() {
    if (discarding.current) return;
    discarding.current = true;
    try {
      await clearPortalCache(site);
      cache.allowDiscard();
      window.location.reload();
    } catch (error) {
      discarding.current = false;
      console.warn("Could not discard the local copy.", error);
      setSyncError("The local copy could not be cleared. Please retry before reloading.");
    }
  }

  const commitSnapshot = async (expected: DemoData, next: DemoData, options?: { optimistic?: boolean; forceReset?: boolean; governanceProof?: GovernanceProof }) => {
    if (!connected.current || blocked.current || discarding.current || isReloading(site)) throw new Error("Sync is unavailable or has a conflict; resolve it before importing.");
    if (pendingActor.current && pendingActor.current !== actorIdRef.current) throw new Error("Wait for the previous person's pending changes to sync.");
    // If a background GET sync is in flight, wait for it (up to 5s) instead of failing immediately.
    const waitStart = Date.now();
    while (busy.current && Date.now() - waitStart < 5000) await new Promise((resolve) => window.setTimeout(resolve, 100));
    if (busy.current) throw new Error("Synchronization is in progress. Try again.");
    const before = JSON.stringify(expected);
    if (JSON.stringify(current.current) !== before) throw new Error("Data changed since preview. Run the dry-run again.");
    const optimistic = options?.optimistic === true;
    next = scopeData(migrateWorkRequestIdsTo10Digits(reconcileAssurance(migratePmState({ ...next, workRequests: next.workRequests.map((wr) => {
      const old = expected.workRequests.find((item) => item.WR_ID === wr.WR_ID && item.SiteId === wr.SiteId);
      return old && old !== wr ? logChecklistCorrections(old, wr, personRef.current, new Date().toISOString()) : wr;
    }) }))), site);
    const after = JSON.stringify(next);
    busy.current = true;
    let committed = false;
    if (optimistic) {
      current.current = next;
      setData(next);
    }
    try {
      // Stage B: explicit commits also push deltas once a server state is acknowledged (forceReset keeps full).
      const commitBase: unknown = !options?.forceReset && acknowledged.current ? JSON.parse(acknowledged.current) : null;
      const result = await stateRequest(site, personRef.current, "POST",
        commitBase
          ? { revision: revision.current, delta: buildSyncDelta(commitBase, next), ...(options?.governanceProof ? { governanceProof: options.governanceProof } : {}) }
          : { revision: revision.current, state: next, ...(options?.forceReset ? { forceReset: true } : {}), ...(options?.governanceProof ? { governanceProof: options.governanceProof } : {}) },
        actorIdRef.current);
      committed = true;
      revision.current = result.revision;
      if (!result.state || typeof result.state !== "object" || !("workRequests" in result.state) || !Array.isArray(result.state.workRequests)) throw new Error("Server returned an invalid saved state.");
      const savedState = normalizeServerState(result.state as DemoData, site);
      acknowledged.current = JSON.stringify(savedState);
      if (JSON.stringify(current.current) !== (optimistic ? after : before)) {
        blocked.current = true;
        throw new Error("Changes were saved on the server, but local data changed during the commit. Local edits were retained; resolve the conflict.");
      }
      dirtyWrIdsRef.current.clear();
      dirtyFieldsRef.current.clear();
      hasUnsavedUserEditsRef.current = false;
      pendingActor.current = null;
      await publish(savedState);
      setSyncError(null);
    } catch (error) {
      if (optimistic && !committed) {
        if (JSON.stringify(current.current) === after) {
          current.current = expected;
          setData(current.current);
        } else {
          blocked.current = true;
          setSyncError("The QA update could not be saved and local data changed during the request. Local edits were retained; resolve the conflict.");
        }
      }
      throw error;
    } finally {
      busy.current = false;
    }
  };

  const reset = () => {
    // V103 (Section 153): demo reset needs the build opt-in AND CAFM_ALLOW_DEMO_RESET=1.
    if (!demoResetEnabled) { setSyncError("Demo reset is disabled on this build."); return; }
    const secret = window.prompt("Type RESET to replace the site data with demo seed data:");
    if (secret !== "RESET") return;
    if (!window.confirm(`Replace saved demo data for ${site} with the Section 62 Visit #1 and 10-Year cycle seed? This cannot be undone.`)) return;
    const previous = current.current;
    const next = { ...scopeData(seedData(), site), mobileMutationIds: previous.mobileMutationIds };
    void commitSnapshot(previous, next, { forceReset: true }).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : "Reset failed.";
      const context = error instanceof StateRequestError ? ` (HTTP ${error.status}, site ${site})` : "";
      console.error("Could not reset demo data", { site, error, details: error instanceof StateRequestError ? error.details : undefined });
      setSyncError(`Reset failed: ${message}${context}`);
    });
  };

  // V93 (Section 143): discards local pending edits/cache for this site and reloads from the server state.
  const reloadFromServer = () => {
    if (!window.confirm(`Discard this browser's unsaved drafts and reload the saved state from the server? Unsaved changes in this tab will be lost.`)) return;
    void discardStuckChanges();
  };

  const setUserData: React.Dispatch<React.SetStateAction<DemoData>> = (update) => {
    if (discarding.current || isReloading(site)) return;
    if (blocked.current) {
      setSyncError("Changes are paused. Resolve the synchronization conflict before editing.");
      return;
    }
    if (pendingActor.current && pendingActor.current !== actorIdRef.current) {
      setSyncError("Wait for the previous person's pending changes to sync before editing.");
      return;
    }
    const previous = current.current;
    const updated = typeof update === "function" ? update(previous) : update;
    const next = prepareUserEdit(previous, updated, site, personRef.current, dirtyWrIdsRef.current, dirtyFieldsRef.current);
    pendingActor.current = actorIdRef.current;
    hasUnsavedUserEditsRef.current = true;
    editVersion.current++;
    if (!connected.current) offlineEdits.current = true;
    void publish(next);
    schedulePush.current();
  };
  return <StoreContext.Provider value={{ data, setData: setUserData, reset, reloadFromServer, commitSnapshot, alertsMuted, setAlertsMuted }}>
    {!alertsMuted && <>
      {stuckChange && <StuckChangeAlert message={stuckChange} onDiscard={discardStuckChanges} />}
      {!!data.pmMigrationNotes?.length && <details className="bg-amber-50 p-2 text-sm text-amber-900"><summary>PM assignment migration notes ({data.pmMigrationNotes.length})</summary>{data.pmMigrationNotes.map((note) => <p key={note}>{note}</p>)}</details>}
      {syncError && <div role="alert" className="bg-red-100 p-2 text-sm text-red-900"><span>State sync: {syncError}</span> <button type="button" onClick={() => setAlertsMuted(true)} className="ml-2 underline font-semibold">Hide alerts</button></div>}
      <SyncControlAlerts site={site} rooms={data.rooms} onHide={() => setAlertsMuted(true)} />
      {cache.warning && <div role="alert" className="bg-amber-100 p-2 text-sm text-amber-900"><span>{cache.warning}</span> <button type="button" onClick={() => setAlertsMuted(true)} className="ml-2 underline font-semibold">Hide alerts</button></div>}
    </>}
    {ready ? children : <div>Loading saved CAFM data...</div>}
  </StoreContext.Provider>;
}

export function useCafmStore() {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useCafmStore must be used within CafmStoreProvider");
  return store;
}
