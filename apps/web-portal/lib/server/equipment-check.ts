// V112 (Section 161): WP-6 ops readiness - observe-mode EquipmentSchema
// hardening. The server's state schema deliberately accepts loose records
// (that is how the 2024 IsInstallation "false"-as-string drift slipped
// into 02-ESOC and wedged the mobile queue). The mobile app validates
// equipment strictly through the SAME EquipmentSchema from shared-schema;
// the server now observes the same strictness on every state save and
// logs drift instead of rejecting it (the CAFM_STRICT_ACTOR pattern:
// observe first, enforce once the logs prove clean). Flipping to
// enforcement is a one-line change in the cafm-state route once the drift
// counts are zero across all sites.
import { EquipmentSchema } from "@cafm/shared-schema";

export type EquipmentDrift = { code: string; issues: string[] };

export function observeEquipmentState(state: unknown): EquipmentDrift[] {
  if (!state || typeof state !== "object") return [];
  const equipment = (state as { equipment?: unknown }).equipment;
  if (!Array.isArray(equipment)) return [];
  const drifted: EquipmentDrift[] = [];
  for (const record of equipment) {
    if (!record || typeof record !== "object") continue;
    const parsed = EquipmentSchema.safeParse(record);
    if (parsed.success) continue;
    const issues = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "record"}: ${issue.message}`)
      .slice(0, 3);
    drifted.push({ code: String((record as { EquipmentCode?: unknown }).EquipmentCode ?? "unknown"), issues });
    if (drifted.length >= 20) break;
  }
  return drifted;
}
