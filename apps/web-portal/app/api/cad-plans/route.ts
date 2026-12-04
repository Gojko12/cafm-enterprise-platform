import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { authorizeSyncRequest } from "@/lib/server-auth";
import { resolveObjectStorage } from "@/lib/server/object-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * V83 (Section 133): CAD plan file uploads. The drawing FILES go to the
 * Supabase Storage bucket "cad-plans" (public-read, one-time creation,
 * auto-ensured here). Only small metadata rides the synced CAFM state blob,
 * because the state syncs every few seconds and megabytes would choke it.
 * Accepted: ASCII DXF (rendered as an overlay), PDF (open in a new tab),
 * PNG/JPG (image overlay with the align tool). DWG cannot be read by any
 * browser stack, so it is rejected with the one-step AutoCAD recipe.
 */
const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;
const ALLOWED: Record<string, "dxf" | "pdf" | "png" | "jpg"> = {
  dxf: "dxf", pdf: "pdf", png: "png", jpg: "jpg", jpeg: "jpg",
};
const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Identifiers may only contain letters, digits, dashes, and underscores.");

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function sanitizeName(value: string): string {
  return value.trim().replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80) || "plan";
}

// V106 (Section 156): the bucket bootstrap and the object upload now live in
// lib/server/object-storage.ts (the WP-3 object-storage seam); this route keeps
// the same checks, responses and error texts as before.

export async function POST(request: NextRequest) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if (!url || !key) return reply({ error: "Server storage is not configured (SUPABASE_URL missing)." }, 500);
  if (!authorizeSyncRequest(request)) return reply({ error: "The CAFM CAD API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reply({ error: "The upload could not be read. Please try again." }, 400);
  }
  const file = form.get("file");
  if (!(file instanceof File)) return reply({ error: "No file was received." }, 400);
  const siteId = String(form.get("siteId") ?? "");
  const buildingId = String(form.get("buildingId") ?? "");
  const levelName = String(form.get("levelName") ?? "");
  const parsed = z.object({ siteId: idSchema, buildingId: idSchema, levelName: z.string().trim().min(1).max(120) })
    .safeParse({ siteId, buildingId, levelName });
  if (!parsed.success) return reply({ error: parsed.error.issues[0]?.message ?? "Missing site, building or level." }, 400);

  const fileName = sanitizeName(file.name || "plan");
  const extension = fileName.split(".").pop()?.toLowerCase() ?? "";
  if (extension === "dwg") {
    return reply({
      error: "DWG files cannot be shown in a web browser. In AutoCAD: File > Save As, choose DXF file type, then upload that DXF here.",
    }, 415);
  }
  const format = ALLOWED[extension];
  if (!format) {
    return reply({ error: `Unsupported file type ".${extension}". Upload a DXF, PDF, PNG or JPG drawing.` }, 415);
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return reply({ error: "The drawing is larger than 25 MB. Export a lighter plan (DXF or a smaller PDF/image)." }, 413 );
  }

  const bytes = new Uint8Array(await file.arrayBuffer());
  if (format === "dxf") {
    const head = new TextDecoder("latin1").decode(bytes.slice(0, 64));
    if (head.startsWith("AutoCAD Binary DXF")) {
      return reply({
        error: "This DXF is saved in binary format. In your CAD program: Save As > DXF, choose ASCII format, and upload again.",
      }, 415);
    }
  }

  const storage = resolveObjectStorage();
  if (storage.kind !== "supabase") return reply({ error: "Server storage is not configured (SUPABASE_URL missing)." }, 500);
  try {
    await storage.ensure();
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Storage bucket check failed." }, 500);
  }

  const objectPath = `${parsed.data.siteId}/${parsed.data.buildingId}__${sanitizeName(parsed.data.levelName)}__${randomUUID()}.${extension}`;
  try {
    await storage.put(objectPath, bytes, "application/octet-stream");
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "The upload to storage failed." }, 502);
  }

  // V108 (Section 157): the public bucket URL is retired from the upload
  // response; clients read the file through the authorized /api/files route
  // with the internal storage path. Existing records keep their publicUrl.
  return reply({
    storagePath: objectPath,
    sizeBytes: bytes.length,
    format,
    fileName: file.name,
  });
}
