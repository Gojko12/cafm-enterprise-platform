import { fetchIfcBuffer, gunzipBytes } from "@/lib/ifc-cafm-bridge";
import { apiAuthHeaders } from "@/lib/api-auth";
import type { FloorSnapshot, SnapshotRoom } from "./types";

// V123 (Section 172): the BIM (IFC) snapshot producer for the SAME diff engine.
// No second IFC parser and no web-ifc WASM here: the STEP text is scanned
// directly (the V101 RoomRegistry approach, extended with storey containment
// and NetFloorArea quantities). Geometry (polygon) is not produced from IFC;
// area arrives only when the model carries the quantity. Model files: runtime
// uploads via /api/bim-models (IndexedDB-cached by the bridge), bundled models
// via /bim/<bl_id>.ifc.gz.

export interface IfcModelInfo {
  fileName: string;
  /** Empty for bundled models (served from public/, probed with HEAD). */
  updatedAt: string;
}

/** Probe where a building's IFC model lives: runtime upload first, bundled second. */
export async function fetchIfcModelInfo(siteId: string, bl_id: string): Promise<IfcModelInfo | null> {
  try {
    const res = await fetch(`/api/bim-models?${new URLSearchParams({ siteId, buildingId: bl_id })}`, { headers: apiAuthHeaders(), cache: "no-store" });
    if (res.ok) {
      const body: unknown = await res.json();
      const model = (body as { model?: { fileName?: string; updatedAt?: string } } | null)?.model;
      if (model?.fileName && model.updatedAt) return { fileName: model.fileName, updatedAt: model.updatedAt };
    }
  } catch { /* fall through to the bundled model */ }
  try {
    const res = await fetch(`/bim/${encodeURIComponent(bl_id)}.ifc.gz`, { method: "HEAD" });
    if (res.ok) return { fileName: `${bl_id}.ifc.gz`, updatedAt: "" };
  } catch { /* no model at all */ }
  return null;
}

/** Download and gunzip the model, returning the STEP text. Throws a clear error when no file is available. */
export async function fetchIfcModelText(siteId: string, bl_id: string, info: IfcModelInfo): Promise<string> {
  if (info.updatedAt) {
    const bytes = await fetchIfcBuffer(siteId, bl_id, info.updatedAt);
    return new TextDecoder().decode(bytes);
  }
  const res = await fetch(`/bim/${encodeURIComponent(bl_id)}.ifc.gz`);
  if (!res.ok) throw new Error(`No BIM model file available for ${bl_id} (looked in runtime uploads and /bim/).`);
  return new TextDecoder().decode(await gunzipBytes(new Uint8Array(await res.arrayBuffer())));
}

interface IfcEntity {
  id: number;
  type: string;
  attrs: string[];
}

/** Splits a STEP attribute list at top level (parens and quoted strings respected). */
const splitAttrs = (body: string): string[] => {
  const attrs: string[] = [];
  let depth = 0;
  let inString = false;
  let current = "";
  for (const ch of body) {
    if (inString) { current += ch; if (ch === "'") inString = false; continue; }
    if (ch === "'") { inString = true; current += ch; continue; }
    if (ch === "(") { depth += 1; current += ch; continue; }
    if (ch === ")") { depth -= 1; current += ch; continue; }
    if (ch === "," && depth === 0) { attrs.push(current.trim()); current = ""; continue; }
    current += ch;
  }
  if (current.trim()) attrs.push(current.trim());
  return attrs;
};

const entityOf = (line: string): IfcEntity | null => {
  const match = line.match(/^#(\d+)=([A-Z0-9]+)\((.*)\);?\s*$/);
  if (!match) return null;
  return { id: Number(match[1]), type: match[2], attrs: splitAttrs(match[3]) };
};

const unquote = (value: string | undefined): string => {
  const match = value?.match(/^'([^']*)'$/);
  return match ? match[1].trim() : "";
};

const refIds = (value: string | undefined): number[] =>
  value ? [...value.matchAll(/#(\d+)/g)].map((match) => Number(match[1])) : [];

const refId = (value: string | undefined): number | null => {
  const match = value?.match(/#(\d+)/);
  return match ? Number(match[1]) : null;
};

const numberOrUndefined = (value: string | undefined): number | undefined => {
  if (!value || value === "$" || value === "*" || value.startsWith("#") || value.startsWith("'")) return undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : undefined;
};

export interface IfcSpaceInfo {
  code: string;
  name: string;
  storeyName: string;
  netAreaM2?: number;
}

/**
 * Text-scan of the STEP file: IfcSpace (Name = room code, LongName/Description =
 * human name), IfcBuildingStorey names, IfcRelContainedInSpatialStructure
 * (space -> storey) and, when present, NetFloorArea via
 * IfcRelDefinesByProperties -> IfcPropertySet -> IfcPropertySingleValue ->
 * IfcQuantityArea.
 */
export function parseIfcModel(text: string): { storeys: string[]; spaces: IfcSpaceInfo[] } {
  const storeyNames = new Map<number, string>();
  const spaceLines = new Map<number, { code: string; name: string }>();
  const spaceStorey = new Map<number, number>();
  // Some exports relate spaces to their storey via IfcRelAggregates instead of
  // IfcRelContainedInSpatialStructure - collect both (relating object id per related id).
  const aggregates = new Map<number, number>();
  const relDefines = new Map<number, number[]>();
  const psetProps = new Map<number, number[]>();
  const propValues = new Map<number, { name: string; ref: number | null; direct?: number }>();
  const quantityValues = new Map<number, number>();
  for (const line of text.split("\n")) {
    const entity = entityOf(line);
    if (!entity) continue;
    if (entity.type === "IFCBUILDINGSTOREY") {
      storeyNames.set(entity.id, unquote(entity.attrs[2]) || `Storey ${entity.id}`);
    } else if (entity.type === "IFCSPACE") {
      const code = unquote(entity.attrs[2]);
      if (!code) continue;
      // IfcSpace attrs: GlobalId, OwnerHistory, Name, Description, ..., LongName at index 7.
      spaceLines.set(entity.id, { code, name: unquote(entity.attrs[3]) || unquote(entity.attrs[7]) || code });
    } else if (entity.type === "IFCRELCONTAINEDINSPATIALSTRUCTURE") {
      const storey = refId(entity.attrs[entity.attrs.length - 1]);
      const contained = refIds(entity.attrs.find((attr) => attr.startsWith("(")));
      if (storey != null) for (const id of contained) spaceStorey.set(id, storey);
    } else if (entity.type === "IFCRELAGGREGATES") {
      const relating = refId(entity.attrs[4]);
      const related = refIds(entity.attrs.find((attr) => attr.startsWith("(")));
      if (relating != null) for (const id of related) aggregates.set(id, relating);
    } else if (entity.type === "IFCRELDEFINESBYPROPERTIES") {
      const pset = refId(entity.attrs[entity.attrs.length - 1]);
      const objects = refIds(entity.attrs.find((attr) => attr.startsWith("(")));
      if (pset != null) for (const id of objects) relDefines.set(id, [...(relDefines.get(id) ?? []), pset]);
    } else if (entity.type === "IFCPROPERTYSET") {
      psetProps.set(entity.id, refIds(entity.attrs.find((attr) => attr.startsWith("("))));
    } else if (entity.type === "IFCPROPERTYSINGLEVALUE") {
      propValues.set(entity.id, { name: unquote(entity.attrs[0]), ref: refId(entity.attrs[4]), direct: numberOrUndefined(entity.attrs[4]) });
    } else if (entity.type === "IFCQUANTITYAREA") {
      const value = numberOrUndefined(entity.attrs[entity.attrs.length - 1]);
      if (value !== undefined) quantityValues.set(entity.id, value);
    }
  }
  const spaces: IfcSpaceInfo[] = [];
  for (const [id, space] of spaceLines) {
    const storeyId = spaceStorey.get(id) ?? aggregates.get(id);
    const storeyName = storeyId != null ? storeyNames.get(storeyId) ?? "" : "";
    let netAreaM2: number | undefined;
    for (const pset of relDefines.get(id) ?? []) {
      for (const prop of psetProps.get(pset) ?? []) {
        const pv = propValues.get(prop);
        if (!pv || pv.name !== "NetFloorArea") continue;
        const value = pv.ref != null ? quantityValues.get(pv.ref) : pv.direct;
        if (value !== undefined) { netAreaM2 = value; break; }
      }
      if (netAreaM2 !== undefined) break;
    }
    spaces.push({ code: space.code, name: space.name, storeyName, ...(netAreaM2 !== undefined ? { netAreaM2 } : {}) });
  }
  return { storeys: [...storeyNames.values()], spaces };
}

const normalize = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "");

/**
 * Produces the floor snapshot for one storey of an IFC model. `levelName` null
 * means the model has no storey containment - all spaces form one snapshot.
 */
export function produceIfcSnapshot(text: string, levelName: string | null): FloorSnapshot {
  const { storeys, spaces } = parseIfcModel(text);
  const target = levelName === null ? null : normalize(levelName);
  if (levelName !== null && storeys.length > 0 && !storeys.some((storey) => normalize(storey) === target)) {
    throw new Error(`The model has no storey matching floor "${levelName}" (storeys: ${storeys.join(", ")}).`);
  }
  const rooms: SnapshotRoom[] = spaces
    .filter((space) => target === null || normalize(space.storeyName) === target)
    .map((space) => ({
      RoomCode: space.code,
      Name: space.name,
      ...(space.netAreaM2 !== undefined ? { NetAreaM2: space.netAreaM2 } : {}),
    }));
  return {
    rooms,
    desks: [],
    notes: ["BIM (IFC) import: room codes and names come from IfcSpace entities; the model carries no desk data, so existing desks are kept."],
  };
}
