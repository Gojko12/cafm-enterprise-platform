import { NextRequest, NextResponse } from "next/server";
import { authorizeSyncRequest } from "@/lib/server-auth";
import { resolveObjectStorage } from "@/lib/server/object-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * WP-3 phase 2b (Section 157): authorized plan-file streaming. Records keep
 * internal storage paths ("site/building__level__uuid.ext"); clients read the
 * bytes through this token-gated route instead of a public bucket URL, which
 * closes the public-bucket finding from the readiness report. The Supabase
 * adapter keeps serving objects from the existing bucket during the
 * transition; the local adapter is private-by-default by design (there is no
 * public URL to leak). Uploads keep going through /api/cad-plans; this route
 * is the read side. The client rewiring (fetch with the Authorization header
 * instead of the record's publicUrl) lands with the rest of phase 2b.
 */
const CONTENT_TYPES: Record<string, string> = {
  dxf: "image/vnd.dxf",
  pdf: "application/pdf",
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};

export async function GET(request: NextRequest, context: { params: { path: string[] } }) {
  if (!authorizeSyncRequest(request)) {
    return NextResponse.json({ error: "The CAFM file API requires a valid token (CAFM_SYNC_TOKEN)." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const segments = context.params.path ?? [];
  if (segments.some((segment) => !segment || segment === "." || segment === "..")) {
    return NextResponse.json({ error: "Invalid file path." }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  const storagePath = segments.join("/");
  const storage = resolveObjectStorage();
  let bytes: Uint8Array<ArrayBuffer> | null;
  try {
    bytes = await storage.get(storagePath);
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "The file could not be read." }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
  if (!bytes) {
    return NextResponse.json({ error: "File not found." }, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  const extension = storagePath.split(".").pop()?.toLowerCase() ?? "";
  return new NextResponse(bytes, {
    headers: {
      "Content-Type": CONTENT_TYPES[extension] ?? "application/octet-stream",
      "Content-Length": String(bytes.length),
      // Object paths end in a UUID, so an object never changes in place; private caching is safe.
      "Cache-Control": "private, max-age=3600",
      "X-CAFM-Storage": storage.kind,
    },
  });
}
