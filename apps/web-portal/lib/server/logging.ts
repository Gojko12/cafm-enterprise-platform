// V112 (Section 161): WP-6 ops readiness - leveled structured logging.
// One JSON line per event on stdout/stderr so Render (and any log drain)
// captures machine-readable logs; the level threshold comes from
// CAFM_LOG_LEVEL (debug|info|warn|error, default info). Correlation:
// pass the Request and the current X-Request-Id (set by middleware.ts)
// is stamped onto every line. Existing log MESSAGES stay unchanged -
// only the transport changes from bare console.* to structured lines.
type Level = "debug" | "info" | "warn" | "error";

const WEIGHTS: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

function threshold(): number {
  const raw = (process.env.CAFM_LOG_LEVEL || "").trim().toLowerCase();
  return raw in WEIGHTS ? WEIGHTS[raw as Level] : WEIGHTS.info;
}

function correlationId(request?: Request): string | undefined {
  const id = request?.headers.get("x-request-id");
  return id ? id.slice(0, 64) : undefined;
}

function emit(level: Level, message: string, fields: Record<string, unknown> = {}, request?: Request) {
  if (WEIGHTS[level] < threshold()) return;
  const id = correlationId(request);
  const line = { ts: new Date().toISOString(), level, msg: message, ...(id ? { requestId: id } : {}), ...fields };
  const text = JSON.stringify(line);
  if (level === "error") console.error(text);
  else if (level === "warn") console.warn(text);
  else console.log(text);
}

export const log = {
  debug: (message: string, fields?: Record<string, unknown>, request?: Request) => emit("debug", message, fields, request),
  info: (message: string, fields?: Record<string, unknown>, request?: Request) => emit("info", message, fields, request),
  warn: (message: string, fields?: Record<string, unknown>, request?: Request) => emit("warn", message, fields, request),
  error: (message: string, fields?: Record<string, unknown>, request?: Request) => emit("error", message, fields, request),
};
