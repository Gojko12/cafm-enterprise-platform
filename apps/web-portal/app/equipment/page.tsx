"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import React from "react";
import { EquipmentRegistry } from "@/components/modules/EquipmentRegistry";

export default function EquipmentPage() {
  return <ModuleAccessGate moduleKey="equipment" title="Equipment Registry"><React.Suspense fallback={null}><EquipmentRegistry /></React.Suspense></ModuleAccessGate>;
}
