#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <WiFiClientSecure.h>
#include <HTTPClient.h>
#include <Preferences.h>
#include <TinyGPSPlus.h>
#include <Adafruit_GFX.h>
#include <Adafruit_SSD1306.h>
#include <ArduinoJson.h>
#include <math.h>
#include <time.h>

#include "config.h"
#include "secrets.h"

TinyGPSPlus gps;
HardwareSerial gpsSerial(2);
Adafruit_SSD1306 display(OLED_WIDTH, OLED_HEIGHT, &Wire, -1);
Preferences prefs;

// Runtime state
String currentStatus = SIMULATE_GPS_IF_NO_FIX ? "SAFE" : "NO FIX";
String currentAlarmLevel = "NONE";
String currentZone = SIMULATE_GPS_IF_NO_FIX ? "Initializing" : "Acquiring GPS";
String activePingTitle = "REMOTE PING ALERT!";
String resolvedWifiSsid = WIFI_SSID;
bool cloudOk = false;
bool hasOled = false;
bool timeConfigured = false;

double currentLat = DEFAULT_FALLBACK_LAT;
double currentLng = DEFAULT_FALLBACK_LNG;
double currentSpeed = 0.0;
int currentSats = 0;
bool hasRealFix = false;

// Offline fallback circle persisted in NVS (Preferences.h)
double fallbackLat = DEFAULT_FALLBACK_LAT;
double fallbackLng = DEFAULT_FALLBACK_LNG;
double fallbackRadiusM = DEFAULT_FALLBACK_RADIUS_M;

// Timers
unsigned long lastTelemetryMs = 0;
unsigned long lastWifiAttemptMs = 0;
unsigned long lastOledDrawMs = 0;
unsigned long pingAlertUntilMs = 0;
unsigned long simTick = 0;
unsigned long wifiRetryCount = 0;

static void drainGpsSerial() {
  while (gpsSerial.available() > 0) {
    gps.encode(gpsSerial.read());
  }
}

static String normalizeHotspotName(String s) {
  // iOS Personal Hotspot names often use curly apostrophes (U+2018 / U+2019).
  s.replace("\xE2\x80\x99", "'");
  s.replace("\xE2\x80\x98", "'");
  return s;
}

static bool formatUtcIso8601(char *buf, size_t len) {
  time_t nowSec = time(nullptr);
  if (nowSec < 1700000000) {
    return false;
  }
  struct tm utcTm;
  if (!gmtime_r(&nowSec, &utcTm)) {
    return false;
  }
  return strftime(buf, len, "%Y-%m-%dT%H:%M:%SZ", &utcTm) > 0;
}

static double haversineMeters(double lat1, double lng1, double lat2, double lng2) {
  const double R = 6371000.0;
  const double dLat = radians(lat2 - lat1);
  const double dLng = radians(lng2 - lng1);
  const double a =
      sin(dLat / 2.0) * sin(dLat / 2.0) +
      cos(radians(lat1)) * cos(radians(lat2)) * sin(dLng / 2.0) * sin(dLng / 2.0);
  const double c = 2.0 * atan2(sqrt(a), sqrt(1.0 - a));
  return R * c;
}

static void loadFallbackFromPrefs() {
  prefs.begin("geofence", true);
  fallbackLat = prefs.getDouble("fb_lat", DEFAULT_FALLBACK_LAT);
  fallbackLng = prefs.getDouble("fb_lng", DEFAULT_FALLBACK_LNG);
  fallbackRadiusM = prefs.getDouble("fb_rad", DEFAULT_FALLBACK_RADIUS_M);
  prefs.end();
}

static void saveFallbackToPrefs(double lat, double lng, double radiusM) {
  if (fabs(lat - fallbackLat) < 0.00001 &&
      fabs(lng - fallbackLng) < 0.00001 &&
      fabs(radiusM - fallbackRadiusM) < 1.0) {
    return;
  }
  fallbackLat = lat;
  fallbackLng = lng;
  fallbackRadiusM = radiusM;

  prefs.begin("geofence", false);
  prefs.putDouble("fb_lat", fallbackLat);
  prefs.putDouble("fb_lng", fallbackLng);
  prefs.putDouble("fb_rad", fallbackRadiusM);
  prefs.end();
}

static void resolveHotspotSsid() {
  drainGpsSerial();
  int found = WiFi.scanNetworks(false, false, false, 150);
  drainGpsSerial();
  if (found <= 0) {
    WiFi.scanDelete();
    return;
  }

  String targetNormalized = normalizeHotspotName(String(WIFI_SSID));
  for (int i = 0; i < found; i++) {
    String candidate = WiFi.SSID(i);
    if (candidate == WIFI_SSID || normalizeHotspotName(candidate) == targetNormalized) {
      resolvedWifiSsid = candidate;
      Serial.printf("[WiFi] Matched hotspot SSID: %s (%ld dBm)\n",
                    resolvedWifiSsid.c_str(), static_cast<long>(WiFi.RSSI(i)));
      break;
    }
  }
  WiFi.scanDelete();
}

static void maintainWifiNonBlocking() {
  if (WiFi.status() == WL_CONNECTED) {
    if (!timeConfigured) {
      configTime(0, 0, "pool.ntp.org", "time.google.com");
      timeConfigured = true;
      Serial.printf("[WiFi] Connected | IP: %s | RSSI: %ld dBm\n",
                    WiFi.localIP().toString().c_str(), static_cast<long>(WiFi.RSSI()));
    }
    return;
  }

  timeConfigured = false;
  unsigned long now = millis();
  if (now - lastWifiAttemptMs >= WIFI_RECONNECT_INTERVAL_MS || lastWifiAttemptMs == 0) {
    lastWifiAttemptMs = now;

    if (wifiRetryCount > 0) {
      WiFi.disconnect(false, false);
      if ((wifiRetryCount % 2) == 1) {
        resolveHotspotSsid();
      }
    }

    WiFi.begin(resolvedWifiSsid.c_str(), WIFI_PASSWORD);
    wifiRetryCount++;
    Serial.printf("[WiFi] Connecting to %s (attempt %lu)...\n",
                  resolvedWifiSsid.c_str(), wifiRetryCount);
  }
}

static void updateGpsReading() {
  drainGpsSerial();

  currentSats = gps.satellites.isValid() ? static_cast<int>(gps.satellites.value()) : 0;
  hasRealFix = gps.location.isValid() &&
               gps.location.age() < GPS_FIX_MAX_AGE_MS &&
               !(fabs(gps.location.lat()) < 0.000001 && fabs(gps.location.lng()) < 0.000001);

  if (hasRealFix) {
    currentLat = gps.location.lat();
    currentLng = gps.location.lng();
    currentSpeed = gps.speed.isValid() ? gps.speed.kmph() : 0.0;
  } else if (SIMULATE_GPS_IF_NO_FIX) {
    // Gentle indoor desk-test movement inside KJSIT Somaiya Ayurvihar safe zone
    const double angle = (simTick % 360) * 0.12;
    currentLat = DEFAULT_FALLBACK_LAT + 0.0004 * sin(angle);
    currentLng = DEFAULT_FALLBACK_LNG + 0.0004 * cos(angle);
    currentSpeed = 12.4;
  }
}

static void evaluateOfflineFallback() {
  double distM = haversineMeters(currentLat, currentLng, fallbackLat, fallbackLng);
  if (distM > fallbackRadiusM) {
    currentStatus = "LOCAL BREACH";
    currentAlarmLevel = "ORANGE";
    currentZone = "Offline Fallback (" + String(static_cast<int>(distM)) + "m)";
  } else {
    currentStatus = "SAFE";
    currentAlarmLevel = "NONE";
    currentZone = "Local Cache (" + String(static_cast<int>(distM)) + "m)";
  }
}

static int sendSupabaseRequest(const String &path,
                               const char *method,
                               const String &payload,
                               String &responseBody,
                               const char *preferHeader = nullptr) {
  WiFiClientSecure client;
  client.setInsecure();

  HTTPClient http;
  String endpoint = String(SUPABASE_URL) + path;
  if (!http.begin(client, endpoint)) {
    Serial.println("[HTTP] Failed to initialize HTTPS client.");
    return -1;
  }

  http.setReuse(false);
  http.setConnectTimeout(HTTP_TIMEOUT_MS);
  http.setTimeout(HTTP_TIMEOUT_MS);
  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", SUPABASE_ANON_KEY);
  if (String(SUPABASE_ANON_KEY).startsWith("eyJ")) {
    http.addHeader("Authorization", String("Bearer ") + SUPABASE_ANON_KEY);
  }
  if (preferHeader != nullptr) {
    http.addHeader("Prefer", preferHeader);
  }

  int httpCode = http.sendRequest(method, payload);
  if (httpCode > 0) {
    responseBody = http.getString();
  }
  http.end();
  drainGpsSerial();
  return httpCode;
}

static void postNoFixHeartbeat() {
  currentStatus = "NO FIX";
  currentAlarmLevel = "NONE";
  currentZone = "Acquiring GPS";

  if (WiFi.status() != WL_CONNECTED) {
    cloudOk = false;
    return;
  }

  JsonDocument reqDoc;
  reqDoc["satellites"] = currentSats;
  reqDoc["last_zone"] = "Acquiring GPS";
  char isoBuf[32];
  if (formatUtcIso8601(isoBuf, sizeof(isoBuf))) {
    reqDoc["last_seen"] = isoBuf;
  }

  String payload;
  serializeJson(reqDoc, payload);

  String responseBody;
  String path = String("/rest/v1/devices?id=eq.") + DEVICE_ID;
  int httpCode = sendSupabaseRequest(path, "PATCH", payload, responseBody, "return=representation");

  if (httpCode >= 200 && httpCode < 300) {
    cloudOk = true;
    JsonDocument resDoc;
    if (!deserializeJson(resDoc, responseBody) && resDoc.is<JsonArray>() && resDoc.size() > 0) {
      bool pendingPing = resDoc[0]["pending_ping"] | false;
      if (pendingPing) {
        String clearBody;
        sendSupabaseRequest(path, "PATCH", "{\"pending_ping\":false}", clearBody);
        activePingTitle = "REMOTE PING ALERT!";
        pingAlertUntilMs = millis() + PING_FLASH_DURATION_MS;
        Serial.println("[PING] Remote ping received while acquiring GPS");
      }
    }
    Serial.printf("[HEARTBEAT] Online via WiFi | Waiting for GPS (sats: %d)\n", currentSats);
  } else {
    Serial.printf("[HEARTBEAT] PATCH failed, code: %d\n", httpCode);
    cloudOk = false;
  }
}

static void postTelemetry() {
  if (!hasRealFix && !SIMULATE_GPS_IF_NO_FIX) {
    postNoFixHeartbeat();
    return;
  }

  if (WiFi.status() != WL_CONNECTED) {
    cloudOk = false;
    evaluateOfflineFallback();
    return;
  }

  JsonDocument reqDoc;
  reqDoc["p_device_id"] = DEVICE_ID;
  reqDoc["p_lat"] = currentLat;
  reqDoc["p_lng"] = currentLng;
  reqDoc["p_speed"] = currentSpeed;
  reqDoc["p_satellites"] = currentSats;

  String payload;
  serializeJson(reqDoc, payload);

  String responseBody;
  int httpCode = sendSupabaseRequest("/rest/v1/rpc/evaluate_telemetry", "POST", payload, responseBody);

  if (httpCode >= 200 && httpCode < 300) {
    JsonDocument resDoc;
    DeserializationError err = deserializeJson(resDoc, responseBody);
    if (!err) {
      cloudOk = true;
      currentStatus = resDoc["status"] | "SAFE";
      currentAlarmLevel = resDoc["alarm_level"] | "NONE";
      currentZone = resDoc["zone_name"] | "Unknown";
      bool alertPing = resDoc["alert_ping"] | false;

      if (alertPing) {
        if (currentAlarmLevel == "RED") {
          activePingTitle = "RED ZONE ALARM!!";
        } else if (currentAlarmLevel == "ORANGE") {
          activePingTitle = "ORANGE ZONE ALERT";
        } else {
          activePingTitle = "REMOTE PING ALERT!";
        }
        pingAlertUntilMs = millis() + PING_FLASH_DURATION_MS;
        Serial.printf("[PING] %s (%s)\n", activePingTitle.c_str(), currentZone.c_str());
      }

      if (resDoc["fallback_zone"].is<JsonObject>()) {
        double fbLat = resDoc["fallback_zone"]["lat"] | fallbackLat;
        double fbLng = resDoc["fallback_zone"]["lng"] | fallbackLng;
        double fbRad = resDoc["fallback_zone"]["radius_m"] | fallbackRadiusM;
        saveFallbackToPrefs(fbLat, fbLng, fbRad);
      }

      Serial.printf("[CLOUD] %s | Zone: %s | Lat: %.5f Lng: %.5f\n",
                    currentStatus.c_str(), currentZone.c_str(),
                    currentLat, currentLng);
    } else {
      Serial.printf("[JSON] Parse error: %s\n", err.c_str());
      cloudOk = false;
      evaluateOfflineFallback();
    }
  } else {
    Serial.printf("[HTTP] POST failed, code: %d\n", httpCode);
    cloudOk = false;
    evaluateOfflineFallback();
  }
}

static void renderOled() {
  if (!hasOled) return;

  unsigned long now = millis();
  bool flashPhase = ((now / 400) % 2) == 0;

  display.clearDisplay();
  display.setTextWrap(false);

  // Full-screen Remote Ping Alert override for 5 seconds
  if (now < pingAlertUntilMs) {
    if (flashPhase) {
      display.fillScreen(SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
    } else {
      display.fillScreen(SSD1306_BLACK);
      display.setTextColor(SSD1306_WHITE);
      display.drawRect(0, 0, OLED_WIDTH, OLED_HEIGHT, SSD1306_WHITE);
    }
    display.setTextSize(1);
    int16_t titleX = max(0, (OLED_WIDTH - static_cast<int>(activePingTitle.length() * 6)) / 2);
    display.setCursor(titleX, 16);
    display.println(activePingTitle);
    String subLine = currentZone.substring(0, min(21, static_cast<int>(currentZone.length())));
    int16_t subX = max(0, (OLED_WIDTH - static_cast<int>(subLine.length() * 6)) / 2);
    display.setCursor(subX, 34);
    display.println(subLine);
    display.display();
    return;
  }

  display.setTextColor(SSD1306_WHITE);
  display.setTextSize(1);

  // Row 1: Top bar -> WIFI:OK CLD:OK SAT:08
  bool wifiOk = (WiFi.status() == WL_CONNECTED);
  char topBar[24];
  if (wifiOk) {
    snprintf(topBar, sizeof(topBar), "WIFI:OK %s SAT:%02d",
             cloudOk ? "CLD:OK" : "CLD:NO", currentSats);
  } else {
    snprintf(topBar, sizeof(topBar), "WIFI:NO OFFLIN SAT:%02d", currentSats);
  }
  display.setCursor(0, 0);
  display.print(topBar);
  display.drawLine(0, 10, OLED_WIDTH, 10, SSD1306_WHITE);

  // Row 2: Coordinates or No-Fix indicator
  if (!hasRealFix) {
    display.setCursor(0, 13);
    display.printf("NO GPS FIX (SATS: %d)", currentSats);
    display.setCursor(0, 22);
    if (SIMULATE_GPS_IF_NO_FIX) {
      display.printf("SIM:%.4f,%.4f", currentLat, currentLng);
    } else {
      display.print("Need open sky view");
    }
  } else {
    display.setCursor(0, 13);
    display.printf("LAT: %.5f", currentLat);
    display.setCursor(0, 22);
    display.printf("LNG: %.5f", currentLng);
  }

  // Row 3: Big status banner
  bool isBreach = (currentStatus == "BREACH" || currentStatus == "LOCAL BREACH");
  if (isBreach) {
    if (flashPhase) {
      display.fillRect(0, 32, OLED_WIDTH, 20, SSD1306_WHITE);
      display.setTextColor(SSD1306_BLACK);
    } else {
      display.drawRect(0, 32, OLED_WIDTH, 20, SSD1306_WHITE);
      display.setTextColor(SSD1306_WHITE);
    }
    display.setTextSize(1);
    const char *label = "[ !! BREACH !! ]";
    if (currentStatus == "LOCAL BREACH") {
      label = "[ LOCAL BREACH ]";
    } else if (currentAlarmLevel == "RED") {
      label = "[ !! RED ALARM !! ]";
    } else if (currentAlarmLevel == "ORANGE") {
      label = "[ ORANGE ALERT ]";
    }
    int16_t xPos = max(0, (OLED_WIDTH - static_cast<int>(strlen(label) * 6)) / 2);
    display.setCursor(xPos, 38);
    display.print(label);
    display.setTextColor(SSD1306_WHITE);
  } else if (currentStatus == "NO FIX") {
    display.drawRect(0, 32, OLED_WIDTH, 20, SSD1306_WHITE);
    display.setTextSize(2);
    display.setCursor(4, 35);
    display.print("[ NO FIX ]");
  } else {
    display.drawRect(0, 32, OLED_WIDTH, 20, SSD1306_WHITE);
    display.setTextSize(2);
    display.setCursor(16, 35);
    display.print("[ SAFE ]");
  }

  // Row 4: Zone Name
  display.setTextSize(1);
  display.setCursor(0, 55);
  String zoneLine = "Zone: " + currentZone;
  if (zoneLine.length() > 21) {
    zoneLine = zoneLine.substring(0, 21);
  }
  display.print(zoneLine);

  display.display();
}

void setup() {
  Serial.begin(115200);
  delay(200);
  Serial.println("\n=== GeoSentinel ESP32 Tracker Booting ===");

  loadFallbackFromPrefs();

  Wire.begin(OLED_SDA_PIN, OLED_SCL_PIN);
  if (display.begin(SSD1306_SWITCHCAPVCC, OLED_I2C_ADDR)) {
    hasOled = true;
    display.clearDisplay();
    display.setTextSize(1);
    display.setTextColor(SSD1306_WHITE);
    display.setCursor(12, 24);
    display.println("GeoSentinel Booting");
    display.display();
  } else {
    Serial.println("[OLED] SSD1306 not detected at 0x3C.");
  }

  gpsSerial.setRxBufferSize(GPS_UART_RX_BUFFER_SIZE);
  gpsSerial.begin(GPS_BAUD, SERIAL_8N1, GPS_RX_PIN, GPS_TX_PIN);

  WiFi.persistent(false);
  WiFi.mode(WIFI_STA);
  WiFi.setSleep(false);
  WiFi.setAutoReconnect(true);
  maintainWifiNonBlocking();
}

void loop() {
  maintainWifiNonBlocking();
  updateGpsReading();

  unsigned long now = millis();

  if (now - lastTelemetryMs >= TELEMETRY_INTERVAL_MS) {
    lastTelemetryMs = now;
    simTick++;
    postTelemetry();
  }

  if (now - lastOledDrawMs >= OLED_REFRESH_INTERVAL_MS) {
    lastOledDrawMs = now;
    renderOled();
  }
}
