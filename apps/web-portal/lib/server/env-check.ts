// V112 (Section 161): WP-6 ops readiness - startup environment validation.
// Pure checks (no I/O) that run once at server start (instrumentation.ts)
// and again on every /api/health call, so misconfiguration is visible in
// the logs AND in monitoring. Never throws, never blocks startup: findings
// are reported; enforcement stays where it already is (server-auth refuses
// tokenless calls, database.ts refuses half-configured Supabase env).
export type EnvFinding = { level: "error" | "warn" | "info"; message: string };

export function validateStartupEnv(): EnvFinding[] {
  const findings: EnvFinding[] = [];
  const production = process.env.NODE_ENV === "production";

  const token = (process.env.CAFM_SYNC_TOKEN || process.env.CAFM_API_TOKEN || "").trim();
  if (!token) {
    findings.push({
      level: production ? "error" : "info",
      message: production
        ? "CAFM_SYNC_TOKEN is not set: every state/CAD/BIM API call is refused (V103 deny-by-default)."
        : "CAFM_SYNC_TOKEN is not set; local development stays open outside production (V103).",
    });
  } else if (token.length < 32) {
    findings.push({ level: "error", message: `CAFM_SYNC_TOKEN is ${token.length} characters; a token shorter than 32 refuses every API call (V103).` });
  }

  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_ANON_KEY;
  if ((url || key) && (!url || !key)) {
    findings.push({ level: "error", message: "Both SUPABASE_URL and a Supabase key are required when either is set (database seam)." });
  }
  if (process.env.CAFM_ALLOW_HTTP_BACKEND === "1") {
    findings.push({ level: "warn", message: "CAFM_ALLOW_HTTP_BACKEND=1: the backend URL must stay on a trusted internal network (Docker POC profile only, never ESA)." });
  }
  if (process.env.CAFM_STRICT_ACTOR === "1") {
    findings.push({ level: "info", message: "CAFM_STRICT_ACTOR=1: unverified actor writes are rejected (V104 strict mode)." });
  }

  return findings;
}
