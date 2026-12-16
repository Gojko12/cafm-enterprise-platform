"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { LocationsWorkbench } from "@/components/modules/locations/LocationsWorkbench";

export default function LocationsPage() {
  return <ModuleAccessGate moduleKey="locations" title="Locations"><LocationsWorkbench /></ModuleAccessGate>;
}
