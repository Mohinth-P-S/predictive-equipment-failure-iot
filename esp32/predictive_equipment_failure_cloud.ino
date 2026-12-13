/*
  Predictive Equipment Failure System ("Sense. Predict. Prevent.")
  Cloud + Local LAN + USB Web Serial Production Firmware (ESP32 WROOM-32)
  Institution: Chennai Institute of Technology (HS6103 Design Thinking)

  Exact Hardware Pinout:
    - DS18B20 Temperature Probe : GPIO 4  (D4)  + 4.7k/2.2k pull-up to 3.3V
    - ACS712 Hall Current Sensor: GPIO 34 (D34) via 1.2k / 2.2k voltage divider (ADC1)
    - Green Status LED          : GPIO 18 (D18) via 220 ohm resistor
    - Yellow Warning LED        : GPIO 19 (D19) via 220 ohm resistor
    - Red Fault LED             : GPIO 21 (D21) via 220 ohm resistor
    - Active 5V Piezo Buzzer    : GPIO 22 (D22)
    - Active-LOW 5V Relay       : GPIO 26 (D26) (LOW = Relay ON, HIGH = Relay OFF; VCC = VIN 5V)
    - Manual Reset Push Button  : GPIO 27 (D27) (INPUT_PULLUP to GND)

  Required Arduino Libraries (install via Arduino IDE Library Manager):
    1. OneWire (by Paul Stoffregen)
    2. DallasTemperature (by Miles Burton)
    3. ArduinoJson (by Benoit Blanchon, v7.x or v6.x)

  Connectivity Paths Supported Simultaneously:
    1. Cloud Sync (HTTPS REST to Supabase every 2s + remote command polling)
    2. Local Wi-Fi CORS API (GET /api/status, POST /api/reset, POST /api/relay)
    3. USB Serial 115200 baud (emits machine-readable JSON lines for Chrome Web Serial & Python bridge)
*/

#include <WiFi.h>
#include <WebServer.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <OneWire.h>
#include <DallasTemperature.h>
#include <ArduinoJson.h>
#include <math.h>

// ================= USER WI-FI & SUPABASE CONFIGURATION =================
const char* WIFI_SSID              = "YOUR_WIFI_SSID";
const char* WIFI_PASSWORD          = "YOUR_WIFI_PASSWORD";

const char* SUPABASE_URL           = "https://trnlmokcpwbcassdggly.supabase.co";
// Safe public/publishable key for project trnlmokcpwbcassdggly (NEVER embed service_role!)
const char* SUPABASE_PUBLISHABLE_KEY = "sb_publishable_QAPEqJjAuVfB70VnzgS6kw_dy5G5J2e";

const char* DEVICE_ID              = "esp32-motor-node-01";
const char* DEVICE_NAME            = "ESP32 Motor Node 01";
const char* FIRMWARE_VERSION       = "v2.0.0-cloud";

// ================= EXACT PIN ASSIGNMENT =================
#define PIN_TEMP        4     // D4  - DS18B20 Data (+ pull-up to 3.3V)
#define PIN_CURR        34    // D34 - ACS712 OUT via 1.2k / 2.2k divider (ADC1)
#define PIN_LED_GREEN   18    // D18 - Green LED (Normal Operation)
#define PIN_LED_YELLOW  19    // D19 - Yellow LED (Warning Alert)
#define PIN_LED_RED     21    // D21 - Red LED (Fault / Cutoff)
#define PIN_BUZZER      22    // D22 - 5V Active Buzzer (+)
#define PIN_RELAY       26    // D26 - Active-LOW 5V Relay IN (LOW=ON, HIGH=OFF)
#define PIN_BTN         27    // D27 - Manual Reset Push Button (INPUT_PULLUP)

#define RELAY_ACTIVE_LOW true

// ================= SIGNAL CONDITIONING & SENSOR SCALING =================
// Voltage divider: R1 = 1.2k ohm (top), R2 = 2.2k ohm (to GND)
// V_sensor = V_adc * (1.2 + 2.2) / 2.2 = V_adc * 1.54545
const float DIVIDER_SCALE    = 1.54545f;
// Hardware sensitivity: ACS712-05B (5A) = 185.0f mV/A; ACS712-20A = 100.0f mV/A.
// Set to 100.0f if using 20A module, or 185.0f for the kit's 5A ACS712-05B module.
const float SENSITIVITY_MV_A = 185.0f;

// ================= SAFETY THRESHOLDS =================
const float TEMP_WARN_C      = 34.0f;
const float TEMP_FAULT_C     = 40.0f;
const float CURR_WARN_A      = 1.50f;
const float CURR_FAULT_A     = 2.20f;

// ================= TIMING INTERVALS =================
const unsigned long SENSOR_INTERVAL_MS   = 1000;
const unsigned long CLOUD_INTERVAL_MS    = 2000;
const unsigned long CMD_POLL_INTERVAL_MS = 2500;
const unsigned long WIFI_RETRY_MS        = 15000;
const unsigned long BTN_DEBOUNCE_MS      = 40;

// ================= GLOBALS =================
OneWire oneWire(PIN_TEMP);
DallasTemperature sensors(&oneWire);
WebServer server(80);

float zeroSensorMv      = 2500.0f;
float lastTempC         = NAN;
bool  lastTempOk        = false;
float lastCurrentA      = 0.0f;
int   lastAdcMv         = 0;
int   lastHealthScore   = 100;

bool  relayState        = false;
bool  buzzerActive      = false;
bool  faultLatched      = false;
bool  latchedTempFault  = false;
bool  latchedCurrFault  = false;
bool  manualOverride    = false;
String currentStatus    = "NORMAL";

bool  ledGreenOn        = false;
bool  ledYellowOn       = false;
bool  ledRedOn          = false;

bool  cloudMetadataSynced = false;
unsigned long lastSensorMs    = 0;
unsigned long lastCloudMs     = 0;
unsigned long lastCmdPollMs   = 0;
unsigned long lastWifiRetryMs = 0;
unsigned long buzzerPulseOffMs = 0;

int lastRawBtn          = HIGH;
int stableBtnState      = HIGH;
unsigned long lastBtnEdgeMs = 0;

String serialRxBuffer   = "";

// ================= HARDWARE CONTROL HELPERS =================
void setRelay(bool turnOn) {
  relayState = turnOn;
  if (RELAY_ACTIVE_LOW) {
    digitalWrite(PIN_RELAY, turnOn ? LOW : HIGH);
  } else {
    digitalWrite(PIN_RELAY, turnOn ? HIGH : LOW);
  }
}

void setStatusLEDs(bool g, bool y, bool r) {
  ledGreenOn = g;
  ledYellowOn = y;
  ledRedOn = r;
  digitalWrite(PIN_LED_GREEN,  g ? HIGH : LOW);
  digitalWrite(PIN_LED_YELLOW, y ? HIGH : LOW);
  digitalWrite(PIN_LED_RED,    r ? HIGH : LOW);
}

void setBuzzer(bool active) {
  buzzerActive = active;
  digitalWrite(PIN_BUZZER, active ? HIGH : LOW);
}

float readSensorMilliVolts(int samples = 50) {
  uint32_t sumMv = 0;
  for (int i = 0; i < samples; i++) {
    sumMv += analogReadMilliVolts(PIN_CURR);
    delay(1);
  }
  float adcMv = (float)sumMv / samples;
  lastAdcMv = (int)roundf(adcMv);
  return adcMv * DIVIDER_SCALE;
}

void calibrateCurrentZero() {
  Serial.println("[CAL] Calibrating ACS712 0A baseline (motor OFF)...");
  zeroSensorMv = readSensorMilliVolts(100);
  Serial.printf("[CAL] Zero baseline = %.1f mV (ADC pin = %d mV)\n", zeroSensorMv, lastAdcMv);
}

int computeHealthScore(bool tempOk, float tempC, float currentA, bool latched) {
  float penalty = 0.0f;
  float absCurr = fabsf(currentA);

  if (!tempOk) {
    penalty += 45.0f;
  } else if (tempC >= TEMP_FAULT_C) {
    penalty += 65.0f;
  } else if (tempC >= TEMP_WARN_C) {
    float frac = (tempC - TEMP_WARN_C) / (TEMP_FAULT_C - TEMP_WARN_C);
    penalty += 20.0f + frac * 35.0f;
  } else if (tempC > 28.0f) {
    float frac = (tempC - 28.0f) / (TEMP_WARN_C - 28.0f);
    penalty += frac * 20.0f;
  }

  if (absCurr >= CURR_FAULT_A) {
    penalty += 65.0f;
  } else if (absCurr >= CURR_WARN_A) {
    float frac = (absCurr - CURR_WARN_A) / (CURR_FAULT_A - CURR_WARN_A);
    penalty += 15.0f + frac * 30.0f;
  } else if (absCurr > 0.50f) {
    float frac = (absCurr - 0.50f) / (CURR_WARN_A - 0.50f);
    penalty += frac * 15.0f;
  }

  int score = (int)roundf(100.0f - penalty);
  if (latched && score > 25) {
    score = 25;
  }
  if (score < 0) score = 0;
  if (score > 100) score = 100;
  return score;
}

void evaluateProtectionAndOutputs() {
  bool tempFaultNow = lastTempOk && (lastTempC >= TEMP_FAULT_C);
  bool currFaultNow = fabsf(lastCurrentA) >= CURR_FAULT_A;
  bool tempWarnNow  = lastTempOk && (lastTempC >= TEMP_WARN_C);
  bool currWarnNow  = fabsf(lastCurrentA) >= CURR_WARN_A;

  if (!manualOverride) {
    if (tempFaultNow) {
      faultLatched = true;
      latchedTempFault = true;
    }
    if (currFaultNow) {
      faultLatched = true;
      latchedCurrFault = true;
    }

    if (faultLatched) {
      if (latchedTempFault && latchedCurrFault) currentStatus = "FAULT_BOTH";
      else if (latchedTempFault) currentStatus = "FAULT_TEMP";
      else if (latchedCurrFault) currentStatus = "FAULT_CURR";
      else currentStatus = "FAULT_BOTH";

      setRelay(false);
      setStatusLEDs(false, false, true);
      setBuzzer(true);
      buzzerPulseOffMs = 0;
    } else if (!lastTempOk) {
      currentStatus = "SENSOR_ERR";
      setRelay(true);
      setStatusLEDs(false, true, false);
      setBuzzer(false);
    } else if (tempWarnNow || currWarnNow) {
      currentStatus = "WARNING";
      setRelay(true);
      setStatusLEDs(false, true, false);
      setBuzzer(true);
      buzzerPulseOffMs = millis() + 90;
    } else {
      currentStatus = "NORMAL";
      setRelay(true);
      setStatusLEDs(true, false, false);
      setBuzzer(false);
    }
  } else {
    // Manual override keeps deterministic safety enum for DB CHECK constraint
    if (tempFaultNow && currFaultNow) currentStatus = "FAULT_BOTH";
    else if (tempFaultNow) currentStatus = "FAULT_TEMP";
    else if (currFaultNow) currentStatus = "FAULT_CURR";
    else if (!lastTempOk) currentStatus = "SENSOR_ERR";
    else if (tempWarnNow || currWarnNow) currentStatus = "WARNING";
    else currentStatus = "NORMAL";

    setStatusLEDs(!relayState ? false : true, manualOverride, faultLatched);
  }

  lastHealthScore = computeHealthScore(lastTempOk, lastTempC, lastCurrentA, faultLatched);
}

void performLatchReset() {
  faultLatched = false;
  latchedTempFault = false;
  latchedCurrFault = false;
  manualOverride = false;
  setBuzzer(false);
  buzzerPulseOffMs = 0;
  setRelay(true);
  evaluateProtectionAndOutputs();
  Serial.println("[ACTION] Fault latch reset -> AUTO protection mode, Relay ON");
}

// ================= JSON PAYLOAD BUILDER =================
String buildTelemetryJson(const char* sourceLabel, bool includeMetadata) {
  JsonDocument doc;
  doc["device_id"] = DEVICE_ID;
  if (lastTempOk) {
    doc["temp_c"] = roundf(lastTempC * 100.0f) / 100.0f;
  } else {
    doc["temp_c"] = nullptr;
  }
  doc["current_a"] = roundf(lastCurrentA * 100.0f) / 100.0f;
  doc["adc_mv"] = lastAdcMv;
  doc["zero_mv"] = roundf(zeroSensorMv * 10.0f) / 10.0f;
  doc["relay_on"] = relayState;
  doc["buzzer_active"] = buzzerActive;
  doc["latch_tripped"] = faultLatched;
  doc["status"] = currentStatus;
  doc["health_score"] = lastHealthScore;
  doc["wifi_rssi"] = (WiFi.status() == WL_CONNECTED) ? WiFi.RSSI() : 0;
  doc["connection_source"] = sourceLabel;

  if (includeMetadata) {
    doc["device_name"] = DEVICE_NAME;
    doc["firmware_version"] = FIRMWARE_VERSION;
    doc["manual_override"] = manualOverride;
    doc["ip_address"] = (WiFi.status() == WL_CONNECTED) ? WiFi.localIP().toString() : "";
    doc["uptime_ms"] = millis();

    JsonObject leds = doc["leds"].to<JsonObject>();
    leds["green"] = ledGreenOn;
    leds["yellow"] = ledYellowOn;
    leds["red"] = ledRedOn;

    JsonObject thresholds = doc["thresholds"].to<JsonObject>();
    thresholds["temp_warn_c"] = TEMP_WARN_C;
    thresholds["temp_fault_c"] = TEMP_FAULT_C;
    thresholds["curr_warn_a"] = CURR_WARN_A;
    thresholds["curr_fault_a"] = CURR_FAULT_A;
  }

  String out;
  serializeJson(doc, out);
  return out;
}

// ================= LOCAL CORS HTTP SERVER (PORT 80) =================
void sendCorsHeaders() {
  server.sendHeader("Access-Control-Allow-Origin", "*");
  server.sendHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  server.sendHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, apikey");
  server.sendHeader("Access-Control-Allow-Private-Network", "true");
  server.sendHeader("Cache-Control", "no-store");
}

void handleOptionsPreflight() {
  sendCorsHeaders();
  server.send(204, "text/plain", "");
}

void handleApiStatus() {
  sendCorsHeaders();
  server.send(200, "application/json", buildTelemetryJson("DIRECT_LAN", true));
}

void handleApiReset() {
  sendCorsHeaders();
  performLatchReset();
  server.send(200, "application/json", buildTelemetryJson("DIRECT_LAN", true));
}

void handleApiRelay() {
  sendCorsHeaders();
  String body = server.hasArg("plain") ? server.arg("plain") : "";
  String desired = server.hasArg("state") ? server.arg("state") : "";

  bool hasRelayBool = false;
  bool relayBoolVal = false;

  if (body.length() > 0) {
    JsonDocument reqDoc;
    DeserializationError err = deserializeJson(reqDoc, body);
    if (!err) {
      if (reqDoc["state"].is<const char*>()) {
        desired = reqDoc["state"].as<String>();
      } else if (reqDoc["relay_on"].is<bool>()) {
        hasRelayBool = true;
        relayBoolVal = reqDoc["relay_on"].as<bool>();
      }
    }
  }

  desired.toUpperCase();
  if (desired == "AUTO") {
    performLatchReset();
    server.send(200, "application/json", buildTelemetryJson("DIRECT_LAN", true));
    return;
  }

  if (desired == "ON" || (hasRelayBool && relayBoolVal)) {
    if (faultLatched) {
      server.send(409, "application/json",
        "{\"ok\":false,\"error\":\"Fault latch active. Call /api/reset or press D27 first.\"}");
      return;
    }
    manualOverride = true;
    setRelay(true);
    evaluateProtectionAndOutputs();
    server.send(200, "application/json", buildTelemetryJson("DIRECT_LAN", true));
    return;
  }

  if (desired == "OFF" || (hasRelayBool && !relayBoolVal)) {
    manualOverride = true;
    setRelay(false);
    setBuzzer(false);
    evaluateProtectionAndOutputs();
    server.send(200, "application/json", buildTelemetryJson("DIRECT_LAN", true));
    return;
  }

  server.send(400, "application/json", "{\"ok\":false,\"error\":\"Provide state ON|OFF|AUTO or relay_on boolean\"}");
}

void setupWebServer() {
  server.on("/api/status", HTTP_OPTIONS, handleOptionsPreflight);
  server.on("/api/status", HTTP_GET, handleApiStatus);

  server.on("/api/reset", HTTP_OPTIONS, handleOptionsPreflight);
  server.on("/api/reset", HTTP_POST, handleApiReset);

  server.on("/api/relay", HTTP_OPTIONS, handleOptionsPreflight);
  server.on("/api/relay", HTTP_POST, handleApiRelay);

  server.onNotFound([]() {
    if (server.method() == HTTP_OPTIONS) {
      handleOptionsPreflight();
    } else {
      sendCorsHeaders();
      server.send(404, "application/json", "{\"error\":\"Endpoint not found\"}");
    }
  });

  server.begin();
  Serial.println("[HTTP] CORS Local API active on /api/status, /api/reset, /api/relay");
}

// ================= SUPABASE REST HELPERS =================
bool hasValidSupabaseConfig() {
  String key = String(SUPABASE_PUBLISHABLE_KEY);
  return key.length() > 16 && key != "REPLACE_WITH_SUPABASE_PUBLISHABLE_KEY";
}

bool supabaseRequest(const String& method, const String& path, const String& payload, String* responseBody = nullptr) {
  if (WiFi.status() != WL_CONNECTED || !hasValidSupabaseConfig()) return false;

  WiFiClientSecure client;
  client.setInsecure();
  client.setHandshakeTimeout(6);

  HTTPClient http;
  http.setReuse(false);
  http.setTimeout(5000);

  String url = String(SUPABASE_URL) + path;
  if (!http.begin(client, url)) {
    return false;
  }

  http.addHeader("Content-Type", "application/json");
  http.addHeader("apikey", SUPABASE_PUBLISHABLE_KEY);
  http.addHeader("Authorization", String("Bearer ") + SUPABASE_PUBLISHABLE_KEY);
  if (method == "POST" || method == "PATCH") {
    http.addHeader("Prefer", "return=minimal");
  }

  int code = -1;
  if (method == "GET") code = http.GET();
  else if (method == "POST") code = http.POST(payload);
  else if (method == "PATCH") code = http.PATCH(payload);

  if (responseBody && code > 0) {
    *responseBody = http.getString();
  }

  http.end();
  client.stop();
  return (code >= 200 && code < 300);
}

void syncDeviceMetadataToSupabase() {
  if (WiFi.status() != WL_CONNECTED || !hasValidSupabaseConfig()) return;

  // Update metadata only; connection_state & pef_connection_events transitions are
  // handled atomically on telemetry insert by trg_pef_on_telemetry_insert so Wi-Fi
  // reconnects never emit duplicate CONNECTED events.
  JsonDocument devPatch;
  devPatch["connection_mode"] = "WIFI_CLOUD";
  devPatch["firmware_version"] = FIRMWARE_VERSION;
  devPatch["ip_address"] = WiFi.localIP().toString();
  String patchBody;
  serializeJson(devPatch, patchBody);

  String devPath = String("/rest/v1/pef_devices?device_id=eq.") + DEVICE_ID;
  if (supabaseRequest("PATCH", devPath, patchBody)) {
    cloudMetadataSynced = true;
    Serial.println("[CLOUD] Device metadata synced (IP + firmware)");
  }
}

void pushTelemetryToSupabase() {
  if (WiFi.status() != WL_CONNECTED || !hasValidSupabaseConfig()) return;

  if (!cloudMetadataSynced) {
    syncDeviceMetadataToSupabase();
  }

  String payload = buildTelemetryJson("WIFI_CLOUD", false);
  bool ok = supabaseRequest("POST", "/rest/v1/pef_telemetry_readings", payload);
  if (!ok) {
    Serial.println("[CLOUD] Telemetry POST failed (will retry next cycle)");
  }
}

void pollSupabaseCommands() {
  if (WiFi.status() != WL_CONNECTED || !hasValidSupabaseConfig()) return;

  String resp;
  String queryPath = String("/rest/v1/pef_device_commands?device_id=eq.") + DEVICE_ID +
                     "&status=eq.PENDING&order=created_at.asc&limit=5";
  if (!supabaseRequest("GET", queryPath, "", &resp)) return;
  if (resp.length() < 4 || resp == "[]") return;

  JsonDocument listDoc;
  DeserializationError err = deserializeJson(listDoc, resp);
  if (err || !listDoc.is<JsonArray>()) return;

  for (JsonObject cmdObj : listDoc.as<JsonArray>()) {
    long long cmdId = cmdObj["id"] | -1;
    String cmd = cmdObj["command"] | "";
    if (cmdId < 0 || cmd.length() == 0) continue;

    String ackStatus = "ACKED";
    if (cmd == "RESET_LATCH") {
      performLatchReset();
    } else if (cmd == "RELAY_OFF") {
      manualOverride = true;
      setRelay(false);
      setBuzzer(false);
      evaluateProtectionAndOutputs();
    } else if (cmd == "RELAY_ON") {
      if (faultLatched) {
        ackStatus = "FAILED";
      } else {
        manualOverride = true;
        setRelay(true);
        evaluateProtectionAndOutputs();
      }
    } else if (cmd == "PING") {
      Serial.println("[CLOUD CMD] PING acknowledged");
    } else {
      ackStatus = "FAILED";
    }

    JsonDocument ackDoc;
    ackDoc["status"] = ackStatus;
    String ackBody;
    serializeJson(ackDoc, ackBody);

    String patchCmdPath = String("/rest/v1/pef_device_commands?id=eq.") + String((long)cmdId);
    supabaseRequest("PATCH", patchCmdPath, ackBody);
  }
}

// ================= USB SERIAL COMMAND HANDLER =================
void handleSerialCommand(String line) {
  line.trim();
  if (line.length() == 0) return;

  if (line == "1" || line == "RELAY_ON") {
    if (!faultLatched) {
      manualOverride = true;
      setRelay(true);
      evaluateProtectionAndOutputs();
      Serial.println("[SERIAL CMD] Relay FORCED ON");
    } else {
      Serial.println("[SERIAL CMD] Refused RELAY_ON while faultLatched; send RESET_LATCH or 'a'");
    }
  } else if (line == "0" || line == "RELAY_OFF") {
    manualOverride = true;
    setRelay(false);
    setBuzzer(false);
    evaluateProtectionAndOutputs();
    Serial.println("[SERIAL CMD] Relay FORCED OFF");
  } else if (line == "a" || line == "r" || line == "RESET_LATCH") {
    performLatchReset();
  } else if (line == "c" || line == "CALIBRATE") {
    setRelay(false);
    delay(200);
    calibrateCurrentZero();
    if (!faultLatched) setRelay(true);
    evaluateProtectionAndOutputs();
  } else if (line == "b" || line == "BEEP") {
    setBuzzer(true);
    buzzerPulseOffMs = millis() + 150;
    Serial.println("[SERIAL CMD] Beep");
  } else if (line == "p" || line == "PING") {
    Serial.println(buildTelemetryJson("USB_WEB_SERIAL", true));
  }
}

void processSerialInput() {
  while (Serial.available()) {
    char ch = (char)Serial.read();
    if (ch == '\n' || ch == '\r') {
      if (serialRxBuffer.length() > 0) {
        handleSerialCommand(serialRxBuffer);
        serialRxBuffer = "";
      }
    } else {
      if (serialRxBuffer.length() == 0 && (ch == '1' || ch == '0' || ch == 'a' || ch == 'c' || ch == 'b' || ch == 'r' || ch == 'p')) {
        // Peek: support both single-key commands and newline-terminated strings
        delay(2);
        if (!Serial.available()) {
          handleSerialCommand(String(ch));
          continue;
        }
      }
      serialRxBuffer += ch;
      if (serialRxBuffer.length() > 128) serialRxBuffer = "";
    }
  }
}

// ================= WI-FI MANAGEMENT =================
void connectWiFiIfConfigured() {
  if (String(WIFI_SSID) == "YOUR_WIFI_SSID" || String(WIFI_SSID).length() == 0) {
    Serial.println("[WIFI] Skipped (SSID not configured; running USB Serial + standalone protection mode)");
    return;
  }

  WiFi.mode(WIFI_STA);
  WiFi.begin(WIFI_SSID, WIFI_PASSWORD);
  Serial.printf("[WIFI] Connecting to %s", WIFI_SSID);

  unsigned long startWait = millis();
  while (WiFi.status() != WL_CONNECTED && millis() - startWait < 10000) {
    delay(250);
    Serial.print(".");
  }
  Serial.println();

  if (WiFi.status() == WL_CONNECTED) {
    Serial.printf("[WIFI] Connected! IP=%s RSSI=%d dBm\n",
                  WiFi.localIP().toString().c_str(), WiFi.RSSI());
  } else {
    Serial.println("[WIFI] Initial connect timed out; will retry in background.");
  }
}

// ================= SETUP & MAIN LOOP =================
void setup() {
  Serial.begin(115200);
  delay(400);
  Serial.println("\n=== Predictive Equipment Failure System Based on Internet of Things (Cloud v2) ===");

  pinMode(PIN_LED_GREEN,  OUTPUT);
  pinMode(PIN_LED_YELLOW, OUTPUT);
  pinMode(PIN_LED_RED,    OUTPUT);
  pinMode(PIN_BUZZER,     OUTPUT);
  pinMode(PIN_RELAY,      OUTPUT);
  pinMode(PIN_BTN,        INPUT_PULLUP);

  setRelay(false);
  setStatusLEDs(false, false, false);
  setBuzzer(false);
  analogReadResolution(12);

  // Brief self-test sequence
  setStatusLEDs(true, false, false);  delay(200);
  setStatusLEDs(false, true, false);  delay(200);
  setStatusLEDs(false, false, true);  delay(200);
  setStatusLEDs(false, false, false);

  setBuzzer(true); delay(90); setBuzzer(false);

  sensors.begin();
  Serial.printf("[DS18B20] Sensors detected: %d\n", sensors.getDeviceCount());
  calibrateCurrentZero();

  connectWiFiIfConfigured();
  setupWebServer();

  setRelay(true);
  evaluateProtectionAndOutputs();
}

void loop() {
  unsigned long now = millis();

  // 1. Handle non-blocking buzzer pulse timer
  if (buzzerPulseOffMs > 0 && now >= buzzerPulseOffMs) {
    buzzerPulseOffMs = 0;
    if (!faultLatched) setBuzzer(false);
  }

  // 2. Non-blocking reset button debounce (D27)
  int reading = digitalRead(PIN_BTN);
  if (reading != lastRawBtn) {
    lastBtnEdgeMs = now;
    lastRawBtn = reading;
  }
  if ((now - lastBtnEdgeMs) >= BTN_DEBOUNCE_MS && reading != stableBtnState) {
    stableBtnState = reading;
    if (stableBtnState == LOW) {
      if (faultLatched) {
        performLatchReset();
      } else {
        manualOverride = !manualOverride;
        setRelay(!relayState);
        evaluateProtectionAndOutputs();
        Serial.printf("[BTN] Manual toggle -> Relay %s\n", relayState ? "ON" : "OFF");
      }
    }
  }

  // 3. Process local HTTP server and USB Serial commands
  server.handleClient();
  processSerialInput();

  // 4. Wi-Fi reconnect watchdog if configured
  if (String(WIFI_SSID) != "YOUR_WIFI_SSID" && String(WIFI_SSID).length() > 0) {
    if (WiFi.status() != WL_CONNECTED && (now - lastWifiRetryMs >= WIFI_RETRY_MS)) {
      lastWifiRetryMs = now;
      cloudMetadataSynced = false;
      WiFi.reconnect();
    }
  }

  // 5. Read sensors + run safety cutoff every 1000ms + emit JSON over USB Serial
  if (now - lastSensorMs >= SENSOR_INTERVAL_MS) {
    lastSensorMs = now;

    sensors.requestTemperatures();
    float t = sensors.getTempCByIndex(0);
    lastTempOk = (t != DEVICE_DISCONNECTED_C && t > -50.0f && t < 125.0f);
    lastTempC = lastTempOk ? t : NAN;

    float sensorMv = readSensorMilliVolts(50);
    float curr = (sensorMv - zeroSensorMv) / SENSITIVITY_MV_A;
    if (fabsf(curr) < 0.06f) curr = 0.0f;
    lastCurrentA = curr;

    evaluateProtectionAndOutputs();

    // Machine-readable JSON line for Chrome Web Serial & bridge/serial_to_supabase.py
    Serial.println(buildTelemetryJson("USB_WEB_SERIAL", false));
  }

  // 6. Push telemetry to Supabase REST every 2000ms
  if (now - lastCloudMs >= CLOUD_INTERVAL_MS) {
    lastCloudMs = now;
    pushTelemetryToSupabase();
  }

  // 7. Poll remote dashboard commands from Supabase every 2500ms
  if (now - lastCmdPollMs >= CMD_POLL_INTERVAL_MS) {
    lastCmdPollMs = now;
    pollSupabaseCommands();
  }
}
