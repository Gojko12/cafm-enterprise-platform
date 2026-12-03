// V103 (Section 153): deny-by-default API authorization for the CAFM routes.
// Production deployments MUST set CAFM_SYNC_TOKEN (>= 32 chars); without it every
// state/CAD/BIM API call is refused. CAFM_ALLOW_OPEN_SYNC=1 restores the old
// permissive behaviour explicitly (transition/rescue only, never in ESA profiles).
// Local `next dev` (NODE_ENV != production) stays open so the disk backend and
// the mobile dev server keep working without a token.
import { timingSafeEqual } from "node:crypto";

const TOKEN_KEYS = ["CAFM_SYNC_TOKEN", "CAFM_API_TOKEN"];

function configuredToken(): string {
  for (const key of TOKEN_KEYS) {
    const value = process.env[key];
    if (value) return value;
  }
  return "";
}

/** Timing-safe Bearer token check. A misconfigured short token refuses everything. */
export function authorizeSyncRequest(request: Request): boolean {
  const expected = configuredToken();
  if (!expected) {
    return process.env.NODE_ENV !== "production" || process.env.CAFM_ALLOW_OPEN_SYNC === "1";
  }
  if (expected.length < 32) return false;
  const provided = request.headers.get("authorization")?.replace(/^Bearer /, "") ?? "";
  const a = Buffer.from(expected);
  const b = Buffer.from(provided);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Server-side guard for the demo reset (state overwrite with seed data).
 * Off by default; set CAFM_ALLOW_DEMO_RESET=1 temporarily when a rescue or
 * surgery workflow needs a force-reset POST, then remove it again.
 */
export function allowDemoReset(): boolean {
  return process.env.CAFM_ALLOW_DEMO_RESET === "1";
}
