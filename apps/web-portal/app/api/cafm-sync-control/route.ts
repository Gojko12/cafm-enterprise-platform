// V127 (Section 176): admin sync control API. Lives OUTSIDE the state save
// pipeline so it works exactly when saves are broken (a poisoned tab hammering
// /api/cafm-state must not be able to lock the admin out of the freeze lever).
// GET lists every stored control record; POST sets one site's (or the global
// "*") control. SuperAdmin only, resolved through the same actor registry the
// state route uses (loose-record read: only the governance registry is needed).
import { readFile } from "node:fs/promises";
import { NextResponse } from "next/server";
import { z } from "zod";
import { authorizeSyncRequest } from "@/lib/server-auth";
import { loadSupabaseRaw, resolveBackend, type Backend } from "@/lib/server/database";
import { resolveRequestActor } from "@/lib/server/actor";
import type { GovernanceRegistry } from "@/lib/governance-actor";
import { GLOBAL_CONTROL_SITE, listSyncControls, writeSyncControl, type SyncControlMode } from "@/lib/server/sync-control";
import { normalizeSiteId, PLATFORM_SITE_IDS, type SiteId } from "@cafm/shared-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function cors(request: Request) {
  const origin = request.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": origin || "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, content-type, x-cafm-site-id, x-cafm-person, x-cafm-actor-id",
    Vary: "Origin",
  } as Record<string, string>;
}

export async function OPTIONS(request: Request) {
  return new Response(null, { status: 204, headers: cors(request) });
}

// Loose read of the site registries (AGENTS.md: never type route chains with
// strict domain schemas — only the governance registries are needed here).
async function loadSites(storage: Backend): Promise<Readonly<Record<string, { state: GovernanceRegistry }>>> {
  const raw = storage.kind === "supabase"
    ? await loadSupabaseRaw(storage)
    : JSON.parse(await readFile(storage.filename, "utf8"));
  const parsed = z.object({
    sites: z.record(z.string(), z.object({ state: z.custom<GovernanceRegistry>(() => true) })),
  }).parse(raw);
  return parsed.sites;
}

async function adminActor(request: Request, storage: Backend, siteId: string) {
  const sites = await loadSites(storage);
  const target: SiteId | undefined = normalizeSiteId(siteId)
    ?? (PLATFORM_SITE_IDS as readonly string[]).find((id) => sites[id]) as SiteId | undefined
    ?? "02-ESOC";
  const decision = resolveRequestActor(request, target, sites[target]?.state, sites);
  const actor = decision.globalActor ?? decision.actor;
  const isSuperAdmin = !!actor && actor.roles.includes("SuperAdmin");
  return { isSuperAdmin, actorName: actor?.name || decision.actorId || "unknown" };
}

export async function GET(request: Request) {
  if (!authorizeSyncRequest(request)) {
    return NextResponse.json({ error: "The CAFM sync API requires a valid token (CAFM_SYNC_TOKEN)." }, { status: 401, headers: cors(request) });
  }
  try {
    const storage = await resolveBackend();
    const { isSuperAdmin } = await adminActor(request, storage, request.headers.get("x-cafm-site-id") ?? "02-ESOC");
    if (!isSuperAdmin) return NextResponse.json({ error: "SuperAdmin role required." }, { status: 403, headers: cors(request) });
    const controls = await listSyncControls(storage);
    return NextResponse.json({ controls, globalSiteId: GLOBAL_CONTROL_SITE }, { headers: cors(request) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not read sync control." }, { status: 500, headers: cors(request) });
  }
}

const setSchema = z.object({
  siteId: z.string().min(1).max(16),
  mode: z.enum(["normal", "readonly", "reload"]),
  message: z.string().max(500).optional(),
});

export async function POST(request: Request) {
  if (!authorizeSyncRequest(request)) {
    return NextResponse.json({ error: "The CAFM sync API requires a valid token (CAFM_SYNC_TOKEN)." }, { status: 401, headers: cors(request) });
  }
  try {
    const body: unknown = await request.json().catch(() => null);
    const parsed = setSchema.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: "Invalid control payload.", details: parsed.error.issues }, { status: 400, headers: cors(request) });
    const storage = await resolveBackend();
    const { isSuperAdmin, actorName } = await adminActor(request, storage, parsed.data.siteId);
    if (!isSuperAdmin) return NextResponse.json({ error: "SuperAdmin role required." }, { status: 403, headers: cors(request) });
    const mode: SyncControlMode = parsed.data.mode;
    const record = await writeSyncControl(storage, parsed.data.siteId, mode, parsed.data.message ?? "", actorName);
    return NextResponse.json({ control: record }, { headers: cors(request) });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Could not set sync control." }, { status: 500, headers: cors(request) });
  }
}
