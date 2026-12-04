// V108 (Section 157): WP-3 phase 2b: plan files are read through the authorized
// /api/files route with the sync token; the public bucket URL retires here.
// Records saved before this change may still carry a readable publicUrl
// (kept as a fallback), new records only store the internal storage path.
// <img>/SVG/<a> tags cannot send Authorization headers, so the helper fetches
// the bytes with the header and hands out an object URL; plan objects are
// immutable (their storage paths end in a UUID), so object URLs are cached
// for the browser session and never re-downloaded.
import { apiAuthHeaders } from "@/lib/api-auth";
import type { CadPlan } from "@/lib/cafm-data";

const objectUrlCache = new Map<string, string>();

/** Resolves a fetchable/embeddable URL for the plan's stored drawing file. */
export async function planFileUrl(plan: Pick<CadPlan, "id" | "storagePath" | "publicUrl">): Promise<string> {
  const cached = objectUrlCache.get(plan.id);
  if (cached) return cached;
  try {
    const response = await fetch(`/api/files/${plan.storagePath}`, { headers: apiAuthHeaders() });
    if (!response.ok) throw new Error(`The plan file could not be loaded (HTTP ${response.status}).`);
    const url = URL.createObjectURL(await response.blob());
    objectUrlCache.set(plan.id, url);
    return url;
  } catch (error) {
    // Transitional 2a compatibility: records saved before this change still
    // point at the (still-public) bucket URL.
    if (plan.publicUrl) return plan.publicUrl;
    throw error;
  }
}

/** Opens the plan file in a new tab (PDF plans; the manager's "Open plan" link). */
export async function openPlanFile(plan: Pick<CadPlan, "id" | "storagePath" | "publicUrl">): Promise<void> {
  const url = await planFileUrl(plan);
  window.open(url, "_blank", "noopener");
}
