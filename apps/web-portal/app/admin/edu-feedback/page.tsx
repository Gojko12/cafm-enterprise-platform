"use client";

import { EduFeedbackPanel } from "@/components/common/Education";
import { useActiveUserPermissions } from "@/lib/cafm-store";

export default function EduFeedbackPage() {
  const { profile } = useActiveUserPermissions();
  const admin = !!profile?.isSiteAdmin || !!profile?.isSuperAdmin;
  return (
    <div className="space-y-4">
      <h1 className="p-4 pb-0 text-lg font-bold">Educational Feedback</h1>
      <EduFeedbackPanel admin={admin} />
    </div>
  );
}
