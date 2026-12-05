"use client";

import { RoomCategoriesAdmin } from "@/components/modules/locations/RoomCategoriesAdmin";
import { useActiveUserPermissions } from "@/lib/cafm-store";

export default function RoomCategoriesPage() {
  const { profile } = useActiveUserPermissions();
  const admin = !!profile?.isSiteAdmin || !!profile?.isSuperAdmin;
  return (
    <div className="space-y-4">
      <h1 className="p-4 pb-0 text-lg font-bold">Room Categories</h1>
      <RoomCategoriesAdmin admin={admin} />
    </div>
  );
}
