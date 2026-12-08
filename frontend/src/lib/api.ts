import { DEFAULT_DEVICE_ID, getSupabaseClient } from "./supabase";
import {
  AlarmLevel,
  AlertDoc,
  DashboardData,
  DeviceDoc,
  EvaluateTelemetryResult,
  GeofenceDoc,
  GeofenceType,
  TelemetryDoc,
} from "./types";

export { DEFAULT_DEVICE_ID };

export function resolveDeviceAlarmLevel(device: DeviceDoc | null): AlarmLevel {
  if (!device) return "NONE";
  if (
    device.alarm_level === "ORANGE" ||
    device.alarm_level === "RED" ||
    device.alarm_level === "NONE"
  ) {
    return device.alarm_level;
  }
  if (device.status !== "BREACH") return "NONE";
  return device.last_zone === "Outside Safe Zone" ? "ORANGE" : "RED";
}

export function resolveAlertAlarmLevel(alert: AlertDoc): AlarmLevel {
  if (
    alert.alarm_level === "ORANGE" ||
    alert.alarm_level === "RED" ||
    alert.alarm_level === "NONE"
  ) {
    return alert.alarm_level;
  }
  if (alert.status !== "BREACH") return "NONE";
  return alert.zone_name === "Outside Safe Zone" ? "ORANGE" : "RED";
}

function ensureClosedRing(coords: [number, number][]): [number, number][] {
  if (coords.length < 3) {
    throw new Error("Polygon must contain at least 3 points.");
  }
  const ring = coords.map(
    ([lng, lat]) => [Number(lng), Number(lat)] as [number, number]
  );
  const first = ring[0];
  const last = ring[ring.length - 1];
  if (first[0] !== last[0] || first[1] !== last[1]) {
    ring.push([first[0], first[1]]);
  }
  return ring;
}

export async function fetchDashboard(
  deviceId = DEFAULT_DEVICE_ID
): Promise<DashboardData> {
  const supabase = getSupabaseClient();

  const esp32Promise =
    deviceId === "esp32-01"
      ? Promise.resolve(null)
      : supabase
          .from("devices")
          .select("*")
          .eq("id", "esp32-01")
          .maybeSingle();

  const [deviceRes, esp32Res, geofencesRes, telemetryRes, alertsRes] =
    await Promise.all([
      supabase.from("devices").select("*").eq("id", deviceId).maybeSingle(),
      esp32Promise,
      supabase
        .from("geofences")
        .select("id, name, type, geojson, active, created_at")
        .order("created_at", { ascending: false }),
      supabase
        .from("telemetry_logs")
        .select("id, device_id, lat, lng, speed, satellites, status, created_at")
        .eq("device_id", deviceId)
        .order("created_at", { ascending: false })
        .limit(50),
      supabase
        .from("alerts")
        .select("*")
        .eq("device_id", deviceId)
        .order("created_at", { ascending: false })
        .limit(20),
    ]);

  if (deviceRes.error) throw new Error(deviceRes.error.message);
  if (esp32Res && esp32Res.error) throw new Error(esp32Res.error.message);
  if (geofencesRes.error) throw new Error(geofencesRes.error.message);
  if (telemetryRes.error) throw new Error(telemetryRes.error.message);
  if (alertsRes.error) throw new Error(alertsRes.error.message);

  const activeDevice = (deviceRes.data as DeviceDoc | null) ?? null;
  const esp32StatusDevice =
    deviceId === "esp32-01"
      ? activeDevice
      : ((esp32Res?.data as DeviceDoc | null) ?? null);

  const recentTelemetry = [
    ...((telemetryRes.data || []) as TelemetryDoc[]),
  ].reverse();

  return {
    device: activeDevice,
    esp32StatusDevice,
    geofences: (geofencesRes.data || []) as GeofenceDoc[],
    recentTelemetry,
    alerts: (alertsRes.data || []) as AlertDoc[],
  };
}

export async function submitTelemetry(payload: {
  deviceId: string;
  lat: number;
  lng: number;
  speed?: number;
  satellites?: number;
}): Promise<EvaluateTelemetryResult> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase.rpc("evaluate_telemetry", {
    p_device_id: payload.deviceId,
    p_lat: payload.lat,
    p_lng: payload.lng,
    p_speed: payload.speed ?? 0,
    p_satellites: payload.satellites ?? 0,
  });

  if (error) {
    throw new Error(error.message);
  }

  return data as EvaluateTelemetryResult;
}

export async function createGeofence(payload: {
  name: string;
  type: GeofenceType;
  coordinates: [number, number][];
}): Promise<GeofenceDoc> {
  const supabase = getSupabaseClient();
  const ring = ensureClosedRing(payload.coordinates);

  const { data, error } = await supabase.rpc("create_geofence", {
    p_name: payload.name,
    p_type: payload.type,
    p_geojson: {
      type: "Polygon",
      coordinates: [ring],
    },
  });

  if (error) {
    throw new Error(error.message);
  }

  return data as GeofenceDoc;
}

export async function deleteGeofence(id: string): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase.from("geofences").delete().eq("id", id);
  if (error) {
    throw new Error(error.message);
  }
}

export async function toggleGeofence(
  id: string,
  active: boolean
): Promise<GeofenceDoc> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("geofences")
    .update({ active })
    .eq("id", id)
    .select("id, name, type, geojson, active, created_at")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data as GeofenceDoc;
}

export async function updateGeofenceType(
  id: string,
  type: GeofenceType
): Promise<GeofenceDoc> {
  const supabase = getSupabaseClient();
  const { data, error } = await supabase
    .from("geofences")
    .update({ type })
    .eq("id", id)
    .select("id, name, type, geojson, active, created_at")
    .single();

  if (error) {
    throw new Error(error.message);
  }

  return data as GeofenceDoc;
}

export async function setActiveSafeZone(zoneId: string): Promise<void> {
  const supabase = getSupabaseClient();
  const { error: pauseErr } = await supabase
    .from("geofences")
    .update({ active: false })
    .eq("type", "SAFE_ZONE")
    .neq("id", zoneId);

  if (pauseErr) {
    throw new Error(pauseErr.message);
  }

  const { error: actErr } = await supabase
    .from("geofences")
    .update({ type: "SAFE_ZONE", active: true })
    .eq("id", zoneId);

  if (actErr) {
    throw new Error(actErr.message);
  }
}

export async function activateAllSafeZones(): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase
    .from("geofences")
    .update({ active: true })
    .eq("type", "SAFE_ZONE");

  if (error) {
    throw new Error(error.message);
  }
}

export async function pingDevice(deviceId = DEFAULT_DEVICE_ID): Promise<void> {
  const supabase = getSupabaseClient();
  const { error } = await supabase
    .from("devices")
    .update({ pending_ping: true })
    .eq("id", deviceId);

  if (error) {
    throw new Error(error.message);
  }
}
