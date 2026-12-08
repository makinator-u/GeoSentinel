export type DeviceStatus = "SAFE" | "BREACH";
export type AlarmLevel = "NONE" | "ORANGE" | "RED";
export type GeofenceType = "SAFE_ZONE" | "RESTRICTED";
export type AlertEventType = "ENTERED" | "EXITED";
export type TrackingSource = "esp32-01" | "host-device";

export interface GeoJsonPolygon {
  type: "Polygon";
  coordinates: [number, number][][];
}

export interface DeviceDoc {
  id: string;
  name: string;
  status: DeviceStatus;
  alarm_level?: AlarmLevel;
  pending_ping: boolean;
  last_lat?: number | null;
  last_lng?: number | null;
  speed?: number | null;
  satellites?: number | null;
  last_zone?: string | null;
  last_seen?: string | null;
}

export interface GeofenceDoc {
  id: string;
  name: string;
  type: GeofenceType;
  active: boolean;
  created_at: string;
  geojson: GeoJsonPolygon;
}

export interface TelemetryDoc {
  id: string;
  device_id: string;
  lat: number;
  lng: number;
  speed: number;
  satellites: number;
  status: DeviceStatus;
  created_at: string;
}

export interface AlertDoc {
  id: string;
  device_id: string;
  event_type: AlertEventType;
  status: DeviceStatus;
  alarm_level?: AlarmLevel;
  previous_status: DeviceStatus;
  zone_name: string;
  lat: number;
  lng: number;
  message: string;
  created_at: string;
}

export interface EvaluateTelemetryResult {
  status: DeviceStatus;
  alarm_level?: AlarmLevel;
  zone_name: string;
  alert_ping: boolean;
  fallback_zone?: {
    lat: number;
    lng: number;
    radius_m: number;
  };
}

export interface DashboardData {
  device: DeviceDoc | null;
  esp32StatusDevice: DeviceDoc | null;
  geofences: GeofenceDoc[];
  recentTelemetry: TelemetryDoc[];
  alerts: AlertDoc[];
}
