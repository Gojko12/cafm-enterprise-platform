// V133 (Section 182): push visibility - every push logs a start line, a
// "push slow, still waiting" line at ~15 s, and a success line with duration +
// revision (success used to be invisible; a hung save was equally silent).
// All lines go through syncLog, so they carry the [cafm-sync HH:MM:SS] prefix,
// the actor, the revision and a changed-kind summary and can be copy-pasted
// as evidence. Failures keep the existing "state sync failed" path.
import { syncLog } from "./sync-log";

export interface PushWatch {
  startedAt: number;
  slowTimer: number | null;
  site: string;
  actor: string;
  from: number;
  kinds: string[];
  wrs: number;
  bytes: number;
}

export function pushStart(site: string, actor: string, revision: number, bytes: number, kinds: string[], wrs: number): PushWatch {
  syncLog("info", "push started", { site, actor, revision, bytes, kinds, wrs });
  const watch: PushWatch = { startedAt: Date.now(), slowTimer: null, site, actor, from: revision, kinds, wrs, bytes };
  watch.slowTimer = window.setTimeout(() => {
    syncLog("warn", "push slow, still waiting", { site, actor, revision, waitedMs: Date.now() - watch.startedAt, bytes, kinds });
  }, 15000);
  return watch;
}

export function pushFinish(watch: PushWatch): void {
  if (watch.slowTimer !== null) window.clearTimeout(watch.slowTimer);
  watch.slowTimer = null;
}

export function pushOk(watch: PushWatch, to: number): void {
  pushFinish(watch);
  syncLog("info", "push ok", { site: watch.site, actor: watch.actor, from: watch.from, to, ms: Date.now() - watch.startedAt, kinds: watch.kinds, wrs: watch.wrs, bytes: watch.bytes });
}
