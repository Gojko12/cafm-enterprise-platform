// V103 (Section 153): shared browser-side Authorization header for CAFM API
// calls. The token is a deployment secret shared by all browser clients
// (defense in depth until ESA SSO lands in WP-2; it is never the identity
// boundary). NEXT_PUBLIC_CAFM_SYNC_TOKEN is baked into the build at build time,
// so set it in the hosting environment BEFORE the production build runs.
export function apiAuthHeaders(extra?: Record<string, string>): Record<string, string> {
  const token = process.env.NEXT_PUBLIC_CAFM_SYNC_TOKEN;
  return { ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(extra ?? {}) };
}
