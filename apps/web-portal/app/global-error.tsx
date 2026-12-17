"use client";

// V155 (Section 204): root-level boundary for errors that escape to the root layout. Must
// render its own <html>/<body>; same friendly card + Reload, full error to console.error only.
import React, { useEffect } from "react";

export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    console.error("Application error (root boundary):", error);
  }, [error]);
  return (
    <html lang="en">
      <body>
        <div style={{ display: "flex", minHeight: "60vh", alignItems: "center", justifyContent: "center", padding: 24, fontFamily: "system-ui, sans-serif" }}>
          <div role="alert" style={{ maxWidth: 480, border: "1px solid #fecaca", background: "#fef2f2", borderRadius: 12, padding: 20, color: "#7f1d1d" }}>
            <h1 style={{ fontSize: 18, fontWeight: 700 }}>Something went wrong</h1>
            <p style={{ fontSize: 14, wordBreak: "break-word" }}>{error.message || "An unexpected error occurred."}</p>
            {error.digest && <p style={{ fontSize: 12 }}>Reference: {error.digest}</p>}
            <button type="button" onClick={() => window.location.reload()} style={{ marginTop: 8, background: "#991b1b", color: "#fff", border: 0, borderRadius: 8, padding: "8px 14px", fontWeight: 600, cursor: "pointer" }}>
              Reload
            </button>
          </div>
        </div>
      </body>
    </html>
  );
}
