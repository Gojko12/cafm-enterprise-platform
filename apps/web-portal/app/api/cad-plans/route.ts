import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { authorizeSyncRequest } from "@/lib/server-auth";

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

async function ensureBucket(url: string, key: string) {
  // V86 (Section 136): bucket creation used the PostgREST endpoint
  // /rest/v1/storage.buckets, which this Supabase project does not expose,
  // so the first real plan upload failed with HTTP 404. Creation now goes
  // through the documented Storage API /storage/v1/bucket: check first,
  // create when missing, tolerate an already-existing bucket, and give a
  // clear hint when the configured key may not create buckets.
  const headers = { "apikey": key, "Authorization": `Bearer ${key}` };
  const existing = await fetch(`${url}/storage/v1/bucket/cad-plans`, { headers });
  if (existing.ok) return;
  const created = await fetch(`${url}/storage/v1/bucket`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ id: "cad-plans", name: "cad-plans", public: true, file_size_limit: MAX_UPLOAD_BYTES }),
  });
  if (created.ok) return;
  const detail = await created.text().catch(() => "");
  if (/already exists|duplicate/i.test(detail)) return;
  if (created.status === 401 || created.status === 403) {
    throw new Error(`The Supabase key configured on the server may not create the cad-plans bucket (HTTP ${created.status}). Set SUPABASE_SERVICE_ROLE_KEY in the hosting environment. ${detail.slice(0, 120)}`);
  }
  throw new Error(`Could not create the cad-plans bucket (HTTP ${created.status}). ${detail.slice(0, 200)}`);
}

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

  try {
    await ensureBucket(url, key);
  } catch (error) {
    return reply({ error: error instanceof Error ? error.message : "Storage bucket check failed." }, 500);
  }

  const objectPath = `${parsed.data.siteId}/${parsed.data.buildingId}__${sanitizeName(parsed.data.levelName)}__${randomUUID()}.${extension}`;
  const upload = await fetch(`${url}/storage/v1/object/cad-plans/${objectPath}`, {
    method: "POST",
    headers: {
      "apikey": key,
      "Authorization": `Bearer ${key}`,
      "Content-Type": "application/octet-stream",
      "x-upsert": "false",
    },
    body: bytes,
  });
  if (!upload.ok) {
    const detail = await upload.text().catch(() => "");
    return reply({ error: `The upload to storage failed (HTTP ${upload.status}). ${detail.slice(0, 200)}` }, 502);
  }

  return reply({
    storagePath: objectPath,
    publicUrl: `${url}/storage/v1/object/public/cad-plans/${objectPath}`,
    sizeBytes: bytes.length,
    format,
    fileName: file.name,
  });
}
