"use client";

import { useState } from "react";
import type { Floor } from "@cafm/shared-schema";
import { FloorPlanImportWizard } from "@/components/modules/locations/FloorPlanImportWizard";

// V121 (Section 170): the old blind-upsert import body moved into the import
// system (lib/floor-import/ engine + FloorPlanImportWizard with metadata step
// and new/missing/changed diff review). This component stays as a thin
// launcher so both call sites (FloorPlanViewer, LocationDetails) keep working
// unchanged; the V91 site-unique-code guard and the plan supersede logic now
// live in the engine and did not regress.
export function CadUpload({ floor }: { floor: Floor }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="space-y-2">
      <button type="button" onClick={() => setOpen(true)} className="rounded bg-blue-600 px-3 py-2 text-sm text-white">
        Import CAD plan…
      </button>
      {open && <FloorPlanImportWizard initialFloor={floor} onClose={() => setOpen(false)} />}
    </div>
  );
}
