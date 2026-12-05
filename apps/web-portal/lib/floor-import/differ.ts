import type { Room } from "@cafm/shared-schema";
import { resolveImportCodes } from "./code-guard";
import type { DiffChangedRoom, DiffMissingRoom, DiffNewRoom, FloorDiff, FloorSnapshot } from "./types";

// V121 (Section 170): snapshot vs CAFM diff for one (site, building, floor).

/** Area change tolerance: max(0.5 m2, 1% of the existing area). */
export const areaTolerance = (existingArea: number | undefined): number => Math.max(0.5, (existingArea ?? 0) * 0.01);

const normalizeName = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Compares a floor snapshot against the CAFM rooms of one floor and produces
 * the change set: new (in the drawing, not in CAFM), missing (in CAFM, not in
 * the drawing - always kept, only flagged by the apply step), changed (area
 * beyond tolerance or name differs). Also runs the V91 site-unique code guard.
 */
export function computeFloorDiff(snapshot: FloorSnapshot, siteRooms: readonly Room[], siteId: string, bl_id: string, levelName: string): FloorDiff {
  const resolution = resolveImportCodes(snapshot.rooms.map((room) => room.RoomCode), siteRooms, siteId, bl_id, levelName);
  const floorRooms = siteRooms.filter((room) => room.SiteId === siteId && room.bl_id === bl_id && room.LevelName === levelName);
  const byCode = new Map(floorRooms.map((room) => [room.RoomCode, room]));
  const newRooms: DiffNewRoom[] = [];
  const changedRooms: DiffChangedRoom[] = [];
  const drawnCodes = new Set<string>();
  for (const incoming of snapshot.rooms) {
    const code = resolution.codeMap.get(incoming.RoomCode) ?? incoming.RoomCode;
    drawnCodes.add(code);
    const existing = byCode.get(code);
    if (!existing) {
      newRooms.push({ incoming, code });
      continue;
    }
    // V123: BIM snapshots may carry no area - then only the name can trigger a change.
    const hasArea = typeof incoming.NetAreaM2 === "number" && typeof existing.NetAreaM2 === "number";
    const areaDelta = hasArea ? Math.abs((incoming.NetAreaM2 as number) - (existing.NetAreaM2 as number)) : 0;
    const nameChanged = existing.Name.trim().toLowerCase() !== incoming.Name.trim().toLowerCase();
    if ((hasArea && areaDelta > areaTolerance(existing.NetAreaM2)) || nameChanged) {
      changedRooms.push({ room: existing, incoming, code, areaDelta, nameChanged });
    }
  }
  const missingRooms: DiffMissingRoom[] = floorRooms
    .filter((room) => !drawnCodes.has(room.RoomCode))
    .map((room) => {
      const hint = newRooms.find((entry) => normalizeName(entry.incoming.Name) === normalizeName(room.Name));
      // Rename hint is display-only: a code disappeared while a similar-named
      // code appeared in the new set. It is NEVER auto-applied.
      return { room, renameHint: hint ? `${hint.code} "${hint.incoming.Name}"` : undefined };
    });
  return { newRooms, missingRooms, changedRooms, resolution };
}
