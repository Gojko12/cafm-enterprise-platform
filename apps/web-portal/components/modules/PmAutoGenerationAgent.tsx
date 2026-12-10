"use client";

// V153 (Section 202): piggyback agent for unattended PM generation. Renders null; the ONLY
// trigger is store data arriving/changing in a privileged browser session (no intervals, no
// timers, no server calls). Mounted inside CafmStoreProvider in lib/hooks/useApp.tsx. Skips
// silently when the current user lacks canGeneratePM_WR (no stamp; retries when a privileged
// session arrives). Loop safety: the stamp changes data -> effect re-runs -> already-ran.
import { useEffect, useRef } from "react";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { useCafmStore } from "@/lib/cafm-store";
import { useActiveUserPermissions } from "@/lib/active-user-permissions";
import { runAutoGenerationOnce } from "@/lib/pm-auto-generation";

export function PmAutoGenerationAgent() {
  const { activeSiteId, activePerson } = useSiteContext();
  const { data, commitSnapshot } = useCafmStore();
  const { profile, permissions } = useActiveUserPermissions();
  const inFlight = useRef(false);
  useEffect(() => {
    if (inFlight.current || !data?.sites?.length) return;
    if (!permissions?.canGeneratePM_WR) return;
    inFlight.current = true;
    void runAutoGenerationOnce({
      data,
      siteId: activeSiteId,
      permissions,
      actor: { id: activePerson, name: activePerson, role: profile?.primaryRole ?? "TeamLeader" },
      commit: (expected, next) => commitSnapshot(expected, next, { optimistic: true }),
    }).finally(() => { inFlight.current = false; });
  }, [data, activeSiteId, activePerson, permissions, profile?.primaryRole, commitSnapshot]);
  return null;
}
