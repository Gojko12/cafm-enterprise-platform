import { contains, dedupeRingPoints, groupLoops, isSelfIntersecting, polygonArea, splitAtRepeatedVertices, type Point } from "./cad-geometry";

type Pair = { code: number; value: string };
type Entity = { type: string; fields: Pair[] };
type Segment = [Point, Point];

/**
 * V84 (Section 134): real-world CAD layer support. Architectural drawings
 * (AutoCAD Architecture, Revit exports, German/SI conventions) keep room
 * boundaries on layers like Q-SPCQ, A-AREA, RM-... and label rooms with
 * MTEXT. The old parser only accepted four hard-coded layers and TEXT
 * labels, so normal drawings found "no rooms". Now:
 * - boundary layers: known list + keyword match (room/raum/spc/area), and
 *   if nothing matches, auto-detect the polyline-richest suitable layer;
 * - closed means the DXF closed flag OR geometrically closed (<= 2 mm gap);
 * - labels: TEXT and MTEXT (code 3 chunks + 1), formatting stripped; a code
 *   may start with a dash (Revit basements use -101, -125 ...);
 * - unsuitable boundaries (open, bulged, huge, self-intersecting, zero area)
 *   are skipped and reported in `notes` instead of failing the whole file;
 * - duplicate room codes get a suffix instead of failing;
 * - second pass for drawings without room polylines (typical Revit export:
 *   walls as LINEs, rooms only as labels): build a planar graph from wall
 *   layers, close door-width gaps, walk the faces, keep faces that look
 *   like rooms and carry a room label.
 *
 * V85 (Section 135): real AutoCAD Architecture exports. Room outlines often
 * touch themselves (a door notch traced out-and-back, an inner shaft traced
 * inline), so rings are split at repeated vertices and nested loops become
 * holes (lib/cad-geometry.ts). The DXF unit header often lies (claims metres
 * while every coordinate is a millimetre), so the unit is auto-corrected
 * from the drawing size. Area texts like "24.52M2" are never room codes. A
 * room whose label sits stacked metres away from a tiny outline can claim
 * an unused code when its area matches the code's drawn area label.
 */

/** Layers that always count as room boundaries. */
const KNOWN_BOUNDARY_LAYERS = ["RM$", "A-AREA-BOUNDARY", "ROOM_POLYGONS", "BOUNDARIES", "Q-SPCQ", "A-AREA", "ROOMS", "ROOM", "RAUM"];
/** Keyword match for space/room/area layer naming conventions. */
const BOUNDARY_LAYER_PATTERN = /(^|[^A-Z0-9])(ROOM|RAUM|SPC|SPCS|AREA|RM)[-A-Z0-9_$]*$/i;

function isBoundaryLayer(layer: string): boolean {
  const name = layer.trim().toUpperCase();
  return KNOWN_BOUNDARY_LAYERS.includes(name) || BOUNDARY_LAYER_PATTERN.test(name);
}

/** Wall-like layers for the graph pass; annotation layers never carry walls. */
const WALL_LAYER_PATTERN = /(WALL|SITE|STRS|MBND|AREA|ROOM|RAUM|SPC|RM|FLOR|SLAB)/i;
const ANNOTATION_LAYER_PATTERN = /(ANNO|NOTE|IDEN|TEXT|DIM|HATCH|PATT|SYMB|TITLE|GRID|AXIS)/i;

function isWallLayer(layer: string): boolean {
  const name = layer.trim();
  return !ANNOTATION_LAYER_PATTERN.test(name) && WALL_LAYER_PATTERN.test(name);
}

/** Text value of a TEXT or MTEXT entity: code 3 chunks then code 1, formatting stripped. */
function labelText(entity: Entity): string {
  const raw = entity.fields
    .filter((item) => item.code === 3 || item.code === 1)
    .map((item) => item.value)
    .join("");
  return raw
    .replace(/\\[A-Za-z][^;\\]*;/g, "")
    .replace(/\\[Pp]/g, " ")
    .replace(/[{}]/g, "")
    .replace(/\\~/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/** A label usable as a room code: short, contains a digit, no spaces (areas like "11 m²" are not codes). */
function isCodeLike(text: string): boolean {
  return /^-?[A-Z0-9][A-Z0-9._-]{0,11}$/.test(text) && /\d/.test(text);
}

// ---------------------------------------------------------------------------
// Planar graph pass: rooms from wall lines when no room polylines exist.
// All coordinates are in metres at this point.
// ---------------------------------------------------------------------------

/** Node key with 0.1 mm resolution so T-junction splits land on shared nodes. */
function nodeKey(point: Point): string {
  return `${Math.round(point[0] * 10000)},${Math.round(point[1] * 10000)}`;
}

function dedupeSegments(segments: Segment[]): Segment[] {
  const seen = new Set<string>();
  return segments.filter(([a, b]) => {
    const ka = nodeKey(a);
    const kb = nodeKey(b);
    if (ka === kb) return false;
    const forward = `${ka}|${kb}`;
    const backward = `${kb}|${ka}`;
    if (seen.has(forward) || seen.has(backward)) return false;
    seen.add(forward);
    return true;
  });
}

/** Close collinear gaps up to 1.3 m: door openings and wall junctions, so rooms seal. */
function closeCollinearGaps(segments: Segment[]): Segment[] {
  const closures: Segment[] = [];
  const walk = (lines: Map<number, { lo: number; hi: number }[]>, make: (lo: number, hi: number, at: number) => Segment) => {
    for (const [at, intervals] of lines) {
      intervals.sort((a, b) => a.lo - b.lo);
      let covered = intervals[0].hi;
      for (let i = 1; i < intervals.length; i++) {
        const interval = intervals[i];
        if (interval.lo > covered + 0.02 && interval.lo - covered <= 1.3) {
          closures.push(make(covered, interval.lo, at));
        }
        if (interval.hi > covered) covered = interval.hi;
      }
    }
  };
  const horizontals = new Map<number, { lo: number; hi: number }[]>();
  const verticals = new Map<number, { lo: number; hi: number }[]>();
  for (const [a, b] of segments) {
    if (Math.abs(a[1] - b[1]) < 0.001 && Math.abs(a[0] - b[0]) > 0.001) {
      const at = Math.round(a[1] * 1000) / 1000;
      const list = horizontals.get(at) ?? [];
      list.push({ lo: Math.min(a[0], b[0]), hi: Math.max(a[0], b[0]) });
      horizontals.set(at, list);
    } else if (Math.abs(a[0] - b[0]) < 0.001 && Math.abs(a[1] - b[1]) > 0.001) {
      const at = Math.round(a[0] * 1000) / 1000;
      const list = verticals.get(at) ?? [];
      list.push({ lo: Math.min(a[1], b[1]), hi: Math.max(a[1], b[1]) });
      verticals.set(at, list);
    }
  }
  walk(horizontals, (lo, hi, at) => [[lo, at], [hi, at]]);
  walk(verticals, (lo, hi, at) => [[at, lo], [at, hi]]);
  return [...segments, ...closures];
}

function parameterOnSegment(point: Point, a: Point, b: Point): number | null {
  const vx = b[0] - a[0];
  const vy = b[1] - a[1];
  const lengthSquared = vx * vx + vy * vy;
  if (lengthSquared < 1e-12) return null;
  const cross = vx * (point[1] - a[1]) - vy * (point[0] - a[0]);
  if (Math.abs(cross) > Math.sqrt(lengthSquared) * 0.001) return null;
  const t = ((point[0] - a[0]) * vx + (point[1] - a[1]) * vy) / lengthSquared;
  return t > 1e-7 && t < 1 - 1e-7 ? t : null;
}

function segmentIntersection(a: Point, b: Point, c: Point, d: Point): Point | null {
  const rx = b[0] - a[0];
  const ry = b[1] - a[1];
  const sx = d[0] - c[0];
  const sy = d[1] - c[1];
  const denominator = rx * sy - ry * sx;
  if (Math.abs(denominator) < 1e-9) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / denominator;
  const u = ((c[0] - a[0]) * ry - (c[1] - a[1]) * rx) / denominator;
  if (t > 1e-7 && t < 1 - 1e-7 && u >= -1e-7 && u <= 1 + 1e-7) {
    return [a[0] + t * rx, a[1] + t * ry];
  }
  return null;
}

/** Split segments at crossings and T-junctions into atomic pieces. */
function splitSegments(segments: Segment[]): Segment[] {
  const splitParameters: number[][] = segments.map(() => []);
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    for (let j = 0; j < segments.length; j++) {
      if (i === j) continue;
      const [c, d] = segments[j];
      const crossing = segmentIntersection(a, b, c, d);
      if (crossing) {
        const t = parameterOnSegment(crossing, a, b);
        if (t !== null) splitParameters[i].push(t);
      }
      for (const endpoint of [c, d]) {
        const t = parameterOnSegment(endpoint, a, b);
        if (t !== null) splitParameters[i].push(t);
      }
    }
  }
  const pieces: Segment[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < segments.length; i++) {
    const [a, b] = segments[i];
    const stops = [0, ...new Set(splitParameters[i].filter((t) => Number.isFinite(t) && t > 1e-9 && t < 1 - 1e-9)), 1]
      .sort((x, y) => x - y);
    for (let s = 0; s + 1 < stops.length; s++) {
      const p1: Point = [a[0] + (b[0] - a[0]) * stops[s], a[1] + (b[1] - a[1]) * stops[s]];
      const p2: Point = [a[0] + (b[0] - a[0]) * stops[s + 1], a[1] + (b[1] - a[1]) * stops[s + 1]];
      const key1 = nodeKey(p1);
      const key2 = nodeKey(p2);
      if (key1 === key2) continue;
      const edgeKey = key1 < key2 ? `${key1}|${key2}` : `${key2}|${key1}`;
      if (seen.has(edgeKey)) continue;
      seen.add(edgeKey);
      pieces.push([p1, p2]);
    }
  }
  return pieces;
}

/** Walk every directed edge once; the face on its left is a closed ring (CCW = bounded). */
function walkFaces(pieces: Segment[]): Point[][] {
  const nodes = new Map<string, Point>();
  const nodeId = (point: Point) => {
    const key = nodeKey(point);
    if (!nodes.has(key)) nodes.set(key, point);
    return key;
  };
  const adjacency = new Map<string, { to: string; angle: number }[]>();
  for (const [a, b] of pieces) {
    const ia = nodeId(a);
    const ib = nodeId(b);
    const pa = nodes.get(ia) as Point;
    const pb = nodes.get(ib) as Point;
    if (!adjacency.has(ia)) adjacency.set(ia, []);
    if (!adjacency.has(ib)) adjacency.set(ib, []);
    (adjacency.get(ia) as { to: string; angle: number }[]).push({ to: ib, angle: Math.atan2(pb[1] - pa[1], pb[0] - pa[0]) });
    (adjacency.get(ib) as { to: string; angle: number }[]).push({ to: ia, angle: Math.atan2(pa[1] - pb[1], pa[0] - pb[0]) });
  }
  const normalize = (angle: number) => {
    let result = angle;
    while (result < 0) result += 2 * Math.PI;
    while (result >= 2 * Math.PI) result -= 2 * Math.PI;
    return result;
  };
  const faces: Point[][] = [];
  const used = new Set<string>();
  for (const [a, b] of pieces) {
    for (const [start, next] of [[a, b], [b, a]] as Segment[]) {
      const startKey = nodeId(start);
      const nextKey = nodeId(next);
      if (used.has(`${startKey}>${nextKey}`)) continue;
      let currentKey = startKey;
      let nextNode = nextKey;
      const ring: Point[] = [];
      let closed = false;
      for (let guard = 0; guard < 20000; guard++) {
        used.add(`${currentKey}>${nextNode}`);
        ring.push(nodes.get(currentKey) as Point);
        const from = nodes.get(currentKey) as Point;
        const to = nodes.get(nextNode) as Point;
        const reverseAngle = Math.atan2(from[1] - to[1], from[0] - to[0]);
        const outgoing = adjacency.get(nextNode) ?? [];
        let best: { to: string; delta: number } | null = null;
        for (const edge of outgoing) {
          if (edge.to === currentKey && outgoing.length > 1) continue;
          const delta = normalize(reverseAngle - edge.angle);
          if (!best || delta < best.delta) best = { to: edge.to, delta };
        }
        if (!best) break;
        currentKey = nextNode;
        nextNode = best.to;
        if (currentKey === startKey && nextNode === nextKey) {
          closed = true;
          break;
        }
      }
      if (closed && ring.length > 2) faces.push(ring);
    }
  }
  return faces;
}

function distanceToRing(ring: Point[], point: Point): number {
  let best = Infinity;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[j];
    const b = ring[i];
    const vx = b[0] - a[0];
    const vy = b[1] - a[1];
    const t = Math.max(0, Math.min(1, ((point[0] - a[0]) * vx + (point[1] - a[1]) * vy) / (vx * vx + vy * vy || 1)));
    best = Math.min(best, Math.hypot(a[0] + vx * t - point[0], a[1] + vy * t - point[1]));
  }
  return best;
}

/** Faces that plausibly are rooms: bounded, room-sized, not thin wall/corridor channels. */
function roomLikeFaces(faces: Point[][]): { ring: Point[]; area: number }[] {
  const result: { ring: Point[]; area: number }[] = [];
  for (const ring of faces) {
    let signed = 0;
    for (let i = 0; i < ring.length; i++) {
      const next = ring[(i + 1) % ring.length];
      signed += ring[i][0] * next[1] - next[0] * ring[i][1];
    }
    if (signed <= 0) continue;
    const area = signed / 2;
    if (area < 1 || area > 5000) continue;
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const [x, y] of ring) {
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x > maxX) maxX = x;
      if (y > maxY) maxY = y;
    }
    const width = maxX - minX;
    const height = maxY - minY;
    if (Math.min(width, height) < 0.5) continue;
    if (Math.max(width, height) / Math.min(width, height) > 8) continue;
    result.push({ ring, area });
  }
  return result;
}

export function extractSimpleDxf(bytes: Buffer) {
  const text = bytes.toString("utf8");
  if (text.includes("\0")) throw new Error("Binary DXF is not supported by the fallback parser.");
  const lines = text.split(/\r?\n/);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) throw new Error("Invalid ASCII DXF group code.");
    pairs.push({ code, value: lines[i + 1].trim() });
  }
  const unitsIndex = pairs.findIndex((pair) => pair.code === 9 && pair.value === "$INSUNITS");
  const units = unitsIndex >= 0 ? Number(pairs[unitsIndex + 1]?.value) : 0;
  let scale = new Map([[2, 0.3048], [4, 0.001], [5, 0.01], [6, 1]]).get(units);
  if (!scale) throw new Error("DXF drawing units are missing or unsupported.");
  const entities: Entity[] = [];
  let inEntities = false;
  for (let i = 0; i < pairs.length; i++) {
    if (pairs[i].code === 0 && pairs[i].value === "SECTION" && pairs[i + 1]?.value === "ENTITIES") inEntities = true;
    else if (pairs[i].code === 0 && pairs[i].value === "ENDSEC") inEntities = false;
    else if (inEntities && pairs[i].code === 0 && pairs[i].value !== "SECTION") {
      const entity: Entity = { type: pairs[i].value, fields: [] };
      while (i + 1 < pairs.length && pairs[i + 1].code !== 0) entity.fields.push(pairs[++i]);
      entities.push(entity);
    }
  }
  const field = (entity: Entity, code: number) => entity.fields.find((item) => item.code === code)?.value;
  const notes: string[] = [];

  // The unit header often lies (an AutoCAD drawing can claim metres while every
  // coordinate is a millimetre number). Sanity-check it against the drawing size
  // and fall back to a unit that makes the size plausible.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const entity of entities) {
    for (const item of entity.fields) {
      const value = Number(item.value);
      if (!Number.isFinite(value)) continue;
      if (item.code === 10 || item.code === 11) { if (value < minX) minX = value; if (value > maxX) maxX = value; }
      if (item.code === 20 || item.code === 21) { if (value < minY) minY = value; if (value > maxY) maxY = value; }
    }
  }
  if (Number.isFinite(minX) && Number.isFinite(maxX) && maxX > minX) {
    const span = Math.max(maxX - minX, maxY - minY);
    const plausible = (candidate: number) => span * candidate >= 0.5 && span * candidate <= 3000;
    const unitNames: Record<number, string> = { 1: "inches", 2: "feet", 4: "millimetres", 5: "centimetres", 6: "metres" };
    if (!plausible(scale)) {
      const alternative = ([[4, 0.001], [5, 0.01], [2, 0.3048], [1, 0.0254], [6, 1]] as [number, number][])
        .find(([, candidate]) => plausible(candidate));
      if (alternative) {
        scale = alternative[1];
        notes.push(`DXF header says ${unitNames[units] ?? `unit ${units}`} but the drawing spans ${(span * scale).toFixed(1)} m; treating coordinates as ${unitNames[alternative[0]]}.`);
      }
    }
  }

  // Labels: room numbers/names as TEXT or MTEXT on any layer.
  const labels = entities
    .filter((entity) => entity.type === "TEXT" || entity.type === "MTEXT")
    .map((entity) => ({
      text: labelText(entity),
      point: [Number(field(entity, 10)) * scale, Number(field(entity, 20)) * scale] as Point,
    }))
    .filter((label) => Number.isFinite(label.point[0]) && Number.isFinite(label.point[1]));
  const isAreaText = (text: string) => /^\d+([.,]\d+)?M2$/.test(text);
  const codeLabels = labels.filter((label) => isCodeLike(label.text) && !isAreaText(label.text));
  const areaLabels = labels
    .filter((label) => isAreaText(label.text))
    .map((label) => ({ point: label.point, value: Number(label.text.replace(/M2$/, "").replace(",", ".")) }))
    .filter((label) => Number.isFinite(label.value));

  // Polyline inventory per layer (for detection and for a helpful error message).
  const polylinesByLayer = new Map<string, Entity[]>();
  for (const entity of entities) {
    if (entity.type !== "LWPOLYLINE") continue;
    const layer = field(entity, 8) ?? "0";
    const list = polylinesByLayer.get(layer);
    if (list) list.push(entity);
    else polylinesByLayer.set(layer, [entity]);
  }

  // Boundary layer selection: explicit matches first, auto-detect as fallback.
  const matchedLayers = [...polylinesByLayer.keys()].filter(isBoundaryLayer);
  let boundaryLayers = matchedLayers;
  if (!boundaryLayers.length) {
    const richest = [...polylinesByLayer.entries()].sort((a, b) => b[1].length - a[1].length)[0];
    if (richest && richest[1].length >= 3) {
      boundaryLayers = [richest[0]];
      notes.push(`Room boundaries auto-detected on layer "${richest[0]}" (${richest[1].length} polylines).`);
    }
  }
  const boundaries = boundaryLayers.flatMap((layer) => polylinesByLayer.get(layer) ?? []);

  type Room = { RoomCode: string; Name: string; NetAreaM2: number; Polygon: { type: "Polygon"; coordinates: Point[][] } };
  const rooms: Room[] = [];
  const usedCodes = new Set<string>();
  let autoIndex = 0;
  const addRoom = (RoomCode: string, area: number, ring: Point[]) => {
    let code = RoomCode || `ROOM-${String(++autoIndex).padStart(3, "0")}`;
    let suffix = 2;
    const base = code;
    while (usedCodes.has(code)) code = `${base}-${suffix++}`;
    usedCodes.add(code);
    const closed = [...ring, ring[0]];
    rooms.push({ RoomCode: code, Name: code, NetAreaM2: Math.round(area * 100) / 100, Polygon: { type: "Polygon", coordinates: [closed] } });
  };
  const skip = (reason: string) => {
    notes.push(reason);
  };

  // Pass 1: closed room polylines on boundary layers. Rings that touch
  // themselves (door notches, inline shafts) are split into simple loops;
  // the largest loop is the room, loops inside it are holes (their area is
  // subtracted and labels inside them do not match).
  type Pending = { code: string | null; area: number; ring: Point[] };
  const pending: Pending[] = [];
  for (const entity of boundaries) {
    const xs = entity.fields.filter((item) => item.code === 10).map((item) => Number(item.value) * scale);
    const ys = entity.fields.filter((item) => item.code === 20).map((item) => Number(item.value) * scale);
    if (xs.length < 3 || xs.length !== ys.length || !xs.every(Number.isFinite) || !ys.every(Number.isFinite)) {
      skip("A boundary with fewer than 3 valid points was skipped.");
      continue;
    }
    if (xs.length > 2000) {
      skip("A boundary with more than 2000 points was skipped.");
      continue;
    }
    if (entity.fields.some((item) => item.code === 42 && Number(item.value) !== 0)) {
      skip("A curved boundary was skipped (straighten it or use the sample generator).");
      continue;
    }
    const closed = (Number(field(entity, 70) ?? 0) & 1) === 1;
    const ring = dedupeRingPoints(xs.map((x, i) => [x, ys[i]] as Point));
    const gap = ring.length > 2 ? Math.hypot(ring[0][0] - ring[ring.length - 1][0], ring[0][1] - ring[ring.length - 1][1]) : 0;
    if (!closed && gap > 0.002) {
      skip("An open boundary was skipped (room outlines must be closed).");
      continue;
    }
    const loops = splitAtRepeatedVertices(ring).filter((loop) => loop.length >= 3 && polygonArea(loop) >= 0.001);
    if (!loops.length) {
      skip("A boundary with zero area was skipped.");
      continue;
    }
    for (const group of groupLoops(loops)) {
      if (isSelfIntersecting(group.outer)) {
        skip("A self-intersecting boundary was skipped.");
        continue;
      }
      const area = polygonArea(group.outer) - group.holes.reduce((sum, hole) => sum + polygonArea(hole), 0);
      if (!area) {
        skip("A boundary with zero area was skipped.");
        continue;
      }
      const matched = codeLabels.find((label) =>
        contains(group.outer, label.point) && !group.holes.some((hole) => contains(hole, label.point)));
      pending.push({ code: matched?.text ?? null, area, ring: group.outer });
    }
  }

  // Rooms without an enclosed code label: shaft annotations are often stacked
  // metres away from their tiny outlines, so containment cannot pair them.
  // Such a room claims an unused code when its area matches the code's own
  // drawn area label (e.g. "0.09M2" beside "S141").
  if (pending.length) {
    const claimed = new Set(pending.map((item) => item.code).filter((code): code is string => Boolean(code)));
    for (const item of pending) {
      if (item.code) continue;
      const candidates = codeLabels
        .filter((label) => !claimed.has(label.text))
        .filter((label) => {
          const drawn = areaLabels
            .map((area) => ({ area, d: Math.hypot(area.point[0] - label.point[0], area.point[1] - label.point[1]) }))
            .sort((a, b) => a.d - b.d)[0];
          return drawn && Math.abs(drawn.area.value - item.area) <= Math.max(0.02, drawn.area.value * 0.02);
        });
      if (candidates.length === 1) {
        item.code = candidates[0].text;
        claimed.add(candidates[0].text);
        notes.push(`Room code ${item.code} was assigned by area match (${item.area.toFixed(2)} m2): its label sits away from the outline.`);
      }
    }
    for (const item of pending) addRoom(item.code ?? "", item.area, item.ring);
    const usedNow = new Set(pending.map((item) => item.code).filter((code): code is string => Boolean(code)));
    const missing = [...new Set(codeLabels.filter((label) => !usedNow.has(label.text)).map((label) => label.text))];
    if (missing.length) skip(`No room outline was found for: ${missing.join(", ")}.`);
  }

  // Pass 2: no room polylines found; derive rooms from the wall graph instead.
  if (!rooms.length) {
    const segments: Segment[] = [];
    const wallLayers = new Set<string>();
    for (const entity of entities) {
      const layer = field(entity, 8) ?? "0";
      if (entity.type === "LINE" && isWallLayer(layer)) {
        const x1 = Number(field(entity, 10)) * scale;
        const y1 = Number(field(entity, 20)) * scale;
        const x2 = Number(field(entity, 11)) * scale;
        const y2 = Number(field(entity, 21)) * scale;
        if ([x1, y1, x2, y2].every(Number.isFinite)) {
          segments.push([[x1, y1], [x2, y2]]);
          wallLayers.add(layer);
        }
      } else if (entity.type === "LWPOLYLINE" && isWallLayer(layer)) {
        const xs = entity.fields.filter((item) => item.code === 10).map((item) => Number(item.value) * scale);
        const ys = entity.fields.filter((item) => item.code === 20).map((item) => Number(item.value) * scale);
        const closed = (Number(field(entity, 70) ?? 0) & 1) === 1;
        for (let i = 0; i + 1 < xs.length; i++) segments.push([[xs[i], ys[i]], [xs[i + 1], ys[i + 1]]]);
        if (closed && xs.length > 2) segments.push([[xs[xs.length - 1], ys[ys.length - 1]], [xs[0], ys[0]]]);
        wallLayers.add(layer);
      }
    }
    if (segments.length >= 6 && segments.length <= 4000) {
      const deduped = dedupeSegments(closeCollinearGaps(dedupeSegments(segments)));
      const faces = roomLikeFaces(walkFaces(splitSegments(deduped)));
      if (faces.length) {
        notes.push(`Room outlines derived from wall layers: ${[...wallLayers].slice(0, 6).join(", ")}.`);
        const claimed = new Set<number>();
        const assign = new Map<number, string>();
        const nearestInfo = new Map<number, number>();
        for (const label of codeLabels) {
          let best = -1;
          for (let i = 0; i < faces.length; i++) {
            if (claimed.has(i)) continue;
            if (contains(faces[i].ring, label.point) && (best < 0 || faces[i].area < faces[best].area)) best = i;
          }
          if (best >= 0) {
            claimed.add(best);
            assign.set(best, label.text);
            continue;
          }
          let near: { i: number; d: number } | null = null;
          for (let i = 0; i < faces.length; i++) {
            if (claimed.has(i)) continue;
            const d = distanceToRing(faces[i].ring, label.point);
            if (d < 0.9 && (!near || d < near.d)) near = { i, d };
          }
          if (near) {
            claimed.add(near.i);
            assign.set(near.i, label.text);
            nearestInfo.set(near.i, near.d);
          }
        }
        for (let i = 0; i < faces.length; i++) {
          const code = assign.get(i);
          if (!code) continue;
          if (nearestInfo.has(i)) notes.push(`Room ${code} matched the outline nearest to its label (${Math.round((nearestInfo.get(i) as number) * 1000)} mm).`);
          addRoom(code, faces[i].area, faces[i].ring);
        }
        const matchedCodes = new Set([...assign.values()]);
        for (const label of codeLabels) {
          if (!matchedCodes.has(label.text)) skip(`Room label "${label.text}" had no closed outline and was skipped.`);
        }
      }
    } else if (segments.length > 4000) {
      skip("Wall graph has more than 4000 lines; room derivation from walls was skipped.");
    }
  }

  if (!rooms.length) {
    const inventory = [...polylinesByLayer.entries()].sort((a, b) => b[1].length - a[1].length)
      .slice(0, 6).map(([layer, list]) => `${layer} (${list.length})`).join(", ");
    throw new Error(
      inventory
        ? `No room boundaries found. The drawing has polylines on: ${inventory}. Keep room outlines on a layer whose name contains ROOM, AREA, SPC or RAUM (e.g. Q-SPCQ), or draw walls as lines on WALL layers so rooms can be derived from them.`
        : "No room boundaries found: the drawing has neither room polylines nor walls on recognizable layers. Export the floor plan with room outlines as polylines, or with walls as lines.",
    );
  }
  return {
    rooms,
    geojson: { type: "FeatureCollection", features: rooms.map((room) => ({
      type: "Feature", properties: { room_code: room.RoomCode, net_area_m2: room.NetAreaM2 }, geometry: room.Polygon,
    })) },
    desks: [],
    unmatchedDesks: [],
    units,
    engine: "typescript-fallback",
    notes,
  };
}
