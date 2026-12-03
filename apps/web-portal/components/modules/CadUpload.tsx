"use client";

import { useState } from "react";
import { z } from "zod";
import { GeoJSONPolygonSchema } from "@cafm/shared-schema";
import { apiAuthHeaders } from "@/lib/api-auth";
import type { Floor } from "@cafm/shared-schema";
import { useCafmStore } from "@/lib/cafm-store";
import { useSiteContext } from "@/lib/contexts/SiteContext";
import type { CadPlan } from "@/lib/cafm-data";

const resultSchema = z.object({
  rooms: z.array(z.object({
    RoomCode: z.string().min(1),
    Name: z.string().min(1),
    NetAreaM2: z.number().nonnegative(),
    Polygon: GeoJSONPolygonSchema,
  })).min(1),
  desks: z.array(z.object({
    desk_id: z.string().min(1),
    desk_name: z.string().nullable().optional(),
    room_code: z.string().min(1),
    center_x: z.number().finite(),
    center_y: z.number().finite(),
    width_m: z.number().nonnegative().nullable().optional(),
    height_m: z.number().nonnegative().nullable().optional(),
    desk_type: z.string(),
    is_permanent: z.boolean(),
  })),
  notes: z.array(z.string()).optional(),
});

export function CadUpload({ floor }: { floor: Floor }) {
  const { data, setData } = useCafmStore();
  const { activeSiteId, activePerson } = useSiteContext();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  async function importCad(file?: File) {
    setBusy(true);
    setMessage("");
    try {
      let body: BodyInit;
      let headers: HeadersInit | undefined;
      if (file) {
        const form = new FormData();
        form.append("file", file);
        body = form;
      } else {
        headers = { "Content-Type": "application/json" };
        body = JSON.stringify({ generateSample: true });
      }
      const response = await fetch("/api/cad-parse", { method: "POST", headers: { ...headers, ...apiAuthHeaders() }, body });
      const result: unknown = await response.json();
      if (!response.ok) {
        throw new Error(typeof result === "object" && result !== null && "error" in result ? String(result.error) : "CAD extraction failed.");
      }
      const parsed = resultSchema.parse(result);
      // V90 (Section 140): a real file upload now does both jobs at once.
      // The rooms and desks are extracted below AND the drawing is stored as
      // the plan for this floor, so the same DXF never has to be uploaded
      // twice. A plan-storage failure never loses the room import.
      let planNote = "";
      let newPlan: CadPlan | null = null;
      if (file) {
        try {
          const planForm = new FormData();
          planForm.append("file", file);
          planForm.append("siteId", activeSiteId);
          planForm.append("buildingId", floor.bl_id);
          planForm.append("levelName", floor.LevelName);
          planForm.append("uploadedBy", activePerson);
          const planResponse = await fetch("/api/cad-plans", { method: "POST", headers: apiAuthHeaders(), body: planForm });
          const planResult: { storagePath?: string; publicUrl?: string; sizeBytes?: number; format?: CadPlan["format"]; fileName?: string; error?: string } = await planResponse.json();
          if (planResponse.ok && planResult.storagePath && planResult.publicUrl && planResult.format) {
            newPlan = {
              id: crypto.randomUUID(),
              siteId: activeSiteId,
              buildingId: floor.bl_id,
              levelName: floor.LevelName,
              format: planResult.format,
              fileName: planResult.fileName ?? file.name,
              storagePath: planResult.storagePath,
              publicUrl: planResult.publicUrl,
              sizeBytes: planResult.sizeBytes ?? file.size,
              uploadedBy: activePerson,
              uploadedAt: new Date().toISOString(),
              transform: { offsetX: 0, offsetY: 0, scale: 1 },
              status: "active",
            };
            planNote = " The drawing was also saved as the plan for this floor.";
          } else {
            planNote = ` Rooms were imported, but the drawing could not be saved as the plan: ${planResult.error ?? `HTTP ${planResponse.status}`}.`;
          }
        } catch {
          planNote = " Rooms were imported, but the drawing could not be saved as the plan (network error).";
        }
      }
      // V91 (Section 141): room codes must stay unique across the whole site
      // (the database primary key is site + room code), so an imported code
      // that already belongs to a room in another building, or on another
      // floor of the same building, would silently block the whole save
      // behind the masked 409 "State changed during save". Every conflicting
      // code is prefixed with the building id tail ("02-Z" -> "Z-101")
      // before the merge and the rename is reported back to the user.
      const foreignCodes = new Set(
        data.rooms
          .filter((room) => room.SiteId === floor.SiteId &&
            !(room.bl_id === floor.bl_id && room.LevelName === floor.LevelName))
          .map((room) => room.RoomCode),
      );
      const buildingPrefix = (floor.bl_id.split("-").pop() ?? floor.bl_id).toUpperCase();
      const usedInImport = new Set<string>();
      const renamedCodes: string[] = [];
      const resolveCode = (code: string): string => {
        let finalCode = code;
        if (foreignCodes.has(finalCode)) {
          // Codes from these drawings often start with a dash ("-101");
          // drop it so the prefix does not double it up ("Z--101").
          const body = code.replace(/^-+/, "") || code;
          let candidate = `${buildingPrefix}-${body}`;
          let suffix = 2;
          while (foreignCodes.has(candidate) || usedInImport.has(candidate)) {
            candidate = `${buildingPrefix}-${body}_${suffix}`;
            suffix += 1;
          }
          finalCode = candidate;
          renamedCodes.push(`${code} -> ${finalCode}`);
        }
        usedInImport.add(finalCode);
        return finalCode;
      };
      const codeMap = new Map<string, string>();
      for (const extracted of parsed.rooms) codeMap.set(extracted.RoomCode, resolveCode(extracted.RoomCode));
      setData((current) => {
        const rooms = [...current.rooms];
        for (const extracted of parsed.rooms) {
          const roomCode = codeMap.get(extracted.RoomCode) ?? extracted.RoomCode;
          const index = rooms.findIndex((room) => room.SiteId === floor.SiteId && room.bl_id === floor.bl_id &&
            room.LevelName === floor.LevelName && room.RoomCode === roomCode);
          if (index >= 0) {
            rooms[index] = { ...rooms[index], NetAreaM2: extracted.NetAreaM2, Polygon: extracted.Polygon, PolygonSource: file ? "CAD" : "CAD Sample" };
          } else {
            rooms.push({
              ...extracted, RoomCode: roomCode, SiteId: floor.SiteId, bl_id: floor.bl_id, LevelName: floor.LevelName, PolygonSource: file ? "CAD" : "CAD Sample",
              IsActive: true, IsDeskReservable: false,
            });
          }
        }
        const desks = current.desks.filter((desk) =>
          desk.SiteId !== floor.SiteId || desk.bl_id !== floor.bl_id || desk.LevelName !== floor.LevelName,
        );
        desks.push(...parsed.desks.map((desk) => ({
          id: JSON.stringify([floor.SiteId, floor.bl_id, floor.LevelName, desk.desk_id]),
          SiteId: floor.SiteId,
          bl_id: floor.bl_id,
          LevelName: floor.LevelName,
          RoomCode: codeMap.get(desk.room_code) ?? desk.room_code,
          centerX: desk.center_x,
          centerY: desk.center_y,
          widthM: desk.width_m,
          heightM: desk.height_m,
          name: desk.desk_name,
          deskType: desk.desk_type,
          isPermanent: desk.is_permanent,
        })));
        if (!newPlan) return { ...current, rooms, desks };
        return {
          ...current,
          rooms,
          desks,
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
            { id: crypto.randomUUID(), planId: newPlan.id, siteId: activeSiteId, action: "uploaded", fileName: newPlan.fileName, actor: activePerson, at: newPlan.uploadedAt },
          ],
        };
      });
      const summary = `Imported ${parsed.rooms.length} rooms; ${parsed.desks.length} desks extracted.`;
      const renameNote = renamedCodes.length
        ? ` Codes already used by rooms elsewhere were prefixed for this building: ${renamedCodes.join(", ")}.`
        : "";
      setMessage(parsed.notes?.length ? `${summary}${planNote}${renameNote} ${parsed.notes.join(" ")}` : `${summary}${planNote}${renameNote}`);
    } catch (error) {
      console.error("CAD upload failed", error);
      setMessage(error instanceof Error ? error.message : "CAD upload failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        <label className="cursor-pointer rounded bg-blue-600 px-3 py-2 text-sm text-white">
          Upload DXF
          <input type="file" accept=".dxf" className="hidden" disabled={busy} onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void importCad(file);
          }} />
        </label>
        <button type="button" disabled={busy} onClick={() => void importCad()}
          className="rounded border border-blue-600 px-3 py-2 text-sm text-blue-600 disabled:opacity-50">
          Generate sample DXF
        </button>
      </div>
      {busy && <p className="text-sm">Extracting rooms...</p>}
      {message && <p role="status" className="text-sm">{message}</p>}
    </div>
  );
}
