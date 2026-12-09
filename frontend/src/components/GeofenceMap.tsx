"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  MapContainer,
  Marker,
  Polygon,
  Polyline,
  Popup,
  TileLayer,
  useMap,
  useMapEvents,
} from "react-leaflet";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import "@geoman-io/leaflet-geoman-free/dist/leaflet-geoman.css";
import "@geoman-io/leaflet-geoman-free";
import { Compass, Crosshair, Globe2, Grid3X3 } from "lucide-react";
import { resolveDeviceAlarmLevel } from "@/lib/api";
import { DeviceDoc, GeofenceDoc, TelemetryDoc } from "@/lib/types";

export interface FlyTarget {
  lat: number;
  lng: number;
  zoom?: number;
  ts: number;
}

interface GeofenceMapProps {
  device: DeviceDoc | null;
  geofences: GeofenceDoc[];
  recentTelemetry: TelemetryDoc[];
  flyTarget?: FlyTarget | null;
  onPolygonDrawn: (coordinates: [number, number][]) => void;
}

const WORLD_ATLAS_URL = "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png";
const WORLD_ATLAS_ATTRIBUTION =
  '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>';

const DEFAULT_CENTER: [number, number] = [19.04576, 72.87087];
const WORLD_BOUNDS: [[number, number], [number, number]] = [
  [-85, -180],
  [85, 180],
];

function getGraticuleStep(zoom: number): { step: number; decimals: number } {
  if (zoom <= 2) return { step: 30, decimals: 0 };
  if (zoom === 3) return { step: 20, decimals: 0 };
  if (zoom === 4) return { step: 10, decimals: 0 };
  if (zoom === 5) return { step: 5, decimals: 0 };
  if (zoom <= 7) return { step: 2, decimals: 0 };
  if (zoom <= 9) return { step: 0.5, decimals: 1 };
  if (zoom <= 11) return { step: 0.1, decimals: 1 };
  if (zoom <= 13) return { step: 0.05, decimals: 2 };
  if (zoom === 14) return { step: 0.01, decimals: 2 };
  if (zoom === 15) return { step: 0.005, decimals: 3 };
  return { step: 0.002, decimals: 3 };
}

function formatLatLabel(lat: number, decimals: number): string {
  if (Math.abs(lat) < 1e-6) return "0° EQ";
  const dir = lat >= 0 ? "N" : "S";
  return `${Math.abs(lat).toFixed(decimals)}°${dir}`;
}

function formatLngLabel(lng: number, decimals: number): string {
  if (Math.abs(lng) < 1e-6) return "0° PM";
  const dir = lng >= 0 ? "E" : "W";
  return `${Math.abs(lng).toFixed(decimals)}°${dir}`;
}

function formatCoordHUD(lat: number, lng: number): string {
  const latDir = lat >= 0 ? "N" : "S";
  const lngDir = lng >= 0 ? "E" : "W";
  return `${Math.abs(lat).toFixed(5)}° ${latDir}, ${Math.abs(lng).toFixed(5)}° ${lngDir}`;
}

function GraticuleOverlay({ enabled }: { enabled: boolean }) {
  const map = useMap();

  useEffect(() => {
    const group = L.layerGroup().addTo(map);

    const drawGrid = () => {
      group.clearLayers();
      if (!enabled) return;

      const zoom = map.getZoom();
      const bounds = map.getBounds();
      const { step, decimals } = getGraticuleStep(zoom);

      const minLat = Math.max(-84, Math.floor(bounds.getSouth() / step) * step);
      const maxLat = Math.min(84, Math.ceil(bounds.getNorth() / step) * step);
      const minLng = Math.max(-180, Math.floor(bounds.getWest() / step) * step);
      const maxLng = Math.min(180, Math.ceil(bounds.getEast() / step) * step);

      const lineColor = "rgba(37, 99, 235, 0.22)";
      const zeroColor = "rgba(202, 138, 4, 0.7)";

      const labelWestLng = Math.max(
        -178,
        bounds.getWest() + (bounds.getEast() - bounds.getWest()) * 0.015
      );
      const labelSouthLat = Math.max(
        -82,
        bounds.getSouth() + (bounds.getNorth() - bounds.getSouth()) * 0.04
      );

      for (
        let lat = minLat;
        lat <= maxLat + step * 0.01;
        lat = Number((lat + step).toFixed(6))
      ) {
        if (lat < -85 || lat > 85) continue;
        const isEquator = Math.abs(lat) < 1e-6;
        L.polyline(
          [
            [lat, Math.max(-180, bounds.getWest() - step)],
            [lat, Math.min(180, bounds.getEast() + step)],
          ],
          {
            color: isEquator ? zeroColor : lineColor,
            weight: isEquator ? 1.5 : 1,
            dashArray: isEquator ? undefined : "3 4",
            interactive: false,
          }
        ).addTo(group);

        const icon = L.divIcon({
          className: "",
          iconSize: [0, 0],
          html: `<div class="graticule-label">${formatLatLabel(lat, decimals)}</div>`,
        });
        L.marker([lat, labelWestLng], {
          icon,
          interactive: false,
        }).addTo(group);
      }

      for (
        let lng = minLng;
        lng <= maxLng + step * 0.01;
        lng = Number((lng + step).toFixed(6))
      ) {
        if (lng < -180 || lng > 180) continue;
        const isPrime = Math.abs(lng) < 1e-6;
        L.polyline(
          [
            [Math.max(-85, bounds.getSouth() - step), lng],
            [Math.min(85, bounds.getNorth() + step), lng],
          ],
          {
            color: isPrime ? zeroColor : lineColor,
            weight: isPrime ? 1.5 : 1,
            dashArray: isPrime ? undefined : "3 4",
            interactive: false,
          }
        ).addTo(group);

        const icon = L.divIcon({
          className: "",
          iconSize: [0, 0],
          html: `<div class="graticule-label">${formatLngLabel(lng, decimals)}</div>`,
        });
        L.marker([labelSouthLat, lng], {
          icon,
          interactive: false,
        }).addTo(group);
      }
    };

    drawGrid();
    map.on("moveend zoomend", drawGrid);

    return () => {
      map.off("moveend zoomend", drawGrid);
      map.removeLayer(group);
    };
  }, [map, enabled]);

  return null;
}

function ScaleBarControl() {
  const map = useMap();

  useEffect(() => {
    const scale = L.control.scale({
      imperial: true,
      metric: true,
      position: "bottomright",
    });
    scale.addTo(map);
    return () => {
      scale.remove();
    };
  }, [map]);

  return null;
}

function FlyController({ flyTarget }: { flyTarget?: FlyTarget | null }) {
  const map = useMap();

  useEffect(() => {
    if (!flyTarget) return;
    map.flyTo([flyTarget.lat, flyTarget.lng], flyTarget.zoom ?? 16, {
      duration: 0.7,
    });
  }, [map, flyTarget]);

  return null;
}

function CursorTracker({
  onCursorMove,
  onZoomChange,
}: {
  onCursorMove: (pos: [number, number] | null) => void;
  onZoomChange: (zoom: number) => void;
}) {
  const map = useMapEvents({
    mousemove(e) {
      const wrappedLng = ((((e.latlng.lng + 180) % 360) + 360) % 360) - 180;
      onCursorMove([e.latlng.lat, wrappedLng]);
    },
    mouseout() {
      onCursorMove(null);
    },
    zoomend() {
      onZoomChange(map.getZoom());
    },
  });

  return null;
}

interface GeomanControllerProps {
  onPolygonDrawn: (coordinates: [number, number][]) => void;
}

function GeomanController({ onPolygonDrawn }: GeomanControllerProps) {
  const map = useMap();
  const callbackRef = useRef(onPolygonDrawn);
  callbackRef.current = onPolygonDrawn;

  useEffect(() => {
    map.pm.addControls({
      position: "topleft",
      drawMarker: false,
      drawCircleMarker: false,
      drawPolyline: false,
      drawRectangle: true,
      drawPolygon: true,
      drawCircle: false,
      drawText: false,
      editMode: false,
      dragMode: false,
      cutPolygon: false,
      removalMode: false,
      rotateMode: false,
    });

    const handleCreate = (e: { layer: L.Layer }) => {
      const layer = e.layer as L.Polygon;
      if (typeof layer.toGeoJSON === "function") {
        const geojson = layer.toGeoJSON();
        if (
          geojson.geometry?.type === "Polygon" &&
          Array.isArray(geojson.geometry.coordinates[0])
        ) {
          const ring = geojson.geometry.coordinates[0].map(
            (pt) => [Number(pt[0]), Number(pt[1])] as [number, number]
          );
          callbackRef.current(ring);
        }
      }
      // Remove temporary Geoman sketch; saved zones render reactively from Supabase PostGIS state
      map.removeLayer(layer);
    };

    map.on("pm:create", handleCreate);

    return () => {
      map.off("pm:create", handleCreate);
      map.pm.removeControls();
    };
  }, [map]);

  return null;
}

function MapToolbarControls({
  trackerPos,
  hasTrackerPos,
  showGrid,
  onToggleGrid,
}: {
  trackerPos: [number, number];
  hasTrackerPos: boolean;
  showGrid: boolean;
  onToggleGrid: () => void;
}) {
  const map = useMap();

  return (
    <div className="absolute right-3 top-3 z-[1000] flex flex-wrap items-center justify-end gap-1.5">
      <button
        type="button"
        onClick={() => map.flyTo([20, 0], 2, { duration: 0.7 })}
        title="Zoom out to full World Atlas"
        className="flex items-center gap-1.5 rounded-xl border border-[#D6D0BA] bg-[#FCFBF7]/95 px-2.5 py-1.5 text-xs font-medium text-[#1C1917] shadow-sm backdrop-blur hover:bg-[#EFECE2] transition"
      >
        <Globe2 className="h-3.5 w-3.5 text-[#2563EB]" />
        World View
      </button>

      {hasTrackerPos && (
        <button
          type="button"
          onClick={() =>
            map.flyTo(trackerPos, Math.max(map.getZoom(), 16), {
              duration: 0.6,
            })
          }
          title="Center map on active tracker"
          className="flex items-center gap-1.5 rounded-xl border border-[#D6D0BA] bg-[#FCFBF7]/95 px-2.5 py-1.5 text-xs font-medium text-[#1C1917] shadow-sm backdrop-blur hover:bg-[#EFECE2] transition"
        >
          <Crosshair className="h-3.5 w-3.5 text-[#16A34A]" />
          Center Tracker
        </button>
      )}

      <button
        type="button"
        onClick={onToggleGrid}
        title="Toggle Latitude & Longitude grid overlay"
        className={`flex items-center gap-1.5 rounded-xl border px-2.5 py-1.5 text-xs font-medium shadow-sm backdrop-blur transition ${
          showGrid
            ? "border-[#2563EB]/40 bg-[#EFF6FF]/95 text-[#2563EB]"
            : "border-[#D6D0BA] bg-[#FCFBF7]/95 text-[#57534E] hover:bg-[#EFECE2]"
        }`}
      >
        <Grid3X3 className="h-3.5 w-3.5" />
        Lat/Lng Grid
      </button>
    </div>
  );
}

export default function GeofenceMap({
  device,
  geofences,
  recentTelemetry,
  flyTarget,
  onPolygonDrawn,
}: GeofenceMapProps) {
  const [showGrid, setShowGrid] = useState(true);
  const [cursorPos, setCursorPos] = useState<[number, number] | null>(null);
  const [zoom, setZoom] = useState(16);

  const hasTrackerPos =
    (typeof device?.last_lat === "number" &&
      typeof device?.last_lng === "number") ||
    recentTelemetry.length > 0;

  const trackerPos: [number, number] = useMemo(() => {
    if (
      typeof device?.last_lat === "number" &&
      typeof device?.last_lng === "number"
    ) {
      return [device.last_lat, device.last_lng];
    }
    if (recentTelemetry.length > 0) {
      const latest = recentTelemetry[recentTelemetry.length - 1];
      return [latest.lat, latest.lng];
    }
    return DEFAULT_CENTER;
  }, [device, recentTelemetry]);

  const alarmLevel = resolveDeviceAlarmLevel(device);

  const trackerIcon = useMemo(() => {
    const pulseClass =
      alarmLevel === "RED"
        ? "tracker-pulse-breach"
        : alarmLevel === "ORANGE"
          ? "tracker-pulse-orange"
          : "tracker-pulse-safe";
    const coreClass =
      alarmLevel === "RED"
        ? "tracker-core-breach"
        : alarmLevel === "ORANGE"
          ? "tracker-core-orange"
          : "tracker-core-safe";

    return L.divIcon({
      className: "",
      iconSize: [24, 24],
      iconAnchor: [12, 12],
      html: `
        <div class="tracker-marker-wrap">
          <div class="${pulseClass}"></div>
          <div class="${coreClass}"></div>
        </div>
      `,
    });
  }, [alarmLevel]);

  const trailPositions: [number, number][] = useMemo(
    () => recentTelemetry.map((pt) => [pt.lat, pt.lng]),
    [recentTelemetry]
  );

  return (
    <div className="relative h-full w-full">
      <MapContainer
        center={trackerPos}
        zoom={16}
        minZoom={2}
        maxBounds={WORLD_BOUNDS}
        maxBoundsViscosity={1.0}
        className="h-full w-full"
        zoomControl={true}
      >
        <TileLayer
          url={WORLD_ATLAS_URL}
          attribution={WORLD_ATLAS_ATTRIBUTION}
          noWrap={true}
        />

        <GraticuleOverlay enabled={showGrid} />
        <ScaleBarControl />
        <FlyController flyTarget={flyTarget} />
        <CursorTracker onCursorMove={setCursorPos} onZoomChange={setZoom} />
        <GeomanController onPolygonDrawn={onPolygonDrawn} />
        <MapToolbarControls
          trackerPos={trackerPos}
          hasTrackerPos={hasTrackerPos}
          showGrid={showGrid}
          onToggleGrid={() => setShowGrid((prev) => !prev)}
        />

        {geofences.map((zone) => {
          const ring = zone.geojson?.coordinates?.[0] || [];
          const latLngs: [number, number][] = ring.map(([lng, lat]) => [
            lat,
            lng,
          ]);
          const isSafe = zone.type === "SAFE_ZONE";
          const color = isSafe ? "#16A34A" : "#DC2626";

          return (
            <Polygon
              key={zone.id}
              positions={latLngs}
              pathOptions={{
                color,
                weight: zone.active === false ? 1.5 : 2.5,
                dashArray: zone.active === false ? "6 6" : undefined,
                fillColor: color,
                fillOpacity: zone.active === false ? 0.05 : 0.16,
              }}
            >
              <Popup>
                <div className="text-xs space-y-1">
                  <div className="font-semibold text-[#1C1917]">
                    {zone.name}
                  </div>
                  <div
                    className={
                      isSafe ? "text-[#16A34A] font-medium" : "text-[#DC2626] font-medium"
                    }
                  >
                    {zone.type}{" "}
                    {zone.active === false ? "(Paused)" : "(Active)"}
                  </div>
                </div>
              </Popup>
            </Polygon>
          );
        })}

        {trailPositions.length > 1 && (
          <Polyline
            positions={trailPositions}
            pathOptions={{
              color: "#2563EB",
              weight: 3,
              opacity: 0.85,
              dashArray: "4 4",
            }}
          />
        )}

        {hasTrackerPos && (
          <Marker position={trackerPos} icon={trackerIcon}>
            <Popup>
              <div className="text-xs space-y-1">
                <div className="font-semibold text-[#1C1917]">
                  {device?.name || "Tracker"} ({device?.id})
                </div>
                <div>
                  Status:{" "}
                  <span
                    className={
                      alarmLevel === "RED"
                        ? "font-bold text-[#DC2626]"
                        : alarmLevel === "ORANGE"
                          ? "font-bold text-[#EA580C]"
                          : "font-bold text-[#16A34A]"
                    }
                  >
                    {alarmLevel === "RED"
                      ? "RED ALARM — Device is in restricted zone"
                      : alarmLevel === "ORANGE"
                        ? "ORANGE ALERT — Device is in unsafe zone. Return to safe zone."
                        : "SAFE"}
                  </span>
                </div>
                <div className="text-[#57534E] font-mono">
                  {formatCoordHUD(trackerPos[0], trackerPos[1])}
                </div>
              </div>
            </Popup>
          </Marker>
        )}
      </MapContainer>

      {/* Minimalist Eggshell Bottom Coordinate HUD */}
      <div className="pointer-events-none absolute bottom-3 left-3 z-[1000] flex flex-wrap items-center gap-3 rounded-xl border border-[#D6D0BA] bg-[#FCFBF7]/95 px-3 py-1.5 text-[11px] text-[#1C1917] shadow-sm backdrop-blur font-mono">
        <span className="inline-flex items-center gap-1.5 text-[#2563EB]">
          <Compass className="h-3.5 w-3.5" />
          {cursorPos
            ? `Cursor: ${formatCoordHUD(cursorPos[0], cursorPos[1])}`
            : hasTrackerPos
              ? `Tracker: ${formatCoordHUD(trackerPos[0], trackerPos[1])}`
              : "Awaiting GPS coordinates..."}
        </span>
        <span className="text-[#D6D0BA]">|</span>
        <span className="text-[#57534E]">Zoom: {zoom}</span>
      </div>
    </div>
  );
}
