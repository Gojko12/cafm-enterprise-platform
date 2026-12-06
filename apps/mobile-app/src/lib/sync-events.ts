// V129 (Section 178): in-app sync event log - a compact ring buffer of the last ~20
// sync events (time, level, message, data) so the phone can be debugged from the sync
// screen without DevTools. syncLog() in ./sync-delta-push pushes every event here in
// addition to the console; the drawer subscribes and renders the ring.
const RING_CAP = 20;

export interface SyncEvent {
  time: string;
  level: "info" | "debug" | "warn";
  message: string;
  data?: unknown;
}

const events: SyncEvent[] = [];
const listeners = new Set<() => void>();

export function pushSyncEvent(level: SyncEvent["level"], message: string, data?: unknown): void {
  events.unshift({ time: new Date().toISOString(), level, message, data });
  if (events.length > RING_CAP) events.length = RING_CAP;
  listeners.forEach((listener) => listener());
}

export function getSyncEvents(): SyncEvent[] {
  return events.slice();
}

export function subscribeSyncEvents(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
