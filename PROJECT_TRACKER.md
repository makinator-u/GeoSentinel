# GeoSentinel — Project Tracker

> Last updated: 2026-12-08

Cloud-native IoT geofencing and asset tracking across an ESP32 edge node, Supabase PostGIS + Realtime backend, and Next.js + Leaflet web dashboard.

## Project Goals

1. **Edge Hardware Geofencing:** ESP32 + NEO-6M GPS + 0.96" I2C OLED displaying connectivity, satellite lock, coordinates, active zone, and `SAFE` / `BREACH` status with offline NVS fallback.
2. **Spatial Cloud Engine:** Supabase Free Tier + PostGIS (`ST_Contains`) geofence evaluation, `ENTERED` / `EXITED` transition alerts, and Realtime streaming.
3. **Tiered Breach Alarms:**
   - Out of Safe Zone (`ORANGE`): single alert ping once on exit.
   - Inside Restricted Zone (`RED`): repeating alarm ping every telemetry cycle.
4. **Web Dashboard:** Minimalist Eggshell White & RGBYO interface built with Next.js, Tailwind CSS, and Leaflet/Geoman (World Atlas map, Lat/Lng graticule, breadcrumb trail, polygon drawing, and Web Audio alarms).
5. **Dual Tracking Sources & Zero Paid APIs:** Switchable between ESP32 hardware (`esp32-01` with 15s `ONLINE`/`OFFLINE` heartbeat) and Browser GPS (`host-device`), using free-tier/open-source tooling end to end.

## Completed

- [x] **Database & Spatial Engine ([`supabase/schema.sql`](./supabase/schema.sql))**
  - Enabled PostGIS and created `devices`, `geofences`, `telemetry_logs`, and `alerts` tables with GIST spatial indexes.
  - Added `evaluate_telemetry` and `create_geofence` RPCs with `ST_ForcePolygonCCW` normalization and tiered `alarm_level` (`NONE` / `ORANGE` / `RED`) logic.
  - Configured RLS policies for `anon`/`authenticated`, added all 4 tables to `supabase_realtime`, and seeded `esp32-01`, `host-device`, and initial sample geofences.
- [x] **Web Dashboard ([`frontend/`](./frontend))**
  - Built Eggshell White & RGBYO UI in [`DashboardClient.tsx`](./frontend/src/components/DashboardClient.tsx) and [`CreateZoneModal.tsx`](./frontend/src/components/CreateZoneModal.tsx).
  - Implemented SSR-safe World Atlas map in [`GeofenceMap.tsx`](./frontend/src/components/GeofenceMap.tsx) with single-globe bounds, adaptive Lat/Lng graticule, cursor coordinate HUD, Geoman polygon drawing, and 50-point breadcrumb trail.
  - Added two-source switcher (`esp32-01` vs `host-device` via `navigator.geolocation.watchPosition`), Active Safe Zone switcher, **Ping ESP32 OLED** action, and Live Breach Alerts feed.
  - Added Web Audio synthesizer in [`alarm.ts`](./frontend/src/lib/alarm.ts) with header mute toggle (`ORANGE` once on exit; `RED` repeating every 4s).
- [x] **Edge Firmware ([`firmware/`](./firmware))**
  - Implemented non-blocking Wi-Fi, NMEA GPS parsing, indoor GPS simulation fallback, 4s Supabase RPC sync, OLED rendering, and `Preferences.h` NVS Haversine offline fallback in [`main.cpp`](./firmware/src/main.cpp) and [`config.h`](./firmware/include/config.h).
  - Added tiered OLED alert banners (`[ ORANGE ALERT ]`, `[ !! RED ALARM !! ]`, `[ LOCAL BREACH ]`, and 5s `"REMOTE PING ALERT!"`).
  - Configured PlatformIO (`esp32dev`) and compiled firmware binary cleanly.
- [x] **Repository Structure & Hosting Config**
  - Added root [`.gitignore`](./.gitignore) excluding `.env`, `.env.local`, `secrets.h`, `node_modules/`, `.next/`, and `.pio/`.
  - Added clean credential templates ([`frontend/.env.example`](./frontend/.env.example), [`firmware/include/secrets.h.example`](./firmware/include/secrets.h.example)) and [`frontend/vercel.json`](./frontend/vercel.json).

## Pending

- [ ] **Sync Database Schema (existing deployments):** Re-run [`supabase/schema.sql`](./supabase/schema.sql) in the Supabase SQL Editor if upgrading an older database instance without `alarm_level`.
- [ ] **Flash ESP32 & Monitor Serial Output:** Connect ESP32 over USB and run `pio run -d firmware -t upload` and `pio device monitor`.
- [ ] **Hardware & Outdoor GPS Verification:** Verify physical ESP32 + NEO-6M + SSD1306 OLED wiring, indoor simulation rendering, and outdoor satellite lock.
- [ ] **Upgrade Next.js & Deploy to Vercel:** Upgrade `next` from `14.2.25` to a patched release in [`frontend/package.json`](./frontend/package.json) and deploy `frontend/` to Vercel with `NEXT_PUBLIC_*` environment variables.

## Technical Notes

- **Supabase API Key Headers ([`main.cpp`](./firmware/src/main.cpp)):** Always sends the `apikey` header and attaches `Authorization: Bearer` only when the key begins with `eyJ` (legacy JWT anon keys), keeping `sb_publishable_...` keys compatible.
- **Schema Fallback ([`api.ts`](./frontend/src/lib/api.ts)):** Queries `devices` and `alerts` with `.select("*")` and derives `alarm_level` via `resolveDeviceAlarmLevel` / `resolveAlertAlarmLevel` when the column is absent.
- **Wi-Fi Requirement:** ESP32 connects only over 2.4 GHz Wi-Fi (enable *Maximize Compatibility* when tethering via an iPhone personal hotspot).
