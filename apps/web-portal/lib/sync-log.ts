// V119 (Section 168): sync debug logging + poll backoff, shared by the web store.
// Timestamps make the "1-2 s live" budget measurable in DevTools without any token:
// every poll/full-read/delta event logs one line prefixed [cafm-sync HH:MM:SS].
// Per-poll unchanged lines are console.debug (enable Verbose in DevTools); state
// changes, backoff steps and live-watch toggles are console.info (always visible).

export function syncLog(level: "info" | "debug" | "warn", message: string, data?: unknown): void {
  const stamp = new Date().toISOString().slice(11, 19);
  const args = data === undefined ? [] : [data];
  if (level === "info") console.info(`[cafm-sync ${stamp}]`, message, ...args);
  else if (level === "warn") console.warn(`[cafm-sync ${stamp}]`, message, ...args);
  else console.debug(`[cafm-sync ${stamp}]`, message, ...args);
}

// Poll scheduler backoff: healthy polls run at the base interval (1000 ms in
// live-watch, 2500 ms otherwise); after consecutive failures the delay doubles up
// to a 30 s cap, with jitter so watching tabs do not fire their full-state GETs as
// a herd when the backend is struggling.
export class PollBackoff {
  failures = 0;

  reset(): void {
    if (this.failures > 0) syncLog("info", "poll healthy again, back to base interval", { failures: this.failures });
    this.failures = 0;
  }

  fail(): number {
    this.failures++;
    const delay = this.delay(false);
    syncLog("warn", "poll failed, backing off", { failures: this.failures, nextDelayMs: Math.round(delay) });
    return delay;
  }

  delay(liveWatch: boolean): number {
    const base = liveWatch ? 1000 : 2500;
    const d = this.failures === 0 ? base : Math.min(30000, base * 2 ** (this.failures - 1));
    return d + Math.floor(Math.random() * 400);
  }
}
