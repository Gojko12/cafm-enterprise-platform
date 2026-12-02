export type Point = [number, number];

/**
 * V85 (Section 135): shared ring geometry for the DXF fallback parser.
 * Real CAD room outlines often touch themselves: a door notch is traced
 * out-and-back, an inner shaft is traced by touching its outline inline.
 * These helpers split such rings into simple loops so the rooms survive.
 */

/** Point-in-polygon (even-odd ray cast); boundary points count as outside. */
export function contains(ring: Point[], point: Point): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if ((yi > point[1]) !== (yj > point[1]) && point[0] < (xj - xi) * (point[1] - yi) / (yj - yi) + xi) {
      inside = !inside;
    }
  }
  return inside;
}

/** Shoelace area (absolute value). */
export function polygonArea(ring: Point[]): number {
  return Math.abs(ring.reduce((sum, point, index) => {
    const next = ring[(index + 1) % ring.length];
    return sum + point[0] * next[1] - next[0] * point[1];
  }, 0)) / 2;
}

/** True when any two non-adjacent edges of the ring cross or overlap. */
export function isSelfIntersecting(ring: Point[]): boolean {
  const orientation = (a: Point, b: Point, c: Point) =>
    (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
  const overlaps = (a: Point, b: Point, c: Point, d: Point) => {
    const abC = orientation(a, b, c);
    const abD = orientation(a, b, d);
    const cdA = orientation(c, d, a);
    const cdB = orientation(c, d, b);
    if (abC === 0 || abD === 0 || cdA === 0 || cdB === 0) {
      return Math.max(Math.min(a[0], b[0]), Math.min(c[0], d[0])) <= Math.min(Math.max(a[0], b[0]), Math.max(c[0], d[0])) &&
        Math.max(Math.min(a[1], b[1]), Math.min(c[1], d[1])) <= Math.min(Math.max(a[1], b[1]), Math.max(c[1], d[1]));
    }
    return (abC > 0) !== (abD > 0) && (cdA > 0) !== (cdB > 0);
  };
  for (let i = 0; i < ring.length; i++) {
    for (let j = i + 1; j < ring.length; j++) {
      if (j === i + 1 || (i === 0 && j === ring.length - 1)) continue;
      if (overlaps(ring[i], ring[(i + 1) % ring.length], ring[j], ring[(j + 1) % ring.length])) return true;
    }
  }
  return false;
}

/** Drop consecutive duplicate points (within eps) and a closing point equal to the first. */
export function dedupeRingPoints(ring: Point[], eps = 0.001): Point[] {
  const same = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < eps;
  const result: Point[] = [];
  for (const point of ring) {
    const last = result[result.length - 1];
    if (!last || !same(point, last)) result.push(point);
  }
  if (result.length > 1 && same(result[0], result[result.length - 1])) result.pop();
  return result;
}

/**
 * Split a ring at repeated vertices (within eps) into simple loops. Door
 * notches traced out-and-back and shafts traced inline become separate
 * loops; backtracked spikes fall out as degenerate loops the caller drops.
 */
export function splitAtRepeatedVertices(ring: Point[], eps = 0.001, depth = 0): Point[][] {
  if (depth > 40) return [ring];
  const same = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]) < eps;
  const points = ring.slice();
  if (points.length > 1 && same(points[0], points[points.length - 1])) points.pop();
  const n = points.length;
  if (n < 3) return [points];
  for (let i = 0; i < n; i++) {
    for (let j = i + 2; j < n; j++) {
      if (same(points[i], points[j])) {
        const loop1 = points.slice(i, j + 1);
        const loop2 = points.slice(j).concat(points.slice(0, i + 1));
        return splitAtRepeatedVertices(loop1, eps, depth + 1)
          .concat(splitAtRepeatedVertices(loop2, eps, depth + 1));
      }
    }
  }
  return [points];
}

/** Group simple loops: the largest loop of a cluster is the room, loops inside it are its holes. */
export function groupLoops(loops: Point[][]): { outer: Point[]; holes: Point[][] }[] {
  const sorted = [...loops].sort((a, b) => polygonArea(b) - polygonArea(a));
  const used = new Set<number>();
  const groups: { outer: Point[]; holes: Point[][] }[] = [];
  sorted.forEach((loop, i) => {
    if (used.has(i)) return;
    const holes: Point[][] = [];
    sorted.forEach((other, j) => {
      if (j === i || used.has(j)) return;
      if (polygonArea(other) < polygonArea(loop) && contains(loop, other[0])) {
        holes.push(other);
        used.add(j);
      }
    });
    groups.push({ outer: loop, holes });
  });
  return groups;
}

/**
 * V92 (Section 142): room labels must fit inside the room they name.
 * Returns the largest font size at which the label stays inside the room's
 * own outline (approximated by its bounding box); if that size would be
 * unreadably small, `fits` is false and the caller shows the label only
 * while the room is hovered, at the base size where a little overflow is
 * acceptable for a temporary label.
 */
export function fitRoomLabelFontSize(label: string, roomWidth: number, roomHeight: number, baseFontSize: number, lines = 1): { fontSize: number; fits: boolean } {
  const charAdvance = 0.62; // approximate advance of a digit/cap glyph, in em
  const margin = 0.85; // keep the label inside the outline
  const fit = Math.min(
    baseFontSize,
    (roomWidth * margin) / (charAdvance * Math.max(label.length, 1)),
    (roomHeight * margin) / (lines * 1.25),
  );
  const fits = fit >= baseFontSize * 0.45;
  return { fontSize: fits ? fit : baseFontSize, fits };
}
