// Bump this on every platform release, in the same rhythm as apps/mobile-app/src/version.ts.
// The per-version change history (V38..V132) lives in docs/VERSION-HISTORY.md: add each
// new version's entry there when bumping this constant. This file is the runtime facade
// only, so the 600-line modular file cap (scripts/check-code-health.cjs) holds for
// every future release. Comments-only move; behavior identical (V112).
export const PLATFORM_VERSION = "V134.1";
