"use client";

// V155 (Section 204): self-heal after deployments. A previously-visited machine with a
// stale bundle fails with ChunkLoadError / "Loading chunk ..." / "Failed to fetch
// dynamically imported module" and would otherwise show the crash page until a manual
// hard-refresh. This component listens for those exact signatures and reloads ONCE per
// 30 seconds (sessionStorage flag with timestamp - never a loop). Unrelated errors are ignored.
import { useEffect } from "react";

const CHUNK_SIGNATURES = ["ChunkLoadError", "Loading chunk", "Failed to fetch dynamically imported module"];
const FLAG = "cafm-chunk-reload-at";
const MIN_INTERVAL_MS = 30_000;

export function ChunkRecovery() {
  useEffect(() => {
    const onError = (event: ErrorEvent) => {
      const message = String(event.message ?? "");
      if (!CHUNK_SIGNATURES.some((signature) => message.includes(signature))) return;
      try {
        const last = Number(sessionStorage.getItem(FLAG) ?? "0");
        if (Date.now() - last < MIN_INTERVAL_MS) return;
        sessionStorage.setItem(FLAG, String(Date.now()));
        window.location.reload();
      } catch {
        // storage unavailable - do nothing rather than risk a reload loop
      }
    };
    window.addEventListener("error", onError);
    return () => window.removeEventListener("error", onError);
  }, []);
  return null;
}
