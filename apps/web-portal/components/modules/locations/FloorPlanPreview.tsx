"use client";

// V88 (Section 138): compact floor plan preview for the Locations details
// panels. Draws the floor's room polygons with their codes, the uploaded CAD
// drawing underneath (same renderer as the Floor Plans page, so it lines up),
// and highlights the selected room in the room panel. Static by design: the
// full zoom/pan viewer stays in Floor Plans; clicking a room jumps to it.
import React from "react";
import type { Room } from "@cafm/shared-schema";
import type { DemoData } from "@/lib/cafm-data";
import { fitRoomLabelFontSize } from "@/lib/cad-geometry";
import { CadPlanLayer } from "@/components/modules/plans/CadPlanLayer";

export function FloorPlanPreview({
  data, siteId, buildingId, levelName, highlightRoomCode, onSelectRoom,
}: {
  data: DemoData;
  siteId: string;
  buildingId: string;
  levelName: string;
  highlightRoomCode?: string;
  onSelectRoom?: (room: Room) => void;
}) {
  const rooms = data.rooms.filter((item) =>
    item.SiteId === siteId && item.bl_id === buildingId && item.LevelName === levelName && item.Polygon);
  const activePlan = (data.cadPlans ?? [])
    .filter((plan) => plan.siteId === siteId && plan.buildingId === buildingId && plan.levelName === levelName && plan.status === "active")
    .sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt))[0] ?? null;
  if (rooms.length === 0) {
    return <p className="text-xs text-slate-400">No room outlines yet on this floor. Upload a DXF with room outlines to see the floor here.</p>;
  }
  const points = rooms.flatMap((room) => room.Polygon?.coordinates.flat() ?? []);
  const minX = Math.min(...points.map((point) => point[0]));
  const minY = Math.min(...points.map((point) => point[1]));
  const maxX = Math.max(...points.map((point) => point[0]));
  const maxY = Math.max(...points.map((point) => point[1]));
  const width = Math.max(maxX - minX, 1);
  const height = Math.max(maxY - minY, 1);
  return (
    <svg
      className="w-full rounded-lg border border-slate-200 bg-slate-50"
      viewBox={`${minX - width * 0.05} ${minY - height * 0.05} ${width * 1.1} ${height * 1.1}`}
      role="img"
      aria-label={`Floor plan preview of ${levelName}`}
    >
      {activePlan && (
        <CadPlanLayer
          plan={activePlan}
          visible={true}
          opacity={0.9}
          transform={activePlan.transform}
          viewBox={{ minX, minY, width, height }}
        />
      )}
      {rooms.map((room) => {
        const ring = room.Polygon?.coordinates[0] ?? [];
        if (ring.length < 3) return null;
        const d = ring.map((point, index) => `${index === 0 ? "M" : "L"} ${point[0]} ${point[1]}`).join(" ") + " Z";
        const ringXs = ring.map((point) => point[0]);
        const ringYs = ring.map((point) => point[1]);
        const labelX = (Math.min(...ringXs) + Math.max(...ringXs)) / 2;
        const labelY = (Math.min(...ringYs) + Math.max(...ringYs)) / 2;
        // V92 (Section 142): the label must fit inside the room it names;
        // if it cannot stay readable there it appears only while hovering.
        const { fontSize, fits: labelFits } = fitRoomLabelFontSize(room.RoomCode,
          Math.max(...ringXs) - Math.min(...ringXs), Math.max(...ringYs) - Math.min(...ringYs),
          Math.max(width, height) * 0.03);
        const highlighted = room.RoomCode === highlightRoomCode;
        return (
          <g
            key={room.RoomCode}
            className="group"
            onClick={onSelectRoom ? () => onSelectRoom(room) : undefined}
            style={onSelectRoom ? { cursor: "pointer" } : undefined}
          >
            <title>{`${room.RoomCode} - ${room.Name}`}</title>
            <path
              d={d}
              fillRule="evenodd"
              fill={highlighted ? "#93c5fd" : "#c7d2fe"}
              stroke={highlighted ? "#1d4ed8" : "#64748b"}
              strokeWidth={Math.max(width, height) * (highlighted ? 0.006 : 0.002)}
              opacity={0.55}
            />
            <text
              x={labelX}
              y={labelY}
              fontSize={fontSize}
              fontWeight="600"
              fill="#0f172a"
              textAnchor="middle"
              dominantBaseline="middle"
              pointerEvents="none"
              className={labelFits ? "" : "opacity-0 group-hover:opacity-100 transition-opacity"}
            >
              {room.RoomCode}
            </text>
          </g>
        );
      })}
    </svg>
  );
}
