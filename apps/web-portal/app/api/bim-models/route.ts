import { readdir, readFile, stat } from "node:fs/promises";
import { gunzipSync, gzipSync } from "node:zlib";
import path from "node:path";
import { NextResponse } from "next/server";
import { z } from "zod";
import { upsertMarkInStepText } from "@/lib/ifc-step-mark";
import { authorizeSyncRequest } from "@/lib/server-auth";
import { resolveBimModelStorage, type ObjectStorage } from "@/lib/server/object-storage";
import { LEGACY_SITE_ALIAS, normalizeSiteId } from "@cafm/shared-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Direct in-app uploads may be raw `.ifc` or client-gzipped `.ifc.gz` up to 200MB. */
const MAX_UPLOAD_BYTES = 200 * 1024 * 1024;
const idSchema = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Identifiers may only contain letters, digits, dashes, and underscores.");
// Legacy SITE-0x identifiers resolve to the official platform site IDs.
const siteIdSchema = idSchema.transform((value) => normalizeSiteId(value) ?? value);
function siteAliases(siteId: string): string[] {
  const legacy = LEGACY_SITE_ALIAS[siteId];
  return legacy ? [siteId, legacy] : [siteId];
}
const uploadSchema = z.object({
  siteId: siteIdSchema,
  buildingId: idSchema,
  fileName: z.string().trim().min(1).max(260).optional(),
  content: z.string().min(1).max(MAX_UPLOAD_BYTES),
});
const patchSchema = z.object({
  siteId: siteIdSchema,
  buildingId: idSchema,
  ifcGlobalId: z.string().trim().min(1).max(64),
  expressId: z.number().int().nonnegative().optional(),
  // An empty code clears the Mark (unassign).
  equipmentCode: z.string().trim().max(64),
});

function storageDirectory() {
  // V143 (Section 192): legacy instance-disk path - kept ONLY as the lazy-migration
  // reader for pre-V143 uploads. Never written anymore (Render wipes it on deploy).
  return path.join(process.cwd(), ".data", "bim");
}

function bundledDirectory() {
  return path.join(process.cwd(), "public", "bim");
}

function storedModelPath(siteId: string, buildingId: string, compressed: boolean) {
  return path.join(storageDirectory(), `${siteId}__${buildingId}.ifc${compressed ? ".gz" : ""}`);
}

/** Durable store: public Supabase Storage bucket "bim-models", path <siteId>/<buildingId>.ifc.gz. */
const bucketObjectPath = (siteId: string, buildingId: string) => `${siteId}/${buildingId}.ifc.gz`;

function bimStorage(): ObjectStorage | null {
  return resolveBimModelStorage(MAX_UPLOAD_BYTES);
}

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

function isGzipBytes(bytes: Uint8Array): boolean {
  return bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b;
}

/** Reads the gzip ISIZE footer (uncompressed size modulo 2^32) without inflating. */
function gzipUncompressedBytes(bytes: Buffer): number | undefined {
  if (bytes.length < 4) return undefined;
  return bytes.readUInt32LE(bytes.length - 4);
}

interface BimModelMetadata {
  siteId: string;
  buildingId: string;
  fileName: string;
  updatedAt: string;
  sizeBytes: number;
  uncompressedBytes?: number;
  compressed: boolean;
  source: "uploaded" | "bundled";
  /** Where the browser fetches the bytes: /bim/<file> for bundled, the bucket public URL for uploads. */
  url: string;
}

type ResolvedModelFile =
  | { kind: "disk"; filePath: string; compressed: boolean; source: "uploaded" | "bundled" }
  | { kind: "bucket"; storage: ObjectStorage; objectPath: string; compressed: boolean; source: "uploaded"; sizeBytes?: number; updatedAt?: string };

function parseModelFileName(entry: string): { baseName: string; compressed: boolean } | null {
  if (entry.endsWith(".ifc.gz")) return { baseName: entry.slice(0, -7), compressed: true };
  if (entry.endsWith(".ifc")) return { baseName: entry.slice(0, -4), compressed: false };
  return null;
}

async function safeReadDir(directory: string): Promise<string[]> {
  try {
    return await readdir(directory);
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function describe(filePath: string, base: Omit<BimModelMetadata, "updatedAt" | "sizeBytes" | "uncompressedBytes" | "url">): Promise<Omit<BimModelMetadata, "url">> {
  const info = await stat(filePath);
  let uncompressedBytes: number | undefined;
  if (base.compressed) {
    const content = await readFile(filePath);
    uncompressedBytes = gzipUncompressedBytes(content);
  }
  return { ...base, updatedAt: info.mtime.toISOString(), sizeBytes: info.size, uncompressedBytes };
}

/**
 * V143 (Section 192): lazy migration of pre-V143 instance-disk uploads into the
 * durable bucket. On first sight of a legacy .data/bim file it is uploaded to
 * <alias>/<building>.ifc.gz; the local copy is intentionally LEFT in place
 * (never delete what we cannot restore). Returns the migrated entries.
 */
async function migrateLegacyDiskModels(storage: ObjectStorage, alias: string): Promise<BimModelMetadata[]> {
  const migrated: BimModelMetadata[] = [];
  const prefix = `${alias}__`;
  for (const entry of await safeReadDir(storageDirectory())) {
    if (!entry.startsWith(prefix)) continue;
    const parsed = parseModelFileName(entry.slice(prefix.length));
    if (!parsed || !idSchema.safeParse(parsed.baseName).success) continue;
    const objectPath = bucketObjectPath(alias, parsed.baseName);
    try {
      if (await storage.get(objectPath)) continue; // already durable
      const diskBytes = await readFile(path.join(storageDirectory(), entry));
      const gz = parsed.compressed ? diskBytes : gzipSync(diskBytes, { level: 6 });
      await storage.put(objectPath, new Uint8Array(gz), "application/gzip");
      const info = await stat(path.join(storageDirectory(), entry));
      migrated.push({
        siteId: alias, buildingId: parsed.baseName, fileName: objectPath,
        updatedAt: info.mtime.toISOString(), sizeBytes: gz.length,
        uncompressedBytes: parsed.compressed ? gzipUncompressedBytes(diskBytes) : diskBytes.length,
        compressed: true, source: "uploaded", url: storage.publicUrl(objectPath),
      });
    } catch (error) {
      console.error(`BIM legacy migration failed for ${entry}`, error);
    }
  }
  return migrated;
}

/** Lists bundled public/bim files, storage-bucket objects, and lazily migrated legacy disk files. */
async function listModels(siteId: string): Promise<BimModelMetadata[]> {
  const models = new Map<string, BimModelMetadata>();
  // Bundled defaults first; site uploads override them below.
  for (const entry of await safeReadDir(bundledDirectory())) {
    const parsed = parseModelFileName(entry);
    if (!parsed || !idSchema.safeParse(parsed.baseName).success) continue;
    const existing = models.get(parsed.baseName);
    if (existing && !existing.compressed) continue; // plain .ifc beats .ifc.gz for the same id
    models.set(parsed.baseName, { ...await describe(path.join(bundledDirectory(), entry), {
      siteId, buildingId: parsed.baseName, fileName: entry, compressed: parsed.compressed, source: "bundled",
    }), url: `/bim/${encodeURIComponent(entry)}` });
  }
  const storage = bimStorage();
  for (const alias of siteAliases(siteId)) {
    if (storage) {
      // Durable bucket listing (tolerated: a broken bucket must not hide bundled models).
      await storage.ensure().catch((error) => console.error("BIM bucket ensure failed", error));
      const prefix = `${alias}/`;
      const objects = await storage.list(prefix).catch(() => []);
      for (const object of objects) {
        const parsed = parseModelFileName(object.name.slice(prefix.length));
        if (!parsed || !idSchema.safeParse(parsed.baseName).success) continue;
        const existing = models.get(parsed.baseName);
        if (existing?.source === "uploaded" && existing.compressed && !parsed.compressed) continue;
        models.set(parsed.baseName, {
          siteId, buildingId: parsed.baseName, fileName: object.name,
          updatedAt: object.updatedAt ?? "", sizeBytes: object.sizeBytes ?? 0,
          compressed: parsed.compressed, source: "uploaded", url: storage.publicUrl(object.name),
        });
      }
      // Lazy migration: legacy disk files appear as bucket objects from now on.
      for (const migratedEntry of await migrateLegacyDiskModels(storage, alias)) {
        models.set(migratedEntry.buildingId, { ...migratedEntry, siteId });
      }
    } else {
      // No Supabase backend configured: legacy disk listing stays as the reader.
      const prefix = `${alias}__`;
      for (const entry of await safeReadDir(storageDirectory())) {
        if (!entry.startsWith(prefix)) continue;
        const parsed = parseModelFileName(entry.slice(prefix.length));
        if (!parsed || !idSchema.safeParse(parsed.baseName).success) continue;
        const existing = models.get(parsed.baseName);
        if (existing?.source === "uploaded" && existing.compressed && !parsed.compressed) continue;
        models.set(parsed.baseName, { ...await describe(path.join(storageDirectory(), entry), {
          siteId, buildingId: parsed.baseName, fileName: entry, compressed: parsed.compressed, source: "uploaded",
        }), url: "" });
      }
    }
  }
  return [...models.values()].sort((a, b) => a.buildingId.localeCompare(b.buildingId));
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await stat(filePath);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return false;
    throw error;
  }
}

async function resolveModelFile(siteId: string, buildingId: string): Promise<ResolvedModelFile | null> {
  const storage = bimStorage();
  if (storage) {
    for (const alias of siteAliases(siteId)) {
      const objectPath = bucketObjectPath(alias, buildingId);
      const bytes = await storage.get(objectPath).catch(() => null);
      if (bytes) {
        const objects = await storage.list(`${alias}/`).catch(() => []);
        const meta = objects.find((object) => object.name === objectPath);
        return { kind: "bucket", storage, objectPath, compressed: true, source: "uploaded" as const, sizeBytes: meta?.sizeBytes ?? bytes.length, updatedAt: meta?.updatedAt };
      }
    }
  }
  const diskCandidates: ResolvedModelFile[] = [
    ...siteAliases(siteId).flatMap((alias) => [
      { kind: "disk" as const, filePath: storedModelPath(alias, buildingId, true), compressed: true, source: "uploaded" as const },
      { kind: "disk" as const, filePath: storedModelPath(alias, buildingId, false), compressed: false, source: "uploaded" as const },
    ]),
    { kind: "disk" as const, filePath: path.join(bundledDirectory(), `${buildingId}.ifc`), compressed: false, source: "bundled" as const },
    { kind: "disk" as const, filePath: path.join(bundledDirectory(), `${buildingId}.ifc.gz`), compressed: true, source: "bundled" as const },
  ];
  for (const candidate of diskCandidates) {
    if (candidate.kind === "disk" && await exists(candidate.filePath)) return candidate;
  }
  return null;
}

async function readResolved(resolved: ResolvedModelFile): Promise<Uint8Array> {
  if (resolved.kind === "bucket") return (await resolved.storage.get(resolved.objectPath)) ?? new Uint8Array();
  return new Uint8Array(await readFile(resolved.filePath));
}

async function statResolved(resolved: ResolvedModelFile): Promise<{ updatedAt: string; sizeBytes: number }> {
  if (resolved.kind === "bucket") {
    return { updatedAt: resolved.updatedAt ?? new Date().toISOString(), sizeBytes: resolved.sizeBytes ?? (await readResolved(resolved)).length };
  }
  const info = await stat(resolved.filePath);
  return { updatedAt: info.mtime.toISOString(), sizeBytes: info.size };
}

/**
 * V143 (Section 192): persists the model as compressed `.ifc.gz` in the durable
 * "bim-models" bucket (replace = delete + put, atomic per building). The instance
 * disk is never written; without a Supabase backend the save refuses with a clear
 * 503 instead of silently landing on the wiped Render disk.
 */
async function saveCompressedModel(siteId: string, buildingId: string, gzBytes: Buffer | Uint8Array) {
  const storage = bimStorage();
  if (!storage) throw new Error("BIM_MODEL_STORAGE_UNAVAILABLE: durable BIM storage requires SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY on the server (bucket bim-models).");
  await storage.ensure();
  const objectPath = bucketObjectPath(siteId, buildingId);
  await storage.delete(objectPath);
  await storage.put(objectPath, new Uint8Array(gzBytes), "application/gzip");
  const objects = await storage.list(`${siteId}/`).catch(() => []);
  const meta = objects.find((object) => object.name === objectPath);
  return { updatedAt: meta?.updatedAt ?? new Date().toISOString(), sizeBytes: meta?.sizeBytes ?? gzBytes.length };
}

export async function GET(request: Request) {
  if (!authorizeSyncRequest(request)) return reply({ error: "The CAFM BIM API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);
  const url = new URL(request.url);
  const siteId = siteIdSchema.safeParse(url.searchParams.get("siteId") ?? "02-ESOC");
  if (!siteId.success) return reply({ error: "Invalid siteId." }, 400);
  const buildingParam = url.searchParams.get("buildingId");
  try {
    if (!buildingParam) return reply({ models: await listModels(siteId.data) });
    const buildingId = idSchema.safeParse(buildingParam);
    if (!buildingId.success) return reply({ error: "Invalid buildingId." }, 400);
    const resolved = await resolveModelFile(siteId.data, buildingId.data);
    if (!resolved) return reply({ error: `No .ifc model is stored for ${buildingId.data}.` }, 404);
    const info = await statResolved(resolved);
    if (url.searchParams.get("download") !== "1") {
      const content = resolved.compressed ? await readResolved(resolved) : null;
      return reply({ model: {
        siteId: siteId.data, buildingId: buildingId.data,
        fileName: resolved.kind === "bucket" ? resolved.objectPath : path.basename(resolved.filePath),
        updatedAt: info.updatedAt, sizeBytes: info.sizeBytes, compressed: resolved.compressed,
        uncompressedBytes: content ? gzipUncompressedBytes(Buffer.from(content)) : info.sizeBytes, source: resolved.source,
        url: resolved.kind === "bucket" ? resolved.storage.publicUrl(resolved.objectPath) : `/bim/${encodeURIComponent(resolved.kind === "disk" ? path.basename(resolved.filePath) : "")}`,
      } });
    }
    const content = await readResolved(resolved);
    // `rawIfc=1` / `gunzip=1` always deliver a standard uncompressed .ifc (used by the
    // "Download .IFC (with EQ IDs)" button and as a DecompressionStream fallback).
    const wantRaw = url.searchParams.get("rawIfc") === "1" || url.searchParams.get("gunzip") === "1";
    const sendCompressed = resolved.compressed && !wantRaw;
    const body = resolved.compressed && wantRaw ? gunzipSync(content) : content;
    return new Response(new Uint8Array(body), {
      status: 200,
      headers: {
        "Content-Type": sendCompressed ? "application/gzip" : "application/x-step; charset=utf-8",
        "Content-Disposition": `attachment; filename="${buildingId.data}.ifc${sendCompressed ? ".gz" : ""}"`,
        "Cache-Control": "no-store",
        "X-BIM-Source": resolved.source,
        "X-BIM-Updated-At": info.updatedAt,
        ...(sendCompressed ? {
          "X-BIM-Compressed": "gzip",
          ...(gzipUncompressedBytes(Buffer.from(content)) !== undefined ? { "X-BIM-Uncompressed-Bytes": String(gzipUncompressedBytes(Buffer.from(content))) } : {}),
        } : {}),
      },
    });
  } catch (error) {
    console.error("Could not read the BIM model storage", error);
    return reply({ error: "Could not read the BIM model storage." }, 500);
  }
}

interface NormalizedUpload {
  siteId: string;
  buildingId: string;
  bytes: Uint8Array;
}

async function parseUpload(request: Request): Promise<NormalizedUpload | { error: string; status: number }> {
  const contentType = request.headers.get("content-type") ?? "";
  if (contentType.includes("multipart/form-data")) {
    const form = await request.formData();
    const siteId = siteIdSchema.safeParse(form.get("siteId"));
    const buildingId = idSchema.safeParse(form.get("buildingId"));
    const file = form.get("file");
    if (!siteId.success || !buildingId.success) return { error: "Provide valid siteId and buildingId fields.", status: 400 };
    if (!(file instanceof Blob)) return { error: "Provide the .ifc or .ifc.gz file as the 'file' form field.", status: 400 };
    if (file.size > MAX_UPLOAD_BYTES) return { error: "The upload exceeds the 200MB limit.", status: 413 };
    return { siteId: siteId.data, buildingId: buildingId.data, bytes: new Uint8Array(await file.arrayBuffer()) };
  }
  let payload: z.infer<typeof uploadSchema>;
  try {
    payload = uploadSchema.parse(await request.json());
  } catch {
    return { error: "Invalid upload payload. Provide siteId, buildingId, and the .ifc file content.", status: 400 };
  }
  return { siteId: payload.siteId, buildingId: payload.buildingId, bytes: new TextEncoder().encode(payload.content) };
}

export async function POST(request: Request) {
  if (!authorizeSyncRequest(request)) return reply({ error: "The CAFM BIM API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);
  try {
    const upload = await parseUpload(request);
    if ("error" in upload) return reply({ error: upload.error }, upload.status);
    const gzUpload = isGzipBytes(upload.bytes);
    const stepBytes = gzUpload ? gunzipSync(upload.bytes) : upload.bytes;
    const header = Buffer.from(stepBytes.slice(0, 64)).toString("utf8").trimStart();
    if (!header.startsWith("ISO-10303-21")) {
      return reply({ error: "The uploaded file is not a valid IFC STEP (ISO-10303-21) file." }, 422);
    }
    // Always persist compressed to keep server disk usage small.
    const gzBytes = gzUpload ? upload.bytes : gzipSync(stepBytes, { level: 6 });
    const saved = await saveCompressedModel(upload.siteId, upload.buildingId, gzBytes);
    return reply({ ok: true, model: {
      siteId: upload.siteId, buildingId: upload.buildingId,
      fileName: `${upload.siteId}/${upload.buildingId}.ifc.gz`,
      ...saved, uncompressedBytes: stepBytes.length, compressed: true, source: "uploaded" as const,
      url: bimStorage()?.publicUrl(bucketObjectPath(upload.siteId, upload.buildingId)) ?? "",
    } });
  } catch (error) {
    if (error instanceof Error && error.message.includes("BIM_MODEL_STORAGE_UNAVAILABLE")) {
      return reply({ error: "Durable BIM storage is not configured on this server (SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, bucket bim-models). The upload was NOT saved to the ephemeral instance disk." }, 503);
    }
    // V143: bucket bootstrap failures (V86 401/403 hint) surface to the caller, not just the log.
    if (error instanceof Error && error.message.includes("bim-models")) return reply({ error: error.message }, 500);
    console.error("Could not persist the BIM model", error);
    return reply({ error: "Could not persist the uploaded .ifc model." }, 500);
  }
}

export async function PATCH(request: Request) {
  if (!authorizeSyncRequest(request)) return reply({ error: "The CAFM BIM API requires a valid token (CAFM_SYNC_TOKEN)." }, 401);
  let payload: z.infer<typeof patchSchema>;
  try {
    payload = patchSchema.parse(await request.json());
  } catch {
    return reply({ error: "Invalid payload. Provide siteId, buildingId, ifcGlobalId, and equipmentCode." }, 400);
  }
  try {
    const resolved = await resolveModelFile(payload.siteId, payload.buildingId);
    if (!resolved) return reply({ error: `No .ifc model is stored for ${payload.buildingId}.` }, 404);
    const content = await readResolved(resolved);
    const stepText = (resolved.compressed ? gunzipSync(Buffer.from(content)) : Buffer.from(content)).toString("utf8");
    const { text, action } = upsertMarkInStepText(stepText, {
      ifcGlobalId: payload.ifcGlobalId,
      expressId: payload.expressId,
      equipmentCode: payload.equipmentCode,
    });
    // Copy-on-write: patched models (bundled or uploaded) persist as compressed site overrides.
    const saved = await saveCompressedModel(payload.siteId, payload.buildingId, gzipSync(Buffer.from(text, "utf8"), { level: 6 }));
    return reply({ ok: true, action, ...saved });
  } catch (error) {
    if (error instanceof Error && error.message.includes("was not found in the model")) return reply({ error: error.message }, 404);
    console.error("Could not write the Mark assignment into the .ifc model", error);
    return reply({ error: "Could not write the Equipment ID into the .ifc model." }, 500);
  }
}
