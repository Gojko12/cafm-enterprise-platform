"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { CoordinationHub } from "@/components/modules/coordination/CoordinationHub";

export default function CoordinationHubPage() {
  return <ModuleAccessGate moduleKey="coordinationHub" title="Coordination Hub"><CoordinationHub /></ModuleAccessGate>;
}
