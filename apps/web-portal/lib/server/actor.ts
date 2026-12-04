// V104 (Section 154): server-authoritative actor resolution behind a pluggable
// auth adapter. WP-2 phase 1 of the ESA-preparation program: identity headers
// (X-CAFM-Actor-Id / X-CAFM-Person) are resolved against the site's own user
// registry server-side, so a write actor is a real, verified person of that
// site rather than a self-asserted string. Unverified actors are LOGGED
// (observe mode) until CAFM_STRICT_ACTOR=1 rejects them with 403; flip the
// flag only after the logs show no legitimate client is affected. The
// AuthAdapter interface is the ESA seam: DevTokenAuthAdapter (now) checks the
// shared Bearer sync token + the person headers; an OidcAuthAdapter (ESA,
// later) implements the same interface without touching business code. No
// ESA claims or role mappings are invented here.
import type { SiteId } from "@cafm/shared-schema";
import { authorizeSyncRequest } from "@/lib/server-auth";
import { resolveGovernanceActor, type GovernanceActor, type GovernanceRegistry } from "@/lib/governance-actor";
// V112 (Section 161): observe logging moves to the structured logger
// (correlation IDs included); message texts unchanged.
import { log } from "@/lib/server/logging";

export interface ActorContext {
  /** Claimed actor id (X-CAFM-Actor-Id); the mobile app sends only X-CAFM-Person. */
  actorId: string;
  /** Claimed display name (X-CAFM-Person). */
  personName: string;
  siteId: SiteId;
  /** Adapter that produced the context; "oidc" is reserved for the ESA adapter. */
  source: "dev-token" | "oidc";
}

/** ESA seam: a future OidcAuthAdapter implements this same interface; business code never changes. */
export interface AuthAdapter {
  readonly source: ActorContext["source"];
  /** Credential check + claimed-identity extraction; null when unauthenticated or no identity claimed. */
  authenticate(request: Request, site: SiteId): ActorContext | null;
}

export const DevTokenAuthAdapter: AuthAdapter = {
  source: "dev-token",
  authenticate(request, site) {
    if (!authorizeSyncRequest(request)) return null;
    const actorId = request.headers.get("X-CAFM-Actor-Id")?.trim() ?? "";
    const personName = request.headers.get("X-CAFM-Person")?.trim() ?? "";
    if (!actorId && !personName) return null;
    return { actorId, personName, siteId: site, source: "dev-token" };
  },
};

export function strictActorMode(): boolean {
  return process.env.CAFM_STRICT_ACTOR === "1";
}

export interface ActorDecision {
  /** The claimed id/name the server resolved; "" when no identity was claimed at all. */
  actorId: string;
  /** The site-registry-verified actor, or null when the registry does not know this actor. */
  actor: GovernanceActor | null;
  /** Cross-site Super Admin merged into a local actor, exactly the pre-V104 inline logic. */
  globalActor: GovernanceActor | undefined;
  /** Verified (or claimed) name for modified_by stamps; "Web Portal" when nobody claimed identity. */
  auditName: string;
  /** 403 rejection message in strict mode; always null in observe mode. */
  rejection: string | null;
}

/**
 * Resolves the write actor of a cafm-state POST against the site registry.
 * The first save of a site has no registry to verify against (bootstrap) and
 * is allowed but logged. Read paths use observeReadActor instead: enforcement
 * is write-only so token-only scripts (backup-state.cjs) and the internal
 * equipment-details delegation keep working.
 */
export function resolveRequestActor(request: Request, site: SiteId, current: GovernanceRegistry | undefined, allSites: Readonly<Record<string, { state: GovernanceRegistry }>>): ActorDecision {
  const context = DevTokenAuthAdapter.authenticate(request, site);
  const actorId = context?.actorId || context?.personName || "";
  const localActor = current ? resolveGovernanceActor(current, site, actorId) : null;
  const globalSuper = Object.entries(allSites)
    .map(([id, entry]) => resolveGovernanceActor(entry.state, id, actorId))
    .find((actor) => actor?.roles.includes("SuperAdmin") && actor.id.toLowerCase() === actorId.toLowerCase() &&
      (!localActor || localActor.id.toLowerCase() === actor.id.toLowerCase())) ?? undefined;
  const globalActor = globalSuper && localActor
    ? { ...localActor, roles: [...new Set([...localActor.roles, "SuperAdmin" as const])], isAdmin: true }
    : globalSuper;
  let rejection: string | null = null;
  if (!(localActor || globalSuper)) {
    if (strictActorMode() && current) {
      rejection = "Unknown actor: the site registry does not verify this person (CAFM_STRICT_ACTOR).";
    } else {
      log.warn("Unverified actor write attempt", { site, actorId, bootstrap: !current }, request);
    }
  }
  return { actorId, actor: localActor, globalActor, auditName: localActor?.name || context?.personName || "Web Portal", rejection };
}

/** Read-side observe logging for the cafm-state GET: unknown names are logged, never blocked (enforcement stays write-only). */
export function observeReadActor(request: Request, site: SiteId, state: GovernanceRegistry | undefined): void {
  const context = DevTokenAuthAdapter.authenticate(request, site);
  if (!context) return;
  if (state && resolveGovernanceActor(state, site, context.actorId || context.personName)) return;
  log.warn("Unverified actor read", { site, actorId: context.actorId, claimedPerson: context.personName }, request);
}
