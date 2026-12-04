import { NextResponse } from "next/server";
import { resolveBackend, supabaseRequest, type SupabaseBackend } from "@/lib/server/database";
import { validateStartupEnv } from "@/lib/server/env-check";
import { log } from "@/lib/server/logging";
import { PLATFORM_VERSION } from "@/lib/platform-version";

// V112 (Section 161): WP-6 ops readiness - the health endpoint.
// GET /api/health is deliberately PUBLIC (no token): monitoring and the
// ESA operators must be able to ask "is this deployment alive and
// correctly configured?" without secrets. The body never contains
// secrets - only the version, uptime, and pass/fail checks. 200 = ok,
// 503 = degraded. Checks: a tiny database probe (one revision row read
// through the same seam the app uses) and the startup env validation.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function reply(body: unknown, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  return await Promise.race([
    work,
    new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`Health probe timed out after ${ms} ms.`)), ms)),
  ]);
}

export async function GET(request: Request) {
  const started = Date.now();
  const checks: Record<string, unknown> = {};
  let ok = true;
  try {
    const storage = await resolveBackend();
    if (storage.kind === "supabase") {
      const rows = await withTimeout(supabaseRequest(storage as SupabaseBackend, "/cafm_site_revision?select=revision&limit=1"), 5000);
      checks.database = { kind: "supabase", ok: Array.isArray(rows) };
      if (!Array.isArray(rows)) ok = false;
    } else {
      checks.database = { kind: storage.kind, ok: true };
    }
  } catch (error) {
    ok = false;
    checks.database = { ok: false, error: error instanceof Error ? error.message : "Database probe failed." };
  }
  const configErrors = validateStartupEnv().filter((finding) => finding.level === "error");
  if (configErrors.length) {
    ok = false;
    checks.configuration = configErrors.map((finding) => finding.message);
  }
  const token = (process.env.CAFM_SYNC_TOKEN || process.env.CAFM_API_TOKEN || "").trim();
  checks.syncToken = { configured: token.length >= 32 };
  const body = {
    status: ok ? "ok" : "degraded",
    version: PLATFORM_VERSION,
    uptimeSeconds: Math.round(process.uptime()),
    timestamp: new Date().toISOString(),
    durationMs: Date.now() - started,
    checks,
  };
  if (!ok) log.warn("Health check degraded", body, request);
  return reply(body, ok ? 200 : 503);
}
