// V112 (Section 161): WP-6 ops readiness - correlation IDs for the API
// surface. Stamps X-Request-Id onto every /api/* request (keeping one that
// the caller already provided) and echoes it back on the response, so a
// client-reported incident maps to exactly one structured log line
// (lib/server/logging.ts attaches the same id). Matching is limited to the
// API routes: static assets never need correlation.
import { NextResponse, type NextRequest } from "next/server";

export function middleware(request: NextRequest) {
  const headers = new Headers(request.headers);
  if (!headers.has("x-request-id")) headers.set("x-request-id", crypto.randomUUID());
  const id = headers.get("x-request-id") as string;
  const response = NextResponse.next({ request: { headers } });
  response.headers.set("X-Request-Id", id);
  return response;
}

export const config = { matcher: ["/api/:path*"] };
