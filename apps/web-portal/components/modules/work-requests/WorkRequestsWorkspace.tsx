"use client";

import React from "react";
import type { WR_Type } from "@cafm/shared-schema";
import { LongJobDrawer } from "@/components/modules/long-jobs/LongJobDrawer";
import { FastJobModal } from "@/components/modules/FastJobModal";
import { PMWorkRequestPopup } from "@/components/modules/PMWorkRequestPopup";
import { PmAlignmentHub, useCoordinationActionCount } from "@/components/modules/PmAlignmentHub";
import { FJWorkRequestPopup } from "@/components/modules/FJWorkRequestPopup";
import { LJWorkRequestPopup } from "@/components/modules/LJWorkRequestPopup";
import { WRDataGrid } from "@/components/modules/WRDataGrid";
import { useWorkRequestsQueue } from "./useWorkRequestsQueue";
import { useApp } from "@/lib/hooks/useApp";

// V156 (Section 205): pmView.queue / pmView.hub - which PM views the person may see.
import { usePmContentAccess } from "@/lib/pm-content-access";
import { WorkRequestsFilterBar, WorkRequestSignalFilters } from "./WorkRequestsFilterBar";
import { WorkRequestCards } from "./WorkRequestCards";

/**
 * Shared PM / FJ / LJ queue workspace rendered by the dedicated
 * `/preventive-maintenance`, `/fast-jobs` and `/long-jobs` routes.
 */
export function WorkRequestsWorkspace({ fixedType }: { fixedType: WR_Type }) {
  const queue = useWorkRequestsQueue(fixedType);
  // V66 (Section 116): a per-person module revocation hides the page entirely.
  const { moduleAccessDenied } = useApp();
  const moduleLabel = fixedType === "PM" ? "Preventive Maintenance" : fixedType === "FJ" ? "Fast Jobs" : "Long Jobs";
  const moduleKey = fixedType === "PM" ? "preventiveMaintenance" : fixedType === "FJ" ? "fastJobs" : "longJobs";
  const {
    workRequests, activeSiteId, view, filterVersion, groupLJ, pmView, setPmView, initialTab, setInitialTab,
    drawerOpen, setDrawerOpen, fastJobOpen, setFastJobOpen, drawerMode, setDrawerMode,
    selectedWR, setSelectedWR, pmPopupWR, setPmPopupWR, filteredRequests, setColumnFilterCount,
    handleViewWR, handleEscalateToLJ, handleSubmitWR, handleSubmitFJ, assignedOnly,
  } = queue;
  const coordinationActionCount = useCoordinationActionCount(90);
  // V156 (Section 205): view-level revocation below the module key. The switcher only shows
  // allowed views, a denied pmView (incl. a ?view=hub deep link) falls back to the first allowed
  // view, and BOTH denied while the module itself is allowed shows the no-access card.
  const { views: pmViews } = usePmContentAccess();
  const pmViewsBothDenied = fixedType === "PM" && !pmViews.queue && !pmViews.hub;
  const effectivePmView: "queue" | "hub" = fixedType !== "PM" ? pmView
    : pmViews[pmView] ? pmView
    : pmViews.queue ? "queue" : "hub";

  if (moduleAccessDenied(moduleKey) || pmViewsBothDenied) {
    return (
      <div className="space-y-4 p-6">
        <h1 className="text-xl font-semibold">{moduleLabel} · no access</h1>
        <p className="text-sm text-slate-600">
          Your access profile does not include this module. Ask an administrator to restore it
          under People &amp; Permissions &rarr; Person Permission Exceptions.
        </p>
      </div>
    );
  }

  const signalFilters = <WorkRequestSignalFilters queue={queue} requestType={fixedType} />;
  const pmViewSwitcher = fixedType === "PM" ? <div className="flex flex-wrap gap-2" role="group" aria-label="PM view">
    {pmViews.queue && <button type="button" aria-pressed={effectivePmView === "queue"} onClick={() => setPmView("queue")} className={`rounded px-3 py-2 text-sm ${effectivePmView === "queue" ? "bg-blue-600 text-white" : "border bg-white"}`}>PM Work Requests Queue</button>}
    {pmViews.hub && <button type="button" aria-pressed={effectivePmView === "hub"} onClick={() => setPmView("hub")} className={`rounded px-3 py-2 text-sm ${effectivePmView === "hub" ? "bg-blue-600 text-white" : "border bg-white"}`}>Team Alignment &amp; Newsflash Hub ({coordinationActionCount} needing action)</button>}
  </div> : null;

  const pmPopupElement = pmPopupWR && <PMWorkRequestPopup
    initialTab={initialTab}
    key={`${pmPopupWR.SiteId}-${pmPopupWR.WR_ID}`}
    workRequest={workRequests.find((wr) => wr.WR_ID === pmPopupWR.WR_ID && wr.SiteId === pmPopupWR.SiteId) ?? pmPopupWR}
    onClose={() => setPmPopupWR(null)}
    onNavigate={(id) => {
      setInitialTab(undefined);
      const target = workRequests.find((wr) => wr.WR_ID === id && wr.SiteId === activeSiteId);
      if (!target) { alert(`Work request ${id} is not available at this site.`); return; }
      if (target.WR_Type === "LJ") {
        setPmPopupWR(null);
        setSelectedWR(target);
        setDrawerMode("view");
        setDrawerOpen(false);
      } else if (target.WR_Type === "FJ") {
        setPmPopupWR(null);
        setSelectedWR(target);
        setDrawerMode("view");
      } else {
        setPmPopupWR(target);
      }
    }}
    onEscalateToLJ={(wr) => {
      setPmPopupWR(null);
      handleEscalateToLJ(wr);
    }}
  />;

  if (fixedType === "PM" && effectivePmView === "hub") return (
    <div className="space-y-6 p-6">
      {pmViewSwitcher}
      <PmAlignmentHub onOpenWR={(id) => {
        const target = workRequests.find((wr) => wr.WR_ID === id && wr.SiteId === activeSiteId);
        if (!target) return;
        // V156: when the queue view is denied the popup opens on top of the hub instead.
        setInitialTab(undefined); setPmView(pmViews.queue ? "queue" : "hub"); setPmPopupWR(target);
      }} />
      {pmPopupElement}
    </div>
  );

  return (
    <div className="space-y-6 p-6">
      {/* V154 (Section 203): explains the smaller list when the queue is assigned-only scoped. */}
      {assignedOnly && <p className="rounded-lg border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-900">Assigned-only view: you see work requests assigned to you or created by you.</p>}
      {pmViewSwitcher}
      <WorkRequestsFilterBar queue={queue} requestType={fixedType} />
      {view === "card" && signalFilters}
      {view === "grid"
        ? <WRDataGrid key={`${activeSiteId}-${fixedType}-${filterVersion}`} requestType={fixedType} requests={filteredRequests} onOpen={handleViewWR} grouped={fixedType === "LJ" && groupLJ} onFilterCount={setColumnFilterCount} signalFilters={signalFilters} />
        : <WorkRequestCards queue={queue} requestType={fixedType} />}

      {pmPopupElement}
      {selectedWR && drawerMode === "view" && selectedWR.WR_Type === "FJ" && <FJWorkRequestPopup
        initialTab={initialTab === "Checklist - Smart PM" ? initialTab : undefined}
        key={`${selectedWR.SiteId}-${selectedWR.WR_ID}`}
        workRequest={workRequests.find((wr) => wr.WR_ID === selectedWR.WR_ID && wr.SiteId === selectedWR.SiteId) ?? selectedWR}
        onClose={() => setSelectedWR(null)}
        onNavigate={(id) => {
          setInitialTab(undefined);
          const target = workRequests.find((wr) => wr.WR_ID === id && wr.SiteId === activeSiteId);
          if (!target) { alert(`Work request ${id} is not available at this site.`); return; }
          if (target.WR_Type === "PM") {
            setSelectedWR(null);
            setPmPopupWR(target);
          } else {
            setSelectedWR(target);
            setDrawerMode("view");
          }
        }}
        onEscalateToLJ={(wr) => {
          setSelectedWR(null);
          handleEscalateToLJ(wr);
        }}
      />}
      {selectedWR && drawerMode === "view" && selectedWR.WR_Type === "LJ" && <LJWorkRequestPopup
        initialTab={initialTab === "Checklist - Smart PM" ? initialTab : undefined}
        key={`${selectedWR.SiteId}-${selectedWR.WR_ID}`}
        workRequest={workRequests.find((wr) => wr.WR_ID === selectedWR.WR_ID && wr.SiteId === selectedWR.SiteId) ?? selectedWR}
        onClose={() => setSelectedWR(null)}
        onNavigate={(id) => {
          setInitialTab(undefined);
          const target = workRequests.find((wr) => wr.WR_ID === id && wr.SiteId === activeSiteId);
          if (!target) { alert(`Work request ${id} is not available at this site.`); return; }
          if (target.WR_Type === "PM") {
            setSelectedWR(null);
            setPmPopupWR(target);
          } else setSelectedWR(target);
        }}
      />}
      <LongJobDrawer
        key={`${activeSiteId}-${drawerMode}-${selectedWR?.WR_ID || "new"}-${drawerOpen}`}
        isOpen={drawerOpen && drawerMode !== "view"}
        onClose={() => setDrawerOpen(false)}
        onSubmit={handleSubmitWR}
        onNavigate={(id) => {
          const target = workRequests.find((wr) => wr.WR_ID === id && wr.SiteId === activeSiteId);
          if (!target) { alert(`Work request ${id} is not available at this site.`); return; }
          setSelectedWR(target);
          setDrawerMode("view");
        }}
        workRequest={selectedWR ? workRequests.find((wr) => wr.WR_ID === selectedWR.WR_ID && wr.SiteId === selectedWR.SiteId) ?? selectedWR : null}
        mode={drawerMode}
      />
      <FastJobModal
        isOpen={fastJobOpen}
        onClose={() => setFastJobOpen(false)}
        onSubmit={handleSubmitFJ}
      />
    </div>
  );
}
