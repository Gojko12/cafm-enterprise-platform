"use client";

import { SyncControlAdmin } from "@/components/common/SyncControlAdmin";
import { useActiveUserPermissions } from "@/lib/cafm-store";

export default function SyncControlPage() {
  const { profile } = useActiveUserPermissions();
  // V127 (Section 176): the freeze/reload lever is SuperAdmin-only (the API
  // enforces the same role server-side).
  if (!profile?.isSuperAdmin) {
    return <div className="p-4 text-sm text-red-700">SuperAdmin role required for the sync control.</div>;
  }
  return (
    <div className="space-y-4">
      <h1 className="p-4 pb-0 text-lg font-bold">Sync Control</h1>
      <SyncControlAdmin />
    </div>
  );
}
