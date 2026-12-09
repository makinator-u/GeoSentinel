#pragma once

// NEO-6M GPS Module (UART2)
#define GPS_RX_PIN 16
#define GPS_TX_PIN 17
#define GPS_BAUD 9600
#define GPS_UART_RX_BUFFER_SIZE 2048
#define GPS_FIX_MAX_AGE_MS 5000

// 0.96" I2C OLED Display (SSD1306 128x64)
#define OLED_WIDTH 128
#define OLED_HEIGHT 64
#define OLED_SDA_PIN 21
#define OLED_SCL_PIN 22
#define OLED_I2C_ADDR 0x3C

// Telemetry & Connectivity Timings (ms)
#define TELEMETRY_INTERVAL_MS 4000
#define WIFI_RECONNECT_INTERVAL_MS 10000
#define OLED_REFRESH_INTERVAL_MS 250
#define PING_FLASH_DURATION_MS 5000
#define HTTP_TIMEOUT_MS 10000

// Standalone tracker mode: require real NEO-6M GPS fixes.
// Set to true only for indoor desk testing without sky view.
#define SIMULATE_GPS_IF_NO_FIX false

// Default KJSIT Somaiya Ayurvihar fallback geofence (synced dynamically from cloud when online)
#define DEFAULT_FALLBACK_LAT 19.045760
#define DEFAULT_FALLBACK_LNG 72.870870
#define DEFAULT_FALLBACK_RADIUS_M 150.0
