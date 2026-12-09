# GeoSentinel

**GeoSentinel** is an open-source, free-tier **IoT Geofencing & Asset Tracking System** combining an **ESP32 + NEO-6M GPS + 0.96" I2C OLED** edge node, a **Supabase (PostGIS + Realtime)** spatial backend, and a **Next.js + Leaflet** web command dashboard.

---

## Features

- **Unified ESP32 Dashboard Tracking:** Streams this device's browser geolocation (`navigator.geolocation.watchPosition`) directly into PostGIS under the `esp32-01` (`ESP32 + NEO-6M Node`) device profile—displaying live location, speed, GPS accuracy, breadcrumb trail, and alerts as the ESP32 module—while remaining compatible with direct hardware telemetry from the ESP32 edge node.
- **PostGIS Spatial Evaluation:** Evaluates `ST_Contains(geometry, point)` over GIST-indexed polygons via the `evaluate_telemetry` RPC and broadcasts `ENTERED` / `EXITED` alerts over Supabase Realtime.
- **Tiered Breach Alarms:**
  - **Outside Safe Zone (`ORANGE`):** Plays a single alert chime and shows a banner once on exit; flashes `"ORANGE ZONE ALERT"` once and displays `[ ORANGE ALERT ]` on the OLED.
  - **Inside Restricted Zone (`RED`):** Repeats an urgent double-pulse alarm every 4 seconds in the UI; flashes `"RED ZONE ALARM!!"` every cycle and displays `[ !! RED ALARM !! ]` on the OLED.
- **Interactive World Atlas Map:** Built with React-Leaflet and Leaflet-Geoman on keyless OpenStreetMap tiles, featuring single-globe bounds, an adaptive Lat/Lng graticule, a live cursor coordinate HUD, a 50-point breadcrumb trail, polygon drawing, and an Active Safe Zone switcher.
- **Remote OLED Ping & Offline Fallback:** Queue a remote `"REMOTE PING ALERT!"` (5s OLED flash) from the dashboard. When Wi-Fi drops, the ESP32 falls back to Haversine distance checks against the active safe-zone centroid cached in NVS (`Preferences.h`) and displays `[ LOCAL BREACH ]` if out of bounds.
- **Indoor Desk Simulation:** When `SIMULATE_GPS_IF_NO_FIX` is enabled in [`config.h`](./firmware/include/config.h) and the NEO-6M has no satellite fix, the firmware simulates gentle movement inside the default safe zone while still reporting `NO GPS FIX (SATS: 0)` on the OLED.

---

## Architecture

```text
+-------------------------------------------------------------------+
|  EDGE NODE (/firmware)                                            |
|  ESP32 + NEO-6M GPS (UART2 GPIO 16/17) + SSD1306 OLED (I2C 21/22) |
|  - Reads NMEA GPS (or indoor simulation when no satellite fix)    |
|  - Every 4s: HTTPS POST -> /rest/v1/rpc/evaluate_telemetry        |
|  - Offline fallback: Haversine check vs NVS cached fallback zone  |
+---------------------------------+---------------------------------+
                                  | HTTPS (apikey)
                                  v
+-------------------------------------------------------------------+
|  SUPABASE + POSTGIS (/supabase/schema.sql)                        |
|  PostgREST RPC + PostgreSQL/PostGIS + Supabase Realtime           |
|  - evaluate_telemetry(...) -> ST_Contains check & transition logs |
|  - create_geofence(...)    -> ST_ForcePolygonCCW + GeoJSON store  |
|  - Tables: devices, geofences, telemetry_logs, alerts (RLS anon)  |
+---------------------------------+---------------------------------+
                                  ^ WebSocket Realtime + 4s poll
                                  v
+-------------------------------------------------------------------+
|  WEB DASHBOARD (/frontend)                                        |
|  Next.js 14 App Router + Tailwind CSS + React-Leaflet + Geoman    |
|  - 70% World Atlas map (graticule, marker, trail, polygon draw)   |
|  - 30% Sidebar (live tracker status, telemetry, OLED ping, zones, feed) |
+-------------------------------------------------------------------+
```

---

## Repository Structure

| Path | Purpose |
| :--- | :--- |
| [`supabase/schema.sql`](./supabase/schema.sql) | Idempotent SQL script: PostGIS setup, tables & GIST indexes, spatial RPCs, RLS policies, Realtime publication, and seed data (`esp32-01`, `host-device`, and two sample Mumbai geofences). |
| [`frontend/`](./frontend) | Next.js 14 App Router + Tailwind CSS + Leaflet/Geoman dashboard (`geosentinel-frontend`). |
| [`firmware/`](./firmware) | PlatformIO (`esp32dev`, Arduino) firmware with TinyGPS++, Adafruit SSD1306/GFX, ArduinoJson, and NVS fallback. |
| [`PROJECT_TRACKER.md`](./PROJECT_TRACKER.md) | Project goals, completed milestones, pending tasks, and technical notes. |

---

## Hardware Wiring (ESP32)

Defined in [`firmware/include/config.h`](./firmware/include/config.h):

| Peripheral | Interface | ESP32 Pin |
| :--- | :--- | :--- |
| **NEO-6M GPS** (`9600` baud) | `Serial2` RX (`GPS_RX_PIN`) | `GPIO 16` (connect to GPS `TX`) |
| **NEO-6M GPS** (`9600` baud) | `Serial2` TX (`GPS_TX_PIN`) | `GPIO 17` (connect to GPS `RX`) |
| **0.96" SSD1306 OLED** (`0x3C`, 128×64) | I2C `SDA` (`OLED_SDA_PIN`) | `GPIO 21` |
| **0.96" SSD1306 OLED** (`0x3C`, 128×64) | I2C `SCL` (`OLED_SCL_PIN`) | `GPIO 22` |

---

## Getting Started

### 1. Initialize Supabase PostGIS
1. Create a free project at [supabase.com](https://supabase.com).
2. Open the **SQL Editor**, paste [`supabase/schema.sql`](./supabase/schema.sql), and click **Run**.
3. Copy your **Project URL** and **Publishable / `anon` key** from **Project Settings → API**.

### 2. Configure Local Credentials
Both credential files are gitignored via [`.gitignore`](./.gitignore). Never place a Supabase secret/service-role key in frontend or firmware configuration.

- **Frontend:** Copy [`frontend/.env.example`](./frontend/.env.example) to `frontend/.env.local` and set:
  - `NEXT_PUBLIC_SUPABASE_URL`
  - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
  - `NEXT_PUBLIC_DEFAULT_DEVICE_ID` (defaults to `esp32-01`)
- **Firmware:** Copy [`firmware/include/secrets.h.example`](./firmware/include/secrets.h.example) to `firmware/include/secrets.h` and set `WIFI_SSID`, `WIFI_PASSWORD`, `SUPABASE_URL`, and `SUPABASE_ANON_KEY`.
  - *Note:* ESP32 requires a **2.4 GHz** Wi-Fi network (if using an iPhone personal hotspot, enable **Maximize Compatibility**).

### 3. Run the Dashboard & Flash Firmware

```bash
# Terminal 1: Start the Next.js dashboard (http://localhost:3000)
cd frontend
npm install
npm run dev

# Terminal 2: Flash ESP32 firmware and open serial monitor
cd firmware
pio run -t upload
pio device monitor
```

---

## Deploy Frontend to Vercel

1. Push the repository to GitHub.
2. In [Vercel](https://vercel.com/new), import the repository and set **Root Directory** to `frontend` (uses [`frontend/vercel.json`](./frontend/vercel.json) and `npm run build`).
3. Add environment variables:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `NEXT_PUBLIC_SUPABASE_ANON_KEY`
   - `NEXT_PUBLIC_DEFAULT_DEVICE_ID` (`esp32-01`)
4. Deploy.

---

## Simulating Telemetry via `curl`

You can test the cloud pipeline and dashboard without connected hardware by calling `evaluate_telemetry` directly while `npm run dev` is running:

```bash
# Inside seeded "KJSIT Somaiya Ayurvihar" safe zone (19.0458, 72.8709) -> SAFE
curl -X POST "https://your-project.supabase.co/rest/v1/rpc/evaluate_telemetry" \
  -H "Content-Type: application/json" \
  -H "apikey: <YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>" \
  -d '{"p_device_id":"esp32-01","p_lat":19.0458,"p_lng":72.8709,"p_speed":14.5,"p_satellites":8}'

# At seeded "Home - Cadel Plaza, SVS Marg" (19.019722, 72.831667) -> ORANGE ALERT until activated
curl -X POST "https://your-project.supabase.co/rest/v1/rpc/evaluate_telemetry" \
  -H "Content-Type: application/json" \
  -H "apikey: <YOUR_SUPABASE_PUBLISHABLE_OR_ANON_KEY>" \
  -d '{"p_device_id":"esp32-01","p_lat":19.019722,"p_lng":72.831667,"p_speed":22.0,"p_satellites":7}'
```

---

## Component Overview

- **Database ([`supabase/schema.sql`](./supabase/schema.sql)):** Stores `devices`, `geofences` (`SAFE_ZONE` | `RESTRICTED`), `telemetry_logs`, and `alerts`. `evaluate_telemetry` checks `RESTRICTED` containment first (`RED`, repeating `alert_ping`), then verifies active `SAFE_ZONE` containment (`ORANGE`, single `alert_ping` on exit), logs state transitions into `alerts`, updates `devices`, and returns `{ status, alarm_level, zone_name, alert_ping, fallback_zone }`. `create_geofence` normalizes polygon winding via `ST_ForcePolygonCCW`.
- **Firmware ([`firmware/src/main.cpp`](./firmware/src/main.cpp)):** Runs a non-blocking loop polling `Serial2` (`TinyGPSPlus`), refreshing the SSD1306 display every `250 ms`, retrying Wi-Fi every `10 s`, and posting telemetry every `4 s`. Always sends `apikey` and adds `Authorization: Bearer` only for `eyJ...` JWT keys.
- **Dashboard ([`frontend/src/components/DashboardClient.tsx`](./frontend/src/components/DashboardClient.tsx)):** Streams browser geolocation (`navigator.geolocation.watchPosition`) under `DEFAULT_DEVICE_ID` (`esp32-01`), subscribes to `postgres_changes` across all 4 tables (with a 4-second fallback poll), renders the Leaflet map via `next/dynamic` (`ssr: false`), synthesizes tiered Web Audio alarms ([`alarm.ts`](./frontend/src/lib/alarm.ts)), and persists new drawn polygons via [`CreateZoneModal.tsx`](./frontend/src/components/CreateZoneModal.tsx).
