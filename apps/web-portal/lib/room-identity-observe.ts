import { useEffect } from "react";
import { duplicateRoomMessage, type RoomIdentityLike } from "./room-identity";

// V125 (Section 174): client observe hook - scans the rooms of one site for
// duplicate codes (impossible to save; the server rejects them with a readable
// 422) on every render of the store, logs loudly, and returns the message for
// the amber banner. Both save pushes and world applies flow through `data`.
export function useRoomConflictObserve(rooms: readonly RoomIdentityLike[], site: string): string | null {
  const conflict = duplicateRoomMessage(rooms, site);
  useEffect(() => { if (conflict) console.error("[cafm-rooms] duplicate room code in local state:", conflict); }, [conflict]);
  return conflict;
}
