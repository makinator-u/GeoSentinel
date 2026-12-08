# GeoSentinel — Internal Project Tracker

_All tracking entries below are inside an HTML comment block so they remain invisible in rendered Markdown previews while staying readable in your editor._

<!--
================================================================================
GEOSENTINEL — GOALS, PROGRESS, PENDING ITEMS & ERROR LOG
Last Updated: 2026-12-08
================================================================================

[1] PROJECT GOALS
--------------------------------------------------------------------------------
1. Edge Hardware Geofencing: ESP32 + NEO-6M GPS + 0.96" I2C OLED display
   (SAFE/BREACH status, satellite lock, coordinates, offline NVS fallback).
2. Major Cloud Computing Feature: Supabase Free Tier + PostGIS spatial
   evaluation (ST_Contains), ENTERED/EXITED transition alerts, and Realtime.
3. Tiered Breach Alarms:
   - Out of Safe Zone -> ORANGE alert alarm ping ONCE.
   - Inside Restricted Zone -> RED alarm ping REPEATING every sync cycle.
4. Frontend Dashboard: Minimalist Eggshell White & RGBYO UI/UX with Next.js +
   Tailwind CSS + Leaflet.js World Atlas map, Lat/Lng graticule, breadcrumb
   trail, custom polygon drawing, and Web Audio + visual alarm pings.
5. 100% Free: Zero paid APIs, keys, or tiers across database, maps, & hosting.
6. Two Switchable Tracking Sources:
   - Source 1: ESP32 + NEO-6M GPS Hardware ('esp32-01') with automatic
     ONLINE (last_seen < 15s) / OFFLINE availability badge.
   - Source 2: This Device / Browser GPS ('host-device') streaming HTML5
     navigator.geolocation.watchPosition into PostGIS evaluate_telemetry RPC.

[2] ACHIEVED (VERIFIED)
--------------------------------------------------------------------------------
[x] Database & Spatial Engine (supabase/schema.sql)
    - Migrated cleanly from Azure Functions/Cosmos DB to Supabase Free Tier +
      PostGIS + Realtime.
    - Enabled PostGIS, created GIST spatial indexes, RLS anon/authenticated
      policies, supabase_realtime publication, evaluate_telemetry RPC, and
      create_geofence RPC.
    - Added alarm_level ('NONE' | 'ORANGE' | 'RED') to devices & alerts, plus
      tiered alert_ping logic in evaluate_telemetry (ORANGE pings once on entry;
      RED repeats on every sync while inside a RESTRICTED zone).
    - Seeded both 'esp32-01' and 'host-device' plus tight KJSIT Somaiya
      Ayurvihar (19.04576, 72.87087) and Home - Cadel Plaza, SVS Marg
      (19.019722, 72.831667) polygons.

[x] Web Dashboard (frontend/)
    - Redesigned UI/UX to minimalist Eggshell White (#F7F5EE / #FCFBF7) with
      RGBYO (Red, Green, Blue, Yellow, Orange) semantic accents.
    - Added Web Audio API alarm synthesizer (frontend/src/lib/alarm.ts) +
      Alarm On / Muted header toggle:
      * ORANGE: single two-tone chime + banner once when exiting safe zone.
      * RED: repeating urgent double-pulse alarm + banner every 4s in
        restricted zone.
    - Built two-option Tracking Source Switcher ('ESP32 + GPS Module' with 15s
      ONLINE/OFFLINE indicator vs 'This Device (Browser GPS)' watchPosition).
    - Kept World Atlas OpenStreetMap tiles with single-globe bounds, adaptive
      Lat/Lng graticule, live cursor Lat/Lng HUD, World View & Center Tracker
      controls, Geoman polygon drawing, Active Safe Zone switcher, and Live
      Breach Alerts feed.
    - Verified `npm run build` (`next build`) passes with 0 errors.

[x] Firmware (firmware/)
    - Updated main.cpp to handle `alarm_level` ("ORANGE" alert ping once vs
      "RED" repeating alarm ping on OLED + "[ ORANGE ALERT ]" / "[ !! RED ALARM !! ]").
    - Configured local firmware/include/secrets.h (gitignored) with personal
      2.4 GHz Wi-Fi hotspot credentials, SUPABASE_URL, and SUPABASE_ANON_KEY.
    - Installed PlatformIO Core 6.2.0 (/opt/homebrew/bin/pio) and recompiled
      cleanly (`pio run -d firmware`: RAM 16.3% / 53496B, Flash 86.6% /
      1134785B, 0 errors in 14.74s).

[x] GitHub & Vercel Readiness (Security & Structure)
    - Created root .gitignore covering Node/Next.js/Vercel, PlatformIO/.pio,
      secrets.h, .env.local, *.tsbuildinfo, and macOS/editor artifacts.
    - Verified firmware/include/secrets.h.example and frontend/.env.example
      use clean non-sensitive placeholders.
    - Scrubbed live Supabase URLs, keys, and personal hotspot strings from
      README.md and PROJECT_TRACKER.md.
    - Added frontend/vercel.json and frontend/public/.gitkeep, initialized Git,
      and verified `git status` excludes all secrets & build outputs while
      preserving local secrets.h and .env.local intact on disk.

[x] Documentation (README.md & PROJECT_TRACKER.md)
    - Synchronized README.md (including Deploy to Vercel guide) and
      PROJECT_TRACKER.md after every change.

[3] NOT ACHIEVED / PENDING
--------------------------------------------------------------------------------
[ ] Re-run Updated supabase/schema.sql in Supabase SQL Editor (REQUIRED FOR DB ALARM_LEVEL)
    - Frontend already falls back gracefully (`resolveDeviceAlarmLevel`), but
      to enable database-level `alarm_level` column & single-vs-repeating
      `alert_ping` in `evaluate_telemetry`, paste and run the updated
      supabase/schema.sql in the Supabase SQL Editor.
[ ] ESP32 USB Flashing & Serial Monitor
    - Firmware compiled to .pio/build/esp32dev/firmware.bin, waiting for
      physical ESP32 USB connection to run `pio run -t upload`.
    - Note: Ensure iPhone Personal Hotspot has "Maximize Compatibility" enabled
      so ESP32 can connect over 2.4 GHz Wi-Fi.
[ ] Physical Hardware & Outdoor GPS Lock Verification
    - Real ESP32 + NEO-6M GPS + SSD1306 OLED wiring, indoor simulation on real
      OLED, and outdoor satellite fix testing remain pending until hardware is
      connected.
[ ] Production Deployment & Next.js Security Patch
    - Frontend has not been deployed to Vercel yet.
    - `npm install` flagged a security advisory on next@14.2.25
      (2025-12-11 advisory); upgrade Next.js to a patched release before
      long-term public hosting.

[4] ERRORS ENCOUNTERED & RESOLUTIONS
--------------------------------------------------------------------------------
1. Sandbox Network Restriction (npm install E403)
   - Error: `npm install` failed inside sandbox with `403 Forbidden` fetching
     from registry.npmjs.org.
   - Fix: Ran `npm install` with network access outside sandbox and kept all
     build/verification commands (`npm run build`) inside sandbox.

2. Azure Cosmos DB TS JSONValue & Spatial Winding Errors (Superseded)
   - Error: `tsc` rejected `interface GeoJsonPoint` for Cosmos `SqlParameter`;
     Cosmos `ST_WITHIN` required `(point, polygon)` CCW winding order.
   - Fix: Converted to `type` alias and added shoelace CCW normalizer; later
     migrated entirely to Supabase PostGIS (`ST_Contains` + `ST_ForcePolygonCCW`).

3. Supabase Publishable Key Header Compatibility
   - Issue: Supabase `sb_publishable_...` keys are not JWTs; sending them in
     `Authorization: Bearer` can fail against strict JWT checks.
   - Fix: Updated firmware/src/main.cpp to always send `apikey` and only send
     `Authorization: Bearer` when the key starts with `eyJ`.

4. CartoDB Dark Matter Watermark
   - Issue: CartoDB Dark Matter tile URL displayed an "API KEY REQUIRED"
     watermark.
   - Fix: Switched to keyless OpenStreetMap tiles, then kept World Atlas only.

5. Inaccurate / Oversized Initial Geofence Coordinates
   - Issue: Initial seeded Mumbai polygon (~1.1 km box) was too wide, and
     initial Cadel Plaza estimate (19.0213, 72.8311) was slightly off.
   - Fix: Narrowed zones to KJSIT Somaiya Ayurvihar (19.04576, 72.87087) and
     Cadel Plaza, SVS Marg (19.019722, 72.831667) in both schema.sql and live DB.

6. PlatformIO Sandbox Core Directory Access
   - Issue: Running `pio --version` inside sandbox raised
     `FileExistsError: [Errno 17] File exists: '/Users/urvadesai/.platformio'`.
   - Fix: PlatformIO writes/reads `~/.platformio` outside the workspace; running
     `pio` with `BypassSandbox: true` resolved cleanly and built `firmware.bin`.

7. Schema Column Backwards Compatibility Before SQL Re-run
   - Issue: Adding `alarm_level` to `devices` and `alerts` could break PostgREST
     explicit `.select("..., alarm_level")` queries before user re-runs schema.sql.
   - Fix: Switched frontend queries to `.select("*")` with `resolveDeviceAlarmLevel`
     / `resolveAlertAlarmLevel` fallback inference so the UI works seamlessly both
     before and after running the updated schema.sql.

================================================================================
-->
