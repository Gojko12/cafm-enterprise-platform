"use client";

import { useRef, useState } from "react";
import type { Floor } from "@cafm/shared-schema";
import type { CadPlan } from "@/lib/cafm-data";
import { apiAuthHeaders } from "@/lib/api-auth";
import { useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import { fetchAndRenderDxf, type PlanTransform } from "@/components/modules/plans/CadPlanLayer";
import { openPlanFile, planFileUrl } from "@/lib/plan-file";

/**
 * V83 (Section 133): the "Plan" button on the Floor Plans page. Uploads a
 * 2D CAD drawing (ASCII DXF, PDF, PNG or JPG) for the selected floor, shows
 * its status, controls the overlay (on/off, opacity), runs the align tool
 * (drag on the canvas, scale buttons here) and lists the plan history.
 * The separate "Upload DXF" button (room/desk extraction) is untouched;
 * a hint in this panel explains the difference.
 */

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CadPlanManager({
  floor,
  viewBox,
  planVisible,
  setPlanVisible,
  planOpacity,
  setPlanOpacity,
  alignMode,
  setAlignMode,
  draftTransform,
  setDraftTransform,
}: {
  floor: Floor;
  viewBox: { minX: number; minY: number; width: number; height: number };
  planVisible: boolean;
  setPlanVisible: (value: boolean) => void;
  planOpacity: number;
  setPlanOpacity: (value: number) => void;
  alignMode: boolean;
  setAlignMode: (value: boolean) => void;
  draftTransform: PlanTransform | null;
  setDraftTransform: (value: PlanTransform | null) => void;
}) {
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);

  const plans = (data.cadPlans ?? [])
    .filter((plan) => plan.siteId === activeSiteId && plan.buildingId === floor.bl_id && plan.levelName === floor.LevelName)
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt));
  const activePlan = plans.find((plan) => plan.status === "active") ?? null;
  const buttonTone = activePlan
    ? "border-blue-400 bg-blue-50 text-blue-900 hover:bg-blue-100"
    : "border-gray-300 bg-white text-gray-700 hover:bg-gray-50";

  async function uploadPlan(file: File) {
    if (busy) return;
    setBusy(true);
    setStatus("");
    try {
      const form = new FormData();
      form.append("file", file);
      form.append("siteId", activeSiteId);
      form.append("buildingId", floor.bl_id);
      form.append("levelName", floor.LevelName);
      form.append("uploadedBy", activePerson);
      const response = await fetch("/api/cad-plans", { method: "POST", headers: apiAuthHeaders(), body: form });
      const result: { storagePath?: string; sizeBytes?: number; format?: CadPlan["format"]; fileName?: string; error?: string } = await response.json();
      if (!response.ok || !result.storagePath || !result.format) {
        setStatus(result.error ?? "The upload failed. Please try again.");
        return;
      }
      const planId = crypto.randomUUID();
      let detail = "";
      if (result.format === "dxf") {
        try {
          const fileUrl = await planFileUrl({ id: planId, storagePath: result.storagePath });
          const rendered = await fetchAndRenderDxf(planId, fileUrl);
          if (rendered.entityCount === 0) detail = " Stored, but no drawable entities were found in the DXF.";
          else detail = ` Drawing loaded: ${rendered.entityCount} elements, units: ${rendered.unitName}.`;
        } catch (error) {
          setStatus(`Stored, but the drawing could not be read: ${error instanceof Error ? error.message : "unknown error"}`);
          return;
        }
      }
      const now = new Date().toISOString();
      const newPlan: CadPlan = {
        id: planId,
        siteId: activeSiteId,
        buildingId: floor.bl_id,
        levelName: floor.LevelName,
        format: result.format,
        fileName: result.fileName ?? file.name,
        storagePath: result.storagePath,
        sizeBytes: result.sizeBytes ?? file.size,
        uploadedBy: activePerson,
        uploadedAt: now,
        transform: { offsetX: 0, offsetY: 0, scale: 1 },
        status: "active",
      };
      setData((current) => ({
        ...current,
        cadPlans: [
          ...(current.cadPlans ?? []).map((plan) =>
            plan.siteId === activeSiteId && plan.buildingId === floor.bl_id && plan.levelName === floor.LevelName && plan.status === "active"
              ? { ...plan, status: "superseded" as const }
              : plan,
          ),
          newPlan,
        ],
        cadPlanAuditLog: [
          ...(current.cadPlanAuditLog ?? []),
          { id: crypto.randomUUID(), planId: newPlan.id, siteId: activeSiteId, action: "uploaded", fileName: newPlan.fileName, actor: activePerson, at: now },
        ],
      }));
      setPlanVisible(true);
      setStatus(`Plan added.${detail}`);
    } catch {
      setStatus("The upload failed (network error). Please try again.");
    } finally {
      setBusy(false);
    }
  }

  function startAlign() {
    if (!activePlan) return;
    setDraftTransform({ ...activePlan.transform });
    setAlignMode(true);
  }

  function cancelAlign() {
    setAlignMode(false);
    setDraftTransform(null);
  }

  function saveAlign() {
    if (!activePlan || !draftTransform) return;
    const at = new Date().toISOString();
    setData((current) => ({
      ...current,
      cadPlans: (current.cadPlans ?? []).map((plan) => (plan.id === activePlan.id ? { ...plan, transform: draftTransform } : plan)),
      cadPlanAuditLog: [
        ...(current.cadPlanAuditLog ?? []),
        { id: crypto.randomUUID(), planId: activePlan.id, siteId: activeSiteId, action: "aligned", fileName: activePlan.fileName, actor: activePerson, at },
      ],
    }));
    setAlignMode(false);
    setDraftTransform(null);
    setStatus("Plan position saved.");
  }

  function stepScale(factor: number) {
    setDraftTransform(draftTransform ? { ...draftTransform, scale: Math.min(10, Math.max(0.1, Math.round(draftTransform.scale * factor * 1000) / 1000)) } : draftTransform);
  }

  // V84 (Section 134): Auto-fit scales the whole drawing so it covers the
  // rooms shown, and centres it on them. For a DXF whose rooms were also
  // extracted with "Upload DXF" this is normally unnecessary: the drawing
  // already sits on the same coordinates and lines up on its own.
  async function autoFit() {
    if (!activePlan) return;
    if (activePlan.format === "dxf") {
      try {
        const rendered = await fetchAndRenderDxf(activePlan.id, await planFileUrl(activePlan));
        const drawingWidth = rendered.maxX - rendered.minX;
        const drawingHeight = rendered.maxY - rendered.minY;
        if (drawingWidth <= 0 || drawingHeight <= 0) {
          setStatus("Auto-fit needs a drawing with drawable content.");
          return;
        }
        const fit = Math.min(viewBox.width / drawingWidth, viewBox.height / drawingHeight);
        setDraftTransform({
          offsetX: Math.round((viewBox.minX - rendered.minX * fit + (viewBox.width - drawingWidth * fit) / 2) * 10000) / 10000,
          offsetY: Math.round((viewBox.minY - rendered.minY * fit + (viewBox.height - drawingHeight * fit) / 2) * 10000) / 10000,
          scale: Math.round(fit * 10000) / 10000,
        });
        setStatus("Auto-fit applied. Fine-tune by dragging if needed, then Save.");
      } catch (error) {
        setStatus(`Auto-fit failed: ${error instanceof Error ? error.message : "unknown error"}`);
      }
    } else {
      setDraftTransform({ offsetX: 0, offsetY: 0, scale: 1 });
      setStatus("Auto-fit applied. Fine-tune by dragging if needed, then Save.");
    }
  }

  // V90 (Section 140): remove the active plan without a state API call.
  // The record is deleted from cadPlans and the removal is appended to the
  // audit log; the stored file stays in the bucket (harmless, unreferenced).
  // The server schema only allows status active|superseded, so deleting the
  // record is the honest representation of "removed". Rooms never change.
  function removePlan() {
    if (!activePlan) return;
    const fileName = activePlan.fileName;
    if (!window.confirm(`Remove the plan "${fileName}" from this floor? Rooms stay untouched; the stored file remains in the bucket.`)) return;
    const planId = activePlan.id;
    const at = new Date().toISOString();
    setData((current) => ({
      ...current,
      cadPlans: (current.cadPlans ?? []).filter((plan) => plan.id !== planId),
      cadPlanAuditLog: [
        ...(current.cadPlanAuditLog ?? []),
        { id: crypto.randomUUID(), planId, siteId: activeSiteId, action: "removed", fileName, actor: activePerson, at },
      ],
    }));
    setStatus("Plan removed. Rooms are untouched.");
  }

  function acceptFile(list: FileList | null) {
    const file = list?.[0];
    if (file) void uploadPlan(file);
  }

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-sm font-medium ${alignMode ? "border-amber-500 bg-amber-500 text-white" : buttonTone}`}
        title="Upload or manage the 2D CAD plan for this floor"
      >
        🗺 {alignMode ? "Aligning…" : activePlan ? `Plan: ${activePlan.fileName.length > 18 ? `${activePlan.fileName.slice(0, 15)}…` : activePlan.fileName}` : "Plan"}
      </button>
      {open && (
        <div className="absolute right-0 top-full mt-2 w-96 rounded-lg border border-gray-200 bg-white p-4 shadow-xl z-30 text-sm">
          {activePlan ? (
            <div className="space-y-3">
              <div>
                <p className="font-semibold text-gray-900 break-all">{activePlan.fileName}</p>
                <p className="text-xs text-gray-500">
                  {activePlan.format.toUpperCase()} • {formatSize(activePlan.sizeBytes)} • {activePlan.uploadedBy} • {new Date(activePlan.uploadedAt).toLocaleString()}
                </p>
              </div>
              {alignMode && draftTransform ? (
                <div className="rounded border border-amber-300 bg-amber-50 p-3 space-y-2">
                  <p className="font-medium text-amber-900">Align the plan</p>
                  <p className="text-xs text-amber-800">Drag the plan on the canvas to move it, or press Auto-fit to scale it to the rooms. Then Save.</p>
                  <div className="flex items-center gap-2">
                    <button type="button" onClick={() => stepScale(1 / 1.05)} className="rounded border border-amber-400 bg-white px-2 py-1 font-medium">−5%</button>
                    <span className="w-16 text-center font-semibold">{Math.round(draftTransform.scale * 100)}%</span>
                    <button type="button" onClick={() => stepScale(1.05)} className="rounded border border-amber-400 bg-white px-2 py-1 font-medium">+5%</button>
                    <button type="button" onClick={() => setDraftTransform({ offsetX: 0, offsetY: 0, scale: 1 })} className="rounded border border-amber-400 bg-white px-2 py-1">Reset</button>
                    <button type="button" onClick={() => void autoFit()} title="Scale the drawing to cover the rooms and centre it on them" className="rounded border border-amber-400 bg-white px-2 py-1">Auto-fit</button>
                  </div>
                  <div className="flex items-center gap-2 pt-1">
                    <button type="button" onClick={saveAlign} className="rounded bg-amber-600 px-3 py-1 font-medium text-white hover:bg-amber-700">Save position</button>
                    <button type="button" onClick={cancelAlign} className="rounded border border-amber-400 bg-white px-3 py-1">Cancel</button>
                  </div>
                </div>
              ) : (
                <>
                  <div className="flex items-center gap-3">
                    <label className="flex items-center gap-2 cursor-pointer">
                      <input type="checkbox" checked={planVisible} onChange={(event) => setPlanVisible(event.target.checked)} className="rounded border-gray-300" />
                      <span className="font-medium text-gray-700">Show plan</span>
                    </label>
                    <label className="flex items-center gap-2 grow">
                      <span className="whitespace-nowrap text-gray-600">Opacity</span>
                      <input type="range" min={0.1} max={1} step={0.05} value={planOpacity} onChange={(event) => setPlanOpacity(Number(event.target.value))} className="grow" />
                    </label>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={startAlign}
                      disabled={activePlan.format === "pdf"}
                      className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 font-medium hover:bg-gray-50 disabled:opacity-50"
                      title={activePlan.format === "pdf" ? "PDF plans are view-only" : "Move and resize the plan so it lines up with the rooms"}
                    >
                      Align plan
                    </button>
                    {activePlan.format === "pdf" && (
                      <button
                        type="button"
                        onClick={() => void openPlanFile(activePlan)}
                        className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 font-medium hover:bg-gray-50"
                      >
                        Open plan ↗
                      </button>
                    )}
                    <button type="button" onClick={() => fileInput.current?.click()} disabled={busy} className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 font-medium hover:bg-gray-50 disabled:opacity-50">
                      {busy ? "Uploading…" : "Replace plan"}
                    </button>
                    <button type="button" onClick={removePlan} disabled={busy} title="Remove the plan from this floor; rooms stay untouched"
                      className="rounded-lg border border-rose-300 bg-white px-3 py-1.5 font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50">
                      Remove plan
                    </button>
                  </div>
                </>
              )}
              {plans.length > 1 && (
                <details className="text-xs">
                  <summary className="cursor-pointer font-medium text-gray-600">History ({plans.length - 1} older)</summary>
                  <ul className="mt-1 space-y-0.5 text-gray-500">
                    {plans.slice(1).map((plan) => (
                      <li key={plan.id} className="flex justify-between gap-2">
                        <span className="break-all">{plan.fileName}</span>
                        <span className="whitespace-nowrap">{new Date(plan.uploadedAt).toLocaleDateString()} by {plan.uploadedBy}</span>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
              <p className="text-xs text-gray-400">To also extract rooms and desks from a DXF, use the "Upload DXF" button. This panel only manages the drawing overlay.</p>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-gray-600">No CAD plan yet for this floor. Upload a drawing to show it under the rooms:</p>
              <div
                onDragOver={(event) => { event.preventDefault(); setDragOver(true); }}
                onDragLeave={() => setDragOver(false)}
                onDrop={(event) => { event.preventDefault(); setDragOver(false); acceptFile(event.dataTransfer.files); }}
                onClick={() => fileInput.current?.click()}
                className={`rounded-lg border-2 border-dashed p-4 text-center cursor-pointer ${dragOver ? "border-blue-500 bg-blue-50" : "border-gray-300 bg-gray-50"}`}
              >
                <p className="font-medium text-gray-700">{busy ? "Uploading…" : "Drop a file here or click to browse"}</p>
                <p className="mt-1 text-xs text-gray-500">DXF (best, aligns automatically) • PDF (opens in a new tab) • PNG/JPG (align tool) • up to 25 MB</p>
              </div>
              <p className="text-xs text-gray-400">DWG files cannot be shown in a browser; save the drawing as DXF in AutoCAD first. Use the separate "Upload DXF" button if you want rooms and desks extracted.</p>
            </div>
          )}
          <input ref={fileInput} type="file" accept=".dxf,.pdf,.png,.jpg,.jpeg" className="hidden" onChange={(event) => { acceptFile(event.target.files); event.target.value = ""; }} />
          {status && <p className="mt-2 text-xs text-gray-700 break-words">{status}</p>}
        </div>
      )}
    </div>
  );
}
