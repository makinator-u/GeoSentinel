-- ============================================================================
-- GeoSentinel: Supabase + PostGIS Schema, Spatial RPCs, RLS & Realtime Setup
-- ============================================================================
-- Paste this entire script into the Supabase SQL Editor and click "Run".
-- Safe and idempotent to re-run multiple times.
-- ============================================================================

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS postgis;

-- 2. Tables
CREATE TABLE IF NOT EXISTS public.devices (
  id text PRIMARY KEY DEFAULT 'esp32-01',
  name text NOT NULL DEFAULT 'ESP32 + NEO-6M Node',
  status text NOT NULL DEFAULT 'SAFE',
  alarm_level text NOT NULL DEFAULT 'NONE',
  last_lat double precision,
  last_lng double precision,
  speed double precision DEFAULT 0,
  satellites int DEFAULT 0,
  last_zone text DEFAULT 'Initializing',
  pending_ping boolean NOT NULL DEFAULT false,
  last_seen timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.devices
  ADD COLUMN IF NOT EXISTS alarm_level text NOT NULL DEFAULT 'NONE';

CREATE TABLE IF NOT EXISTS public.geofences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  type text NOT NULL CHECK (type IN ('SAFE_ZONE', 'RESTRICTED')),
  geometry GEOMETRY(Polygon, 4326) NOT NULL,
  geojson jsonb NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.telemetry_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  location GEOMETRY(Point, 4326) NOT NULL,
  speed double precision DEFAULT 0,
  satellites int DEFAULT 0,
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  device_id text NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  previous_status text NOT NULL,
  status text NOT NULL,
  alarm_level text NOT NULL DEFAULT 'NONE',
  zone_name text NOT NULL,
  lat double precision NOT NULL,
  lng double precision NOT NULL,
  event_type text NOT NULL CHECK (event_type IN ('ENTERED', 'EXITED')),
  message text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.alerts
  ADD COLUMN IF NOT EXISTS alarm_level text NOT NULL DEFAULT 'NONE';

-- Spatial & query performance indexes
CREATE INDEX IF NOT EXISTS idx_geofences_geometry
  ON public.geofences USING GIST (geometry);

CREATE INDEX IF NOT EXISTS idx_telemetry_device_created
  ON public.telemetry_logs (device_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_telemetry_location
  ON public.telemetry_logs USING GIST (location);

CREATE INDEX IF NOT EXISTS idx_alerts_device_created
  ON public.alerts (device_id, created_at DESC);

-- 3. Seed Data
INSERT INTO public.devices (id, name, status, alarm_level, last_lat, last_lng, speed, satellites, last_zone, pending_ping)
VALUES
  ('esp32-01', 'ESP32 + NEO-6M Node', 'SAFE', 'NONE', 19.04576, 72.87087, 0, 0, 'KJSIT Somaiya Ayurvihar', false),
  ('host-device', 'Host Browser Device', 'SAFE', 'NONE', NULL, NULL, 0, 0, 'Waiting for Browser GPS', false)
ON CONFLICT (id) DO NOTHING;

DO $$
DECLARE
  v_kjsit_geojson jsonb := '{
    "type": "Polygon",
    "coordinates": [[
      [72.8700, 19.0449],
      [72.8717, 19.0449],
      [72.8717, 19.0466],
      [72.8700, 19.0466],
      [72.8700, 19.0449]
    ]]
  }'::jsonb;
  v_home_geojson jsonb := '{
    "type": "Polygon",
    "coordinates": [[
      [72.83112, 19.01917],
      [72.83222, 19.01917],
      [72.83222, 19.02027],
      [72.83112, 19.02027],
      [72.83112, 19.01917]
    ]]
  }'::jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.geofences) THEN
    INSERT INTO public.geofences (name, type, geometry, geojson, active)
    VALUES
      (
        'KJSIT Somaiya Ayurvihar',
        'SAFE_ZONE',
        ST_ForcePolygonCCW(ST_SetSRID(ST_GeomFromGeoJSON(v_kjsit_geojson::text), 4326)),
        v_kjsit_geojson,
        true
      ),
      (
        'Home - Cadel Plaza, SVS Marg',
        'SAFE_ZONE',
        ST_ForcePolygonCCW(ST_SetSRID(ST_GeomFromGeoJSON(v_home_geojson::text), 4326)),
        v_home_geojson,
        false
      );
  END IF;
END $$;

-- 4. Spatial RPC Functions (PostgREST /rest/v1/rpc/...)
-- Alarm rules:
--   * Inside RESTRICTED zone -> status='BREACH', alarm_level='RED', alert_ping=true REPEATING every sync
--   * Outside active SAFE_ZONE -> status='BREACH', alarm_level='ORANGE', alert_ping=true ONCE on entry
--   * Inside SAFE_ZONE / safe -> status='SAFE', alarm_level='NONE', alert_ping=manual pending_ping
CREATE OR REPLACE FUNCTION public.evaluate_telemetry(
  p_device_id text,
  p_lat double precision,
  p_lng double precision,
  p_speed double precision DEFAULT 0,
  p_satellites int DEFAULT 0
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_point GEOMETRY(Point, 4326);
  v_restricted_name text;
  v_safe_name text;
  v_safe_count int;
  v_prev_status text;
  v_prev_alarm_level text;
  v_was_pending_ping boolean;
  v_new_status text;
  v_alarm_level text;
  v_zone_name text;
  v_event_type text;
  v_message text;
  v_should_alert_ping boolean;
  v_fb_lat double precision;
  v_fb_lng double precision;
BEGIN
  IF p_device_id IS NULL OR length(trim(p_device_id)) = 0 THEN
    RAISE EXCEPTION 'p_device_id is required';
  END IF;

  v_point := ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326);

  -- Ensure device exists and lock row to read previous status, alarm_level & pending_ping atomically
  INSERT INTO public.devices (id, name, status, alarm_level, pending_ping)
  VALUES (p_device_id, 'Asset Tracker (' || p_device_id || ')', 'SAFE', 'NONE', false)
  ON CONFLICT (id) DO NOTHING;

  SELECT status, alarm_level, pending_ping
    INTO v_prev_status, v_prev_alarm_level, v_was_pending_ping
    FROM public.devices
   WHERE id = p_device_id
     FOR UPDATE;

  -- Check if point falls inside any active RESTRICTED zone
  SELECT name
    INTO v_restricted_name
    FROM public.geofences
   WHERE active = true
     AND type = 'RESTRICTED'
     AND ST_Contains(geometry, v_point)
   ORDER BY created_at DESC
   LIMIT 1;

  -- Count active SAFE_ZONE polygons and check containment
  SELECT COUNT(*)
    INTO v_safe_count
    FROM public.geofences
   WHERE active = true
     AND type = 'SAFE_ZONE';

  SELECT name
    INTO v_safe_name
    FROM public.geofences
   WHERE active = true
     AND type = 'SAFE_ZONE'
     AND ST_Contains(geometry, v_point)
   ORDER BY created_at DESC
   LIMIT 1;

  -- Evaluate breach & tiered alarm rules
  IF v_restricted_name IS NOT NULL THEN
    v_new_status := 'BREACH';
    v_alarm_level := 'RED';
    v_zone_name := v_restricted_name;
    -- Red alarm ping repeats on every telemetry cycle while inside restricted zone
    v_should_alert_ping := true;
  ELSIF v_safe_count > 0 AND v_safe_name IS NULL THEN
    v_new_status := 'BREACH';
    v_alarm_level := 'ORANGE';
    v_zone_name := 'Outside Safe Zone';
    -- Orange alert alarm pings ONCE when transitioning out of safe zone (or if manual ping queued)
    v_should_alert_ping := (COALESCE(v_prev_alarm_level, 'NONE') IS DISTINCT FROM 'ORANGE')
                           OR COALESCE(v_was_pending_ping, false);
  ELSE
    v_new_status := 'SAFE';
    v_alarm_level := 'NONE';
    v_zone_name := COALESCE(v_safe_name, 'Open Area');
    v_should_alert_ping := COALESCE(v_was_pending_ping, false);
  END IF;

  -- Record alert on status or alarm_level transition
  IF v_prev_status IS DISTINCT FROM v_new_status
     OR COALESCE(v_prev_alarm_level, 'NONE') IS DISTINCT FROM v_alarm_level THEN
    IF v_alarm_level = 'RED' THEN
      v_event_type := 'ENTERED';
      v_message := p_device_id || ' entered restricted zone "' || v_zone_name || '" (RED ALARM)';
    ELSIF v_alarm_level = 'ORANGE' THEN
      v_event_type := 'EXITED';
      v_message := p_device_id || ' exited active safe zone (ORANGE ALERT)';
    ELSE
      IF v_safe_name IS NOT NULL THEN
        v_event_type := 'ENTERED';
        v_message := p_device_id || ' returned to safe zone "' || v_zone_name || '"';
      ELSE
        v_event_type := 'EXITED';
        v_message := p_device_id || ' exited restricted zone';
      END IF;
    END IF;

    INSERT INTO public.alerts (
      device_id,
      previous_status,
      status,
      alarm_level,
      zone_name,
      lat,
      lng,
      event_type,
      message
    ) VALUES (
      p_device_id,
      COALESCE(v_prev_status, 'SAFE'),
      v_new_status,
      v_alarm_level,
      v_zone_name,
      p_lat,
      p_lng,
      v_event_type,
      v_message
    );
  END IF;

  -- Insert telemetry point
  INSERT INTO public.telemetry_logs (
    device_id,
    lat,
    lng,
    location,
    speed,
    satellites,
    status
  ) VALUES (
    p_device_id,
    p_lat,
    p_lng,
    v_point,
    COALESCE(p_speed, 0),
    COALESCE(p_satellites, 0),
    v_new_status
  );

  -- Update device state and clear pending_ping
  UPDATE public.devices
     SET status = v_new_status,
         alarm_level = v_alarm_level,
         last_lat = p_lat,
         last_lng = p_lng,
         speed = COALESCE(p_speed, 0),
         satellites = COALESCE(p_satellites, 0),
         last_zone = v_zone_name,
         last_seen = now(),
         pending_ping = false
   WHERE id = p_device_id;

  -- Compute fallback circle center from active SAFE_ZONE (defaults to KJSIT)
  SELECT ST_Y(ST_Centroid(geometry)), ST_X(ST_Centroid(geometry))
    INTO v_fb_lat, v_fb_lng
    FROM public.geofences
   WHERE active = true
     AND type = 'SAFE_ZONE'
   ORDER BY created_at DESC
   LIMIT 1;

  RETURN jsonb_build_object(
    'status', v_new_status,
    'alarm_level', v_alarm_level,
    'zone_name', v_zone_name,
    'alert_ping', v_should_alert_ping,
    'fallback_zone', jsonb_build_object(
      'lat', COALESCE(v_fb_lat, 19.04576),
      'lng', COALESCE(v_fb_lng, 72.87087),
      'radius_m', 150
    )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.create_geofence(
  p_name text,
  p_type text,
  p_geojson jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions
AS $$
DECLARE
  v_geom_json jsonb;
  v_geom GEOMETRY(Polygon, 4326);
  v_clean_geojson jsonb;
  v_row public.geofences;
BEGIN
  IF p_name IS NULL OR length(trim(p_name)) = 0 THEN
    RAISE EXCEPTION 'Geofence name is required';
  END IF;

  IF p_type NOT IN ('SAFE_ZONE', 'RESTRICTED') THEN
    RAISE EXCEPTION 'Invalid geofence type: %', p_type;
  END IF;

  v_geom_json := CASE
    WHEN p_geojson ? 'geometry' THEN p_geojson -> 'geometry'
    ELSE p_geojson
  END;

  v_geom := ST_ForcePolygonCCW(
    ST_SetSRID(ST_GeomFromGeoJSON(v_geom_json::text), 4326)
  );
  v_clean_geojson := ST_AsGeoJSON(v_geom)::jsonb;

  INSERT INTO public.geofences (name, type, geometry, geojson, active)
  VALUES (trim(p_name), p_type, v_geom, v_clean_geojson, true)
  RETURNING * INTO v_row;

  RETURN to_jsonb(v_row);
END;
$$;

-- 5. Row-Level Security (RLS) & Permissions
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geofences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telemetry_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.alerts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Allow public access on devices" ON public.devices;
CREATE POLICY "Allow public access on devices"
  ON public.devices FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public access on geofences" ON public.geofences;
CREATE POLICY "Allow public access on geofences"
  ON public.geofences FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public access on telemetry_logs" ON public.telemetry_logs;
CREATE POLICY "Allow public access on telemetry_logs"
  ON public.telemetry_logs FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS "Allow public access on alerts" ON public.alerts;
CREATE POLICY "Allow public access on alerts"
  ON public.alerts FOR ALL TO anon, authenticated
  USING (true) WITH CHECK (true);

GRANT USAGE ON SCHEMA public TO anon, authenticated;
GRANT ALL ON ALL TABLES IN SCHEMA public TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.evaluate_telemetry(text, double precision, double precision, double precision, int) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_geofence(text, text, jsonb) TO anon, authenticated;

-- 6. Supabase Realtime Publication (idempotent)
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['devices', 'geofences', 'telemetry_logs', 'alerts']
  LOOP
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = t
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', t);
    END IF;
  END LOOP;
END $$;
