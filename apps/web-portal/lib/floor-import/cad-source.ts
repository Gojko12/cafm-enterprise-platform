import { z } from "zod";
import { GeoJSONPolygonSchema } from "@cafm/shared-schema";
import { apiAuthHeaders } from "@/lib/api-auth";
import type { CadPlan } from "@/lib/cafm-data";
import type { FloorSnapshot } from "./types";

// V121 (Section 170): the CAD (DXF) snapshot producer + plan storage calls,
// moved out of CadUpload so the wizard (and later the IFC source in V123)
// share one engine. The /api/cad-parse and /api/cad-plans contracts are
// unchanged from V90/V91.

export const cadParseResultSchema = z.object({
  rooms: z.array(z.object({
    RoomCode: z.string().min(1),
    Name: z.string().min(1),
    NetAreaM2: z.number().nonnegative(),
    Polygon: GeoJSONPolygonSchema,
  })).min(1),
  desks: z.array(z.object({
    desk_id: z.string().min(1),
    desk_name: z.string().nullable().optional(),
    room_code: z.string().min(1),
    center_x: z.number().finite(),
    center_y: z.number().finite(),
    width_m: z.number().nonnegative().nullable().optional(),
    height_m: z.number().nonnegative().nullable().optional(),
    desk_type: z.string(),
    is_permanent: z.boolean(),
  })),
  notes: z.array(z.string()).optional(),
});

/** POST the file (or generateSample) to /api/cad-parse and validate the shape. */
export async function parseCadSource(file?: File): Promise<FloorSnapshot> {
  let body: BodyInit;
  let headers: HeadersInit | undefined;
  if (file) {
    const form = new FormData();
    form.append("file", file);
    body = form;
  } else {
    headers = { "Content-Type": "application/json" };
    body = JSON.stringify({ generateSample: true });
  }
  const response = await fetch("/api/cad-parse", { method: "POST", headers: { ...headers, ...apiAuthHeaders() }, body });
  const result: unknown = await response.json();
  if (!response.ok) {
    throw new Error(typeof result === "object" && result !== null && "error" in result ? String(result.error) : "CAD extraction failed.");
  }
  const parsed = cadParseResultSchema.parse(result);
  return { rooms: parsed.rooms, desks: parsed.desks, notes: parsed.notes };
}

/**
 * Store the drawing file as the plan for the chosen floor (V90 behavior).
 * A plan-storage failure never loses the room import: it returns plan: null
 * with a human-readable note.
 */
export async function storeCadPlanFile(file: File, siteId: string, buildingId: string, levelName: string, uploadedBy: string): Promise<{ plan: CadPlan | null; note: string }> {
  try {
    const planForm = new FormData();
    planForm.append("file", file);
    planForm.append("siteId", siteId);
    planForm.append("buildingId", buildingId);
    planForm.append("levelName", levelName);
    planForm.append("uploadedBy", uploadedBy);
    const planResponse = await fetch("/api/cad-plans", { method: "POST", headers: apiAuthHeaders(), body: planForm });
    const planResult: { storagePath?: string; sizeBytes?: number; format?: CadPlan["format"]; fileName?: string; error?: string } = await planResponse.json();
    if (planResponse.ok && planResult.storagePath && planResult.format) {
      const plan: CadPlan = {
        id: crypto.randomUUID(),
        siteId,
        buildingId,
        levelName,
        format: planResult.format,
        fileName: planResult.fileName ?? file.name,
        storagePath: planResult.storagePath,
        sizeBytes: planResult.sizeBytes ?? file.size,
        uploadedBy,
        uploadedAt: new Date().toISOString(),
        transform: { offsetX: 0, offsetY: 0, scale: 1 },
        status: "active",
      };
      return { plan, note: "" };
    }
    return { plan: null, note: `Rooms will be imported, but the drawing could not be saved as the plan: ${planResult.error ?? `HTTP ${planResponse.status}`}.` };
  } catch {
    return { plan: null, note: "Rooms will be imported, but the drawing could not be saved as the plan (network error)." };
  }
}
