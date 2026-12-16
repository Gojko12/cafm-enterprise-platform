"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { MissionControl } from "@/components/modules/mission/MissionControl";

export default function MissionControlPage() {
  return <ModuleAccessGate moduleKey="missionControl" title="Mission Control"><MissionControl /></ModuleAccessGate>;
}
