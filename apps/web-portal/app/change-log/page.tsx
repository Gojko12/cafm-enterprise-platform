"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { ChangeLogView } from "@/components/modules/change-log/ChangeLogView";

export default function ChangeLogPage() {
  return <ModuleAccessGate moduleKey="changeLog" title="Change Log"><ChangeLogView /></ModuleAccessGate>;
}
