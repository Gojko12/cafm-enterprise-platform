// V125 (Section 174): room identity law - room codes are unique per SITE
// (database PK rooms_pkey is (site_id, room_code)), even though the UI thinks of
// rooms as building + floor + code. One shared formatter + scanner, used by the
// route guard, the DB-error translator, the location editor, the import engine
// and the client observe check, so every layer says the exact same readable
// thing instead of surfacing a raw rooms_pkey 500.

export interface RoomIdentityLike {
  [key: string]: unknown;
  SiteId?: unknown;
  bl_id?: unknown;
  LevelName?: unknown;
  RoomCode?: unknown;
}

export function roomCodeConflictMessage(code: string, first: { bl_id?: unknown; LevelName?: unknown; Name?: unknown }, second: { bl_id?: unknown; LevelName?: unknown; Name?: unknown }): string {
  // V129 (Section 178): when both rooms sit on the same floor, do not repeat the
  // same location twice - say the code is already used by another room on this floor.
  const firstLocation = `${String(first.bl_id)} / ${String(first.LevelName)}`;
  const secondLocation = `${String(second.bl_id)} / ${String(second.LevelName)}`;
  if (firstLocation === secondLocation) {
    const otherName = second.Name !== undefined && String(second.Name) ? ` ("${String(second.Name)}")` : "";
    return `Room code ${code} is already used by another room on ${firstLocation}${otherName}; room codes must be unique across the whole site.`;
  }
  return `Room code ${code} is used both in ${firstLocation} and in ${secondLocation}; room codes must be unique across the whole site.`;
}

/**
 * First duplicate room code within one site (siteId optional = all rows are
 * already one site), as the readable conflict message; null when clean.
 */
export function duplicateRoomMessage(rooms: readonly RoomIdentityLike[], siteId?: string): string | null {
  const seen = new Map<string, { bl_id?: unknown; LevelName?: unknown }>();
  for (const room of rooms) {
    if (siteId !== undefined && String(room.SiteId ?? "") !== siteId) continue;
    const code = String(room.RoomCode ?? "");
    if (!code) continue;
    const existing = seen.get(code);
    if (existing) return roomCodeConflictMessage(code, existing, room);
    seen.set(code, room);
  }
  return null;
}

/**
 * Translates a PostgREST/Postgres error whose body mentions rooms_pkey into the
 * same readable message, extracting the duplicate code from the
 * `Key (site_id, room_code)=(...)` detail when possible and locating both rooms
 * in the state that was about to be saved. Null when the error is not rooms_pkey.
 */
export function roomsPkeyConflictMessage(error: unknown, rooms: readonly RoomIdentityLike[] | undefined): string | null {
  const body = error instanceof Error && "body" in error && typeof (error as { body?: unknown }).body === "string" ? (error as { body: string }).body : "";
  const text = `${error instanceof Error ? error.message : String(error)} ${body}`;
  if (!text.includes("rooms_pkey")) return null;
  const match = text.match(/\(site_id,\s*room_code\)=\(([^,]+),\s*([^)]+)\)/);
  const code = match ? match[2].trim() : undefined;
  if (code && rooms) {
    const involved = rooms.filter((room) => String(room.RoomCode ?? "") === code);
    if (involved.length >= 2) return roomCodeConflictMessage(code, involved[0], involved[1]);
  }
  return `Room code ${code ?? "(unknown)"} is already used in another building or floor of this site; room codes must be unique across the whole site. (Database constraint rooms_pkey.)`;
}
