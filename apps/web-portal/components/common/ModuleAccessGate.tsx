"use client";

// V154 (Section 203): one shared page-level gate for per-person module revocation. When
// moduleAccessDenied(moduleKey) is true it renders the same no-access card style and copy as
// WorkRequestsWorkspace (which keeps its own existing check - untouched), otherwise children.
// Mounted in the page file so the workspace never loads for a revoked person. SuperAdmin is
// never restricted (moduleAccessDenied semantics, V66). Enforcement is client-side until
// identity exists (V173 / ESA SSO) - see MASTER_SPEC Section 203.
import React from "react";
import { useApp } from "@/lib/hooks/useApp";

export function ModuleAccessGate({ moduleKey, title, children }: { moduleKey: string; title: string; children: React.ReactNode }) {
  const { moduleAccessDenied } = useApp();
  if (moduleAccessDenied(moduleKey)) {
    return (
      <div className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">{title} · no access</h1>
        <p className="text-sm text-slate-600">
          Your access profile does not include this module. Ask an administrator to restore it
          under People &amp; Permissions &rarr; Person Permission Exceptions.
        </p>
      </div>
    );
  }
  return <>{children}</>;
}
