"use client";

import { useEffect, useState } from "react";
import type { CadPlan } from "@/lib/cafm-data";
import { renderDxfToSvg, type DxfPlanRender } from "@/lib/dxf-render";

export interface PlanTransform {
  offsetX: number;
  offsetY: number;
  scale: number;
}

/**
 * V83 (Section 133): draws the uploaded CAD plan UNDER the room polygons in
 * the floor plan viewer. DXF drawings are rendered to SVG in metres with the
 * same y-up convention the room extraction uses, so a drawing overlay lines
 * up with rooms extracted from the same file by construction. PNG/JPG plans
 * are fitted over the floor bounding box and fine-tuned with the align tool.
 * PDF plans cannot be embedded in SVG; the plan manager offers an "Open" link.
 */

// Shared parse cache so the manager (upload validation) and the layer never
// parse the same drawing twice. Keyed by plan id; plans are immutable files.
const dxfCache = new Map<string, DxfPlanRender>();

export async function fetchAndRenderDxf(planId: string, publicUrl: string): Promise<DxfPlanRender> {
  const cached = dxfCache.get(planId);
  if (cached) return cached;
  const response = await fetch(publicUrl);
  if (!response.ok) throw new Error(`The plan file could not be loaded (HTTP ${response.status}).`);
  const text = await response.text();
  const rendered = renderDxfToSvg(text);
  dxfCache.set(planId, rendered);
  return rendered;
}

export function CadPlanLayer({
  plan,
  visible,
  opacity,
  transform,
  viewBox,
}: {
  plan: CadPlan | null;
  visible: boolean;
  opacity: number;
  transform: PlanTransform;
  viewBox: { minX: number; minY: number; width: number; height: number };
}) {
  const [rendered, setRendered] = useState<{ id: string; dxf: DxfPlanRender } | null>(null);
  const [failed, setFailed] = useState(false);
  const planId = plan?.id;
  const planUrl = plan?.publicUrl;
  const planFormat = plan?.format;

  // V90 (Section 140): depend only on the plan's identity fields, never on
  // the raw plan object. The store world is replaced on every sync poll,
  // so the old `plan` dependency re-ran this effect each time and briefly
  // nulled the drawing: the underlay flickered or vanished. Keeping the
  // previous render while the cache answers removes the blink.
  useEffect(() => {
    let cancelled = false;
    setFailed(false);
    if (!planId || planFormat !== "dxf" || !planUrl) return;
    fetchAndRenderDxf(planId, planUrl)
      .then((dxfRender) => { if (!cancelled) setRendered({ id: planId, dxf: dxfRender }); })
      .catch(() => { if (!cancelled) setFailed(true); });
    return () => { cancelled = true; };
  }, [planId, planUrl, planFormat]);

  if (!plan || !visible) return null;
  if (plan.format === "pdf") return null; // view-only; the manager shows the Open link
  if (plan.format === "dxf" && (failed || !rendered || rendered.id !== plan.id)) return null; // nothing to draw for this plan yet (or unreadable)

  const groupTransform = `translate(${transform.offsetX} ${transform.offsetY}) scale(${transform.scale})`;

  if (plan.format === "dxf" && rendered && rendered.id === plan.id) {
    return (
      <g
        transform={groupTransform}
        opacity={opacity}
        dangerouslySetInnerHTML={{ __html: rendered.dxf.svg }}
      />
    );
  }

  // PNG / JPG: cover the floor bounding box by default, then the align tool.
  return (
    <g transform={groupTransform} opacity={opacity}>
      <image
        href={plan.publicUrl}
        x={viewBox.minX}
        y={viewBox.minY}
        width={viewBox.width}
        height={viewBox.height}
        preserveAspectRatio="xMidYMid meet"
      />
    </g>
  );
}
