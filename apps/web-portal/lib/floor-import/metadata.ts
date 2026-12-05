import type { Building, Floor } from "@cafm/shared-schema";

// V121 (Section 170): smart metadata defaults for the wizard's metadata step.
// File names like "02-Z_GroundFloor.dxf" preselect building + floor; the
// user can always change the picks. Display default only, never auto-applied.

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

const prettifyLevelToken = (token: string): string => token.replace(/([a-z0-9])([A-Z])/g, "$1 $2");

export function parsePlanFileName(fileName: string, buildings: readonly Building[], floors: readonly Floor[], siteId: string): { bl_id?: string; levelName?: string } {
  const base = fileName.replace(/\.[^.]+$/i, "");
  const tokens = base.split(/[_\-\s]+/).filter(Boolean);
  const building = buildings.find((entry) => entry.SiteId === siteId && tokens.some((token) => token.toLowerCase() === entry.bl_id.toLowerCase()));
  const levelToken = tokens.find((token) => !building || token.toLowerCase() !== building.bl_id.toLowerCase());
  if (!levelToken) return { bl_id: building?.bl_id };
  const floor = floors.find((entry) =>
    entry.SiteId === siteId && (!building || entry.bl_id === building.bl_id) && normalize(entry.LevelName) === normalize(levelToken));
  return { bl_id: building?.bl_id, levelName: floor?.LevelName ?? prettifyLevelToken(levelToken) };
}
