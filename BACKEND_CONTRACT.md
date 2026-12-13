# Predictive Equipment Failure System Based on Internet of Things — Backend & Firmware Contract

> **Status:** LIVE & VERIFIED on Supabase project `trnlmokcpwbcassdggly` (`ap-south-1`). Zero security advisor lints. `.env.local` configured.

---

## 1. Environment Variables (`.env.local`)

Location: `d:\AntiGravity\predictive-failure-web\.env.local` (template in `.env.example`, ignored via `.gitignore`).  
**Security Rule:** Frontend and ESP32 firmware MUST ONLY ever use the public `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` / `VITE_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_...`). **NEVER** embed `service_role` keys anywhere in `.env.local`, `src/`, `dist/`, `esp32/`, or `bridge/`.

```dotenv
VITE_SUPABASE_URL=https://trnlmokcpwbcassdggly.supabase.co
VITE_SUPABASE_ANON_KEY=sb_publishable_QAPEqJjAuVfB70VnzgS6kw_dy5G5J2e
VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_QAPEqJjAuVfB70VnzgS6kw_dy5G5J2e
```

> `@frontend-dev`: You may read `import.meta.env.VITE_SUPABASE_ANON_KEY || import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY`. Both REST and Supabase Realtime (`supabase-js` v2) have been verified live against `trnlmokcpwbcassdggly` with this publishable key.

---

## 2. Supabase Cloud Database Schema (`trnlmokcpwbcassdggly`, `ap-south-1`)

Migration files (both applied & verified):
- [202612130001_pef_schema.sql](file:///d:/AntiGravity/predictive-failure-web/supabase/migrations/202612130001_pef_schema.sql)
- [202612130002_fix_rpc_ambiguity.sql](file:///d:/AntiGravity/predictive-failure-web/supabase/migrations/202612130002_fix_rpc_ambiguity.sql)

Security Advisor (`security`): `0` lints (`[]`).  
Initial DB state:
- `pef_devices`: `1` row (`esp32-motor-node-01`, `connection_state = 'NOT_CONNECTED'`, `last_seen_at = null`, `last_connected_at = null`, `last_disconnected_at = null`).
- `pef_connection_events`: `1` initial audit row (`state = 'NOT_CONNECTED'`, `source = 'SYSTEM_INIT'`, `temp_c = null`, `current_a = null`, `adc_mv = null`, `relay_on = null`, `status = null`).
- `pef_telemetry_readings`: `0` rows.
- `pef_device_commands`: `0` rows.

### 2.1 `public.pef_devices`
Tracks registered ESP32 hardware nodes and authoritative connection lifecycle state.

| Column | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `device_id` | `text` | `PRIMARY KEY` | Default seeded node: `'esp32-motor-node-01'` |
| `device_name` | `text` | nullable | `'ESP32 Motor Node 01'` |
| `equipment_type` | `text` | nullable | `'12V DC Cooling Fan / Motor Rig'` |
| `connection_state` | `text` | `NOT NULL DEFAULT 'NOT_CONNECTED' CHECK IN ('NOT_CONNECTED','CONNECTED','DISCONNECTED')` | Starts strictly `'NOT_CONNECTED'` |
| `connection_mode` | `text` | nullable | `'WIFI_CLOUD'`, `'USB_WEB_SERIAL'`, `'USB_PYTHON_BRIDGE'`, `'DIRECT_LAN'` |
| `firmware_version` | `text` | nullable | e.g. `'v2.0.0-cloud'` |
| `ip_address` | `text` | nullable | Local LAN IP when connected over Wi-Fi |
| `heartbeat_timeout_sec` | `int` | `NOT NULL DEFAULT 15 CHECK (3..3600)` | Watchdog cutoff window |
| `last_seen_at` | `timestamptz` | nullable (`NULL` on seed) | Updated automatically on telemetry insert |
| `last_connected_at` | `timestamptz` | nullable (`NULL` on seed) | Set on transition to `CONNECTED` |
| `last_disconnected_at` | `timestamptz` | nullable (`NULL` on seed) | Set on transition to `DISCONNECTED` |
| `updated_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Row modification timestamp |

### 2.2 `public.pef_connection_events`
Immutable-style audit log of every `NOT_CONNECTED`, `CONNECTED`, and `DISCONNECTED` state transition.

| Column | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `bigserial` | `PRIMARY KEY` | |
| `device_id` | `text` | `NOT NULL REFERENCES pef_devices(device_id) ON DELETE CASCADE` | |
| `state` | `text` | `NOT NULL CHECK IN ('NOT_CONNECTED','CONNECTED','DISCONNECTED')` | |
| `event_timestamp` | `timestamptz` | `NOT NULL DEFAULT now()` | Exact UTC transition timestamp |
| `source` | `text` | nullable | `'WIFI_CLOUD'`, `'USB_WEB_SERIAL'`, `'USB_PYTHON_BRIDGE'`, `'DIRECT_LAN'`, `'HEARTBEAT_WATCHDOG'` |
| `reason` | `text` | nullable | Human-readable transition cause |
| `temp_c` | `double precision` | nullable (`NULL` when offline) | Snapshot at connect; `NULL` on disconnect |
| `current_a` | `double precision` | nullable (`NULL` when offline) | Snapshot at connect; `NULL` on disconnect |
| `adc_mv` | `integer` | nullable (`NULL` when offline) | Snapshot at connect; `NULL` on disconnect |
| `relay_on` | `boolean` | nullable (`NULL` when offline) | Snapshot at connect; `NULL` on disconnect |
| `status` | `text` | nullable (`NULL` when offline) | Snapshot at connect; `NULL` on disconnect |
| `notes` | `text` | nullable | Extra diagnostics (IP, FW, last_seen_at) |

### 2.3 `public.pef_telemetry_readings`
Time-series hardware sensor samples pushed from ESP32 Wi-Fi, USB Web Serial, Direct LAN, or Python Bridge.

| Column | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `bigserial` | `PRIMARY KEY` | |
| `device_id` | `text` | `NOT NULL REFERENCES pef_devices(device_id) ON DELETE CASCADE` | |
| `recorded_at` | `timestamptz` | `NOT NULL DEFAULT now()` | Server sample timestamp |
| `temp_c` | `double precision` | nullable | `NULL` when DS18B20 returns `ERR(-127)` |
| `current_a` | `double precision` | nullable | Calibrated load current in Amps |
| `adc_mv` | `integer` | nullable | Raw ESP32 `D34` ADC pin millivolts (~1617–1663 mV at 0 A) |
| `zero_mv` | `double precision` | nullable | Calibrated sensor 0 A baseline before divider (~2500–2570 mV) |
| `relay_on` | `boolean` | `NOT NULL` | `true` = energized (`D26 LOW`), `false` = cut off (`D26 HIGH`) |
| `buzzer_active` | `boolean` | `NOT NULL` | `true` when warning pulse or fault alarm is sounding (`D22`) |
| `latch_tripped` | `boolean` | `NOT NULL` | `true` when safety cutoff latch is locked until reset |
| `status` | `text` | `NOT NULL CHECK IN ('NORMAL','WARNING','FAULT_TEMP','FAULT_CURR','FAULT_BOTH','SENSOR_ERR')` | |
| `health_score` | `integer` | `CHECK (NULL OR 0..100)` | Computed 0–100 equipment health score |
| `wifi_rssi` | `integer` | nullable | Wi-Fi signal strength in dBm (nullable over USB Serial) |
| `connection_source` | `text` | nullable | `'WIFI_CLOUD'`, `'USB_WEB_SERIAL'`, `'USB_PYTHON_BRIDGE'`, `'DIRECT_LAN'` |

### 2.4 `public.pef_device_commands`
Remote command queue processed by ESP32 Wi-Fi firmware or USB bridge/Web Serial.

| Column | Type | Constraints / Default | Notes |
| :--- | :--- | :--- | :--- |
| `id` | `bigserial` | `PRIMARY KEY` | |
| `device_id` | `text` | `NOT NULL REFERENCES pef_devices(device_id) ON DELETE CASCADE` | |
| `command` | `text` | `NOT NULL CHECK IN ('RESET_LATCH','RELAY_OFF','RELAY_ON','PING')` | |
| `status` | `text` | `NOT NULL DEFAULT 'PENDING' CHECK IN ('PENDING','ACKED','FAILED')` | |
| `created_at` | `timestamptz` | `NOT NULL DEFAULT now()` | |
| `acked_at` | `timestamptz` | nullable | Auto-stamped by DB trigger on transition to `ACKED`/`FAILED` |

---

## 3. Triggers, RPCs & Realtime

### 3.1 Automatic Telemetry Ingestion Trigger (`trg_pef_on_telemetry_insert`)
Whenever ANY client (`WIFI_CLOUD`, `USB_WEB_SERIAL`, `USB_PYTHON_BRIDGE`, `DIRECT_LAN`) inserts a row into `pef_telemetry_readings`:
1. `pef_devices.last_seen_at` is updated to `recorded_at`, `connection_mode` is updated, and `connection_state` becomes `'CONNECTED'`.
2. If the device was previously `'NOT_CONNECTED'` or `'DISCONNECTED'`, Postgres **atomically** sets `last_connected_at` and inserts ONE `'CONNECTED'` row into `pef_connection_events` containing the reading snapshot (`temp_c`, `current_a`, `adc_mv`, `relay_on`, `status`).

### 3.2 Stale Heartbeat Watchdog RPC: `mark_stale_devices_disconnected`
Frontend dashboard should invoke this every **3–5 seconds** (especially while `connection_state === 'CONNECTED'`):

```js
const { data, error } = await supabase.rpc('mark_stale_devices_disconnected', {
  p_device_id: 'esp32-motor-node-01', // or omit/null for all devices
});
```

- Atomically transitions any `CONNECTED` device whose `last_seen_at < now() - make_interval(secs => heartbeat_timeout_sec)` to `'DISCONNECTED'`, sets `last_disconnected_at = now()`, and inserts exactly ONE `'DISCONNECTED'` event in `pef_connection_events` with `NULL` sensor fields.
- Concurrent open browser tabs will NOT generate duplicate disconnect events because the `UPDATE ... WHERE connection_state = 'CONNECTED'` row lock lets only the first caller transition the row.

### 3.3 Explicit Connection Transition RPC: `transition_device_connection_state`
Use when USB Web Serial or Direct LAN disconnects intentionally on the client:

```js
await supabase.rpc('transition_device_connection_state', {
  p_device_id: 'esp32-motor-node-01',
  p_new_state: 'DISCONNECTED',
  p_source: 'USB_WEB_SERIAL',
  p_reason: 'User closed USB Web Serial connection',
});
```

### 3.4 Supabase Realtime Tables
All 4 tables are added to publication `supabase_realtime`:
- `public.pef_devices` (`UPDATE`)
- `public.pef_telemetry_readings` (`INSERT`)
- `public.pef_connection_events` (`INSERT`)
- `public.pef_device_commands` (`INSERT`, `UPDATE`)

---

## 4. Hardware Pinout, Thresholds & Health Formula

| Pin | Signal | Hardware Spec |
| :--- | :--- | :--- |
| `D4` (GPIO 4) | DS18B20 Data | Waterproof probe + 4.7k / 2.2k pull-up to `3.3V` |
| `D34` (GPIO 34) | ACS712 Analog Out | ACS712-05B (5A, `SENSITIVITY_MV_A = 185.0f`) via `1.2k` + `2.2k` voltage divider (`DIVIDER_SCALE = 1.54545f`); 0 A quiescent ADC ~1617–1663 mV |
| `D18` (GPIO 18) | Green LED | Normal status (`HIGH` = ON) via `220 Ω` |
| `D19` (GPIO 19) | Yellow LED | Warning status (`HIGH` = ON) via `220 Ω` |
| `D21` (GPIO 21) | Red LED | Fault / Latch cutoff (`HIGH` = ON) via `220 Ω` |
| `D22` (GPIO 22) | Active Buzzer | 5V piezo (`HIGH` = Sounding) |
| `D26` (GPIO 26) | 5V Relay IN | **Active-LOW** (`LOW` = Relay ON, `HIGH` = Relay OFF; coil powered from `VIN` 5V) |
| `D27` (GPIO 27) | Reset Button | `INPUT_PULLUP` to `GND`; clears `latch_tripped` |

**Thresholds:**
- `TEMP_WARN_C = 34.0` °C
- `TEMP_FAULT_C = 40.0` °C
- `CURR_WARN_A = 1.50` A
- `CURR_FAULT_A = 2.20` A

**Deterministic Health Score (0–100):**
- Temperature penalty: `0` at `<=28°C`, `0..20` linear up to `34°C`, `20..55` linear up to `40°C`, `65` at `>=40°C` (`45` if `SENSOR_ERR`).
- Current penalty: `0` at `<=0.50A`, `0..15` linear up to `1.50A`, `15..45` linear up to `2.20A`, `65` at `>=2.20A`.
- Score = `clamp(round(100 - penalty), 0, 100)`, capped at `<= 25` whenever `latch_tripped === true`.

---

## 5. Three Real ESP32 Connection Paths

### Path 1: Cloud Sync (ESP32 Wi-Fi or Python Bridge -> Supabase)
- Firmware: [predictive_equipment_failure_cloud.ino](file:///d:/AntiGravity/predictive-failure-web/esp32/predictive_equipment_failure_cloud.ino)
- Python USB Bridge: [serial_to_supabase.py](file:///d:/AntiGravity/predictive-failure-web/bridge/serial_to_supabase.py)
- Dashboard subscribes via Supabase Realtime and sends remote commands by inserting into `pef_device_commands` (`command: 'RESET_LATCH' | 'RELAY_OFF' | 'RELAY_ON' | 'PING'`).

### Path 2: Direct ESP32 Wi-Fi LAN HTTP API (`http://<esp32-ip>`)
All endpoints return CORS headers (`Access-Control-Allow-Origin: *`, `Access-Control-Allow-Private-Network: true`):
- `GET /api/status` -> Returns full JSON telemetry snapshot (`device_id`, `temp_c`, `current_a`, `adc_mv`, `zero_mv`, `relay_on`, `buzzer_active`, `latch_tripped`, `status`, `health_score`, `wifi_rssi`, `leds`, `thresholds`, `ip_address`).
- `POST /api/reset` -> Clears `faultLatched`, restores Auto Protection Mode + Relay ON, returns updated status JSON.
- `POST /api/relay` -> Body `{"state":"ON"|"OFF"|"AUTO"}` or `{"relay_on":true|false}`. Returns `409` if attempting `ON` while `latch_tripped` is active.

### Path 3: USB Web Serial (`navigator.serial` @ `115200` baud)
Frontend parser MUST support BOTH formats emitted on USB Serial:
1. **JSON line (`predictive_equipment_failure_cloud.ino`):**
   ```json
   {"device_id":"esp32-motor-node-01","temp_c":30.12,"current_a":0.42,"adc_mv":1663,"zero_mv":2570.1,"relay_on":true,"buzzer_active":false,"latch_tripped":false,"status":"NORMAL","health_score":96,"wifi_rssi":-58,"connection_source":"USB_WEB_SERIAL"}
   ```
2. **Legacy formatted text line (`predictive_equipment_failure.ino`):**
   ```text
   Temp: 30.62 C  |  Current: 11.88 A (ADC: 1663 mV)  |  Relay: OFF  |  Status: FAULT (CUTOFF)
   Temp: ERR(-127) |  Current: 0.00 A (ADC: 1663 mV)  |  Relay: ON   |  Status: NORMAL
   ```
   - Commands written back over Serial: `RESET_LATCH\n`, `RELAY_OFF\n`, `RELAY_ON\n`, `PING\n` (also compatible with legacy single chars `a`, `0`, `1`).
