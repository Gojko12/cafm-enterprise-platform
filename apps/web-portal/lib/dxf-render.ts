// V83 (Section 133): dependency-free ASCII DXF renderer for the CAD plan
// layer. Parses the drawing in the browser (no server software, works the
// same locally and on Render, the same zero-dependency style as the V80
// Excel generator) and emits SVG markup in METRES with the y-up coordinate
// convention the room polygons use (the DXF extraction parsers scale DXF
// units to metres and keep y up, so a drawing rendered through here lines
// up with rooms extracted from the same file exactly, by construction).
// Entity coverage is the set architectural 2D plans actually use: LINE,
// LWPOLYLINE, POLYLINE (+VERTEX runs), CIRCLE, ARC, ELLIPSE, TEXT, MTEXT,
// SOLID, LEADER, SPLINE (approximated through its control points) and
// INSERT (blocks, nested up to 4 levels, with insertion point, scale and
// rotation). Curves are sampled as polylines, which keeps every entity
// transform-safe. Anything else is skipped and REPORTED, never fatal: the
// caller shows the counts so the user knows what was not drawn instead of
// staring at an error.

export interface DxfPlanRender {
  svg: string;
  minX: number; minY: number; maxX: number; maxY: number;
  unitName: string;
  entityCount: number;
  skipped: { type: string; count: number }[];
}

interface Pair { code: number; value: string }
interface Entity { type: string; pairs: Pair[] }
interface Matrix { a: number; b: number; c: number; d: number; e: number; f: number }
interface Point { x: number; y: number }

const UNIT_FACTORS: Record<number, { factor: number; name: string }> = {
  1: { factor: 0.0254, name: "inches" },
  2: { factor: 0.3048, name: "feet" },
  4: { factor: 0.001, name: "millimetres" },
  5: { factor: 0.01, name: "centimetres" },
  6: { factor: 1, name: "metres" },
};

// ACI palette (the colours AutoCAD assigns to layer colour indices 1-9).
const ACI = new Map([
  [1, "#ff0000"], [2, "#ffff00"], [3, "#00ff00"], [4, "#00ffff"], [5, "#0000ff"],
  [6, "#ff00ff"], [7, "#444444"], [8, "#808080"], [9, "#c0c0c0"],
]);

const IDENTITY: Matrix = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };
const STROKE_WIDTH = 0.03; // metres; thin at full-floor view, clear when zoomed in

function parsePairs(text: string): Pair[] {
  if (text.slice(0, 20).startsWith("AutoCAD Binary DXF")) {
    throw new Error("This is a binary DXF. In your CAD program re-save it as ASCII DXF (Save As, DXF file type, ASCII format) and upload again.");
  }
  const lines = text.split(/\r\n|\r|\n/);
  const pairs: Pair[] = [];
  for (let i = 0; i + 1 < lines.length; i += 2) {
    const code = Number(lines[i].trim());
    if (!Number.isInteger(code)) continue;
    pairs.push({ code, value: lines[i + 1] });
  }
  return pairs;
}

function multiply(m: Matrix, n: Matrix): Matrix {
  return {
    a: m.a * n.a + m.c * n.b, b: m.b * n.a + m.d * n.b,
    c: m.a * n.c + m.c * n.d, d: m.b * n.c + m.d * n.d,
    e: m.a * n.e + m.c * n.f + m.e, f: m.b * n.e + m.d * n.f + m.f,
  };
}

function apply(m: Matrix, point: Point): Point {
  return { x: m.a * point.x + m.c * point.y + m.e, y: m.b * point.x + m.d * point.y + m.f };
}

function field(entity: Entity, code: number, index = 0): string | undefined {
  let seen = 0;
  for (const pair of entity.pairs) {
    if (pair.code === code && seen++ === index) return pair.value;
  }
  return undefined;
}

function numberField(entity: Entity, code: number, index = 0, fallback = 0): number {
  const raw = field(entity, code, index);
  const parsed = raw === undefined ? Number.NaN : Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function escapeXml(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

// Strip the inline formatting codes of MTEXT so the plain words remain.
function plainMText(raw: string): string {
  return raw.replace(/\\[A-Za-z][^;\\]*;/g, "").replace(/\\[Pp]/g, " ").replace(/[{}]/g, "").replace(/\\~/g, " ").trim();
}

// Collect the pairs of one entity (everything until the next group code 0).
function entityAt(pairs: Pair[], start: number): { entity: Entity; next: number } {
  const type = pairs[start].value;
  const collected: Pair[] = [];
  let j = start + 1;
  while (j < pairs.length && pairs[j].code !== 0) { collected.push(pairs[j]); j++; }
  return { entity: { type, pairs: collected }, next: j };
}

export function renderDxfToSvg(text: string): DxfPlanRender {
  const pairs = parsePairs(text);
  const unitsRaw = pairs.findIndex((pair) => pair.code === 9 && pair.value === "$INSUNITS");
  const unitsIndex = unitsRaw >= 0 ? Number(pairs[unitsRaw + 1]?.value) : Number.NaN;
  const unit = Number.isFinite(unitsIndex) ? UNIT_FACTORS[unitsIndex] : undefined;
  const factor = unit?.factor ?? 1;
  const unitName = unit?.name ?? "unspecified (assumed metres)";
  const layers = new Map<string, string>();
  const blocks = new Map<string, { base: Point; entities: Entity[] }>();
  const entities: Entity[] = [];

  // Single pass: collect the layer table, the block definitions (with their
  // child entities, including POLYLINE vertex runs) and the modelspace
  // entities (including VERTEX/SEQEND, combined later).
  let section = "";
  let i = 0;
  while (i < pairs.length) {
    const pair = pairs[i];
    if (pair.code === 0 && pair.value === "SECTION" && pairs[i + 1]?.code === 2) {
      section = pairs[i + 1].value;
      i += 2;
      continue;
    }
    if (pair.code === 0 && pair.value === "ENDSEC") { section = ""; i++; continue; }
    if (pair.code !== 0) { i++; continue; }
    const type = pair.value;
    if (type === "BLOCK" && section === "BLOCKS") {
      let name = "";
      let baseX = 0, baseY = 0;
      let j = i + 1;
      while (j < pairs.length && pairs[j].code !== 0) {
        if (pairs[j].code === 2) name = pairs[j].value;
        else if (pairs[j].code === 10) { const v = Number(pairs[j].value); if (Number.isFinite(v)) baseX = v; }
        else if (pairs[j].code === 20) { const v = Number(pairs[j].value); if (Number.isFinite(v)) baseY = v; }
        j++;
      }
      const block: { base: Point; entities: Entity[] } = { base: { x: baseX * factor, y: baseY * factor }, entities: [] };
      while (j < pairs.length && !(pairs[j].code === 0 && pairs[j].value === "ENDBLK")) {
        if (pairs[j].code === 0) {
          const { entity, next } = entityAt(pairs, j);
          block.entities.push(entity);
          j = next;
        } else j++;
      }
      blocks.set(name.toLowerCase(), block);
      i = j;
      continue;
    }
    if (section === "ENTITIES") {
      const { entity, next } = entityAt(pairs, i);
      entities.push(entity);
      i = next;
      continue;
    }
    if (section === "TABLES" && type === "LAYER") {
      let name = "";
      let color = 7;
      let j = i + 1;
      while (j < pairs.length && pairs[j].code !== 0) {
        if (pairs[j].code === 2) name = pairs[j].value;
        else if (pairs[j].code === 62) { const v = Math.abs(Number(pairs[j].value)); if (Number.isFinite(v)) color = v; }
        j++;
      }
      if (name) layers.set(name.toLowerCase(), ACI.get(color) ?? "#444444");
      i = j;
      continue;
    }
    // Any other section: skip its entities (the pass skips code-0 groups only).
    i++;
  }

  const svgParts: string[] = [];
  const skipped = new Map<string, number>();
  let entityCount = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;

  const track = (points: Point[]) => {
    for (const point of points) {
      if (!Number.isFinite(point.x) || !Number.isFinite(point.y)) continue;
      if (point.x < minX) minX = point.x;
      if (point.y < minY) minY = point.y;
      if (point.x > maxX) maxX = point.x;
      if (point.y > maxY) maxY = point.y;
    }
  };
  const strokeColor = (entity: Entity) => {
    const layer = field(entity, 8);
    return (layer && layers.get(layer.toLowerCase())) || "#444444";
  };
  const polyline = (points: Point[], color: string, closed: boolean) => {
    const usable = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    if (usable.length < 2) return;
    track(usable);
    const d = usable.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`).join(" ") + (closed ? " Z" : "");
    svgParts.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="${STROKE_WIDTH}"/>`);
  };
  const polygon = (points: Point[], color: string) => {
    const usable = points.filter((point) => Number.isFinite(point.x) && Number.isFinite(point.y));
    if (usable.length < 3) return;
    track(usable);
    const d = usable.map((point, index) => `${index === 0 ? "M" : "L"} ${point.x.toFixed(3)} ${point.y.toFixed(3)}`).join(" ") + " Z";
    svgParts.push(`<path d="${d}" fill="${color}" fill-opacity="0.5" stroke="${color}" stroke-width="${STROKE_WIDTH}"/>`);
  };
  const circlePoints = (center: Point, radius: number, segments = 40): Point[] => {
    const points: Point[] = [];
    for (let s = 0; s <= segments; s++) {
      const angle = (s / segments) * Math.PI * 2;
      points.push({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
    }
    return points;
  };
  const arcPoints = (center: Point, radius: number, startDeg: number, endDeg: number): Point[] => {
    let sweep = (endDeg - startDeg + 360) % 360;
    if (sweep === 0) sweep = 360;
    const points: Point[] = [];
    const steps = Math.max(6, Math.ceil((48 * sweep) / 360));
    for (let s = 0; s <= steps; s++) {
      const angle = ((startDeg + (sweep * s) / steps) * Math.PI) / 180;
      points.push({ x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius });
    }
    return points;
  };

  function emit(entity: Entity, m: Matrix, depth: number) {
    const color = strokeColor(entity);
    const point = (codeX: number, codeY: number, index = 0) =>
      apply(m, { x: numberField(entity, codeX, index) * factor, y: numberField(entity, codeY, index) * factor });
    switch (entity.type) {
      case "LINE": {
        polyline([point(10, 20), point(11, 21)], color, false);
        entityCount++;
        break;
      }
      case "LWPOLYLINE": {
        const points: Point[] = [];
        for (let v = 0; ; v++) {
          const raw = field(entity, 10, v);
          if (raw === undefined) break;
          const y = numberField(entity, 20, v);
          points.push(apply(m, { x: Number(raw) * factor, y: y * factor }));
        }
        polyline(points, color, (numberField(entity, 70) & 1) === 1);
        entityCount++;
        break;
      }
      case "CIRCLE": {
        const center = point(10, 20);
        polyline(circlePoints(center, numberField(entity, 40) * factor), color, true);
        entityCount++;
        break;
      }
      case "ARC": {
        const center = point(10, 20);
        polyline(arcPoints(center, numberField(entity, 40) * factor, numberField(entity, 50), numberField(entity, 51)), color, false);
        entityCount++;
        break;
      }
      case "ELLIPSE": {
        const center = point(10, 20);
        const majorX = numberField(entity, 11) * factor;
        const majorY = numberField(entity, 21) * factor;
        const ratio = numberField(entity, 40, 0, 1);
        const majorLength = Math.hypot(majorX, majorY);
        const axisAngle = Math.atan2(majorY, majorX);
        const start = numberField(entity, 41, 0, 0);
        const end = numberField(entity, 42, 0, Math.PI * 2);
        const points: Point[] = [];
        const steps = 64;
        for (let s = 0; s <= steps; s++) {
          const t = start + ((end - start) * s) / steps;
          const localX = Math.cos(t) * majorLength;
          const localY = Math.sin(t) * majorLength * ratio;
          const rotated = {
            x: center.x + localX * Math.cos(axisAngle) - localY * Math.sin(axisAngle),
            y: center.y + localX * Math.sin(axisAngle) + localY * Math.cos(axisAngle),
          };
          points.push(apply(m, rotated));
        }
        polyline(points, color, Math.abs(end - start) >= Math.PI * 1.99);
        entityCount++;
        break;
      }
      case "TEXT":
      case "MTEXT": {
        const raw = entity.type === "TEXT"
          ? field(entity, 1) ?? ""
          : plainMText(entity.pairs.filter((pair) => pair.code === 1 || pair.code === 3).map((pair) => pair.value).join(""));
        const words = raw.trim();
        if (!words) break;
        const insertion = point(10, 20);
        const height = Math.max(0.05, numberField(entity, 40) * factor);
        const rotation = numberField(entity, 50);
        track([insertion]);
        const transform = rotation ? ` transform="rotate(${rotation} ${insertion.x.toFixed(3)} ${insertion.y.toFixed(3)})"` : "";
        svgParts.push(`<text x="${insertion.x.toFixed(3)}" y="${insertion.y.toFixed(3)}" font-size="${height.toFixed(3)}" fill="${color}"${transform}>${escapeXml(words.slice(0, 120))}</text>`);
        entityCount++;
        break;
      }
      case "SOLID":
      case "TRACE": {
        polygon([point(10, 20), point(11, 21), point(13, 23), point(12, 22)], color);
        entityCount++;
        break;
      }
      case "LEADER": {
        const points: Point[] = [];
        for (let v = 0; ; v++) {
          const raw = field(entity, 10, v);
          if (raw === undefined) break;
          points.push(apply(m, { x: Number(raw) * factor, y: numberField(entity, 20, v) * factor }));
        }
        polyline(points, color, false);
        entityCount++;
        break;
      }
      case "SPLINE": {
        const points: Point[] = [];
        for (let v = 0; ; v++) {
          const raw = field(entity, 10, v);
          if (raw === undefined) break;
          points.push(apply(m, { x: Number(raw) * factor, y: numberField(entity, 20, v) * factor }));
        }
        polyline(points, color, (numberField(entity, 70) & 1) === 1);
        skipped.set("SPLINE (approximated from control points)", (skipped.get("SPLINE (approximated from control points)") ?? 0) + 1);
        entityCount++;
        break;
      }
      case "INSERT": {
        if (depth >= 4) { skipped.set("INSERT beyond nesting limit", (skipped.get("INSERT beyond nesting limit") ?? 0) + 1); break; }
        const block = blocks.get((field(entity, 2) ?? "").toLowerCase());
        if (!block) { skipped.set("INSERT of an unknown block", (skipped.get("INSERT of an unknown block") ?? 0) + 1); break; }
        const insertionX = numberField(entity, 10) * factor;
        const insertionY = numberField(entity, 20) * factor;
        const sx = numberField(entity, 41, 0, 1);
        const sy = numberField(entity, 42, 0, 1);
        const rotation = (numberField(entity, 50) * Math.PI) / 180;
        const cos = Math.cos(rotation);
        const sin = Math.sin(rotation);
        const local: Matrix = { a: cos * sx, b: sin * sx, c: -sin * sy, d: cos * sy, e: insertionX, f: insertionY };
        const toOrigin: Matrix = { a: 1, b: 0, c: 0, d: 1, e: -block.base.x, f: -block.base.y };
        emitRun(block.entities, multiply(m, multiply(local, toOrigin)), depth + 1);
        break;
      }
      default: {
        if (entity.type === "SEQEND" || entity.type === "VERTEX" || entity.type === "ENDBLK") break;
        skipped.set(entity.type, (skipped.get(entity.type) ?? 0) + 1);
        break;
      }
    }
  }

  // Walk an entity list, combining each POLYLINE with its VERTEX run.
  function emitRun(list: Entity[], m: Matrix, depth: number) {
    for (let index = 0; index < list.length; index++) {
      const entity = list[index];
      if (entity.type === "POLYLINE") {
        const color = strokeColor(entity);
        const points: Point[] = [];
        let next = index + 1;
        while (next < list.length && list[next].type === "VERTEX") {
          const vertex = list[next];
          points.push(apply(m, { x: numberField(vertex, 10) * factor, y: numberField(vertex, 20) * factor }));
          next++;
        }
        polyline(points, color, (numberField(entity, 70) & 1) === 1);
        entityCount++;
        index = next - 1;
        continue;
      }
      if (entity.type === "VERTEX" || entity.type === "SEQEND") continue;
      emit(entity, m, depth);
    }
  }

  emitRun(entities, IDENTITY, 0);

  if (!Number.isFinite(minX)) { minX = 0; minY = 0; maxX = 0; maxY = 0; }
  return {
    svg: svgParts.join(""),
    minX, minY, maxX, maxY,
    unitName,
    entityCount,
    skipped: [...skipped.entries()].map(([type, count]) => ({ type, count })).sort((a, b) => b.count - a.count).slice(0, 6),
  };
}
