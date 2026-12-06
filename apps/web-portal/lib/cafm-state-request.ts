import type { SiteId } from "@cafm/shared-schema";
import { apiAuthHeaders } from "./api-auth";
import type { StateDelta } from "./sync-delta-read";

export async function stateRequest(site: SiteId, person: string, method: "GET" | "POST", body?: unknown, actorId = person, knownRevision?: number, since?: number) {
  // V126 (Section 175): a GET may also offer `since` - the server then answers
  // with a small delta envelope instead of the full state when possible.
  const response = await fetch(`/api/cafm-state${since !== undefined ? `?since=${since}` : ""}`, {
    method,
    // Stage C: a GET may offer the client's known revision; the server answers with a tiny
    // `unchanged` envelope instead of the multi-megabyte state when nothing moved.
    headers: { ...apiAuthHeaders(), "X-CAFM-Site-Id": site, "X-CAFM-Person": person, "X-CAFM-Actor-Id": actorId,
      ...(knownRevision !== undefined ? { "X-CAFM-Revision": String(knownRevision) } : {}), ...(body ? { "Content-Type": "application/json" } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    cache: "no-store",
  });
  // V114 (Section 163, the long-reserved Monday sync-parse fix): parse
  // defensively. A restarting container or an intermediate proxy can answer
  // with an empty or non-JSON body (observed on the Docker POC stack: the
  // nginx 502 page while the app container restarts); response.json() then
  // threw the raw browser exception ("Unexpected end of JSON input") straight
  // into the State sync banner. Empty or unparseable bodies now become the
  // same readable StateRequestError as any other failing response; parseable
  // responses behave identically to before.
  const text = await response.text();
  let result: unknown = undefined;
  if (text) { try { result = JSON.parse(text); } catch { result = undefined; } }
  if (result === undefined) {
    if (!response.ok) throw new StateRequestError(`HTTP ${response.status} - the server did not return data (it may be restarting).`, response.status);
    throw new Error("Invalid state response.");
  }
  if (!response.ok) {
    const body = result && typeof result === "object" ? result as Record<string, unknown> : {};
    const message = typeof body.error === "string" && body.error ? body.error : `HTTP ${response.status}`;
    throw new StateRequestError(message, response.status, body.details);
  }
  if (!result || typeof result !== "object" || !("revision" in result) || typeof result.revision !== "number" || !("state" in result)) {
    throw new Error("Invalid state response.");
  }
  const envelope = result as Record<string, unknown>;
  return { revision: result.revision, state: result.state, unchanged: envelope.unchanged === true, delta: envelope.delta as StateDelta | undefined, bytes: text.length };
}

export class StateRequestError extends Error {
  // `details` carries the server's structured debug context (site, actor, revision, timestamp) when provided.
  constructor(message: string, readonly status: number, readonly details?: unknown) { super(message); }
}
