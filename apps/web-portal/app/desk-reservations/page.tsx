"use client";

import { ModuleAccessGate } from "@/components/common/ModuleAccessGate";
import { DeskReservations } from "@/components/modules/DeskReservations";

export default function DeskReservationsPage() {
  return <ModuleAccessGate moduleKey="deskReservations" title="Desk Reservations"><DeskReservations /></ModuleAccessGate>;
}
