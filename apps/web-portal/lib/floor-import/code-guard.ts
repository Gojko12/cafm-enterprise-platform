import type { Room } from "@cafm/shared-schema";
import type { ImportCodeResolution } from "./types";

// V91 (Section 141) site-unique room code guard, moved verbatim from CadUpload
// into the shared import engine (V121): the database primary key is
// site + room code, so an imported code that already belongs to a room in
// another building, or on another floor of the same building, would silently
// block the whole save behind the masked 409 "State changed during save".
// Every conflicting code is prefixed with the building id tail
// ("02-Z" -> "Z-101") and the rename is reported back to the user.

export function resolveImportCodes(extractedCodes: readonly string[], siteRooms: readonly Room[], siteId: string, bl_id: string, levelName: string): ImportCodeResolution {
  const foreignCodes = new Set(
    siteRooms
      .filter((room) => room.SiteId === siteId && !(room.bl_id === bl_id && room.LevelName === levelName))
      .map((room) => room.RoomCode),
  );
  const buildingPrefix = (bl_id.split("-").pop() ?? bl_id).toUpperCase();
  const usedInImport = new Set<string>();
  const renamedCodes: string[] = [];
  const resolveCode = (code: string): string => {
    let finalCode = code;
    if (foreignCodes.has(finalCode)) {
      // Codes from these drawings often start with a dash ("-101");
      // drop it so the prefix does not double it up ("Z--101").
      const body = code.replace(/^-+/, "") || code;
      let candidate = `${buildingPrefix}-${body}`;
      let suffix = 2;
      while (foreignCodes.has(candidate) || usedInImport.has(candidate)) {
        candidate = `${buildingPrefix}-${body}_${suffix}`;
        suffix += 1;
      }
      finalCode = candidate;
      renamedCodes.push(`${code} -> ${finalCode}`);
    }
    usedInImport.add(finalCode);
    return finalCode;
  };
  const codeMap = new Map<string, string>();
  for (const code of extractedCodes) codeMap.set(code, resolveCode(code));
  return { codeMap, renamedCodes };
}
