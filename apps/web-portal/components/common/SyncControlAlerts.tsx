"use client";

// V127 (Section 176): the alert strip fed by the admin sync control. Renders
// the V125 room-conflict draft banner (moved here from cafm-store to keep that
// file under the module cap), the readonly maintenance banner, and the
// one-time "resynced by the administrator" notice left by the reload flow.
import React, { useEffect, useState, useSyncExternalStore } from "react";
import type { SiteId } from "@cafm/shared-schema";
import { useRoomConflictObserve } from "@/lib/room-identity-observe";
import type { RoomIdentityLike } from "@/lib/room-identity";
import { getSyncControl, readResyncNotice, subscribeSyncControl } from "@/lib/sync-control";

export function SyncControlAlerts({ site, rooms, onHide }: { site: SiteId; rooms: readonly RoomIdentityLike[]; onHide: () => void }) {
  const roomConflict = useRoomConflictObserve(rooms, site); // V125 Section 174 observe check
  const control = useSyncExternalStore(
    (listener) => subscribeSyncControl(site, listener),
    () => getSyncControl(site),
    () => getSyncControl(site),
  );
  const [resyncNotice, setResyncNotice] = useState<string | null>(null);
  useEffect(() => { setResyncNotice(readResyncNotice(site)); }, [site]);
  return <>
    {roomConflict && <div role="alert" className="bg-amber-100 p-2 text-sm text-amber-900"><span>Local draft: {roomConflict} The server rejects this state - fix the room code in Locations before saving.</span> <button type="button" onClick={onHide} className="ml-2 underline font-semibold">Hide alerts</button></div>}
    {control.mode === "readonly" && <div role="alert" className="bg-amber-100 p-2 text-sm text-amber-900"><span>Editing is paused by the administrator{control.message ? `: ${control.message}` : ""}. Reading and navigation continue; saving resumes when the pause is lifted.</span> <button type="button" onClick={onHide} className="ml-2 underline font-semibold">Hide alerts</button></div>}
    {resyncNotice && <div role="status" className="bg-emerald-100 p-2 text-sm text-emerald-900"><span>Resynced by the administrator ({resyncNotice}). This tab reloaded from the saved server state; unsaved drafts were discarded.</span> <button type="button" onClick={() => setResyncNotice(null)} className="ml-2 underline font-semibold">Dismiss</button></div>}
  </>;
}
