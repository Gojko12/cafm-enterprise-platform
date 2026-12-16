"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { FloorPlanViewer } from "@/components/modules/FloorPlanViewer";

export default function FloorPlansPage() {
  return <ModuleAccessGate moduleKey="floorPlans" title="Floor Plans"><FloorPlanViewer /></ModuleAccessGate>;
}
