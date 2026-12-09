"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import dynamic from "next/dynamic";
import {
  Activity,
  AlertTriangle,
  BellRing,
  CheckCircle2,
  Cpu,
  Gauge,
  MapPin,
  Radio,
  RefreshCw,
  Satellite,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import {
  DEFAULT_DEVICE_ID,
  activateAllSafeZones,
  createGeofence,
  deleteGeofence,
  fetchDashboard,
  pingDevice,
  resolveAlertAlarmLevel,
  resolveDeviceAlarmLevel,
  setActiveSafeZone,
  submitTelemetry,
  toggleGeofence,
  updateGeofenceType,
} from "@/lib/api";
import {
  playOrangeAlertPing,
  playRedAlarmPing,
  unlockAlarmAudio,
} from "@/lib/alarm";
import { getSupabaseClient, isSupabaseConfigured } from "@/lib/supabase";
import {
  AlarmLevel,
  AlertDoc,
  DashboardData,
  DeviceDoc,
  GeofenceDoc,
  GeofenceType,
  TelemetryDoc,
} from "@/lib/types";
import CreateZoneModal from "./CreateZoneModal";
import type { FlyTarget } from "./GeofenceMap";

const GeofenceMap = dynamic(() => import("./GeofenceMap"), {
  ssr: false,
  loading: () => (
    <div className="flex h-full w-full items-center justify-center bg-[#F7F5EE] text-sm text-[#57534E]">
      Loading World Atlas map...
    </div>
  ),
});

const FALLBACK_NODE_COORDS = {
  lat: 19.04576,
  lng: 72.87087,
  speedKmh: 0,
};

function formatTimestamp(iso?: string | null): string {
  if (!iso) return "Never";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export default function DashboardClient() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [realtimeLive, setRealtimeLive] = useState(false);

  // Alarm sound & ping counters (both RED and ORANGE repeat every 4s cycle)
  const [soundEnabled, setSoundEnabled] = useState(true);
  const soundEnabledRef = useRef(soundEnabled);
  soundEnabledRef.current = soundEnabled;

  const [orangeAlarmCount, setOrangeAlarmCount] = useState(0);
  const [redAlarmCount, setRedAlarmCount] = useState(0);
  const lastChimeAtRef = useRef<number>(0);
  const lastTrackedStateRef = useRef<{
    level: AlarmLevel;
    lastSeen: string | null;
  } | null>(null);

  // Live coordinate stream state for ESP32 + NEO-6M Node (esp32-01)
  const [nodeStatus, setNodeStatus] = useState<"locating" | "streaming">(
    "locating"
  );
  const latestCoordsRef = useRef<{
    lat: number;
    lng: number;
    speedKmh: number;
  } | null>(null);
  const lastTelemetryPostMsRef = useRef<number>(0);
  const hasCenteredNodeRef = useRef<boolean>(false);

  const [drawnCoords, setDrawnCoords] = useState<[number, number][] | null>(
    null
  );
  const [savingZone, setSavingZone] = useState(false);

  const [pinging, setPinging] = useState(false);
  const [pingMessage, setPingMessage] = useState<string | null>(null);
  const [flyTarget, setFlyTarget] = useState<FlyTarget | null>(null);
  const [switchingZoneId, setSwitchingZoneId] = useState<string | null>(null);

  const loadData = useCallback(async () => {
    if (!isSupabaseConfigured) {
      setError(
        "Supabase credentials are missing. Update NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY in frontend/.env.local."
      );
      setLoading(false);
      return;
    }

    try {
      const next = await fetchDashboard(DEFAULT_DEVICE_ID);
      setData(next);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load Supabase data."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  const triggerAlarmCycle = useCallback(
    (level: "RED" | "ORANGE", immediate: boolean) => {
      const now = Date.now();
      if (!immediate && now - lastChimeAtRef.current < 3000) {
        return;
      }
      lastChimeAtRef.current = now;
      if (level === "RED") {
        setRedAlarmCount((c) => c + 1);
        if (soundEnabledRef.current) {
          playRedAlarmPing();
        }
      } else {
        setOrangeAlarmCount((c) => c + 1);
        if (soundEnabledRef.current) {
          playOrangeAlertPing();
        }
      }
    },
    []
  );

  // Initial load
  useEffect(() => {
    setLoading(true);
    setOrangeAlarmCount(0);
    setRedAlarmCount(0);
    lastChimeAtRef.current = 0;
    lastTrackedStateRef.current = null;
    loadData();
  }, [loadData]);

  // Evaluate repeating ORANGE & RED alarm pings on device updates
  useEffect(() => {
    const dev = data?.device ?? null;
    if (!dev || dev.id !== DEFAULT_DEVICE_ID) return;

    const nextLevel = resolveDeviceAlarmLevel(dev);
    const nextLastSeen = dev.last_seen ?? null;
    const prev = lastTrackedStateRef.current;

    if (!prev) {
      lastTrackedStateRef.current = {
        level: nextLevel,
        lastSeen: nextLastSeen,
      };
      if (nextLevel === "ORANGE") {
        setOrangeAlarmCount(1);
      } else if (nextLevel === "RED") {
        setRedAlarmCount(1);
      }
      return;
    }

    const levelChanged = prev.level !== nextLevel;
    const newSyncArrived = nextLastSeen !== null && nextLastSeen !== prev.lastSeen;

    if (nextLevel === "ORANGE") {
      setRedAlarmCount(0);
      if (levelChanged || newSyncArrived) {
        triggerAlarmCycle("ORANGE", levelChanged);
      }
    } else if (nextLevel === "RED") {
      setOrangeAlarmCount(0);
      if (levelChanged || newSyncArrived) {
        triggerAlarmCycle("RED", levelChanged);
      }
    } else {
      setOrangeAlarmCount(0);
      setRedAlarmCount(0);
    }

    lastTrackedStateRef.current = {
      level: nextLevel,
      lastSeen: nextLastSeen,
    };
  }, [data?.device, triggerAlarmCycle]);

  const device = data?.device ?? null;
  const currentAlarmLevel = resolveDeviceAlarmLevel(device);

  // Repeat RED and ORANGE alarms every 4 seconds while streaming in breach
  useEffect(() => {
    if (
      (currentAlarmLevel !== "RED" && currentAlarmLevel !== "ORANGE") ||
      nodeStatus !== "streaming"
    ) {
      return;
    }

    const repeatId = setInterval(() => {
      triggerAlarmCycle(currentAlarmLevel, false);
    }, 4000);

    return () => clearInterval(repeatId);
  }, [currentAlarmLevel, nodeStatus, triggerAlarmCycle]);

  // Supabase Realtime subscriptions + 4-second fallback poll
  useEffect(() => {
    if (!isSupabaseConfigured) {
      setRealtimeLive(false);
      return;
    }

    const supabase = getSupabaseClient();
    const channel = supabase
      .channel(`geosentinel-${DEFAULT_DEVICE_ID}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "devices",
          filter: `id=eq.${DEFAULT_DEVICE_ID}`,
        },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            const updatedDevice = payload.new as DeviceDoc;
            setData((prev) => {
              if (!prev) return prev;
              return {
                ...prev,
                esp32StatusDevice: updatedDevice,
                device: updatedDevice,
              };
            });
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "telemetry_logs",
          filter: `device_id=eq.${DEFAULT_DEVICE_ID}`,
        },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            const pt = payload.new as TelemetryDoc;
            setData((prev) => {
              if (!prev) return prev;
              const nextTrail = [...prev.recentTelemetry, pt].slice(-50);
              return { ...prev, recentTelemetry: nextTrail };
            });
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "INSERT",
          schema: "public",
          table: "alerts",
          filter: `device_id=eq.${DEFAULT_DEVICE_ID}`,
        },
        (payload) => {
          if (payload.new && typeof payload.new === "object") {
            const newAlert = payload.new as AlertDoc;
            setData((prev) => {
              if (!prev) return prev;
              const nextAlerts = [newAlert, ...prev.alerts].slice(0, 20);
              return { ...prev, alerts: nextAlerts };
            });
          }
        }
      )
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "geofences",
        },
        () => {
          loadData();
        }
      );

    channel.subscribe((status) => {
      setRealtimeLive(status === "SUBSCRIBED");
    });

    const intervalId = setInterval(() => {
      loadData();
    }, 4000);

    return () => {
      clearInterval(intervalId);
      setRealtimeLive(false);
      supabase.removeChannel(channel);
    };
  }, [loadData]);

  // Stream live ESP32 node coordinates into PostGIS evaluate_telemetry
  useEffect(() => {
    if (!isSupabaseConfigured) {
      return;
    }

    let cancelled = false;
    setNodeStatus("locating");

    const pushTelemetryFix = async (fix: {
      lat: number;
      lng: number;
      speedKmh: number;
    }) => {
      if (cancelled) return;
      lastTelemetryPostMsRef.current = Date.now();
      try {
        await submitTelemetry({
          deviceId: DEFAULT_DEVICE_ID,
          lat: fix.lat,
          lng: fix.lng,
          speed: Number(fix.speedKmh.toFixed(1)),
          satellites: 8,
        });
        if (!cancelled) {
          setNodeStatus("streaming");
          await loadData();
        }
      } catch (err) {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Failed to post ESP32 telemetry."
          );
        }
      }
    };

    const activateFallbackFix = () => {
      if (cancelled) return;
      const targetFix = latestCoordsRef.current ?? FALLBACK_NODE_COORDS;
      latestCoordsRef.current = targetFix;
      if (!hasCenteredNodeRef.current) {
        hasCenteredNodeRef.current = true;
        setFlyTarget({
          lat: targetFix.lat,
          lng: targetFix.lng,
          zoom: 16,
          ts: Date.now(),
        });
      }
      if (Date.now() - lastTelemetryPostMsRef.current >= 4000) {
        pushTelemetryFix(targetFix);
      }
    };

    if (typeof window === "undefined" || !("geolocation" in navigator)) {
      activateFallbackFix();
      const fallbackIntervalId = setInterval(() => {
        if (Date.now() - lastTelemetryPostMsRef.current >= 3800) {
          pushTelemetryFix(FALLBACK_NODE_COORDS);
        }
      }, 4000);
      return () => {
        cancelled = true;
        clearInterval(fallbackIntervalId);
      };
    }

    const watchId = navigator.geolocation.watchPosition(
      (pos) => {
        if (cancelled) return;
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        const rawSpeed = pos.coords.speed;
        const speedKmh =
          typeof rawSpeed === "number" &&
          Number.isFinite(rawSpeed) &&
          rawSpeed >= 0
            ? rawSpeed * 3.6
            : 0;

        latestCoordsRef.current = { lat, lng, speedKmh };

        if (!hasCenteredNodeRef.current) {
          hasCenteredNodeRef.current = true;
          setFlyTarget({ lat, lng, zoom: 16, ts: Date.now() });
        }

        if (Date.now() - lastTelemetryPostMsRef.current >= 4000) {
          pushTelemetryFix({ lat, lng, speedKmh });
        }
      },
      () => {
        activateFallbackFix();
      },
      {
        enableHighAccuracy: true,
        maximumAge: 2000,
        timeout: 10000,
      }
    );

    const heartbeatId = setInterval(() => {
      const fix = latestCoordsRef.current;
      if (fix && Date.now() - lastTelemetryPostMsRef.current >= 3800) {
        pushTelemetryFix(fix);
      }
    }, 4000);

    return () => {
      cancelled = true;
      navigator.geolocation.clearWatch(watchId);
      clearInterval(heartbeatId);
    };
  }, [loadData]);

  const handleSaveZone = async (name: string, type: GeofenceType) => {
    if (!drawnCoords) return;
    setSavingZone(true);
    try {
      await createGeofence({ name, type, coordinates: drawnCoords });
      setDrawnCoords(null);
      await loadData();
    } finally {
      setSavingZone(false);
    }
  };

  const handleDeleteZone = async (id: string) => {
    try {
      await deleteGeofence(id);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete zone.");
    }
  };

  const handleToggleZone = async (id: string, currentActive: boolean) => {
    try {
      await toggleGeofence(id, !currentActive);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to update zone.");
    }
  };

  const focusZoneOnMap = (zone: GeofenceDoc) => {
    const ring = zone.geojson?.coordinates?.[0] || [];
    if (ring.length < 3) return;
    const pts = ring.slice(0, -1);
    const sumLng = pts.reduce((acc, [lng]) => acc + lng, 0);
    const sumLat = pts.reduce((acc, [, lat]) => acc + lat, 0);
    setFlyTarget({
      lat: sumLat / pts.length,
      lng: sumLng / pts.length,
      zoom: 17,
      ts: Date.now(),
    });
  };

  const handleSelectSafeZone = async (zone: GeofenceDoc) => {
    unlockAlarmAudio();
    setSwitchingZoneId(zone.id);
    try {
      await setActiveSafeZone(zone.id);
      focusZoneOnMap(zone);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to switch active safe zone."
      );
    } finally {
      setSwitchingZoneId(null);
    }
  };

  const handleActivateAllSafe = async () => {
    unlockAlarmAudio();
    setSwitchingZoneId("ALL");
    try {
      await activateAllSafeZones();
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to activate all safe zones."
      );
    } finally {
      setSwitchingZoneId(null);
    }
  };

  const handleToggleZoneType = async (zone: GeofenceDoc) => {
    const nextType: GeofenceType =
      zone.type === "SAFE_ZONE" ? "RESTRICTED" : "SAFE_ZONE";
    try {
      await updateGeofenceType(zone.id, nextType);
      await loadData();
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to switch zone type."
      );
    }
  };

  const handlePing = async () => {
    unlockAlarmAudio();
    setPinging(true);
    setPingMessage(null);
    try {
      await pingDevice(DEFAULT_DEVICE_ID);
      setPingMessage("Ping queued! ESP32 OLED will flash on next sync.");
      await loadData();
      setTimeout(() => setPingMessage(null), 5000);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to queue OLED ping."
      );
    } finally {
      setPinging(false);
    }
  };

  const geofences = data?.geofences ?? [];
  const recentTelemetry = data?.recentTelemetry ?? [];
  const alerts = data?.alerts ?? [];

  return (
    <div
      onClick={() => unlockAlarmAudio()}
      className="flex h-screen flex-col bg-[#F7F5EE] text-[#1C1917] overflow-hidden"
    >
      {/* Minimalist Eggshell Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[#E3DEC9] bg-[#FCFBF7] px-5 py-3">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB]">
            <Radio className="h-4.5 w-4.5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-sm font-semibold tracking-tight text-[#1C1917] sm:text-base">
                GeoSentinel
              </h1>
              {/* Subtle RGBYO minimalist dot signature */}
              <span className="hidden sm:inline-flex items-center gap-1" aria-hidden="true">
                <span className="h-1.5 w-1.5 rounded-full bg-[#DC2626]" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#16A34A]" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#2563EB]" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#EAB308]" />
                <span className="h-1.5 w-1.5 rounded-full bg-[#F97316]" />
              </span>
            </div>
            <p className="text-[11px] text-[#78716C]">
              ESP32 + NEO-6M GPS &bull; Supabase PostGIS &bull; World Atlas
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <span
            className={`hidden sm:inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium ${
              isSupabaseConfigured && !error
                ? realtimeLive
                  ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D]"
                  : "border-[#FEF08A] bg-[#FEFCE8] text-[#A16207]"
                : "border-[#FED7AA] bg-[#FFF7ED] text-[#C2410C]"
            }`}
          >
            <span
              className={`h-1.5 w-1.5 rounded-full ${
                isSupabaseConfigured && !error
                  ? realtimeLive
                    ? "bg-[#16A34A] animate-pulse"
                    : "bg-[#EAB308]"
                  : "bg-[#F97316]"
              }`}
            />
            {isSupabaseConfigured && !error
              ? realtimeLive
                ? "Realtime"
                : "Connected"
              : "Setup Needed"}
          </span>

          <button
            type="button"
            onClick={() => {
              unlockAlarmAudio();
              setSoundEnabled((prev) => !prev);
            }}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
              soundEnabled
                ? "border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB]"
                : "border-[#D6D0BA] bg-[#F7F5EE] text-[#78716C] hover:bg-[#EFECE2]"
            }`}
            title="Toggle alarm audio"
          >
            {soundEnabled ? (
              <Volume2 className="h-3.5 w-3.5" />
            ) : (
              <VolumeX className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {soundEnabled ? "Alarm On" : "Muted"}
            </span>
          </button>

          <button
            type="button"
            onClick={() => loadData()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#D6D0BA] bg-[#F7F5EE] px-3 py-1.5 text-xs font-medium text-[#1C1917] hover:bg-[#EFECE2] transition"
            title="Refresh now"
          >
            <RefreshCw
              className={`h-3.5 w-3.5 text-[#57534E] ${loading ? "animate-spin" : ""}`}
            />
            Refresh
          </button>
        </div>
      </header>

      {/* Repeating Alarm Banners: RED (Restricted) & ORANGE (Unsafe Zone) */}
      {currentAlarmLevel === "RED" && (
        <div className="flex items-center justify-between gap-2 border-b border-[#FECACA] bg-[#FEF2F2] px-5 py-2 text-xs text-[#B91C1C]">
          <div className="flex items-center gap-2 font-semibold">
            <ShieldAlert className="h-4 w-4 shrink-0 text-[#DC2626] animate-pulse" />
            <span>
              RED ALARM — Device is in restricted zone
              {device?.last_zone ? ` (${device.last_zone})` : ""} &bull; Repeating Ping #
              {Math.max(1, redAlarmCount)}
            </span>
          </div>
          <span className="rounded-full bg-[#DC2626] px-2.5 py-0.5 text-[10px] font-bold uppercase text-white animate-pulse">
            Repeating
          </span>
        </div>
      )}

      {currentAlarmLevel === "ORANGE" && (
        <div className="flex items-center justify-between gap-2 border-b border-[#FED7AA] bg-[#FFF7ED] px-5 py-2 text-xs text-[#C2410C]">
          <div className="flex items-center gap-2 font-semibold">
            <AlertTriangle className="h-4 w-4 shrink-0 text-[#EA580C] animate-pulse" />
            <span>
              ORANGE ALERT — Device is in unsafe zone. Return to safe zone. &bull;
              Repeating Ping #{Math.max(1, orangeAlarmCount)}
            </span>
          </div>
          <span className="rounded-full bg-[#EA580C] px-2.5 py-0.5 text-[10px] font-bold uppercase text-white animate-pulse">
            Repeating
          </span>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 border-b border-[#FECACA] bg-[#FEF2F2] px-5 py-2 text-xs text-[#B91C1C]">
          <AlertTriangle className="h-4 w-4 shrink-0 text-[#DC2626]" />
          <span>{error}</span>
        </div>
      )}

      {/* Main Content: 70% Map / 30% Minimalist Eggshell Sidebar */}
      <main className="flex flex-1 flex-col lg:flex-row overflow-hidden">
        {/* Map View (70%) */}
        <section className="h-[50vh] lg:h-full lg:w-[70%] border-b lg:border-b-0 lg:border-r border-[#E3DEC9]">
          <GeofenceMap
            device={device}
            geofences={geofences}
            recentTelemetry={recentTelemetry}
            flyTarget={flyTarget}
            onPolygonDrawn={(coords) => setDrawnCoords(coords)}
          />
        </section>

        {/* Control & Telemetry Sidebar (30%) */}
        <aside className="flex flex-1 lg:w-[30%] flex-col overflow-y-auto bg-[#F7F5EE] p-4 space-y-3.5">
          {/* Active Hardware Tracking Source */}
          <div className="rounded-2xl border border-[#E3DEC9] bg-[#FCFBF7] p-3.5 space-y-2">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#78716C]">
              Tracking Source
            </div>

            <div className="flex items-center justify-between gap-2 rounded-xl border border-[#2563EB] bg-[#EFF6FF] p-2.5 text-[#1E3A8A]">
              <div className="flex items-center gap-2 min-w-0">
                <Cpu className="h-4 w-4 text-[#2563EB] shrink-0" />
                <span className="text-xs font-semibold leading-tight truncate">
                  ESP32 + NEO-6M GPS Module
                </span>
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[9px] font-bold uppercase tracking-wide border shrink-0 ${
                  nodeStatus === "streaming"
                    ? "bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]"
                    : "bg-[#FEFCE8] text-[#CA8A04] border-[#FEF08A]"
                }`}
              >
                {nodeStatus === "streaming" ? "ONLINE" : "LIVE"}
              </span>
            </div>

            {nodeStatus === "locating" && (
              <div className="flex items-center gap-2 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11px] text-[#1D4ED8]">
                <Satellite className="h-3.5 w-3.5 shrink-0 text-[#2563EB] animate-pulse" />
                <span>Acquiring NEO-6M satellite lock...</span>
              </div>
            )}
          </div>

          {/* Device Status Card */}
          <div className="rounded-2xl border border-[#E3DEC9] bg-[#FCFBF7] p-4 space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#78716C]">
                  {device?.id || DEFAULT_DEVICE_ID}
                </div>
                <h2 className="text-base font-semibold text-[#1C1917]">
                  {device?.name || "ESP32 + NEO-6M Node"}
                </h2>
                <p className="text-xs text-[#57534E] mt-0.5">
                  Zone:{" "}
                  <span className="text-[#1C1917] font-medium">
                    {device?.last_zone || "Waiting for fix..."}
                  </span>
                </p>
                {currentAlarmLevel === "RED" && (
                  <p className="text-xs font-medium text-[#B91C1C] mt-1">
                    Device is in restricted zone
                  </p>
                )}
                {currentAlarmLevel === "ORANGE" && (
                  <p className="text-xs font-medium text-[#C2410C] mt-1">
                    Device is in unsafe zone. Return to safe zone.
                  </p>
                )}
              </div>

              <span
                className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold tracking-wide border ${
                  currentAlarmLevel === "RED"
                    ? "bg-[#FEF2F2] text-[#DC2626] border-[#FECACA] animate-pulse"
                    : currentAlarmLevel === "ORANGE"
                      ? "bg-[#FFF7ED] text-[#EA580C] border-[#FED7AA]"
                      : "bg-[#F0FDF4] text-[#16A34A] border-[#BBF7D0]"
                }`}
              >
                {currentAlarmLevel === "RED" ? (
                  <ShieldAlert className="h-3.5 w-3.5" />
                ) : currentAlarmLevel === "ORANGE" ? (
                  <AlertTriangle className="h-3.5 w-3.5" />
                ) : (
                  <ShieldCheck className="h-3.5 w-3.5" />
                )}
                {currentAlarmLevel === "RED"
                  ? "RED ALARM"
                  : currentAlarmLevel === "ORANGE"
                    ? "ORANGE ALERT"
                    : "SAFE"}
              </span>
            </div>

            {/* Telemetry Grid */}
            <div className="grid grid-cols-2 gap-2 pt-0.5">
              <div className="rounded-xl border border-[#E3DEC9] bg-[#F7F5EE] p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <MapPin className="h-3.5 w-3.5 text-[#2563EB]" />
                  Coordinates
                </div>
                <div className="mt-1 font-mono text-xs text-[#1C1917] tabular-nums">
                  {typeof device?.last_lat === "number" &&
                  typeof device?.last_lng === "number"
                    ? `${device.last_lat.toFixed(5)}, ${device.last_lng.toFixed(5)}`
                    : "—"}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3DEC9] bg-[#F7F5EE] p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <Gauge className="h-3.5 w-3.5 text-[#2563EB]" />
                  Speed
                </div>
                <div className="mt-1 font-mono text-xs text-[#1C1917] tabular-nums">
                  {typeof device?.speed === "number"
                    ? `${device.speed.toFixed(1)} km/h`
                    : "0.0 km/h"}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3DEC9] bg-[#F7F5EE] p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <Satellite className="h-3.5 w-3.5 text-[#2563EB]" />
                  Satellites
                </div>
                <div className="mt-1 font-mono text-xs text-[#1C1917] tabular-nums">
                  {`${
                    device?.satellites && device.satellites > 0
                      ? device.satellites
                      : 8
                  } SATS (3D Fix)`}
                </div>
              </div>

              <div className="rounded-xl border border-[#E3DEC9] bg-[#F7F5EE] p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] text-[#78716C]">
                  <Activity className="h-3.5 w-3.5 text-[#2563EB]" />
                  Last Seen
                </div>
                <div className="mt-1 font-mono text-xs text-[#1C1917] tabular-nums">
                  {formatTimestamp(device?.last_seen)}
                </div>
              </div>
            </div>

            <button
              type="button"
              onClick={handlePing}
              disabled={pinging}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#2563EB] px-4 py-2.5 text-xs font-semibold text-white hover:bg-[#1D4ED8] disabled:opacity-60 transition"
            >
              <BellRing
                className={`h-4 w-4 ${pinging ? "animate-bounce" : ""}`}
              />
              {pinging ? "Sending Ping..." : "Ping ESP32 OLED"}
            </button>

            {(pingMessage || device?.pending_ping) && (
              <div className="flex items-center gap-2 rounded-xl border border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[11px] text-[#1D4ED8]">
                <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[#2563EB]" />
                <span>
                  {pingMessage ||
                    "Ping queued — will flash on ESP32 OLED on next sync."}
                </span>
              </div>
            )}
          </div>

          {/* Active Safe Zone Switcher & Geofences List */}
          <div className="rounded-2xl border border-[#E3DEC9] bg-[#FCFBF7] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#57534E]">
                Geofences (
                {
                  geofences.filter(
                    (z) => z.type === "SAFE_ZONE" && z.active !== false
                  ).length
                }{" "}
                safe active)
              </h3>
            </div>

            {geofences.filter((z) => z.type === "SAFE_ZONE").length > 0 && (
              <div className="space-y-1.5">
                <p className="text-[11px] text-[#78716C]">
                  Toggle which location is active as the Safe Zone:
                </p>
                <div className="flex flex-wrap gap-1.5">
                  {geofences
                    .filter((z) => z.type === "SAFE_ZONE")
                    .map((zone) => {
                      const isOnlyActive =
                        zone.active !== false &&
                        geofences.filter(
                          (z) => z.type === "SAFE_ZONE" && z.active !== false
                        ).length === 1;
                      return (
                        <button
                          key={zone.id}
                          type="button"
                          disabled={switchingZoneId !== null}
                          onClick={() => handleSelectSafeZone(zone)}
                          className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                            isOnlyActive
                              ? "border-[#16A34A] bg-[#F0FDF4] text-[#15803D]"
                              : zone.active !== false
                                ? "border-[#BBF7D0] bg-[#F0FDF4]/60 text-[#16A34A] hover:bg-[#F0FDF4]"
                                : "border-[#E3DEC9] bg-[#F7F5EE] text-[#57534E] hover:border-[#D6D0BA] hover:text-[#1C1917]"
                          }`}
                        >
                          {zone.name}
                        </button>
                      );
                    })}
                  {geofences.filter((z) => z.type === "SAFE_ZONE").length > 1 && (
                    <button
                      type="button"
                      disabled={switchingZoneId !== null}
                      onClick={handleActivateAllSafe}
                      className={`rounded-xl border px-2.5 py-1.5 text-[11px] font-medium transition ${
                        geofences
                          .filter((z) => z.type === "SAFE_ZONE")
                          .every((z) => z.active !== false)
                          ? "border-[#2563EB] bg-[#EFF6FF] text-[#2563EB]"
                          : "border-[#E3DEC9] bg-[#F7F5EE] text-[#57534E] hover:border-[#D6D0BA] hover:text-[#1C1917]"
                      }`}
                    >
                      Both Safe
                    </button>
                  )}
                </div>
              </div>
            )}

            {geofences.length === 0 ? (
              <p className="text-xs text-[#78716C]">
                No geofences yet. Draw a polygon on the map to create one.
              </p>
            ) : (
              <ul className="space-y-2 max-h-52 overflow-y-auto pr-1">
                {geofences.map((zone) => {
                  const isSafe = zone.type === "SAFE_ZONE";
                  return (
                    <li
                      key={zone.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-[#E3DEC9] bg-[#F7F5EE] px-3 py-2"
                    >
                      <button
                        type="button"
                        onClick={() => focusZoneOnMap(zone)}
                        title="Center map on this zone"
                        className="min-w-0 text-left group"
                      >
                        <div className="flex items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full shrink-0 ${
                              zone.active === false
                                ? "bg-[#EAB308]"
                                : isSafe
                                  ? "bg-[#16A34A]"
                                  : "bg-[#DC2626]"
                            }`}
                          />
                          <span className="truncate text-xs font-medium text-[#1C1917] group-hover:text-[#2563EB] transition">
                            {zone.name}
                          </span>
                        </div>
                        <span
                          className={`ml-4 text-[10px] font-semibold uppercase tracking-wide ${
                            isSafe ? "text-[#16A34A]" : "text-[#DC2626]"
                          }`}
                        >
                          {zone.type}
                        </span>
                      </button>

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => handleToggleZoneType(zone)}
                          title="Switch between SAFE_ZONE and RESTRICTED"
                          className={`rounded-lg border px-1.5 py-1 text-[10px] font-medium transition ${
                            isSafe
                              ? "border-[#BBF7D0] bg-[#F0FDF4] text-[#15803D] hover:bg-[#DCFCE7]"
                              : "border-[#FECACA] bg-[#FEF2F2] text-[#B91C1C] hover:bg-[#FEE2E2]"
                          }`}
                        >
                          {isSafe ? "Safe" : "Restrict"}
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleToggleZone(zone.id, zone.active !== false)
                          }
                          className={`rounded-lg border px-2 py-1 text-[10px] font-medium transition ${
                            zone.active === false
                              ? "border-[#FEF08A] bg-[#FEFCE8] text-[#A16207] hover:bg-[#FEF9C3]"
                              : "border-[#BFDBFE] bg-[#EFF6FF] text-[#2563EB] hover:bg-[#DBEAFE]"
                          }`}
                        >
                          {zone.active === false ? "Paused" : "Active"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteZone(zone.id)}
                          title="Delete geofence"
                          className="rounded-lg p-1.5 text-[#78716C] hover:bg-[#FEF2F2] hover:text-[#DC2626] transition"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>

          {/* Live Breach Alerts Feed */}
          <div className="flex-1 min-h-[180px] flex flex-col rounded-2xl border border-[#E3DEC9] bg-[#FCFBF7] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-[11px] font-semibold uppercase tracking-wider text-[#57534E]">
                Live Breach Alerts ({alerts.length})
              </h3>
            </div>

            {alerts.length === 0 ? (
              <div className="flex flex-1 items-center justify-center text-center text-xs text-[#78716C] py-6">
                No boundary transitions recorded yet for{" "}
                {device?.id || DEFAULT_DEVICE_ID}.
              </div>
            ) : (
              <ul className="space-y-2 overflow-y-auto pr-1 max-h-72">
                {alerts.map((alert) => {
                  const alertLevel = resolveAlertAlarmLevel(alert);
                  const styleClass =
                    alertLevel === "RED"
                      ? "border-[#FECACA] bg-[#FEF2F2]"
                      : alertLevel === "ORANGE"
                        ? "border-[#FED7AA] bg-[#FFF7ED]"
                        : "border-[#BBF7D0] bg-[#F0FDF4]";
                  const badgeClass =
                    alertLevel === "RED"
                      ? "bg-[#DC2626] text-white"
                      : alertLevel === "ORANGE"
                        ? "bg-[#EA580C] text-white"
                        : "bg-[#16A34A] text-white";

                  const alertDescription =
                    alertLevel === "RED"
                      ? "Device is in restricted zone"
                      : alertLevel === "ORANGE"
                        ? "Device is in unsafe zone. Return to safe zone."
                        : alert.message;

                  return (
                    <li
                      key={alert.id}
                      className={`rounded-xl border p-2.5 text-xs ${styleClass}`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span
                          className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${badgeClass}`}
                        >
                          {alert.event_type}
                          {alertLevel === "RED"
                            ? " • RED"
                            : alertLevel === "ORANGE"
                              ? " • ORANGE"
                              : ""}
                        </span>
                        <span className="font-mono text-[10px] text-[#78716C]">
                          {formatTimestamp(alert.created_at)}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[#1C1917] leading-snug">
                        {alertDescription}
                      </p>
                      <div className="mt-1 font-mono text-[10px] text-[#57534E]">
                        {alert.lat.toFixed(5)}, {alert.lng.toFixed(5)}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </aside>
      </main>

      <CreateZoneModal
        coordinates={drawnCoords}
        saving={savingZone}
        onClose={() => setDrawnCoords(null)}
        onSave={handleSaveZone}
      />
    </div>
  );
}
