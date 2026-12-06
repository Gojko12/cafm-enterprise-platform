import type { BaseWorkRequest, Building, Equipment, Floor, Room, SiteId } from "@cafm/shared-schema";
import type { BimElementLink, DemoData } from "./cafm-data";
import { createPmOrder } from "./pm-orders";
import { addDays, calendarDate } from "./dispatch";

/**
 * `S01-BL-2 · Snowdon Towers (HVAC Showcase)` — pre-seeded demo content bound to the
 * bundled `public/bim/S01-BL-2.ifc.gz` model (Autodesk "Snowdon Towers Sample HVAC").
 *
 * All IfcGlobalIds, expressIDs, storeys, and rooms below were extracted from the real
 * IFC file with web-ifc, so every seeded Equipment record lands exactly on its 3D
 * element. Applied as a safe idempotent migration inside `scopeData`, so existing
 * saved states receive the showcase without `Reset Demo Data`.
 */

export const SNOWDON_BUILDING_ID = "S01-BL-2";
const SNOWDON_BUILDING_NAME = "Snowdon Towers · HVAC Showcase";
const SEED_STAMP = "2026-11-11T08:00:00.000Z";
// V128 (Section 177): the showcase lives ONLY in the dedicated demo site 03-DEMO.
// It used to seed into production 02-ESOC, where its short room codes (308, 309, ...)
// collide with the 02-S_V1 BIM room codes under the per-site (site_id, room_code)
// uniqueness law. SNOWDON_SOURCE_SITE is kept only so the defensive strip below can
// remove the exact seed signature if it is still present in a saved 02-ESOC state.
export const SNOWDON_DEMO_SITE: SiteId = "03-DEMO";
export const SNOWDON_SOURCE_SITE: SiteId = "02-ESOC";
const SEED_FREEZE_ID = "SITE-01-snowdon-freeze";
const SEED_WR_IDS = ["2026990001", "2026990002", "2026990003", "2026990004", "2026990005"] as const;

export const SNOWDON_FLOORS: Array<[string, number]> = [
  ["Parking", -1], ["L1 - Block 35", 0], ["L1 - Block 37", 1], ["L1 - Block 43", 2],
  ["M1", 3], ["L2", 4], ["L3", 5], ["L4", 6], ["L5", 7], ["R1", 8], ["R2", 9],
];

export const SNOWDON_ROOMS: Array<[string, string, string]> = [
  ["102", "Cafe Kitchen", "L1 - Block 35"],
  ["109", "Commercial/Retail", "L1 - Block 43"],
  ["201", "Electrical", "L2"],
  ["202", "Live/Work Unit", "L2"],
  ["203", "Studio Unit", "L2"],
  ["205", "Live/Work Unit", "L2"],
  ["4", "Level 2 Gross", "L2"],
  ["303", "Live/Work Unit", "L3"],
  ["304", "Studio Unit", "L3"],
  ["308", "Live/Work Unit", "L3"],
  ["309", "Live/Work Unit", "L3"],
  ["5", "Level 3 Gross", "L3"],
];

interface SnowdonAsset {
  globalId: string;
  expressId: number;
  name: string;
  typeName: string;
  level: string;
  room: string;
  category: Equipment["Category"];
  trade: string;
  /** Live Maintenance Status demo colour this asset should show. */
  demo: "red" | "amber" | "cyan" | "green";
}

/** 10 flagship HVAC/MEP elements harvested from S01-BL-2.ifc (real GlobalIds + locations). */
export const SNOWDON_ASSETS: SnowdonAsset[] = [
  { globalId: "3kTQlJ2m13T8zbkDKl7sEg", expressId: 1172, name: "Heat Recovery Unit HRU-L2-202", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L2", room: "202", category: "A", trade: "Mechanical", demo: "red" },
  { globalId: "1C302qy0jEhBBvbtn1VCXy", expressId: 1221, name: "Heat Recovery Unit HRU-L2-203", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L2", room: "203", category: "A", trade: "Mechanical", demo: "cyan" },
  { globalId: "1C302qy0jEhBBvbtn1VCjo", expressId: 1271, name: "Heat Recovery Unit HRU-L1-109", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L1 - Block 43", room: "109", category: "A", trade: "Mechanical", demo: "green" },
  { globalId: "1C302qy0jEhBBvbtn1VCn9", expressId: 1285, name: "Heat Recovery Unit HRU-L3-303", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L3", room: "303", category: "A", trade: "Mechanical", demo: "red" },
  { globalId: "1C302qy0jEhBBvbtn1VCnq", expressId: 1310, name: "Heat Recovery Unit HRU-L3-308", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L3", room: "308", category: "A", trade: "Mechanical", demo: "amber" },
  { globalId: "1C302qy0jEhBBvbtn1VCoe", expressId: 1352, name: "Heat Recovery Unit HRU-L3-304", typeName: "HeatRecoveryUnit:Heat Recovery Unit (HRU)", level: "L3", room: "304", category: "A", trade: "Mechanical", demo: "green" },
  { globalId: "0uItpyAgXCovb3y_iwf_F$", expressId: 1380, name: "Exhaust Ventilation Cap EC-L2", typeName: "Air Terminal-Exhaust Cap-FB:4\" DIA", level: "L2", room: "4", category: "A", trade: "Mechanical", demo: "amber" },
  { globalId: "0B82sWVf587AtmxOGOUsde", expressId: 1418, name: "Linear Slot Supply Diffuser SD-L2-202", typeName: "Supply Diffuser with Plenum - Linear Slot - Hosted", level: "L2", room: "202", category: "A", trade: "Mechanical", demo: "green" },
  { globalId: "0d1xlIsmn0D9DcDwK83nrR", expressId: 3195, name: "Return Grille RG-L2-202", typeName: "Return Grille - Perforated - Rectangular Face Rectangular Neck:16x10", level: "L2", room: "202", category: "A", trade: "Mechanical", demo: "green" },
  { globalId: "2Zs0cYFRZnHwchAJgbPJpy", expressId: 147512, name: "Commercial Kitchen Extraction Hood KH-102", typeName: "Hood_wPSP:Hood_wPSP", level: "L1 - Block 35", room: "102", category: "K", trade: "Catering", demo: "amber" },
];

/** Exact seed signature (V128): everything the seed can create, identified by stable
 *  keys (room code OR name+level, asset IfcGlobalId, WR id, freeze id) - NOT by the
 *  dynamic equipment codes, which pickShowcaseCodes allocates per site. Used by the
 *  defensive strip and by scripts/move-snowdon-to-demo-site.cjs. */
export const SNOWDON_SEED_SIGNATURE = {
  buildingId: SNOWDON_BUILDING_ID,
  floorNames: SNOWDON_FLOORS.map(([name]) => name),
  rooms: SNOWDON_ROOMS.map(([code, name, level]) => ({ code, name, level })),
  assetGlobalIds: SNOWDON_ASSETS.map((asset) => asset.globalId),
  wrIds: [...SEED_WR_IDS],
  freezeId: SEED_FREEZE_ID,
} as const;

/**
 * Picks ten sequential 10-digit EquipmentCodes for the showcase. The preferred
 * `0000000021`–`0000000030` block is used when entirely free; otherwise the first
 * fully-free consecutive block at or above 21 is chosen so existing site assets
 * (and their WRs/schedules) are never overwritten.
 */
function pickShowcaseCodes(equipment: Equipment[], site: string): string[] {
  const used = new Set(equipment.filter((asset) => asset.SiteId === site && /^\d{10}$/.test(asset.EquipmentCode))
    .map((asset) => Number(asset.EquipmentCode)));
  let start = 21;
  while (start < 9_999_999_000) {
    let free = true;
    for (let offset = 0; offset < 10; offset++) {
      if (used.has(start + offset)) { free = false; start = start + offset + 1; break; }
    }
    if (free) break;
  }
  return Array.from({ length: 10 }, (_, index) => String(start + index).padStart(10, "0"));
}

function buildWorkRequest(asset: Equipment, id: string, percentage: 50 | 55, dueDate: string, description: string, site: string): BaseWorkRequest {
  return {
    WR_ID: id,
    WR_Type: "FJ",
    ESAWorkType: "Corrective Maintenance",
    Description: description,
    ProblemLocation: `${asset.bl_id} / ${asset.LevelName} / ${asset.RoomCode}`,
    SiteId: site as SiteId,
    bl_id: asset.bl_id,
    LevelName: asset.LevelName,
    RoomCode: asset.RoomCode,
    TradeId: asset.PrimaryTradeId ?? "Mechanical",
    TradeName: asset.PrimaryTradeId ?? "Mechanical",
    EquipmentCodes: [asset.EquipmentCode],
    AssignedCraftpersonIds: [],
    AssignedUserIds: [],
    CreatedBy: "Mark",
    CreatedDate: SEED_STAMP.slice(0, 10),
    UpdatedAt: SEED_STAMP,
    DueDate: dueDate,
    MarginDate: addDays(dueDate, 7),
    WorkRequestStatus: percentage === 55 ? "On Hold" : "Issued",
    WorkRequestSubstatus: percentage === 55 ? "On Hold for Parts" : "Issued",
    Percentage: percentage,
    IsFrozen: percentage === 55,
    ...(percentage === 55 ? { FreezeReason: "Parts", FreezeStartedAt: SEED_STAMP } : {}),
    TotalTimeMinutes: 0,
    StartDateTBD: false,
    EstimatedCostEur: 180,
    RequiresSAT: false,
    RequiresDrawingUpdate: false,
    RequiresInventoryUpdate: false,
    AcceptanceGates: [],
    Activity: [{
      id: `${id}-log-1`, kind: "log", actorId: "Mark", actorName: "Mark", actorRole: "ESA_TM",
      createdAt: SEED_STAMP, text: "Snowdon Towers showcase work request seeded from the BIM demo.",
    }],
  };
}

/**
 * Idempotent migration: ensures the demo site 03-DEMO (V128, Section 177) carries
 * the Snowdon Towers HVAC showcase (building, floors, rooms, 10 BIM-linked equipment
 * records, demo WRs, a freeze period on the L2/203 mechanical zone, SmartPM `PMS`
 * orders, and `bimElementLinks`). It NEVER seeds into 02-ESOC anymore - the showcase
 * moved out of production because its short room codes collide with the 02-S_V1 BIM
 * codes under the per-site room-code law. Must run on a v60 (post-`migratePmState`)
 * state. Never throws: on any conflict the original state is returned unchanged.
 */
export function withSnowdonShowcase(data: DemoData, requestedSite?: string): DemoData {
  try {
    const site = SNOWDON_DEMO_SITE;
    // Seed when the state being scoped IS 03-DEMO; without a requested site (whole-database
    // pass) seed only when the state's site list already contains 03-DEMO.
    if (requestedSite !== undefined ? requestedSite !== site : !data.sites.includes(site)) return data;
    if (data.equipment.some((asset) => asset.SiteId === site && asset.bimGlobalId === SNOWDON_ASSETS[0].globalId)) return data;

    const today = calendarDate(new Date());
    const codes = pickShowcaseCodes(data.equipment, site);

    // Building: rebrand the existing S01-BL-2 (or create it) as the Snowdon showcase.
    let buildings = data.buildings;
    const existingBuilding = buildings.find((entry) => entry.SiteId === site && entry.bl_id === SNOWDON_BUILDING_ID);
    if (!existingBuilding) {
      buildings = [...buildings, { bl_id: SNOWDON_BUILDING_ID, SiteId: site, Name: SNOWDON_BUILDING_NAME, Address: "Snowdon Towers Sample Project (Autodesk HVAC showcase)", IsActive: true } satisfies Building];
    } else if (existingBuilding.Name !== SNOWDON_BUILDING_NAME) {
      buildings = buildings.map((entry) => entry === existingBuilding ? { ...entry, Name: SNOWDON_BUILDING_NAME } : entry);
    }

    const floors = [...data.floors];
    for (const [levelName, floorNumber] of SNOWDON_FLOORS) {
      if (!floors.some((floor) => floor.SiteId === site && floor.bl_id === SNOWDON_BUILDING_ID && floor.LevelName === levelName)) {
        floors.push({ SiteId: site, bl_id: SNOWDON_BUILDING_ID, LevelName: levelName, FloorNumber: floorNumber, IsActive: true } satisfies Floor);
      }
    }

    const rooms = [...data.rooms];
    for (const [code, name, levelName] of SNOWDON_ROOMS) {
      if (!rooms.some((room) => room.SiteId === site && room.bl_id === SNOWDON_BUILDING_ID && room.RoomCode === code)) {
        rooms.push({ SiteId: site, bl_id: SNOWDON_BUILDING_ID, LevelName: levelName, RoomCode: code, Name: name, IsDeskReservable: false, IsActive: true } satisfies Room);
      }
    }

    const equipment = [...data.equipment];
    const seededAssets: Equipment[] = [];
    const bimElementLinks: Record<string, BimElementLink> = { ...(data.bimElementLinks ?? {}) };
    SNOWDON_ASSETS.forEach((asset, index) => {
      const code = codes[index];
      if (equipment.some((entry) => entry.SiteId === site && entry.EquipmentCode === code)) return;
      const record: Equipment = {
        EquipmentCode: code,
        EquipmentName: asset.name,
        Category: asset.category,
        HierarchyLevel: "Installation",
        IsInstallation: true,
        Status: "In Service",
        TechnicalSpecifications: { source: "Snowdon Towers Sample HVAC", ifcType: asset.typeName },
        bl_id: SNOWDON_BUILDING_ID,
        SiteId: site,
        LevelName: asset.level,
        RoomCode: asset.room,
        PrimaryTradeId: asset.trade,
        Manufacturer: "Snowdon Mechanical Systems",
        Model: `SNW-${100 + index}`,
        Criticality: asset.demo === "red" ? "High" : "Medium",
        bimGlobalId: asset.globalId,
        bimExpressId: asset.expressId,
        bimBuildingId: SNOWDON_BUILDING_ID,
        bimCategory: "Mechanical Equipment",
        bimTypeName: asset.typeName,
        CreatedAt: SEED_STAMP,
        UpdatedAt: SEED_STAMP,
      };
      equipment.push(record);
      seededAssets.push(record);
      bimElementLinks[`${SNOWDON_BUILDING_ID}:${asset.globalId}`] = {
        equipmentCode: code, buildingId: SNOWDON_BUILDING_ID, updatedAt: SEED_STAMP, updatedBy: "Mark",
      };
    });
    if (!seededAssets.length) return data;

    // Live Maintenance Status variety: 2 overdue (red), 3 open 50%/55% (amber),
    // 1 freeze period on the L2/203 Snowdon mechanical zone (cyan), 4 healthy (emerald).
    const byGlobalId = new Map(seededAssets.map((record) => [record.bimGlobalId!, record]));
    const workRequests = [...data.workRequests];
    const wrSeeds: Array<{ globalId: string; id: string; percentage: 50 | 55; due: string; text: string }> = [
      { globalId: SNOWDON_ASSETS[0].globalId, id: SEED_WR_IDS[0], percentage: 50, due: addDays(today, -10), text: "HRU supply fan vibration above limit — overdue corrective action." },
      { globalId: SNOWDON_ASSETS[3].globalId, id: SEED_WR_IDS[1], percentage: 50, due: addDays(today, -4), text: "Heat recovery core differential pressure alarm — overdue inspection." },
      { globalId: SNOWDON_ASSETS[4].globalId, id: SEED_WR_IDS[2], percentage: 50, due: addDays(today, 21), text: "Replace HRU filter set and verify airflow balance." },
      { globalId: SNOWDON_ASSETS[6].globalId, id: SEED_WR_IDS[3], percentage: 55, due: addDays(today, 14), text: "Exhaust cap bird guard damaged — waiting for spare parts." },
      { globalId: SNOWDON_ASSETS[9].globalId, id: SEED_WR_IDS[4], percentage: 50, due: addDays(today, 30), text: "Kitchen extraction hood deep clean and PSP nozzle check." },
    ];
    for (const seed of wrSeeds) {
      const record = byGlobalId.get(seed.globalId);
      if (!record || workRequests.some((wr) => wr.WR_ID === seed.id && wr.SiteId === site)) continue;
      workRequests.push(buildWorkRequest(record, seed.id, seed.percentage, seed.due, seed.text, site));
    }

    const locationFreezes = [...(data.locationFreezes ?? [])];
    if (!locationFreezes.some((freeze) => freeze.id === SEED_FREEZE_ID)) {
      locationFreezes.push({
        id: SEED_FREEZE_ID, siteId: site, buildingId: SNOWDON_BUILDING_ID, floorId: "L2", roomId: "203",
        title: "Snowdon L2 Mechanical Zone Shutdown",
        description: "Studio unit 203 mechanical zone is isolated for refrigerant line recertification.",
        responsiblePerson: "Yvonne",
        startDateTime: `${addDays(today, -2)}T06:00`, endDateTime: `${addDays(today, 180)}T20:00`,
        allowPM: false, allowFJ: false, allowLJ: false,
      });
    }

    // SmartPM orders for every showcase asset (viewer shows Next Occurrence in DD-MM-YYYY).
    const schedules = [...data.schedules];
    const blueprint = data.blueprints
      .filter((entry) => (!entry.SiteId || entry.SiteId === site) && entry.IsActive && entry.blueprintMode !== "family_ladder" && entry.TradeId === "Mechanical")
      .sort((a, b) => a.ChecklistCode.localeCompare(b.ChecklistCode))[0];
    if (blueprint) {
      const highWatermark = Math.max(data.pmsOrderHighWatermark ?? 0, 0, ...schedules.map((order) => Number(order.ScheduleId) || 0));
      for (const record of seededAssets) {
        try {
          schedules.push(createPmOrder(schedules, data.blueprints, blueprint, record, addDays(today, 14), "Mark", highWatermark));
        } catch (scheduleError) {
          console.warn(`Snowdon PMS order skipped for ${record.EquipmentCode}`, scheduleError);
        }
      }
    }

    return { ...data, buildings, floors, rooms, equipment, workRequests, locationFreezes, schedules, bimElementLinks };
  } catch (error) {
    console.warn("Snowdon Towers showcase migration was skipped", error);
    return data;
  }
}

/**
 * V128 (Section 177) defensive strip: removes from 02-ESOC exactly the entities that
 * match the Snowdon seed signature (they are regenerable in 03-DEMO) - the seed rooms
 * (matched by original code OR by name+level, because an earlier migration remapped
 * the short codes to 10-digit ones), the seed floors, the seeded assets by IfcGlobalId,
 * the seed WR ids, the seed freeze, the PM orders of the seeded assets and the seed
 * bimElementLinks. NEVER touches anything outside the signature: the legacy S01-BL-2
 * rooms/assets are moved only by scripts/move-snowdon-to-demo-site.cjs. The building
 * record itself is also left alone here (the move script relocates it together with
 * the legacy content). No-op unless the state belongs to 02-ESOC.
 */
export function stripSnowdonSeedFromSource(data: DemoData, requestedSite?: string): DemoData {
  const source = SNOWDON_SOURCE_SITE;
  if (requestedSite !== undefined ? requestedSite !== source : !data.sites.includes(source)) return data;
  return removeSnowdonShowcase(data, source);
}

/** Removes the exact Snowdon seed signature from `site` (used by the strip above for
 *  02-ESOC and by scripts/move-snowdon-to-demo-site.cjs to clear 03-DEMO before the
 *  final scope pass re-seeds it with collision-free equipment codes). */
export function removeSnowdonShowcase(data: DemoData, site: string): DemoData {
  const globalIds = new Set(SNOWDON_SEED_SIGNATURE.assetGlobalIds);
  const roomCodes = new Set(SNOWDON_SEED_SIGNATURE.rooms.map((room) => room.code));
  const roomKeys = new Set(SNOWDON_SEED_SIGNATURE.rooms.map((room) => `${room.name}|${room.level}`));
  const floorNames = new Set(SNOWDON_SEED_SIGNATURE.floorNames);
  const wrIds = new Set<string>(SNOWDON_SEED_SIGNATURE.wrIds);
  const seedAssetCodes = new Set(
    data.equipment
      .filter((asset) => asset.SiteId === site && asset.bimGlobalId && globalIds.has(asset.bimGlobalId))
      .map((asset) => asset.EquipmentCode),
  );
  const isSeedRoom = (room: Room) => room.SiteId === site && room.bl_id === SNOWDON_BUILDING_ID
    && (roomCodes.has(String(room.RoomCode)) || roomKeys.has(`${room.Name}|${room.LevelName}`));
  const isSeedFloor = (floor: Floor) => floor.SiteId === site && floor.bl_id === SNOWDON_BUILDING_ID && floorNames.has(floor.LevelName);
  const isSeedAsset = (asset: Equipment) => asset.SiteId === site && !!asset.bimGlobalId && globalIds.has(asset.bimGlobalId);
  const isSeedWr = (wr: BaseWorkRequest) => wr.SiteId === site && wrIds.has(wr.WR_ID);
  const isSeedSchedule = (order: { equipmentCode?: string; targetKey?: string }) =>
    (!!order.equipmentCode && seedAssetCodes.has(String(order.equipmentCode)))
    || (!!order.targetKey && [...seedAssetCodes].some((code) => order.targetKey === `EQ:${code}`));
  const rooms = data.rooms.filter((room) => !isSeedRoom(room));
  const floors = data.floors.filter((floor) => !isSeedFloor(floor));
  const equipment = data.equipment.filter((asset) => !isSeedAsset(asset));
  const workRequests = data.workRequests.filter((wr) => !isSeedWr(wr));
  const deletedWorkRequests = (data.deletedWorkRequests ?? []).filter((wr) => !isSeedWr(wr as BaseWorkRequest));
  const locationFreezes = (data.locationFreezes ?? []).filter((freeze) => !(freeze.id === SNOWDON_SEED_SIGNATURE.freezeId && freeze.siteId === site));
  const schedules = (data.schedules ?? []).filter((order) => !isSeedSchedule(order as { equipmentCode?: string; targetKey?: string }));
  const bimElementLinks = Object.fromEntries(Object.entries(data.bimElementLinks ?? {}).filter(([key]) => {
    const globalId = key.startsWith(`${SNOWDON_BUILDING_ID}:`) ? key.slice(SNOWDON_BUILDING_ID.length + 1) : "";
    return !globalIds.has(globalId);
  }));
  const changed = rooms.length !== data.rooms.length || floors.length !== data.floors.length
    || equipment.length !== data.equipment.length || workRequests.length !== data.workRequests.length
    || deletedWorkRequests.length !== (data.deletedWorkRequests ?? []).length
    || locationFreezes.length !== (data.locationFreezes ?? []).length
    || schedules.length !== (data.schedules ?? []).length
    || Object.keys(bimElementLinks).length !== Object.keys(data.bimElementLinks ?? {}).length;
  if (!changed) return data;
  return { ...data, floors, rooms, equipment, workRequests, deletedWorkRequests, locationFreezes, schedules, bimElementLinks };
}
