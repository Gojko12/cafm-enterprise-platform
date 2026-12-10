import { notify } from "./lib/toast";
import { getSyncedDeletedWrIds } from "./lib/deleted-wr-ids";
import { MOBILE_APP_VERSION } from "./version";
import { logChecklistCorrections, checklistAnswerFingerprint } from "@cafm/shared-schema";
import React, { useState, useEffect, useCallback, useRef } from "react";
import { initOfflineEngine, OfflineEngine } from "./lib/offline-engine";
import { getDB } from "./lib/db";
import { persistActiveTimers, restoreActiveTimers } from "./lib/timer-state";
import {
  MobileDrawer,
  MenuButton,
  TechnicianHome,
  AdvancedFilterPanel,
  QRScanner,
  EquipmentInspectionView,
  PM_StepDefinition,
} from "./components";
import {
  BaseWorkRequest,
  Building,
  Floor,
  Room,
  Equipment,
  SiteId,
  WR_Statuses,
  LocationFreezeSchema,
  UserAccessProfileSchema,
  SiteStakeholderTeamSchema,
  SiteCoordinationRequirementSchema,
  PmCoordinationRecordSchema,
  evaluatePmGate,
  CLASSICAL_TRADES,
  allocateWorkRequestId,
  SiteSlaConfigSchema,
} from "@cafm/shared-schema";
import type { LocationFreeze, UserAccessProfile, TechnicianFieldUpdate, SiteStakeholderTeam, SiteCoordinationRequirement, PmCoordinationRecord, PM_Schedule, SiteSlaConfig } from "@cafm/shared-schema";
import { mobileFjSlaFields } from "./lib/fj-sla-mobile";
import { z } from "zod";
import { applyFilters, extractPctKey, matchesAgenda, useFilterStore } from "./lib/store";
import { classifyEquipmentWRs } from "./lib/equipment-wrs";
import type { FilterCriteria } from "./lib/store";
import { MobileChecklist } from "./components/MobileChecklist";
import { readWrViewMode, WR_VIEW_MODE_KEY, readWrLayout, WR_LAYOUT_KEY } from "./components/TechnicianHome";
import type { WrLayout } from "./components/TechnicianHome";
import type { Agenda } from "./components/TechnicianHome";
import type { WorkTypeCode } from "./lib/store";
import { ProfileSettings } from "./components/ProfileSettings";
import { ExecutionHub } from "./components/ExecutionHub";
import { TimerCard, TimersPage, timerClock } from "./components/RunningTimers";
import { FieldUpdateModal } from "./components/FieldUpdateModal";
import { fieldReasonLabels, urgencyLabels } from "../../web-portal/lib/field-updates";
import { stable } from "./lib/portal-sync";
import { AuditInspection } from "./components/AuditInspection";
import { PhoneShare } from "../../web-portal/components/common/PhoneShare";
import { FreezeChecklistGate } from "./components/FreezeSafetyGate";
import { buildFreezeAcknowledgment, getWorkRequestFreezes, localNowIso } from "../../web-portal/lib/location-freezes";

type AppView = "home" | "hub" | "checklist" | "scanner" | "inspection" | "qa-spot-check" | "timers" | "audit-assurance" | "settings";
const siteContextSchema = z.object({
  craftspeople: z.array(z.object({ id: z.string(), Name: z.string(), LastName: z.string(), Trade: z.string(), HourlyRate: z.number(), SiteId: z.string() })),
  locationFreezes: z.array(LocationFreezeSchema),
  userAccessProfiles: z.array(UserAccessProfileSchema).default([]),
  stakeholderTeams: z.array(SiteStakeholderTeamSchema).default([]),
  coordinationRequirements: z.array(SiteCoordinationRequirementSchema).default([]),
  pmCoordination: z.array(PmCoordinationRecordSchema).default([]),
  // V151 (Section 198): the synced site SLA config rides the site context so FJ creation can compute SLA offline.
  siteSlaConfig: SiteSlaConfigSchema.optional(),
});
type Technician = z.infer<typeof siteContextSchema>["craftspeople"][number];
const normalizePerson = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().replace(/\s+/g, " ").toLowerCase();
function findProfile(profiles: UserAccessProfile[], person: Technician | undefined, site: SiteId) {
  if (!person) return undefined;
  const candidates = profiles.filter((profile) => profile.siteId === site);
  const linked = candidates.find((profile) => profile.linkedCraftpersonId === person.id);
  if (linked) return linked;
  const fullName = normalizePerson(`${person.Name} ${person.LastName}`);
  const full = candidates.filter((profile) => !profile.linkedCraftpersonId && [profile.personName, profile.fullName].some((name) => normalizePerson(name) === fullName));
  if (full.length === 1) return full[0];
  if (full.length) return undefined;
  const firstName = normalizePerson(person.Name);
  const first = candidates.filter((profile) => !profile.linkedCraftpersonId && [profile.personName, profile.fullName].some((name) => normalizePerson(name) === firstName));
  return first.length === 1 ? first[0] : undefined;
}

// Legacy site ids saved by older versions are moved to the official ones so saved selections never point at a dead site.
function migrateLegacyLocalStorage() {
  try {
    for (const [from, to] of [["SITE-01", "02-ESOC"], ["SITE-02", "01-ESTEC"], ["SITE-03", "03-HQ"], ["SITE-04", "04-ESRIN"], ["SITE-05", "05-ESAC"]]) {
      for (const prefix of ["cafm-technician:", "cafm-active-timers:"]) {
        const old = localStorage.getItem(`${prefix}${from}`);
        if (old === null) continue;
        if (localStorage.getItem(`${prefix}${to}`) === null) localStorage.setItem(`${prefix}${to}`, old);
        localStorage.removeItem(`${prefix}${from}`);
      }
    }
  } catch { /* storage unavailable */ }
}
if (typeof window !== "undefined") migrateLegacyLocalStorage();

export default function App() {
  const [currentView, setCurrentView] = useState<AppView>("home");
  const [activeSiteId, setActiveSiteId] = useState<SiteId>("02-ESOC");
  const [currentTechnicianId, setCurrentTechnicianId] = useState<string>("");
  const [technicians, setTechnicians] = useState<z.infer<typeof siteContextSchema>["craftspeople"]>([]);
  const [siteSlaConfig, setSiteSlaConfig] = useState<SiteSlaConfig | undefined>(undefined);
  const [freezes, setFreezes] = useState<LocationFreeze[]>([]);
  const [coordination, setCoordination] = useState<{ teams: SiteStakeholderTeam[]; requirements: SiteCoordinationRequirement[]; records: PmCoordinationRecord[]; schedules: PM_Schedule[] }>({ teams: [], requirements: [], records: [], schedules: [] });
  const pmGate = useCallback((wr: BaseWorkRequest) => {
    if (wr.WR_Type !== "PM" || !wr.ScheduleId) return undefined;
    const schedule = coordination.schedules.find((item) => item.ScheduleId === wr.ScheduleId && item.SiteId === wr.SiteId);
    if (!schedule?.affectedTeamIds?.length && !schedule?.requirementIds?.length) return undefined;
    const record = coordination.records.find((item) => item.wrId === wr.WR_ID || (item.pmsId === wr.ScheduleId && item.targetDate === (wr.DueDate ?? "").slice(0, 10)));
    const gate = evaluatePmGate({ teamIds: schedule.affectedTeamIds, requirementIds: schedule.requirementIds, teams: coordination.teams, requirements: coordination.requirements, record });
    return gate.state === "None" ? undefined : gate;
  }, [coordination]);
  const [profiles, setProfiles] = useState<z.infer<typeof UserAccessProfileSchema>[]>([]);
  const [followUpDescription, setFollowUpDescription] = useState("");
  const [followUpStep, setFollowUpStep] = useState<{ id: string; label: string }>();
  const [creatingFollowUp, setCreatingFollowUp] = useState(false);
  const [followUpOpen, setFollowUpOpen] = useState(false);
  const [followUpError, setFollowUpError] = useState("");
  const [openCompletion, setOpenCompletion] = useState(false);
  const [checklistStart, setChecklistStart] = useState(0);
  const [now, setNow] = useState(Date.now());
  const [loadedSite, setLoadedSite] = useState<SiteId | null>(null);
  const [timerStorageError, setTimerStorageError] = useState("");
  const [focusTimer, setFocusTimer] = useState(false);
  const [fieldWR, setFieldWR] = useState<string | null>(null);
  const [fieldNotice, setFieldNotice] = useState("");
  const checklistNavigation = useRef<((destination: () => void) => void) | null>(null);
  const hubNavigation = useRef<(() => boolean) | null>(null);
  const savingWR = useRef(false);
  // V129 (Section 178): checklist answers now sync immediately (no debounce timer ref needed).
  const activeSelection = useRef({ activeSiteId, currentTechnicianId });
  activeSelection.current = { activeSiteId, currentTechnicianId };

  // State
  const [engine, setEngine] = useState<OfflineEngine | null>(null);
  const [isSimulatedOffline, setIsSimulatedOffline] = useState(false);
  const [browserOnline, setBrowserOnline] = useState(navigator.onLine);
  const [apiReachable, setApiReachable] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [syncNotice, setSyncNotice] = useState("");
  useEffect(() => { if (!syncNotice) return; const id = window.setTimeout(() => setSyncNotice(""), 2500); return () => window.clearTimeout(id); }, [syncNotice]);
  const [toast, setToast] = useState("");
  const [installError, setInstallError] = useState(false);
  const [phoneFrame, setPhoneFrame] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [apiBase, setApiBase] = useState("");
  const [settingsError, setSettingsError] = useState("");
  const resumedSync = useRef(false);
  const lastBackgroundError = useRef("");
  const syncFailures = useRef(0); // V96 (Section 146): consecutive background sync failures -> slower polling
  const [myWRs, setMyWRs] = useState<BaseWorkRequest[]>([]);
  const [unassignedWRs, setUnassignedWRs] = useState<BaseWorkRequest[]>([]);
  const [siteWRs, setSiteWRs] = useState<BaseWorkRequest[]>([]);
  const [buildings, setBuildings] = useState<Building[]>([]);
  const [floors, setFloors] = useState<Floor[]>([]);
  const [rooms, setRooms] = useState<Room[]>([]);
  const [equipment, setEquipment] = useState<Equipment[]>([]);
  const [siteEquipment, setSiteEquipment] = useState<Equipment[]>([]);

  // Selected items for views
  const [selectedWR, setSelectedWR] = useState<BaseWorkRequest | null>(null);
  const [selectedEquipment, setSelectedEquipment] = useState<Equipment | null>(null);
  const [checklistSteps, setChecklistSteps] = useState<PM_StepDefinition[]>([]);

  // Filters
  const filters = useFilterStore((state) => state.filters);
  const setFilter = useFilterStore((state) => state.setFilter);
  const appliedFilters = filters;
  const [resetSignal, setResetSignal] = useState(0);
  const [pctOpen, setPctOpen] = useState(false);
  const [wrViewMode, setWrViewMode] = useState<"card" | "compact">(readWrViewMode);
  const [wrLayout, setWrLayout] = useState<WrLayout>(readWrLayout);
  const changeLayout = (next: WrLayout) => { setWrLayout(next); try { localStorage.setItem(WR_LAYOUT_KEY, next); } catch { /* storage unavailable */ } };
  const [lastSyncAt, setLastSyncAt] = useState<Date>();
  const [agenda, setAgenda] = useState<Agenda>("agenda");
  const substatusInitSite = useRef<string | null>(null);
  const [homeTab, setHomeTab] = useState<"my-wrs" | "unassigned">("my-wrs");
  const [menuOpen, setMenuOpen] = useState(false);
  const siteDefaultPercents = (() => {
    const values = [...new Set(siteWRs.map((wr) => Number(extractPctKey(wr).replace("%", ""))).filter(Number.isFinite))].sort((a, b) => a - b);
    const preferred = values.filter((value) => value === 50 || value === 55);
    return preferred.length ? preferred : values.filter((value) => value < 78);
  })();
  const defaultSubstatuses = siteDefaultPercents;
  const defaultKey = siteDefaultPercents.join(",");
  // Options are scoped to the selected work type, My/Unassigned scope, and the location/trade filters.
  const percentCounts = new Map<number, number>();
  const optionPool = applyFilters(homeTab === "my-wrs" ? myWRs : unassignedWRs, { ...appliedFilters, selectedSubstatuses: [] })
    .filter((wr) => matchesAgenda(wr, agenda, currentTechnicianId, now));
  for (const wr of optionPool) { const key = extractPctKey(wr); const value = Number(key.replace("%", "")); if (key) percentCounts.set(value, (percentCounts.get(value) ?? 0) + 1); }
  for (const Percentage of appliedFilters.selectedSubstatuses ?? []) {
    const key = extractPctKey({ Percentage });
    const value = Number(key.replace("%", ""));
    if (key && !percentCounts.has(value)) percentCounts.set(value, 0);
  }
  const substatusOptions = [...percentCounts.entries()].sort(([a], [b]) => a - b).map(([value, count]) => ({ value, count }));
  const effectiveFilters = appliedFilters;
  useEffect(() => {
    if (loadedSite !== activeSiteId || !siteWRs.length || substatusInitSite.current === activeSiteId) return;
    substatusInitSite.current = activeSiteId;
    const defaults = defaultKey ? defaultKey.split(",").map(Number) : [];
    useFilterStore.getState().setFilter("selectedSubstatuses", defaults);
  }, [loadedSite, activeSiteId, siteWRs.length, defaultKey]);
  const workTypes: WorkTypeCode[] = appliedFilters.workTypes ?? [];
  const setWorkTypes = (types: WorkTypeCode[]) => {
    useFilterStore.getState().setFilter("workTypes", types);
  };
  const handleResetFilters = () => {
    const defaults = defaultKey ? defaultKey.split(",").map(Number) : [];
    const base: FilterCriteria = { workTypes: [], selectedEquipmentCodes: new Set(), selectedSubstatuses: defaults };
    useFilterStore.setState({ filters: base });
    setPctOpen(false);
    setAgenda("agenda");
    setResetSignal((value) => value + 1);
  };

  const refreshData = useCallback(async () => {
    const db = await getDB();
    const [storedBuildings, storedFloors, storedRooms, storedEquipment, storedRequests, context, storedSchedules] = await Promise.all([
      db.getAll("buildings"), db.getAll("floors"), db.getAll("rooms"),
      db.getAll("equipment"), db.getAll("workRequests"), db.get("syncMetadata", `siteContext:${activeSiteId}`), db.getAll("schedules"),
    ]);
    if (activeSelection.current.activeSiteId !== activeSiteId ||
        activeSelection.current.currentTechnicianId !== currentTechnicianId) return;
    let siteRequests = storedRequests.filter((item) => item.SiteId === activeSiteId);
    try { siteRequests = restoreActiveTimers(activeSiteId, siteRequests); }
    catch (error) {
      console.error("Could not restore active timer state:", error);
      setTimerStorageError(error instanceof Error ? error.message : "Could not restore active timer state.");
    }
    const siteContext = context ? siteContextSchema.parse(JSON.parse(context.value)) : { craftspeople: [], locationFreezes: [], userAccessProfiles: [], stakeholderTeams: [], coordinationRequirements: [], pmCoordination: [] };
    setSiteSlaConfig(siteContext.siteSlaConfig);
    setCoordination({ teams: siteContext.stakeholderTeams.filter((item) => item.siteId === activeSiteId), requirements: siteContext.coordinationRequirements.filter((item) => item.siteId === activeSiteId), records: siteContext.pmCoordination.filter((item) => item.siteId === activeSiteId), schedules: storedSchedules.filter((item) => item.SiteId === activeSiteId) });
    const people = siteContext.craftspeople.filter((item) => item.SiteId === activeSiteId);
    setTechnicians(people);
    setFreezes(siteContext.locationFreezes.filter((item) => item.siteId === activeSiteId));
    setProfiles(siteContext.userAccessProfiles.filter((item) => item.siteId === activeSiteId));
    const technician = people.find((item) => item.id === currentTechnicianId);
    if (!technician && people.length) {
      const saved = localStorage.getItem(`cafm-technician:${activeSiteId}`);
      const hasOpenAssigned = (person: { id: string }) => siteRequests.some((wr) => wr.Percentage === 50 && (wr.AssignedUserIds?.includes(person.id) || wr.AssignedCraftpersonIds.includes(person.id)));
      const preferred = people.find((item) => item.id === saved) ?? people.find(hasOpenAssigned) ?? people.find((item) => normalizePerson(`${item.Name} ${item.LastName}`) === "gregor gojkosek") ?? people[0];
      setCurrentTechnicianId(preferred.id);
      return;
    }
    setSiteWRs(siteRequests);
    setLoadedSite(activeSiteId);
    setMyWRs(siteRequests.filter((wr) => wr.AssignedUserIds?.includes(currentTechnicianId) || wr.AssignedCraftpersonIds.includes(currentTechnicianId)));
    const access = findProfile(siteContext.userAccessProfiles, technician, activeSiteId);
    const trades = access?.vpaTrades ?? (technician ? CLASSICAL_TRADES : []);
    const buildingAllowed = (building: string) => !!technician && (!access?.vpaBuildingIds.length || access.vpaBuildingIds.includes(building));
    setBuildings(storedBuildings.filter((item) => item.SiteId === activeSiteId && buildingAllowed(item.bl_id)));
    setFloors(storedFloors.filter((item) => item.SiteId === activeSiteId && buildingAllowed(item.bl_id)));
    setRooms(storedRooms.filter((item) => item.SiteId === activeSiteId && buildingAllowed(item.bl_id)));
    setEquipment(storedEquipment.filter((item) => item.SiteId === activeSiteId && buildingAllowed(item.bl_id) && !!item.PrimaryTradeId && trades.some((trade) => trade === item.PrimaryTradeId)));
    setSiteEquipment(storedEquipment.filter((item) => item.SiteId === activeSiteId));
    setUnassignedWRs(siteRequests.filter((wr) => !wr.AssignedCraftpersonIds.length && !wr.CraftpersonAssignments?.length && !!technician && trades.some((trade) => trade === wr.TradeName || trade === wr.TradeId) && buildingAllowed(wr.bl_id)));
    setSelectedWR((current) => current ? siteRequests.find((wr) => wr.WR_ID === current.WR_ID) ?? current : null);
  }, [activeSiteId, currentTechnicianId]);

  useEffect(() => {
    setEngine(initOfflineEngine());
    try { setApiBase(localStorage.getItem("cafm_api_base_url") ?? ""); }
    catch (error) { setSettingsError(error instanceof Error ? error.message : "Could not read the API base setting."); }
  }, []);
  useEffect(() => {
    const show = (event: Event) => { if (event instanceof CustomEvent && typeof event.detail === "string") setToast(event.detail); };
    window.addEventListener("cafm-toast", show);
    return () => window.removeEventListener("cafm-toast", show);
  }, []);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(""), 5000);
    return () => window.clearTimeout(id);
  }, [toast]);
  useEffect(() => {
    if (currentTechnicianId) localStorage.setItem(`cafm-technician:${activeSiteId}`, currentTechnicianId);
  }, [activeSiteId, currentTechnicianId]);
  useEffect(() => {
    const online = () => setBrowserOnline(navigator.onLine);
    const connection = (event: Event) => { if (event instanceof CustomEvent) setApiReachable(event.detail === true); };
    const installation = () => setInstallError(true);
    window.addEventListener("online", online); window.addEventListener("offline", online);
    window.addEventListener("cafm-sync-connection", connection); window.addEventListener("cafm-offline-install-error", installation);
    return () => { window.removeEventListener("online", online); window.removeEventListener("offline", online); window.removeEventListener("cafm-sync-connection", connection); window.removeEventListener("cafm-offline-install-error", installation); };
  }, []);
  useEffect(() => {
    let active = true;
    const update = () => { void getDB().then(async (db) => {
      const [mutations, photos] = await Promise.all([db.countFromIndex("syncQueue", "by-status", "PENDING"), db.countFromIndex("photoQueue", "by-status", "PENDING")]);
      if (active) setPendingCount(mutations + photos);
    }).catch((error: unknown) => { console.error("Could not count queued changes:", error); if (active) setSyncNotice("Could not read the offline queue."); }); };
    update(); const interval = window.setInterval(update, 2000);
    return () => { active = false; window.clearInterval(interval); };
  }, []);

  useEffect(() => {
    const interval = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(interval);
  }, []);

  useEffect(() => {
    if (loadedSite !== activeSiteId) return;
    try { persistActiveTimers(activeSiteId, siteWRs); setTimerStorageError(""); }
    catch { setTimerStorageError("Could not save the timer index to local storage. Timers remain in offline work request storage."); }
  }, [siteWRs, activeSiteId, loadedSite]);

  useEffect(() => {
    if (focusTimer && currentView === "hub") {
      const target = document.getElementById("work-timer");
      target?.scrollIntoView({ block: "center" });
      target?.focus({ preventScroll: true });
      setFocusTimer(false);
    }
  }, [focusTimer, currentView, selectedWR]);

  useEffect(() => {
    setFilter("trade", undefined);
  }, [activeSiteId, currentTechnicianId, setFilter]);

  useEffect(() => {
    if (!engine) return;
    engine.configureSync(activeSiteId, currentTechnicianId, isSimulatedOffline);
    void refreshData().catch((error) => console.error("Could not load offline data:", error));
    if (isSimulatedOffline) return;
    const sync = () => {
      if (savingWR.current) return;
      void engine.syncNow().then((status) => { lastBackgroundError.current = ""; syncFailures.current = 0; window.dispatchEvent(new Event("cafm-sync-success")); if (status.synced || resumedSync.current) { setSyncNotice(`Synchronization complete. ${status.synced} changes sent; ${status.pending} remain queued.`); resumedSync.current = false; } return refreshData(); }).catch((error: unknown) => { const message = error instanceof Error ? error.message : "Background sync failed."; if (message.includes("already in progress") || message.includes("aborted")) return; syncFailures.current += 1; console.error("Background sync failed:", error); if (lastBackgroundError.current !== message) { lastBackgroundError.current = message; notify(message); } });
    };
    sync();
    // V96 (Section 146): after a failed sync poll every 60 s instead of 15 s, so a
    // tab with an undrainable queue does not hammer a struggling backend with
    // full-state reads while it recovers.
    let timer: number | null = null;
    const schedule = () => {
      timer = window.setTimeout(() => { sync(); schedule(); }, syncFailures.current > 0 ? 60000 : 15000);
    };
    schedule();
    return () => { if (timer !== null) window.clearTimeout(timer); };
  }, [engine, activeSiteId, currentTechnicianId, isSimulatedOffline, refreshData]);

  const handleSyncNow = async (workRequestId?: string) => {
    if (!engine) throw new Error("The offline engine is not ready.");
    const result = await engine.syncAfterChanges(workRequestId);
    setLastSyncAt(new Date());
    await refreshData();
    setSyncNotice(result.pending ? `Synchronized ${result.synced} changes; ${result.pending} remain queued.` : `Synchronization complete. ${result.synced} changes sent.`);
    return result;
  };

  const handleToggleOfflineMode = (isOffline: boolean) => {
    engine?.configureSync(activeSiteId, currentTechnicianId, isOffline);
    resumedSync.current = !isOffline;
    setIsSimulatedOffline(isOffline);
  };

  const handleClaimWR = async (wrId: string) => {
    const claimed = unassignedWRs.find((wr) => wr.WR_ID === wrId);
    if (!claimed || !engine || !access?.permissions.canClaimUnassignedWR) throw new Error("You are not permitted to claim this work request.");
    try {
      await engine.saveWorkRequest({ ...claimed, AssignedCraftpersonIds: [...claimed.AssignedCraftpersonIds, currentTechnicianId], AssignedUserIds: [...new Set([...(claimed.AssignedUserIds ?? []), currentTechnicianId])] }, claimed);
      await refreshData();
    } catch (error) {
      console.error("Could not claim work request:", error);
      throw error;
    }
  };

  const handleOpenWR = (wrId: string) => {
    const wr = siteWRs.find((w) => w.WR_ID === wrId);
    if (wr) {
      setSelectedWR(wr);
      const sourceSteps = wr.ChecklistSteps?.length ? wr.ChecklistSteps : wr.ChecklistInstances ?? [];
      setChecklistSteps([...sourceSteps].sort((a, b) => a.SortOrder - b.SortOrder).map((step) => ({
        StepId: step.StepId, StepNumber: step.SortOrder, StepTitle: step.Title, InputType: step.InputType,
        originFrequency: step.originFrequency, isInherited: step.isInherited, replacesStepId: step.replacesStepId, replacesStepLabel: step.replacesStepLabel,
        favourableBoolean: step.favourableBoolean, MinThreshold: step.MinThreshold, MaxThreshold: step.MaxThreshold, Unit: step.Unit,
        RequiresPhotoOnFailure: step.RequiresPhotoOnFailure, RequiresCommentOnFailure: step.RequiresCommentOnFailure,
        IsRequired: "IsRequired" in step ? step.IsRequired : true,
        Options: (step.Options ?? []).map((option) => ({ OptionId: option.OptionId, OptionValue: option.Value, TriggersFailure: option.TriggersFailure })),
      })));
      setCurrentView("hub");
    }
  };

  const handleScanEquipment = (equipmentCode: string) => {
    const wanted = equipmentCode.trim().toLowerCase();
    const eq = [...equipment, ...siteEquipment].find((e) => e.EquipmentCode.trim().toLowerCase() === wanted);
    if (eq) {
      setSelectedEquipment(eq);
      setCurrentView("inspection");
    } else {
      notify(`Equipment ${equipmentCode} not found`);
    }
  };

  const persistCreatedRequest = async (request: BaseWorkRequest) => {
    if (!engine) {
      throw new Error("The offline work request store is not ready yet.");
    }
    await engine.saveWorkRequest(request, null);
    setSiteWRs((current) => [...current, request]);
    if (request.AssignedCraftpersonIds.includes(currentTechnicianId) || request.AssignedUserIds.includes(currentTechnicianId)) setMyWRs((current) => [...current, request]);
  };

  const handleCreateMobileFJ = async (job: {
    equipmentCode: string;
    bl_id: string;
    levelName: string;
    roomCode: string;
    description: string;
    photoUrl?: string;
    tradeId?: string;
    tradeName?: string;
  }) => {
    if (!access?.permissions.canCreateFJ) throw new Error("Permission required to create a Fast Job.");
    const issued = WR_Statuses.find(
      (status) =>
        status.Percentage === 50 &&
        status.ESAWorkType === "Corrective Maintenance",
    );
    if (!issued) throw new Error("Issued status configuration is missing.");
    const now = new Date().toISOString();
    const request: BaseWorkRequest = {
      WR_ID: allocateWorkRequestId(siteWRs, { deleted: getSyncedDeletedWrIds() }),
      JobID: `JOB-${Date.now()}`,
      WR_Type: "FJ",
      ESAWorkType: issued.ESAWorkType,
      Description: job.description,
      ProblemLocation: `${job.bl_id} / ${job.levelName} / ${job.roomCode}`,
      EquipmentCodes: [job.equipmentCode],
      // V140 (Section 189): trade chosen in the create form (CLASSICAL_TRADES).
      TradeId: job.tradeId, TradeName: job.tradeName ?? job.tradeId,
      // V151 (Section 198): same shared SLA engine as the web (shared-schema), offline-safe via the synced site config.
      ...mobileFjSlaFields(siteSlaConfig, activeSiteId, job.tradeName ?? job.tradeId ?? "Electrical", now),
      TotalTimeMinutes: 0,
      CreatedDate: now.slice(0, 10),
      WorkRequestStatus: issued.WorkRequestStatus,
      WorkRequestSubstatus: issued.WorkRequestSubstatus,
      Percentage: issued.Percentage,
      bl_id: job.bl_id,
      LevelName: job.levelName,
      RoomCode: job.roomCode,
      SiteId: activeSiteId,
      AssignedCraftpersonIds: [],
      AssignedUserIds: [currentTechnicianId],
      CreatedBy: currentTechnicianId,
      IsFrozen: false,
      StartDateTBD: false,
      RequiresSAT: false,
      RequiresDrawingUpdate: false,
      RequiresInventoryUpdate: false,
      AcceptanceGates: [],
      UpdatedAt: now,
      Attachments: job.photoUrl ? [{ id: crypto.randomUUID(), name: "Fast job photo", type: "image", dataUrl: job.photoUrl }] : [],
    };
    await persistCreatedRequest(request);
    // V140 (Section 189): show the allocated WR number and open the new FJ.
    notify(`Fast Job ${request.WR_ID} created`);
    setSelectedWR(request);
    setCurrentView("hub");
  };

  const handleCreateMobileLJ = async (job: {
    equipmentCodes: string[];
    bl_id: string;
    levelName: string;
    roomCode?: string;
    description: string;
  }) => {
    if (!access?.permissions.canCreateLJ) throw new Error("Permission required to create a Long Job.");
    const now = new Date().toISOString();
    const request: BaseWorkRequest = {
      WR_ID: allocateWorkRequestId(siteWRs, { deleted: getSyncedDeletedWrIds() }),
      JobID: `JOB-${Date.now()}`,
      WR_Type: "LJ",
      ESAWorkType: "Corrective Maintenance",
      Description: job.description,
      ProblemLocation: `${job.bl_id} / ${job.levelName}${job.roomCode ? ` / ${job.roomCode}` : ""}`,
      EquipmentCodes: job.equipmentCodes,
      TotalTimeMinutes: 0,
      CreatedDate: now.slice(0, 10),
      WorkRequestStatus: "Requested",
      WorkRequestSubstatus: "New Request for Quotation",
      Percentage: 0,
      bl_id: job.bl_id,
      LevelName: job.levelName,
      RoomCode: job.roomCode,
      SiteId: activeSiteId,
      AssignedCraftpersonIds: [],
      AssignedUserIds: [currentTechnicianId],
      CreatedBy: currentTechnicianId,
      IsFrozen: false,
      StartDateTBD: false,
      RequiresSAT: false,
      RequiresDrawingUpdate: false,
      RequiresInventoryUpdate: false,
      AcceptanceGates: [],
      UpdatedAt: now,
    };
    await persistCreatedRequest(request);
  };

  const person = technicians.find((item) => item.id === currentTechnicianId);
  const access = findProfile(profiles, person, activeSiteId);
  const vpaTrades = access?.vpaTrades ?? (person ? [...CLASSICAL_TRADES] : []);
  const technicianName = person ? `${person.Name} ${person.LastName}` : currentTechnicianId;
  const saveSelected = async (change: (wr: BaseWorkRequest) => BaseWorkRequest, message: string) => {
    if (!engine || !selectedWR) throw new Error("Offline storage or work request is not ready.");
    if (savingWR.current) throw new Error("Another work request save is in progress. Try again.");
    savingWR.current = true;
    try {
    const current = await engine.getWorkRequest(selectedWR.WR_ID);
    if (!current || current.SiteId !== activeSiteId) throw new Error("Work request is no longer available on this site.");
    const now = new Date().toISOString();
    const changed = logChecklistCorrections(current, change(current), technicianName, now);
    const answersChanged = stable(current.ChecklistResults) !== stable(changed.ChecklistResults) || stable(current.todoSteps) !== stable(changed.todoSteps);
    if (answersChanged && current.Percentage >= 78 && (current.Percentage !== 78 || !access?.permissions.canCompleteWR78)) {
      throw new Error("Checklist amendments are allowed only at 78% by an authorized technician.");
    }
    const updated: BaseWorkRequest = { ...changed, UpdatedAt: now, Activity: [...(changed.Activity ?? []), { id: crypto.randomUUID(), kind: "log", actorId: currentTechnicianId, actorName: technicianName, actorRole: "MobileTechnician", createdAt: now, text: message }] };
    await engine.saveWorkRequest(updated, current);
    setSelectedWR(updated);
    setSiteWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
    setMyWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
    setUnassignedWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
    if (answersChanged) {
      // V129 (Section 178): fire the upload IMMEDIATELY - a setTimeout debounce is
      // throttled to ~1 min in a backgrounded/locked phone tab. The engine's own
      // syncInProgress / pendingResync guards keep concurrent pushes safe; failures
      // stay queued exactly as before.
      void engine.syncAfterChanges(updated.WR_ID).then(async (status) => {
        if (status.failed) notify(`${status.failed} synchronization item(s) need attention.`);
        await refreshData();
      }).catch((error: unknown) => {
        console.error("Checklist progress sync failed:", error);
        notify(`Checklist progress is saved on this device but has not synchronized: ${error instanceof Error ? error.message : "Retry Sync Now."}`);
      });
    }
    } finally { savingWR.current = false; }
  };
  const createFollowUp = async () => {
    if (!access?.permissions.canOpenFollowUpFJ) throw new Error("You are not permitted to create a follow-up FJ.");
    if (!selectedWR || !followUpDescription.trim()) throw new Error("Enter a follow-up description.");
    const issued = WR_Statuses.find((status) => status.ESAWorkType === "Corrective Maintenance" && status.Percentage === 50);
    if (!issued) throw new Error("Issued status configuration is missing.");
    const now = new Date().toISOString();
    if (!engine) throw new Error("Offline storage is not ready.");
    if (savingWR.current) throw new Error("Another save is in progress. Try again.");
    const request: BaseWorkRequest = { WR_ID: allocateWorkRequestId(siteWRs, { deleted: getSyncedDeletedWrIds() }), WR_Type: "FJ", ...issued, Description: followUpDescription.trim(), SiteId: selectedWR.SiteId, bl_id: selectedWR.bl_id, LevelName: selectedWR.LevelName, RoomCode: selectedWR.RoomCode, ProblemLocation: selectedWR.ProblemLocation, EquipmentCodes: [...selectedWR.EquipmentCodes], TradeId: selectedWR.TradeId, TradeName: selectedWR.TradeName, ...mobileFjSlaFields(siteSlaConfig, selectedWR.SiteId, selectedWR.TradeName ?? selectedWR.TradeId ?? "Electrical", now), JobID: `JOB-${Date.now()}`, ParentWR_ID: selectedWR.WR_ID, OriginatingWR_ID: selectedWR.WR_ID, ...(selectedWR.WR_Type === "PM" ? { ParentPM_WR_ID: selectedWR.WR_ID, sourcePmWrId: selectedWR.WR_ID } : {}), ...(selectedWR.WR_Type === "FJ" ? { OriginatingFJ_WR_ID: selectedWR.WR_ID } : {}), originatingChecklistStepId: followUpStep?.id, originatingChecklistStepLabel: followUpStep?.label, UpdatedAt: now, updatedAt: now, CreatedDate: now.slice(0, 10), CreatedBy: technicianName, AssignedCraftpersonIds: [currentTechnicianId], AssignedUserIds: [currentTechnicianId], TotalTimeMinutes: 0, IsFrozen: false, StartDateTBD: false, RequiresSAT: false, RequiresDrawingUpdate: false, RequiresInventoryUpdate: false, AcceptanceGates: [], Activity: [{ id: crypto.randomUUID(), kind: "log", actorId: currentTechnicianId, actorName: technicianName, actorRole: "MobileTechnician", createdAt: now, text: `Created follow-up for ${selectedWR.WR_ID}${followUpStep ? `, step ${followUpStep.label}` : ""}.` }] };
    savingWR.current = true;
    try {
      const current = await engine.getWorkRequest(selectedWR.WR_ID);
      if (!current || current.SiteId !== activeSiteId) throw new Error("The originating work request is no longer available.");
      const parent: BaseWorkRequest = { ...current, UpdatedAt: now, updatedAt: now,
        ...(current.WR_Type === "PM" ? { FollowUpFJIds: [...new Set([...(current.FollowUpFJIds ?? []), request.WR_ID])] } : {}),
        Activity: [...(current.Activity ?? []), { id: crypto.randomUUID(), kind: "log", actorId: currentTechnicianId, actorName: technicianName, actorRole: "MobileTechnician", createdAt: now, text: `Follow-up Fast Job ${request.WR_ID} created${followUpStep ? ` from step ${followUpStep.label}` : ""}.` }],
      };
      await engine.saveWorkRequests([{ input: parent, expectedBase: current }, { input: request, expectedBase: null }]);
      setSelectedWR(await engine.getWorkRequest(parent.WR_ID) ?? parent);
      await refreshData();
    } finally { savingWR.current = false; }
    setFollowUpOpen(false);
    try { await handleSyncNow(); notify(`Follow-up ${request.WR_ID} saved and synchronized.`); }
    catch (error) { notify(`Follow-up ${request.WR_ID} saved offline. Synchronization failed: ${error instanceof Error ? error.message : "Retry Sync Now."}`); }
  };
  const openFollowUp = (step?: { id: string; label: string }) => {
    if (!selectedWR || !access?.permissions.canOpenFollowUpFJ) return;
    setFollowUpStep(step);
    setFollowUpDescription(`Follow-up for ${selectedWR.WR_ID}${step ? `, ${step.label}` : ""}: `);
    setFollowUpError("");
    setFollowUpOpen(true);
  };
  const finishChecklist = () => { if (!access?.permissions.canCompleteWR78) return; setOpenCompletion(true); setCurrentView("hub"); };
  const submitFieldUpdate = async (draft: Pick<TechnicianFieldUpdate, "reasonCategory" | "urgency" | "message">) => {
    if (!engine || !fieldWR || !currentTechnicianId || !person) throw new Error("Work request or technician is unavailable.");
    if (savingWR.current) throw new Error("Another save is in progress. Try again.");
    savingWR.current = true;
    try {
      const current = await engine.getWorkRequest(fieldWR);
      if (!current || current.SiteId !== activeSiteId) throw new Error("Work request is no longer available on this site.");
      const createdAt = new Date().toISOString();
      const update: TechnicianFieldUpdate = { ...draft, id: crypto.randomUUID(), wrId: current.WR_ID, craftpersonId: currentTechnicianId, craftpersonName: technicianName, createdAt, status: "Open" };
      const text = `🚩 [${urgencyLabels[draft.urgency]} - ${fieldReasonLabels[draft.reasonCategory]}] ${technicianName} to Team Leader: ${draft.message}`;
      const updated: BaseWorkRequest = { ...current, UpdatedAt: createdAt, technicianFieldUpdates: [...(current.technicianFieldUpdates ?? []), update], Activity: [...(current.Activity ?? []), { id: crypto.randomUUID(), kind: "comment", actorId: currentTechnicianId, actorName: technicianName, actorRole: "MobileTechnician", createdAt, text }] };
      await engine.saveWorkRequest(updated, current);
      setSiteWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
      setMyWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
      setUnassignedWRs((items) => items.map((item) => item.WR_ID === updated.WR_ID ? updated : item));
      setSelectedWR((item) => item?.WR_ID === updated.WR_ID ? updated : item);
    } finally { savingWR.current = false; }
    try { await handleSyncNow(); setFieldNotice("Update saved and synchronized to the Team Leader."); }
    catch (problem) { setFieldNotice(`Update saved offline, but not yet synchronized: ${problem instanceof Error ? problem.message : "Retry Sync Now."} Please contact your Team Leader directly.`); }
  };
  const timers = siteWRs.flatMap((wr) => (wr.timeSessions ?? []).filter((session) => session.craftpersonId === currentTechnicianId && !session.endedAt).map((session) => ({ wr, session })));
  const selectedTimer = selectedWR?.timeSessions?.find((session) => session.craftpersonId === currentTechnicianId && !session.endedAt);
  const navigateSafely = (destination: () => void) => {
    if (creatingFollowUp) { notify("Wait for the current save to finish before navigating."); return; }
    if (followUpOpen || fieldWR) { notify("Close the open editor before navigating."); return; }
    if (currentView === "checklist") {
      if (!checklistNavigation.current) { notify("Checklist is not ready to leave yet."); return; }
      checklistNavigation.current(destination);
    } else if (savingWR.current) notify("Wait for the current save to finish before navigating.");
    else if (currentView !== "hub" || hubNavigation.current?.()) destination();
  };
  const openTimerWR = (id: string) => navigateSafely(() => {
    if (!siteWRs.some((wr) => wr.WR_ID === id)) { notify("This work request is no longer available on this site."); return; }
    setOpenCompletion(false);
    handleOpenWR(id);
    setFocusTimer(true);
  });
  const checklistTimerProps = {
    timerRunning: !!selectedTimer,
    timerLabel: selectedTimer ? `Timer Running: ${timerClock(selectedTimer.startedAt, now)}` : "Timer stopped",
    navigationRef: checklistNavigation,
    canAmend: !!access?.permissions.canCompleteWR78,
  };

  const offlineNow = isSimulatedOffline || !browserOnline || !apiReachable;
  const menuButton = <MenuButton onClick={() => setMenuOpen(true)} badge={offlineNow ? "offline" : pendingCount > 0 ? "pending" : null} />;
  const changeTechnician = (id: string) => { if ((currentView !== "home" && currentView !== "settings") || fieldWR) { notify("Close the editor before switching technicians."); return; } setMyWRs([]); setUnassignedWRs([]); setCurrentTechnicianId(id); };
  const changeSite = (site: SiteId) => {
    if ((currentView !== "home" && currentView !== "settings") || fieldWR) { notify("Close the editor before switching sites."); return; }
    setLoadedSite(null); setMyWRs([]); setUnassignedWRs([]); setSiteWRs([]); setSiteEquipment([]); setTechnicians([]); setProfiles([]); setFreezes([]); setCurrentTechnicianId(""); setActiveSiteId(site);
  };
  const saveApiBase = () => { try { const value = apiBase.trim(); if (value) { const url = new URL(value, window.location.origin); if (!["http:", "https:"].includes(url.protocol) || url.username || url.password || url.search || url.hash || (window.location.protocol === "https:" && url.protocol !== "https:")) throw new Error("Enter an HTTP(S) base URL without credentials, query or fragment; HTTPS apps require HTTPS."); localStorage.setItem("cafm_api_base_url", value); } else localStorage.removeItem("cafm_api_base_url"); setSettingsError(""); setSyncNotice("API base saved. Use Sync Now to reconnect."); } catch (error) { setSettingsError(error instanceof Error ? error.message : "Could not save API base URL."); } };
  const pageTitles: Partial<Record<AppView, string>> = { scanner: "Scan QR", timers: "Timers", "audit-assurance": "Audit & Assurance", settings: "Profile & Settings" };
  const pageTitle = pageTitles[currentView];
  const checklistFreezes = selectedWR ? getWorkRequestFreezes(selectedWR, freezes, localNowIso()) : [];
  const visibleWRs = (requests: BaseWorkRequest[]) => applyFilters(requests, effectiveFilters).filter((wr) => matchesAgenda(wr, agenda, currentTechnicianId, now));

  // Render based on current view
  const renderContent = () => {
    if (currentView === "settings") return <ProfileSettings technicianName={technicianName} technicianId={currentTechnicianId} technicians={technicians} siteId={activeSiteId} role={access?.primaryRole ?? "Technician"} vpaTrades={vpaTrades} onSiteChange={changeSite} onTechnicianChange={changeTechnician} viewMode={wrLayout === "calendar" ? "calendar" : wrViewMode} onViewModeChange={(mode) => { if (mode === "calendar") { changeLayout("calendar"); return; } changeLayout("list"); setWrViewMode(mode); try { localStorage.setItem(WR_VIEW_MODE_KEY, mode); } catch { /* storage unavailable */ } }} phoneFrame={phoneFrame} onPhoneFrameChange={setPhoneFrame} offline={offlineNow} simulatedOffline={isSimulatedOffline} onToggleOffline={handleToggleOfflineMode} pendingCount={pendingCount} lastSync={lastSyncAt} onSync={handleSyncNow} submittedUpdates={siteWRs.flatMap((wr) => wr.technicianFieldUpdates ?? []).filter((item) => item.craftpersonId === currentTechnicianId).length} onShare={() => setShareOpen(true)} apiBase={apiBase} onApiBaseChange={setApiBase} onSaveApiBase={saveApiBase} settingsError={settingsError} version={MOBILE_APP_VERSION} />;
    switch (currentView) {
      case "audit-assurance":
        return <AuditInspection key={activeSiteId} site={activeSiteId} equipment={siteEquipment} rooms={rooms} requests={siteWRs} profiles={profiles} sync={handleSyncNow} />;
      case "hub":
        return selectedWR ? <ExecutionHub key={selectedWR.WR_ID} wr={selectedWR} allWorkRequests={siteWRs} technician={currentTechnicianId} technicianName={technicianName} person={person} people={technicians} equipment={equipment} freezes={freezes} gate={pmGate} save={saveSelected} now={now} navigationRef={hubNavigation} report={() => setFieldWR(selectedWR.WR_ID)} primaryRole={access?.primaryRole} back={() => { setOpenCompletion(false); setCurrentView("home"); setSelectedWR(null); }} checklist={(step) => { setOpenCompletion(false); setChecklistStart(step ?? 0); setCurrentView("checklist"); }} followUp={access?.permissions.canOpenFollowUpFJ ? () => openFollowUp() : undefined} canComplete={!!access?.permissions.canCompleteWR78} openCompletion={openCompletion} offline={!browserOnline || isSimulatedOffline} sync={async (wrId) => { await handleSyncNow(wrId); }} /> : null;
      case "checklist":
        if (!selectedWR) return null;
        if (selectedWR.WR_Type === "PM") return <MobileChecklist {...checklistTimerProps} startStep={checklistStart} key={selectedWR.WR_ID} wr={selectedWR} steps={checklistSteps} exit={() => setCurrentView("hub")} complete={access?.permissions.canCompleteWR78 ? finishChecklist : undefined} followUp={access?.permissions.canOpenFollowUpFJ ? openFollowUp : undefined} save={async (results, baseline) => saveSelected((current) => {
          const now = new Date().toISOString();
          const changed = results.filter((result) => checklistAnswerFingerprint(result) !== checklistAnswerFingerprint(baseline.find((item) => item.stepId === result.stepId)));
          for (const result of changed) {
            const currentFingerprint = checklistAnswerFingerprint(current.ChecklistResults?.find((item) => item.stepId === result.stepId));
            const baseFingerprint = checklistAnswerFingerprint(baseline.find((item) => item.stepId === result.stepId));
            if (currentFingerprint !== baseFingerprint && currentFingerprint !== checklistAnswerFingerprint(result)) throw new Error(`Step ${result.stepId} changed elsewhere. Your edits have not been saved; resolve the conflict before leaving.`);
          }
          return { ...current, ChecklistResults: [...(current.ChecklistResults ?? []).filter((item) => !changed.some((result) => result.stepId === item.stepId)), ...changed], ChecklistHistory: [...(current.ChecklistHistory ?? []), ...changed.map((result) => ({ id: crypto.randomUUID(), timestamp: now, performedBy: technicianName, actionType: "Mobile checklist updated", stepReference: result.stepId, details: `Answer: ${String(result.value)}; ${result.passed ? "favourable" : "unfavourable"}${result.comment ? `; ${result.comment}` : ""}` }))], StepAuditLogs: [...(current.StepAuditLogs ?? []), ...changed.flatMap((result) => { const instance = current.ChecklistInstances?.find((item) => item.StepId === result.stepId); return instance ? [{ AuditLogId: crypto.randomUUID(), StepInstanceId: instance.StepInstanceId, WR_ID: current.WR_ID, ActorId: currentTechnicianId, Action: "modified" as const, PreviousValue: baseline.find((item) => item.stepId === result.stepId)?.value, NewValue: result.value, OccurredAt: now }] : []; })] };
        }, "Checklist progress saved.")} />;
        {
          const todo = selectedWR.todoSteps ?? [];
          const todoSteps: PM_StepDefinition[] = [...todo].sort((a, b) => a.order - b.order).map((step) => ({ StepId: step.id, StepNumber: step.order, StepTitle: step.title, Instruction: step.instruction, InputType: "Boolean", favourableBoolean: true, RequiresPhotoOnFailure: false, RequiresCommentOnFailure: false }));
          const todoWR: BaseWorkRequest = { ...selectedWR, ChecklistResults: todo.map((step) => ({ stepId: step.id, value: step.completed ? "true" : "", passed: step.isFavourable ?? true, completedAt: step.completedAt ?? selectedWR.CreatedDate, comment: step.technicianComment, photoPaths: step.photoUrls })) };
          return <MobileChecklist {...checklistTimerProps} startStep={checklistStart} key={selectedWR.WR_ID} wr={todoWR} steps={todoSteps} exit={() => setCurrentView("hub")} complete={access?.permissions.canCompleteWR78 ? finishChecklist : undefined} followUp={access?.permissions.canOpenFollowUpFJ ? openFollowUp : undefined} todoMode save={async (results, baseline) => saveSelected((current) => {
            const changed = results.filter((result) => stable(result) !== stable(baseline.find((item) => item.stepId === result.stepId)));
            if (changed.some((result) => !(current.todoSteps ?? []).some((step) => step.id === result.stepId))) throw new Error("A technician step was removed elsewhere. Your edits have not been saved.");
            return { ...current, todoSteps: (current.todoSteps ?? []).map((step) => {
              const result = changed.find((item) => item.stepId === step.id);
              if (!result) return step;
              const before = baseline.find((item) => item.stepId === step.id);
              if (step.completed !== (!!before && before.value !== "") || (before && ((step.isFavourable ?? true) !== before.passed || step.technicianComment !== before.comment || stable(step.photoUrls) !== stable(before.photoPaths)))) throw new Error(`Step ${step.id} changed elsewhere. Your edits have not been saved; resolve the conflict before leaving.`);
              return { ...step, completed: result.value !== "", completedBy: result.value !== "" ? (step.completed ? step.completedBy : technicianName) : undefined, completedAt: result.value !== "" ? (step.completed ? step.completedAt : result.completedAt) : undefined, technicianComment: result.comment, photoUrls: result.photoPaths, isFavourable: result.passed };
            }) };
          }, "Technician task progress saved.")} />;
        }
      case "timers":
        return <TimersPage timers={timers} requests={siteWRs} technician={currentTechnicianId} equipment={siteEquipment} now={now} open={openTimerWR} />;
      case "scanner":
        return (
          <QRScanner
            equipment={equipment}
            onScanComplete={handleScanEquipment}
            onCancel={() => setCurrentView("home")}
          />
        );

      case "inspection":
        return selectedEquipment ? (
          <EquipmentInspectionView
            equipment={selectedEquipment}
            activeWRs={classifyEquipmentWRs(selectedEquipment, siteWRs).activeWRs}
            historicalWRs={classifyEquipmentWRs(selectedEquipment, siteWRs).historicalWRs}
            onOpenWR={(wrId) => handleOpenWR(wrId)}
            onStartPM={(() => {
              const pm = classifyEquipmentWRs(selectedEquipment, siteWRs).activeWRs.find((wr) => wr.WR_Type === "PM");
              return pm ? () => handleOpenWR(pm.WR_ID) : undefined;
            })()}
            buildings={buildings}
            floors={floors}
            rooms={rooms}
            equipmentList={equipment}
            onCreateFJ={access?.permissions.canCreateFJ ? handleCreateMobileFJ : undefined}
            onCreateLJ={access?.permissions.canCreateLJ ? handleCreateMobileLJ : undefined}
            onLogTechnicalAudit={access?.permissions.canAuditChooseWRs ? () => setCurrentView("qa-spot-check") : undefined}
            onClose={() => {
              setCurrentView("home");
              setSelectedEquipment(null);
            }}
          />
        ) : null;

      case "qa-spot-check":
        return selectedEquipment ? <div className="space-y-3 p-4"><h2 className="text-xl font-bold">QA spot-check · {selectedEquipment.EquipmentCode}</h2><button onClick={() => setCurrentView("inspection")}>Back to equipment</button>{siteWRs.filter((wr) => (wr.WR_Type === "PM" || wr.WR_Type === "FJ") && !!access?.permissions.canAuditChooseWRs && access.permissions.auditWRTypes.includes(wr.WR_Type) && access.permissions.auditTrades.some((trade) => trade === wr.TradeName || trade === wr.TradeId) && (!access.vpaBuildingIds.length || access.vpaBuildingIds.includes(wr.bl_id)) && wr.EquipmentCodes.includes(selectedEquipment.EquipmentCode) && (wr.Percentage === 78 || wr.Percentage === 100)).map((wr) => <div key={wr.WR_ID} className="rounded border bg-white p-3"><strong>{wr.WR_ID} · {wr.WR_Type}</strong><p>{wr.Description}</p><p>QA: {wr.QA_AuditStatus ?? "None"}</p><button disabled={!!wr.QA_AuditStatus && wr.QA_AuditStatus !== "None"} onClick={() => {
          if (!engine) { notify("Offline engine is not ready."); return; }
          const now = new Date().toISOString();
          const next: BaseWorkRequest = { ...wr, QA_CompletionDate: (wr.UpdatedAt ?? wr.CreatedDate).slice(0, 10), QA_AuditStatus: "SelectedForAudit", QA_SelectionMode: "QRScanOnSite", UpdatedAt: now, Activity: [...(wr.Activity ?? []), { id: crypto.randomUUID(), kind: "log", actorId: currentTechnicianId, actorName: currentTechnicianId, actorRole: "MobileTechnician", createdAt: now, text: "Selected for QA audit by equipment QR spot-check." }] };
          void engine.saveWorkRequest(next, wr).then(refreshData).then(() => notify("Selected for audit. Sync to the web portal when online.")).catch((error: unknown) => notify(error instanceof Error ? error.message : "Could not select audit."));
        }}>Inspect This WR (QR Spot-Check)</button></div>)}</div> : null;

      case "home":
      default:
        return (
          <div className="pb-20">
            <TechnicianHome
              filterControl={<AdvancedFilterPanel
              trades={vpaTrades}
              buildings={buildings}
              floors={floors}
              rooms={rooms}
              equipment={equipment}
              currentFilters={filters}
              resultCount={visibleWRs(homeTab === "my-wrs" ? myWRs : unassignedWRs).length}
              onFiltersChange={(newFilters) => {
                useFilterStore.setState({ filters: newFilters });
              }}
              onResetFilters={handleResetFilters}
              substatusOptions={substatusOptions}
              defaultSubstatuses={defaultSubstatuses}
              workTypes={workTypes}
              onWorkTypesChange={setWorkTypes}
              schedule={agenda}
              onScheduleChange={setAgenda}
            />}
              resetSignal={resetSignal}
              menuButton={menuButton}
              agenda={agenda}
              onAgendaChange={setAgenda}
              onTabChange={setHomeTab}
              myWRs={visibleWRs(myWRs)}
              unassignedWRs={visibleWRs(unassignedWRs)}
              onResetFilters={handleResetFilters}
              onClaimWR={access?.permissions.canClaimUnassignedWR ? handleClaimWR : undefined}
              onOpenWR={handleOpenWR}
              onReport={setFieldWR}
              technician={currentTechnicianId}
              now={now}
              freezes={freezes}
              gate={pmGate}
              viewMode={wrViewMode}
              layout={wrLayout}
              onLayoutChange={changeLayout}
            />
          </div>
        );
    }
  };

  return (
    <>
    <div className={`fixed inset-0 bg-gray-50 mobile-app ${phoneFrame ? "phone-frame" : ""}`}>
      {/* Drawer */}
      <MobileDrawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        activeSiteId={activeSiteId}
        technicianId={currentTechnicianId}
        technicians={technicians}
        profiles={profiles}
        vpaTrades={vpaTrades}
        version={MOBILE_APP_VERSION}
        timerCount={timers.length}
        currentView={currentView}
        onNavigate={(view) => { setMenuOpen(false); navigateSafely(() => { setSelectedWR(null); setCurrentView(view); }); }}
        onToggleOffline={handleToggleOfflineMode}
        onTechnicianChange={changeTechnician}
        onSiteChange={changeSite}
        onSyncNow={handleSyncNow}
        onClearPending={async () => {
          if (!engine) throw new Error("The offline engine is not ready.");
          return engine.clearPendingQueue();
        }}
        isSimulatedOffline={isSimulatedOffline}
        isOffline={offlineNow}
        pendingCount={pendingCount}
      />
      {pageTitle && <div className="flex shrink-0 items-center gap-3 border-b border-slate-200 bg-white px-3 py-2">{menuButton}<h1 className="text-base font-semibold text-slate-900">{pageTitle}</h1></div>}
      {toast && <div role="status" className="absolute left-3 right-3 top-3 z-[100] rounded-xl bg-slate-800 p-3 text-sm text-white shadow-lg">{toast}<button className="float-right" onClick={() => setToast("")} aria-label="Dismiss">✕</button></div>}
      {offlineNow && <p role="status" className="bg-amber-100 px-3 py-2 text-sm text-amber-950">📴 OFFLINE MODE — Timer sessions, checklist answers, photos &amp; Sophia inspections are saved on device ({pendingCount} changes queued).</p>}
      {installError && <p role="alert" className="bg-amber-100 p-2 text-sm">Offline app installation failed. Keep this page open and reconnect before refreshing.</p>}
      {syncNotice && <p role="status" className="bg-emerald-100 px-3 py-1.5 text-xs text-emerald-900">{syncNotice}</p>}

      {timerStorageError && <p role="alert" className="bg-rose-100 px-3 py-1 text-xs text-rose-800">{timerStorageError}</p>}
      {timerStorageError && <p role="alert" className="bg-rose-100 text-xs text-rose-800">{timerStorageError}</p>}
      {/* Main Content */}
      <main className="h-screen overflow-y-auto flex flex-col">{fieldNotice && <p role="status" className="bg-amber-50 p-2 text-sm">{fieldNotice}<button className="ml-2 underline" onClick={() => setFieldNotice("")}>Dismiss</button></p>}{currentView === "checklist" && selectedWR && selectedWR.Percentage < 78 && checklistFreezes.length > 0
        ? <FreezeChecklistGate key={selectedWR.WR_ID} freezes={checklistFreezes} onBack={() => setCurrentView("hub")} acknowledge={() => saveSelected((current) => ({ ...current, freezeAcknowledged: buildFreezeAcknowledgment(checklistFreezes, technicianName) }), `Freeze period safety acknowledgment confirmed by ${technicianName}`)}>{renderContent()}</FreezeChecklistGate>
        : renderContent()}</main>
      {fieldWR && <FieldUpdateModal key={fieldWR} wrId={fieldWR} submit={submitFieldUpdate} close={() => setFieldWR(null)} />}
      {followUpOpen && selectedWR && <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/50 p-4"><div role="dialog" aria-modal="true" aria-label="Create Follow-Up FJ" className="w-full max-w-lg space-y-3 rounded bg-white p-4"><h2 className="font-bold">Create Follow-Up FJ</h2><p>{selectedWR.bl_id} / {selectedWR.LevelName ?? "—"} / {selectedWR.RoomCode ?? "—"} · {selectedWR.EquipmentCodes.join(", ")}</p><textarea aria-label="Follow-up description" className="w-full rounded border p-2" value={followUpDescription} onChange={(e) => setFollowUpDescription(e.target.value)} />{followUpError && <p role="alert" className="text-rose-700">{followUpError}</p>}<div className="flex gap-2"><button disabled={creatingFollowUp} className="rounded bg-green-700 p-2 text-white disabled:opacity-50" onClick={() => { setCreatingFollowUp(true); setFollowUpError(""); void createFollowUp().catch((error: unknown) => setFollowUpError(error instanceof Error ? error.message : "Could not create follow-up.")).finally(() => setCreatingFollowUp(false)); }}>Create Follow-Up FJ</button><button disabled={creatingFollowUp} className="rounded border p-2" onClick={() => setFollowUpOpen(false)}>Cancel</button></div></div></div>}

      {/* Bottom Navigation Tabs */}
        <nav className="mobile-nav fixed bottom-0 left-0 right-0 z-40 flex items-center justify-around border-t border-slate-200 bg-white/95 pb-[env(safe-area-inset-bottom)] backdrop-blur">
          {([
            ["home", "WRs", "M9 5h6M9 3h6v4H9z M6 5H4v16h16V5h-2 M8 11h8 M8 15h8"],
            ["scanner", "Scan QR", "M4 9V4h5 M15 4h5v5 M20 15v5h-5 M9 20H4v-5 M8 8h3v3H8z M14 8h2v2h-2z M8 14h2v2H8z M14 14h3v3h-3z"],
            ["timers", "Timers", "M9 2h6 M12 7V4 M12 12v4l3 2 M20 13a8 8 0 1 1-16 0 8 8 0 0 1 16 0z"],
          ] as const).map(([view, label, icon]) => <button key={view} onClick={() => navigateSafely(() => setCurrentView(view))} className={`relative flex flex-1 flex-col items-center gap-1 py-2 text-xs ${currentView === view ? "text-blue-700" : "text-slate-600"}`} aria-current={currentView === view ? "page" : undefined}><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={icon} /></svg>{view === "timers" && timers.length > 0 && <span className="absolute right-4 top-0 rounded-full bg-emerald-600 px-1 text-white">{timers.length}</span>}{label}</button>)}
        </nav>
      {shareOpen && <PhoneShare initialUrl={`${window.location.origin}${window.location.pathname}`} onClose={() => setShareOpen(false)} />}
    </div>
    </>
  );
}
