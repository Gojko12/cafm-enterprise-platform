// V112 (Section 161): WP-6 ops readiness - the startup hook (Next
// instrumentationHook). Runs ONCE per server process before the first
// request: logs the platform version and the environment validation
// findings through the structured logger, so every deployment announces
// itself and its misconfiguration in the logs. Node runtime only - the
// edge runtime has no server state to validate.
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { log } = await import("./lib/server/logging");
  const { validateStartupEnv } = await import("./lib/server/env-check");
  const { PLATFORM_VERSION } = await import("./lib/platform-version");
  log.info("CAFM server starting", { version: PLATFORM_VERSION, node: process.version, env: process.env.NODE_ENV ?? "unknown" });
  for (const finding of validateStartupEnv()) {
    log[finding.level === "error" ? "error" : finding.level === "warn" ? "warn" : "info"](finding.message);
  }
}
