// V145 (Section 194): door label tool. Pure, testable label model + PDF layout.
// One printable A4-portrait label per room, matching the ESA/ESOC door label
// example ("rpt_door_label_NF2"): a colored header band with the white lowercase
// "esa" wordmark, a huge room code, a small gray location line, one line per
// occupant (bold name, gray department + employee code) and a QR code of the
// room code at the bottom right. The PDF document itself is injected as a
// factory so rehearsals can run against a recording fake instead of jsPDF;
// the QR PNG data URL is injected the same way (browser canvas -> PNG).
import type { Building, CifmPerson, Floor, Room } from "@cafm/shared-schema";
import { formatDateDDMMYYYY } from "@cafm/shared-schema";
import { PLATFORM_VERSION } from "@/lib/platform-version";

// Fallback band color for buildings without a stored labelColor (ESA blue, the
// color of the example label). Keeps every legacy building printable with zero
// admin work.
export const DEFAULT_LABEL_COLOR = "#0066CC";

export const HEX_COLOR = /^#[0-9A-Fa-f]{6}$/;

export function labelColorOf(building: Building | null | undefined): string {
  const color = building?.labelColor;
  return color && HEX_COLOR.test(color) ? color : DEFAULT_LABEL_COLOR;
}

// Header wordmark. Placeholder TEXT for now: public/ has no logo asset yet, so
// the official ESA logo PNG can drop in here later (one constant, no redesign).
export const LABEL_WORDMARK = "esa";

// ---------------------------------------------------------------------------
// Label model (pure)
// ---------------------------------------------------------------------------

export interface DoorLabelOccupant {
  displayName: string;
  departmentTeam: string;
  employeeCode: string;
}

export interface DoorLabelContext {
  siteId: string;
  buildings: readonly Building[];
  people?: readonly CifmPerson[];
}

// Occupants of a room: cifmPeople matched on ALL THREE stationed fields
// (site + building + room), sorted by displayName.
export function occupantsOf(people: readonly CifmPerson[] | undefined, siteId: string, room: Pick<Room, "bl_id" | "RoomCode">): DoorLabelOccupant[] {
  return (people ?? [])
    .filter((person) =>
      person.stationedSiteId === siteId &&
      person.stationedBuildingId === room.bl_id &&
      person.stationedRoomId === room.RoomCode)
    .map((person) => ({
      displayName: person.displayName,
      departmentTeam: person.departmentTeam ?? "",
      employeeCode: person.employeeCode,
    }))
    .sort((a, b) => a.displayName.localeCompare(b.displayName, undefined, { sensitivity: "base" }));
}

// Bulk ordering: by floor (Basement first, then ascending floor number, with
// LevelName as tie-break/fallback when no floor record exists), then RoomCode.
export function orderRoomsForLabels<T extends Pick<Room, "bl_id" | "LevelName" | "RoomCode">>(
  rooms: readonly T[],
  floors?: readonly Pick<Floor, "bl_id" | "LevelName" | "FloorNumber">[],
): T[] {
  const numberByLevel = new Map((floors ?? []).map((floor) => [`${floor.bl_id}|${floor.LevelName}`, floor.FloorNumber] as const));
  const levelRank = (room: T): number => {
    const explicit = numberByLevel.get(`${room.bl_id}|${room.LevelName}`);
    if (explicit !== undefined) return explicit;
    const match = room.LevelName.match(/-?\d+/);
    return match ? Number(match[0]) : Number.POSITIVE_INFINITY;
  };
  return [...rooms].sort((a, b) => {
    const rankDiff = levelRank(a) - levelRank(b);
    if (rankDiff !== 0) return rankDiff; // basement (-1) before ground (0) before upper floors
    const byLevel = a.LevelName.localeCompare(b.LevelName, undefined, { numeric: true, sensitivity: "base" });
    if (byLevel !== 0) return byLevel;
    return a.RoomCode.localeCompare(b.RoomCode, undefined, { numeric: true, sensitivity: "base" });
  });
}

// Rooms of one bulk scope: one floor of a building, or the whole building
// (including rooms on floors without any extra metadata - empty rooms print too).
export function roomsForLabelScope(
  rooms: readonly Room[],
  siteId: string,
  buildingId: string,
  levelName: string | undefined,
  floors?: readonly Pick<Floor, "bl_id" | "LevelName" | "FloorNumber">[],
): Room[] {
  const inScope = rooms.filter((room) =>
    room.SiteId === siteId && room.bl_id === buildingId && (levelName === undefined || room.LevelName === levelName));
  return orderRoomsForLabels(inScope, floors);
}

const fileSafe = (value: string) => value.replace(/[\\/:*?"<>|]/g, "-").trim();

export const singleLabelFileName = (roomCode: string) => `DoorLabel-${fileSafe(roomCode)}.pdf`;
export const bulkLabelFileName = (buildingId: string, levelName?: string) =>
  levelName === undefined ? `DoorLabels-${fileSafe(buildingId)}.pdf` : `DoorLabels-${fileSafe(buildingId)}-${fileSafe(levelName)}.pdf`;

// ---------------------------------------------------------------------------
// PDF rendering (doc injected)
// ---------------------------------------------------------------------------

// The minimal jsPDF surface this module uses. A recording fake implements the
// same shape for offline rehearsals (R81/R82).
export interface DoorLabelDoc {
  setFillColor(r: number, g: number, b: number): unknown;
  setTextColor(r: number, g: number, b: number): unknown;
  setFont(font: string, style: string): unknown;
  setFontSize(size: number): unknown;
  getTextWidth(text: string): number;
  rect(x: number, y: number, w: number, h: number, style: "F"): unknown;
  text(text: string, x: number, y: number, options?: { align?: "left" | "center" | "right"; baseline?: "alphabetic" | "middle" | "bottom" }): unknown;
  addImage(dataUrl: string, format: "PNG", x: number, y: number, w: number, h: number): unknown;
  addPage(): unknown;
  save(filename: string): unknown;
  internal: { pageSize: { getWidth(): number; getHeight(): number } };
}

export type DoorLabelDocFactory = () => DoorLabelDoc;

export function hexToRgb(hex: string): [number, number, number] {
  const value = HEX_COLOR.test(hex) ? hex : DEFAULT_LABEL_COLOR;
  return [parseInt(value.slice(1, 3), 16), parseInt(value.slice(3, 5), 16), parseInt(value.slice(5, 7), 16)];
}

const INK = [17, 24, 39] as const;        // slate-900
const GRAY = [100, 116, 139] as const;    // slate-500
const WHITE = [255, 255, 255] as const;

const BAND_HEIGHT_MM = 28;
const QR_SIZE_MM = 26;
const MARGIN_MM = 12;

// Renders ONE label onto the doc's current page (A4 portrait, mm coordinates,
// font sizes in pt). qrPng is the PNG data URL of a QR code of the room code.
export function renderDoorLabel(doc: DoorLabelDoc, ctx: DoorLabelContext, room: Room, qrPng: string): void {
  const width = doc.internal.pageSize.getWidth();
  const height = doc.internal.pageSize.getHeight();
  const building = ctx.buildings.find((item) => item.bl_id === room.bl_id && item.SiteId === ctx.siteId)
    ?? ctx.buildings.find((item) => item.bl_id === room.bl_id);
  const bandColor = hexToRgb(labelColorOf(building));

  // 1. Header band filled with the building label color + white "esa" wordmark.
  doc.setFillColor(bandColor[0], bandColor[1], bandColor[2]);
  doc.rect(0, 0, width, BAND_HEIGHT_MM, "F");
  doc.setTextColor(WHITE[0], WHITE[1], WHITE[2]);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(26);
  doc.text(LABEL_WORDMARK, MARGIN_MM, BAND_HEIGHT_MM / 2, { baseline: "middle" });

  // 2. Room code: the single biggest element on the label.
  doc.setTextColor(INK[0], INK[1], INK[2]);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(60);
  doc.text(room.RoomCode, MARGIN_MM, 62);

  // 3. Location line: building name, floor, site - small gray.
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.setTextColor(GRAY[0], GRAY[1], GRAY[2]);
  doc.text(`${building?.Name ?? room.bl_id} · ${room.LevelName} · Site ${ctx.siteId}`, MARGIN_MM, 74);

  // 4. Occupants block: one line per person, bold name then gray dept + code.
  //    An empty room simply has no block - no placeholder text is printed.
  const occupants = occupantsOf(ctx.people, ctx.siteId, room);
  let y = 90;
  for (const person of occupants) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(13);
    doc.setTextColor(INK[0], INK[1], INK[2]);
    doc.text(person.displayName, MARGIN_MM, y);
    const detail = [person.departmentTeam, person.employeeCode].filter((part) => part.trim() !== "").join(" · ");
    if (detail !== "") {
      doc.setFont("helvetica", "normal");
      doc.setFontSize(10);
      doc.setTextColor(GRAY[0], GRAY[1], GRAY[2]);
      doc.text(detail, MARGIN_MM + doc.getTextWidth(person.displayName) + 4, y);
    }
    y += 8;
  }

  // 5. QR code of the room code only, bottom-right, ~26mm.
  if (qrPng) doc.addImage(qrPng, "PNG", width - MARGIN_MM - QR_SIZE_MM, height - MARGIN_MM - QR_SIZE_MM, QR_SIZE_MM, QR_SIZE_MM);

  // 6. Footer: small gray generation line (dates are DD-MM-YYYY everywhere).
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8);
  doc.setTextColor(GRAY[0], GRAY[1], GRAY[2]);
  doc.text(`Generated by CAFM Enterprise - ${PLATFORM_VERSION} - ${formatDateDDMMYYYY(new Date())}`, MARGIN_MM, height - 6);
}

export interface DoorLabelDeps {
  docFactory?: DoorLabelDocFactory;
  // Returns the PNG data URL of a QR code encoding exactly `value` (the room code).
  qrFor?: (value: string) => string | Promise<string>;
}

// Browser default: render qrcode.react's QRCodeCanvas into an offscreen canvas
// and read back a PNG data URL (house QR pattern: components/common/PhoneShare.tsx).
export async function qrCodePngDataUrl(value: string, size = 256): Promise<string> {
  const { createElement } = await import("react");
  const { flushSync } = await import("react-dom");
  const { createRoot } = await import("react-dom/client");
  const { QRCodeCanvas } = await import("qrcode.react");
  const host = document.createElement("div");
  document.body.appendChild(host);
  try {
    const root = createRoot(host);
    flushSync(() => { root.render(createElement(QRCodeCanvas, { value, size, level: "M", includeMargin: false })); });
    const canvas = host.querySelector("canvas");
    return canvas && typeof canvas.toDataURL === "function" ? canvas.toDataURL("image/png") : "";
  } finally {
    host.remove();
  }
}

async function defaultDocFactory(): Promise<DoorLabelDoc> {
  const { jsPDF } = await import("jspdf"); // house PDF pattern: AssuranceReports.tsx
  return new jsPDF({ unit: "mm", format: "a4", orientation: "portrait" }) as unknown as DoorLabelDoc;
}

// Builds the multi-label PDF: one label per page, in the given room order, and
// saves it under filename. Pure apart from the injected doc/QR factories.
export async function buildLabelsPdf(
  rooms: readonly Room[],
  ctx: DoorLabelContext,
  filename: string,
  deps: DoorLabelDeps = {},
): Promise<DoorLabelDoc> {
  const makeDoc = deps.docFactory ?? (async () => defaultDocFactory());
  const doc = await makeDoc();
  const qrFor = deps.qrFor ?? qrCodePngDataUrl;
  for (const [index, room] of rooms.entries()) {
    if (index > 0) doc.addPage(); // one label per page
    const qrPng = await qrFor(room.RoomCode);
    renderDoorLabel(doc, ctx, room, qrPng);
  }
  doc.save(filename);
  return doc;
}

// Single-room trigger (Room Registry row action) - instant, client-side only.
export async function downloadSingleDoorLabel(room: Room, ctx: DoorLabelContext, deps?: DoorLabelDeps): Promise<void> {
  await buildLabelsPdf([room], ctx, singleLabelFileName(room.RoomCode), deps);
}

// Bulk trigger (registry header): all rooms of one floor or one building.
export async function downloadBulkDoorLabels(
  rooms: readonly Room[],
  ctx: DoorLabelContext,
  scope: { buildingId: string; levelName?: string },
  deps?: DoorLabelDeps,
): Promise<void> {
  await buildLabelsPdf(rooms, ctx, bulkLabelFileName(scope.buildingId, scope.levelName), deps);
}
