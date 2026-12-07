// V133 (Section 182): write-side observability, one Render log line per WRITE
// and none per read/poll. [cafm-save] on success carries site/actor/source/
// revisions/kinds/wrs/bytes/ms; [cafm-save-conflict] on a refused save carries
// site/actor/base/current. Together with cafm_sync_log (actor/source columns)
// one read-only query reconstructs who wrote what, when.

export type SaveSource = "web" | "mobile" | "script";

/** The X-CAFM-Client header decides the source; anything else is the web portal. */
export function requestSource(request: Request): SaveSource {
  const client = request.headers.get("x-cafm-client")?.trim().toLowerCase();
  return client === "mobile" || client === "script" ? client : "web";
}

export function saveLogLine(site: string, actor: string, source: SaveSource, oldRevision: number, newRevision: number,
  kinds: string[], wrCount: number, bytes: number, ms: number): string {
  return `[cafm-save] site=${site} actor=${actor} source=${source} rev ${oldRevision}->${newRevision} kinds=[${kinds.join(",")}] wrs=${wrCount} bytes=${bytes} ms=${ms}`;
}

export function conflictLogLine(site: string, actor: string, base: number, current: number | "unknown"): string {
  return `[cafm-save-conflict] site=${site} actor=${actor} base=${base} current=${current}`;
}
