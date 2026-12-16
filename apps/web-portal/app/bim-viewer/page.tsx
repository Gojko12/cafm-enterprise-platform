"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { Suspense } from "react";
import { BIMViewer } from "@/components/modules/BIMViewer";

export default function BimViewerPage() {
  return (
    <ModuleAccessGate moduleKey="bimViewer" title="3D BIM Viewer">
      <Suspense fallback={<div className="p-6 text-sm text-gray-600">Loading the 3D BIM viewer…</div>}>
        <BIMViewer />
      </Suspense>
    </ModuleAccessGate>
  );
}
