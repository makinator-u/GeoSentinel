# GeoSentinel — Cloud-Native IoT Geofencing & Asset Tracking

**GeoSentinel** is an end-to-end, 100% free **Cloud-Native Geofencing & Asset Tracking System** combining an **ESP32 + NEO-6M GPS + 0.96" I2C OLED** edge node, a **Supabase (Free Tier + PostGIS)** spatial database & Realtime engine, and a **Next.js + Leaflet.js** live command dashboard.

This document explains **what the project does**, **how every component works internally**, and **how to set up and run it in 3 steps**.

---

## 1. What This Project Does

1. **Tracks live GPS telemetry from two switchable sources:**
   - **ESP32 + NEO-6M GPS Hardware (`esp32-01`):** Streams hardware GPS coordinates every **4 seconds**, displays Wi-Fi/cloud connectivity, satellite lock, coordinates, active zone, and `SAFE` / `BREACH` status on a 128×64 OLED, and reports live `ONLINE` (`last_seen < 15s`) or `OFFLINE` status in the dashboard.
   - **This Device / Browser GPS (`host-device`):** Uses the browser's HTML5 Geolocation API (`navigator.geolocation.watchPosition`) to stream your current laptop/phone coordinates, speed, and accuracy directly into the exact same PostGIS `evaluate_telemetry` RPC.
2. **Evaluates geofence boundaries directly inside PostgreSQL/PostGIS** — Supabase PostgREST invokes the `evaluate_telemetry` RPC, which uses `ST_Contains(geometry, point)` with GIST spatial indexes and tiered breach alarms:
   - **Out of Safe Zone (`ORANGE` Alert — Ping Once):** Triggers a single Orange alert chime/banner in the dashboard and a single `"ORANGE ZONE ALERT"` flash on the ESP32 OLED when exiting active `SAFE_ZONE`s.
   - **Inside Restricted Zone (`RED` Alarm — Repeating Ping):** Triggers a repeating Red alarm chime/banner on the dashboard and continuous `"RED ZONE ALARM!!"` flashes on the ESP32 OLED every 4-second cycle while inside a `RESTRICTED` zone.
3. **Detects and logs state transitions (`SAFE ↔ BREACH`)** as `ENTERED` or `EXITED` alerts in `public.alerts` and broadcasts updates instantly over **Supabase Realtime**.
4. **Allows operators to draw custom geofence polygons in a browser** (via Leaflet + Geoman), pause/resume or delete zones, and remotely **Ping the ESP32 OLED** so the physical device flashes `"REMOTE PING ALERT!"` for 5 seconds.
5. **Keeps protecting assets when offline** — when Wi-Fi disconnects, the ESP32 falls back to Haversine distance math in local NVS flash (`Preferences.h`) against the last synced safe-zone circle and triggers `[ LOCAL BREACH ]` on the OLED.
6. **Supports indoor desk testing out of the box** — when the NEO-6M GPS has no satellite fix indoors, `SIMULATE_GPS_IF_NO_FIX` generates gentle simulated movement inside the **KJSIT Somaiya Ayurvihar** geofence (`19.04576, 72.87087`) while still displaying `NO GPS FIX (SATS: 0)` on the OLED.

---

## 2. System Architecture & Data Flow

```text
+-------------------------------------------------------------------+
|  EDGE NODE (/firmware)                                            |
|  ESP32 + NEO-6M GPS (UART2 GPIO 16/17) + SSD1306 OLED (I2C 21/22) |
|  - Reads NMEA every loop (or simulates inside 19.04576, 72.87087) |
|  - Every 4s: HTTPS POST -> /rest/v1/rpc/evaluate_telemetry        |
|  - Offline fallback: Haversine check vs Preferences.h NVS cache   |
+---------------------------------+---------------------------------+
                                  | HTTPS (apikey: sb_publishable_...)
                                  v
+-------------------------------------------------------------------+
|  SUPABASE FREE TIER + POSTGIS (/supabase/schema.sql)              |
|  PostgREST RPC + PostgreSQL + PostGIS + Supabase Realtime         |
|  - evaluate_telemetry(...) -> ST_Contains spatial check & alerts  |
|  - create_geofence(...)    -> ST_ForcePolygonCCW + GeoJSON store  |
|  - Tables: devices, geofences, telemetry_logs, alerts (RLS anon)  |
+---------------------------------+---------------------------------+
                                  ^ WebSocket Realtime + REST
                                  | (plus 4s fallback poll)
+-------------------------------------------------------------------+
|  WEB COMMAND DASHBOARD (/frontend)                                |
|  Next.js App Router + Tailwind CSS + React-Leaflet + Geoman       |
|  - 70% World Atlas Map (Lat/Lng grid, pulsing marker, trail)      |
|  - 30% Sidebar (telemetry, Ping OLED, safe switcher, breach feed) |
+-------------------------------------------------------------------+
```

---

## 3. Monorepo Layout

| Directory / File | Role |
| :--- | :--- |
| [`/supabase/schema.sql`](./supabase/schema.sql) | Single idempotent SQL script enabling PostGIS, creating tables & GIST indexes, seeding `esp32-01` & `host-device` + **KJSIT Somaiya Ayurvihar** & **Home - Cadel Plaza, SVS Marg** polygons, creating `evaluate_telemetry` / `create_geofence` RPCs, setting RLS policies, and enabling Realtime. |
| [`/frontend`](./frontend) | Next.js 14 App Router + Tailwind CSS + Leaflet/Geoman real-time dashboard connected directly to Supabase (`@supabase/supabase-js`). |
| [`/firmware`](./firmware) | PlatformIO C++ (`esp32dev`, Arduino framework) firmware with TinyGPS++, Adafruit SSD1306/GFX, ArduinoJson, and NVS fallback. |
| [`/PROJECT_TRACKER.md`](./PROJECT_TRACKER.md) | Commented internal project log tracking goals, achieved milestones, pending tasks, and resolved errors. |

---

## 4. How Each Component Works

### A. Supabase PostGIS Engine ([`supabase/schema.sql`](./supabase/schema.sql))

1. **Spatial Tables & Indexes:**
   - `devices` (`id` PK `'esp32-01'` / `'host-device'`, `status`, `alarm_level` `'NONE' | 'ORANGE' | 'RED'`, `last_lat`, `last_lng`, `speed`, `satellites`, `last_zone`, `pending_ping`, `last_seen`).
   - `geofences` (`id` uuid PK, `name`, `type` `'SAFE_ZONE' | 'RESTRICTED'`, `geometry GEOMETRY(Polygon, 4326)` with GIST index, `geojson jsonb` for direct Leaflet rendering, `active`, `created_at`).
   - `telemetry_logs` (`id` uuid PK, `device_id` FK, `lat`, `lng`, `location GEOMETRY(Point, 4326)` with GIST index, `speed`, `satellites`, `status`, `created_at`).
   - `alerts` (`id` uuid PK, `device_id` FK, `previous_status`, `status`, `alarm_level`, `zone_name`, `lat`, `lng`, `event_type` `'ENTERED' | 'EXITED'`, `message`, `created_at`).
2. **Spatial RPCs (`/rest/v1/rpc/...`):**
   - `evaluate_telemetry(p_device_id, p_lat, p_lng, p_speed, p_satellites)`:
     - Builds `ST_SetSRID(ST_MakePoint(p_lng, p_lat), 4326)` and checks containment with `ST_Contains(geometry, point)` against active `geofences`.
     - **Tiered Breach Rules:**
       - Inside any active `RESTRICTED` zone → `status = 'BREACH'`, `alarm_level = 'RED'`, `alert_ping = true` (**repeating** every telemetry cycle).
       - Outside all active `SAFE_ZONE`s → `status = 'BREACH'`, `alarm_level = 'ORANGE'` (`'Outside Safe Zone'`), `alert_ping = true` (**once** on transition out of safe zone).
       - Inside `SAFE_ZONE` (or open area) → `status = 'SAFE'`, `alarm_level = 'NONE'`, `alert_ping = pending_ping`.
     - If `devices.status` or `alarm_level` changed, inserts an `ENTERED` / `EXITED` alert into `alerts`.
     - Logs the point into `telemetry_logs`, reads & clears `pending_ping`, updates `devices`, and returns `{ status, alarm_level, zone_name, alert_ping, fallback_zone }` (where `fallback_zone` tracks the active `SAFE_ZONE` centroid, defaulting to KJSIT `19.04576, 72.87087`, `150 m`).
   - `create_geofence(p_name, p_type, p_geojson)`:
     - Parses GeoJSON into `GEOMETRY(Polygon, 4326)`, enforces counter-clockwise ring orientation via `ST_ForcePolygonCCW(...)`, and stores both `geometry` and normalized `geojson`.
3. **Security & Realtime:**
   - Row-Level Security (RLS) is enabled on all 4 tables with permissive policies for `anon` and `authenticated` roles so the ESP32 and Next.js frontend operate directly using the Supabase `anon` key.
   - All 4 tables are idempotently added to the `supabase_realtime` publication.

---

### B. Edge Firmware ([`firmware/src/main.cpp`](./firmware/src/main.cpp))

1. **Hardware Pinout ([`firmware/include/config.h`](./firmware/include/config.h)):**
   - **NEO-6M GPS (`Serial2` @ `9600` baud):** `GPS_RX_PIN = 16`, `GPS_TX_PIN = 17` (wire GPS `TX → GPIO 16`, GPS `RX → GPIO 17`).
   - **0.96" I2C OLED (`128×64`, address `0x3C`):** `OLED_SDA_PIN = 21`, `OLED_SCL_PIN = 22`.
2. **Non-Blocking Loop Design:**
   - `maintainWifiNonBlocking()` retries Wi-Fi every `10000 ms` without stalling NMEA reads or OLED updates.
   - `updateGpsReading()` continuously feeds `Serial2` bytes into `TinyGPSPlus`. When indoors with no fix (`!gps.location.isValid()` or age `>= 5000 ms`) and `SIMULATE_GPS_IF_NO_FIX == true`, it simulates slight motion inside **KJSIT Somaiya Ayurvihar** (`19.04576, 72.87087`).
3. **Supabase RPC Sync (`4000 ms` interval):**
   - `postTelemetry()` sends an HTTPS `POST` (via `WiFiClientSecure` with `setInsecure()`) to `<SUPABASE_URL>/rest/v1/rpc/evaluate_telemetry` with the `apikey` header (plus `Authorization: Bearer` for legacy `eyJ...` JWT anon keys; omitted for `sb_publishable_...` keys) and body `{ p_device_id, p_lat, p_lng, p_speed, p_satellites }`.
   - Parses `status`, `alarm_level`, `zone_name`, and `alert_ping`:
     - `RED`: flashes `"RED ZONE ALARM!!"` repeatedly every 4s sync while inside a restricted zone.
     - `ORANGE`: flashes `"ORANGE ZONE ALERT"` once upon exiting the safe zone, then shows `[ ORANGE ALERT ]` in Row 3.
     - `NONE` with manual `alert_ping == true`: flashes `"REMOTE PING ALERT!"` for 5 seconds.
   - Saves `fallback_zone` (`lat`, `lng`, `radius_m`) into NVS (`Preferences.h` namespace `"geofence"`).
4. **Offline Edge Fallback:**
   - If Wi-Fi drops or HTTPS fails, `evaluateOfflineFallback()` calculates `haversineMeters()` against the cached `fallback_zone` and displays `[ LOCAL BREACH ]` if out of bounds.

---

### C. Real-Time Web Dashboard ([`frontend`](./frontend))

- **Minimalist Eggshell White & RGBYO Theme ([`layout.tsx`](./frontend/src/app/layout.tsx) & [`globals.css`](./frontend/src/app/globals.css)):** Warm eggshell canvas (`#F7F5EE` / `#FCFBF7`) with hairline borders and **Red / Green / Blue / Yellow / Orange (RGBYO)** semantic accents across status pills, markers, geofences, and alerts.
- **Tiered Browser Audio & Visual Alarms ([`alarm.ts`](./frontend/src/lib/alarm.ts) & [`DashboardClient.tsx`](./frontend/src/components/DashboardClient.tsx)):** Built-in Web Audio API synthesizer + header **Alarm On / Muted** toggle — plays a single chime once when `ORANGE` (Out of Safe Zone) triggers, and repeats a double-pulse alarm every 4s while `RED` (Inside Restricted Zone) is active.
- **SSR-Safe World Atlas Map ([`GeofenceMap.tsx`](./frontend/src/components/GeofenceMap.tsx)):** Loaded with `next/dynamic(..., { ssr: false })` to avoid `window` errors during Next.js SSR, bounded to a single non-wrapping globe (`[-85°, -180°]` to `[85°, 180°]`) using keyless **World Atlas** (OpenStreetMap) tiles.
- **World Map & Latitude/Longitude Tools (70% desktop width):**
  - Adaptive **Latitude & Longitude Graticule** (`30°` at World View down to `0.002°` at street zoom) highlighting Equator (`0° EQ`) and Prime Meridian (`0° PM`) with degree labels and a toggle button.
  - **Live Cursor Lat/Lng HUD** (`N/S`, `E/W`), distance scale bar, and **World View** / **Center Tracker** controls.
  - Color-coded pulsing marker (Green `SAFE`, Orange `ORANGE ALERT`, Red `RED ALARM`), Blue 50-point polyline trail, Green/Red GeoJSON polygons (**KJSIT Somaiya Ayurvihar** & **Home - Cadel Plaza, SVS Marg**), and `@geoman-io/leaflet-geoman-free` drawing tools + [`CreateZoneModal.tsx`](./frontend/src/components/CreateZoneModal.tsx) calling `supabase.rpc("create_geofence", ...)`.
- **Two-Source Switcher + Sidebar (30% desktop width):**
  - **Tracking Source Toggle:** Switch instantaneously between **`ESP32 + GPS Module`** (`esp32-01`, with automatic `ONLINE` / `OFFLINE` 15-second heartbeat indicator and offline banner) and **`This Device (Browser GPS)`** (`host-device`, streaming `navigator.geolocation.watchPosition` into `evaluate_telemetry`).
  - Subscribes to `postgres_changes` on `devices`, `telemetry_logs`, `alerts`, and `geofences` (with a 4-second fallback poll), provides a one-click **Active Safe Zone** switcher (toggle between **KJSIT Somaiya Ayurvihar**, **Home - Cadel Plaza, SVS Marg**, or **Both Safe**), click-to-locate zone focus, `Safe`/`Restrict` policy toggles, **Ping ESP32 OLED** (when `esp32-01` is active), and a live breach alerts feed.

---

## 5. Setup & Running Locally

> **Local Workspace Note:** Copy [`frontend/.env.example`](./frontend/.env.example) to `frontend/.env.local` and [`firmware/include/secrets.h.example`](./firmware/include/secrets.h.example) to `firmware/include/secrets.h` (both gitignored) and fill in your Supabase URL, Publishable/`anon` key, and 2.4 GHz Wi-Fi credentials (with mobile hotspot **Maximize Compatibility** enabled if using iOS).

### Fresh Setup (From Scratch)
1. **Initialize Supabase PostGIS Database:**
   - Create a free project at [supabase.com](https://supabase.com), open **SQL Editor**, paste the contents of [`supabase/schema.sql`](./supabase/schema.sql), and click **Run**.
   - Copy your **Project URL** (`https://your-project.supabase.co`) and **Publishable / `anon` key** from **Project Settings → API**.
2. **Configure Frontend & Firmware Credentials:**
   - Copy [`frontend/.env.example`](./frontend/.env.example) → `frontend/.env.local` and set `NEXT_PUBLIC_SUPABASE_URL` and `NEXT_PUBLIC_SUPABASE_ANON_KEY` (never put `SUPABASE_SECRET_KEY` in frontend or firmware).
   - Copy [`firmware/include/secrets.h.example`](./firmware/include/secrets.h.example) → `firmware/include/secrets.h` and set `WIFI_SSID`, `WIFI_PASSWORD`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`.
3. **Flash ESP32 & Start Dashboard:**
   ```bash
   # Flash ESP32 firmware
   cd firmware && pio run -t upload && pio device monitor

   # Run Next.js dashboard (in another terminal)
   cd frontend && npm install && npm run dev
   ```

### Deploy to Vercel (100% Free Hosting)
1. Push this repository to GitHub (`.gitignore` excludes `frontend/.env.local`, `firmware/include/secrets.h`, `node_modules/`, `.next/`, and `.pio/`).
2. In the [Vercel Dashboard](https://vercel.com/new), click **Add New → Project** and import your GitHub repository.
3. Set **Root Directory** to `frontend` (leave Build Command as `npm run build` / Next.js default).
4. Under **Environment Variables**, add:
   - `NEXT_PUBLIC_SUPABASE_URL` = `https://your-project.supabase.co`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY` = `your-publishable-or-anon-key`
   - `NEXT_PUBLIC_DEFAULT_DEVICE_ID` = `esp32-01`
5. Click **Deploy**.

### Optional: Terminal Simulation Test (Before Connecting Hardware)
No code changes are needed to test the cloud + dashboard pipeline before wiring the physical ESP32 and NEO-6M GPS. With `npm run dev` running on `http://localhost:3000`, run this in a second terminal tab to send a simulated GPS point inside **KJSIT Somaiya Ayurvihar** (`19.0458, 72.8709`) into Supabase PostGIS:

```bash
curl -X POST "https://your-project.supabase.co/rest/v1/rpc/evaluate_telemetry" \
  -H "Content-Type: application/json" \
  -H "apikey: <YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>" \
  -d '{"p_device_id":"esp32-01","p_lat":19.0458,"p_lng":72.8709,"p_speed":14.5,"p_satellites":8}'
```

To simulate moving to **Home - Cadel Plaza, SVS Marg** (`19.019722, 72.831667`) — which reports `BREACH` when only KJSIT is active, and `SAFE` once you toggle Home active in the sidebar:

```bash
curl -X POST "https://your-project.supabase.co/rest/v1/rpc/evaluate_telemetry" \
  -H "Content-Type: application/json" \
  -H "apikey: <YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>" \
  -d '{"p_device_id":"esp32-01","p_lat":19.019722,"p_lng":72.831667,"p_speed":22.0,"p_satellites":7}'
```

---

## 6. Verification & Current Status

| Component | Current Status |
| :--- | :--- |
| **Supabase PostGIS (`supabase/schema.sql`)** | Schema updated with `alarm_level` (`NONE` / `ORANGE` / `RED`) and single-vs-repeating alarm ping rules; **re-run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor** to apply the new `alarm_level` column & RPC update to the live project. |
| **Next.js Dashboard (`frontend`)** | Redesigned to minimalist Eggshell White + RGBYO theme with Web Audio tiered Orange/Red alarm pings; `npm run build` (`next build`) verified with 0 TypeScript/lint/build errors. |
| **ESP32 Firmware (`firmware`)** | PlatformIO Core `6.2.0` installed; copy [`secrets.h.example`](./firmware/include/secrets.h.example) → `firmware/include/secrets.h` (gitignored); [main.cpp](./firmware/src/main.cpp) supports `ORANGE` (once) & `RED` (repeating) OLED alarms and compiles cleanly. Connect ESP32 via USB and run `pio run -t upload`. |
