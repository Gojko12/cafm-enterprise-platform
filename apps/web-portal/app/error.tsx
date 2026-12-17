"use client";

// V155 (Section 204): segment-level error boundary. Any uncaught client error in the app
// segment renders this friendly card instead of Next.js's generic crash page: message + digest,
// a Reload button, and a hard-refresh hint for stale bundles right after a deployment. The full
// error (with stack) still goes to console.error for admins - never shown to the user.
import React, { useEffect } from "react";

export default function ErrorBoundary({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    console.error("Application error (segment boundary):", error);
  }, [error]);
  return (
    <div className="flex min-h-[60vh] items-center justify-center p-6">
      <div className="w-full max-w-md space-y-3 rounded-xl border border-rose-300 bg-rose-50 p-5 text-rose-900" role="alert">
        <h1 className="text-lg font-bold">Something went wrong</h1>
        <p className="text-sm break-words">{error.message || "An unexpected error occurred."}</p>
        {error.digest && <p className="text-xs text-rose-700">Reference: {error.digest}</p>}
        <p className="text-xs text-rose-700">If this started right after a deployment, hard-refresh with Ctrl+F5 first.</p>
        <div className="flex gap-2 pt-1">
          <button type="button" onClick={() => window.location.reload()} className="rounded-lg bg-rose-700 px-3 py-2 text-sm font-semibold text-white hover:bg-rose-800">
            Reload
          </button>
          <button type="button" onClick={() => reset()} className="rounded-lg border border-rose-300 bg-white px-3 py-2 text-sm font-semibold text-rose-900 hover:bg-rose-100">
            Try again
          </button>
        </div>
      </div>
    </div>
  );
}
