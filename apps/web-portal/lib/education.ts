"use client";

// V102 (MASTER_SPEC Section 152) Educational mode, phase 1: a client-side library
// for the per-view hint registry, the mode toggle persistence, and the question/idea
// feedback records. Feedback is stored in the site state as the new eduQuestions and
// eduIdeas kinds; the V97 server saves any non-excluded kind through the generic
// cafm_blocks_store path (the splatShowcases precedent), so no SQL work is needed.
// Records are capped and old screenshots are stripped client-side so the state
// cannot balloon the way the 97 MB incident did.

export type EduStatus = "open" | "answered";
export interface EduQuestion {
  id: string;
  siteId: string;
  route: string;
  viewLabel: string;
  text: string;
  screenshotDataUrl?: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  status: EduStatus;
  answeredBy?: string;
  answeredAt?: string;
  answer?: string;
}
export interface EduIdea {
  id: string;
  siteId: string;
  route: string;
  viewLabel: string;
  text: string;
  screenshotDataUrl?: string;
  actorId: string;
  actorName: string;
  createdAt: string;
  status: "new" | "accepted" | "implemented" | "declined";
  decidedBy?: string;
  decidedAt?: string;
  note?: string;
}

export const EDU_MAX_ITEMS = 20;
export const EDU_SCREENSHOT_MAX_AGE_DAYS = 14;
export const EDU_SCREENSHOT_MAX_BYTES = 120_000;
const DAY_MS = 86_400_000;

// --- Mode toggle (localStorage + window event so every mounted component reacts). ---
export const EDU_MODE_KEY = "cafm-edu-mode";
export const EDU_MODE_EVENT = "cafm-edu-mode-changed";
export const isEduModeOn = (): boolean => {
  if (typeof window === "undefined") return false;
  try { return window.localStorage.getItem(EDU_MODE_KEY) === "on"; } catch { return false; }
};
export const setEduMode = (on: boolean): void => {
  try {
    if (on) window.localStorage.setItem(EDU_MODE_KEY, "on");
    else window.localStorage.removeItem(EDU_MODE_KEY);
  } catch { /* private mode etc. */ }
  window.dispatchEvent(new Event(EDU_MODE_EVENT));
};

// --- Hint dismissal per route. ---
const dismissedKey = (route: string) => `cafm-edu-hint-dismissed:${route}`;
export const isHintDismissed = (route: string): boolean => {
  if (typeof window === "undefined") return false;
  try { return window.localStorage.getItem(dismissedKey(route)) === "1"; } catch { return false; }
};
export const dismissHint = (route: string): void => {
  try { window.localStorage.setItem(dismissedKey(route), "1"); } catch { /* ignore */ }
};

// --- Friendly view labels for routes (used by the ask panel and the admin list). ---
export const VIEW_LABELS: Record<string, string> = {
  "/": "Dashboard",
  "/locations": "Locations",
  "/floor-plans": "Floor Plans",
  "/bim-viewer": "3D BIM Viewer",
  "/ground-stations": "Ground Stations",
  "/equipment": "Equipment Registry",
  "/desk-reservations": "Desk Reservations",
  "/preventive-maintenance": "Preventive Maintenance",
  "/fast-jobs": "Fast Jobs",
  "/long-jobs": "Long Jobs",
  "/smart-pm": "SmartPM",
  "/technical-audits": "Technical Audits",
  "/audit-assurance": "Audit & Assurance",
  "/scheduler": "Scheduler",
  "/mission-control": "Mission Control",
  "/import-export": "Import/Export",
  "/analytics": "Analytics",
  "/admin/rbac": "People & Permissions",
  "/admin/room-registry": "Room Registry",
  "/admin/edu-feedback": "Educational Feedback",
  "/sla-settings": "SLA Settings",
  "/change-log": "Change Log",
};
export const viewLabelFor = (route: string): string => {
  const exact = VIEW_LABELS[route];
  if (exact) return exact;
  const prefix = Object.keys(VIEW_LABELS)
    .filter((key) => key !== "/" && route.startsWith(key))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? VIEW_LABELS[prefix] : route;
};

// --- Per-view hints: what am I seeing, how does it work. ---
export interface EduHint { title: string; lines: string[]; }
export const EDU_HINTS: Record<string, EduHint> = {
  "/": { title: "Dashboard", lines: [
    "This is the live overview of the whole site: open work, SLA pressure and PM status.",
    "Everything on this page is generated from the live data; nothing is typed by hand.",
  ]},
  "/locations": { title: "Locations", lines: [
    "The building / floor / room inventory. Selecting a row opens the details panel on the right and updates the Location Context bar, which other views follow.",
    "A room's outline (polygon) comes from a DXF import, a BIM sync, or the demo seed; the details panel says which source it has.",
    "Rename a location and every reference (equipment, work requests, PM schedules) is rewritten in one atomic save.",
  ]},
  "/floor-plans": { title: "Floor Plans", lines: [
    "CAD drawings (DXF) per floor. The active plan is the picture drawn under the rooms; superseded plans stay as history.",
    "Uploading a DXF imports rooms and desks and supersedes the previous active plan in one save; room codes are matched per site, so colliding codes from another building get a prefix.",
  ]},
  "/bim-viewer": { title: "3D BIM Viewer", lines: [
    "The bundled IFC models in 3D. Tagged assets link model elements to CAFM equipment records.",
    "The missing-sync check compares the rooms in the model with the rooms in CAFM per building; it only adds, never deletes.",
  ]},
  "/ground-stations": { title: "Ground Stations", lines: [
    "The ground station inventory and the maintenance that belongs to each station.",
  ]},
  "/equipment": { title: "Equipment Registry", lines: [
    "Every asset with its location, status and full activity history.",
    "BIM-sourced equipment (with a bimGlobalId) is never deleted, only moved, so the BIM sync cannot resurrect it as a duplicate.",
  ]},
  "/desk-reservations": { title: "Desk Reservations", lines: [
    "Reservable desks per room. Desks come from CAD imports or manual creation and stay with their room.",
  ]},
  "/preventive-maintenance": { title: "Preventive Maintenance", lines: [
    "PM work orders generated from the room and equipment schedules in SmartPM.",
  ]},
  "/fast-jobs": { title: "Fast Jobs", lines: [
    "Quick requests from submission to completion; the percentage shows the live progress.",
    "Every action on a work request is logged in its activity trail, including who did it and when.",
  ]},
  "/long-jobs": { title: "Long Jobs", lines: [
    "Long jobs with approval stages, login accounts and the onboarding queue.",
  ]},
  "/smart-pm": { title: "SmartPM", lines: [
    "PM schedules and checklist blueprints. A room schedule targets exactly one room via its RM: key.",
    "Schedules generate their next work orders automatically from the cycle or anchor date.",
  ]},
  "/technical-audits": { title: "Technical Audits", lines: [
    "Audit campaigns, findings and inspections for the technical installations.",
  ]},
  "/audit-assurance": { title: "Audit & Assurance", lines: [
    "QA assurance: audit reports, rework monitoring and inspector assignments.",
  ]},
  "/scheduler": { title: "Scheduler", lines: [
    "Craftsperson shifts and work assignments per day.",
  ]},
  "/mission-control": { title: "Mission Control", lines: [
    "Mission events that affect maintenance windows, freezes and coordination.",
  ]},
  "/import-export": { title: "Import/Export", lines: [
    "JSON import and export of the whole site state. Export before any risky bulk operation.",
  ]},
  "/analytics": { title: "Analytics", lines: [
    "KPI charts built from the analytics history of the site.",
  ]},
  "/admin/rbac": { title: "People & Permissions", lines: [
    "The master directory of employees, FM roles, site administrators and capabilities.",
  ]},
  "/admin/room-registry": { title: "Room Registry", lines: [
    "The room inventory with integrity checks per room: the geometry chip shows where its outline comes from, the CAD chip whether an active DXF plan covers its floor, and the BIM chip whether the building has a bundled model file.",
    "A gray 'BIM check' chip means the page is still asking the server whether the model file exists; wait a moment and it turns green (model exists) or amber (no model).",
    "'Check rooms against model' unpacks the bundled models and marks each room as being in the model or not; that is the honest per-room check, deeper than the per-building chip.",
    "The Dangling equipment tab lists equipment whose stored room does not exist; the decommission wizard moves or deletes everything a room holds in one save.",
  ]},
  "/admin/edu-feedback": { title: "Educational Feedback", lines: [
    "Questions and ideas that users asked from the views, each with the view it came from and an optional screenshot.",
    "Answering a question sets it to answered; the asker sees your answer in their ask panel the next time they open it.",
  ]},
  "/sla-settings": { title: "SLA Settings", lines: [
    "Service level agreement configuration per site.",
  ]},
  "/change-log": { title: "Change Log", lines: [
    "The site change log: which change types are recorded and what happened.",
  ]},
};
export const hintFor = (route: string): EduHint | null => {
  const exact = EDU_HINTS[route];
  if (exact) return exact;
  const prefix = Object.keys(EDU_HINTS)
    .filter((key) => key !== "/" && route.startsWith(key))
    .sort((a, b) => b.length - a.length)[0];
  return prefix ? EDU_HINTS[prefix] : null;
};

// --- Record append with capping and old-screenshot stripping. ---
export function appendEduItem<T extends { createdAt: string; screenshotDataUrl?: string }>(list: T[] | undefined, item: T): T[] {
  const cutoff = Date.now() - EDU_SCREENSHOT_MAX_AGE_DAYS * DAY_MS;
  const next = [...(list ?? []), item].map((entry) =>
    Date.parse(entry.createdAt) < cutoff && entry.screenshotDataUrl ? { ...entry, screenshotDataUrl: undefined } : entry);
  return next.slice(-EDU_MAX_ITEMS);
}

// --- Client-side screenshot compression: small JPEG data URLs only. ---
export async function compressImageToJpeg(file: File, maxDim = 800, quality = 0.6): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, maxDim / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext("2d");
  if (!context) throw new Error("This browser cannot process images.");
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  let dataUrl = canvas.toDataURL("image/jpeg", quality);
  if (dataUrl.length > EDU_SCREENSHOT_MAX_BYTES) dataUrl = canvas.toDataURL("image/jpeg", 0.35);
  return dataUrl;
}
