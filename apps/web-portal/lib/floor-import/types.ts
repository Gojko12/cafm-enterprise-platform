import type { GeoJSONPolygon, Room } from "@cafm/shared-schema";

// V121 (Section 170): the ONE floor-import diff engine (lib/floor-import/).
// A floor snapshot (rooms + desks of one drawing) is produced by a source
// (CAD/DXF today, IFC in V123) and compared against the CAFM rooms of one
// (site, building, floor); CAD and BIM are just two producers of the same
// snapshot, so the differ, the code guard and the apply planner are shared.

/**
 * One room as extracted from a plan source. CAD (DXF) always delivers area +
 * polygon; BIM (IFC, V123) delivers code/name and the area only when the model
 * carries a NetFloorArea quantity - both fields stay optional for that.
 */
export interface SnapshotRoom {
  RoomCode: string;
  Name: string;
  NetAreaM2?: number;
  Polygon?: GeoJSONPolygon;
}

/** One desk as extracted from a plan source. */
export interface SnapshotDesk {
  desk_id: string;
  desk_name?: string | null;
  room_code: string;
  center_x: number;
  center_y: number;
  width_m?: number | null;
  height_m?: number | null;
  desk_type: string;
  is_permanent: boolean;
}

/** A floor snapshot: the full room/desk content of one drawing, source-independent. */
export interface FloorSnapshot {
  rooms: SnapshotRoom[];
  desks: SnapshotDesk[];
  notes?: string[];
}

export interface ImportCodeResolution {
  /** Extracted code -> final site-unique code (V91 guard). */
  codeMap: Map<string, string>;
  renamedCodes: string[];
}

export interface DiffNewRoom {
  incoming: SnapshotRoom;
  /** Resolved (possibly prefixed) code the room will get. */
  code: string;
}

export interface DiffMissingRoom {
  room: Room;
  /** Display-only rename hint: a new room with a similar name appeared while this code disappeared. Never auto-applied. */
  renameHint?: string;
}

export interface DiffChangedRoom {
  room: Room;
  incoming: SnapshotRoom;
  code: string;
  areaDelta: number;
  nameChanged: boolean;
}

export interface FloorDiff {
  newRooms: DiffNewRoom[];
  missingRooms: DiffMissingRoom[];
  changedRooms: DiffChangedRoom[];
  resolution: ImportCodeResolution;
}

export interface ImportSummaryCounts {
  added: number;
  updated: number;
  flaggedMissing: number;
  desks: number;
}
