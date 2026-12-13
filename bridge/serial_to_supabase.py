#!/usr/bin/env python3
"""
USB Serial -> Supabase Cloud Bridge (Predictive Equipment Failure System Based on Internet of Things)
Reads real ESP32 telemetry lines over USB Serial (115200 baud) and forwards
them to Supabase REST (/rest/v1/pef_telemetry_readings) while also polling
remote commands (/rest/v1/pef_device_commands).

Supports BOTH:
  1) JSON lines emitted by esp32/predictive_equipment_failure_cloud.ino
  2) Legacy human-readable lines emitted by predictive_equipment_failure.ino:
     "Temp: 30.62 C  |  Current: 0.31 A (ADC: 1663 mV)  |  Relay: ON   |  Status: NORMAL"

Never fabricates or simulates sensor values.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import signal
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Any, Dict, Optional

TEMP_WARN_C = 34.0
TEMP_FAULT_C = 40.0
CURR_WARN_A = 1.50
CURR_FAULT_A = 2.20

VALID_STATUSES = {
    "NORMAL",
    "WARNING",
    "FAULT_TEMP",
    "FAULT_CURR",
    "FAULT_BOTH",
    "SENSOR_ERR",
}

LEGACY_LINE_RE = re.compile(
    r"Temp:\s*(?P<temp>ERR\(-?\d+\)|-?\d+(?:\.\d+)?)\s*(?:C|°C)?\s*\|\s*"
    r"Current:\s*(?P<curr>-?\d+(?:\.\d+)?)\s*A\s*\(ADC:\s*(?P<adc>\d+)\s*mV\)\s*\|\s*"
    r"Relay:\s*(?P<relay>ON|OFF)\s*\|\s*"
    r"Status:\s*(?P<status>.+?)\s*$",
    re.IGNORECASE,
)


def load_env_local(env_path: Path) -> Dict[str, str]:
    values: Dict[str, str] = {}
    if not env_path.exists():
        return values
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        k = k.strip()
        v = v.strip().strip('"').strip("'")
        values[k] = v
    return values


def compute_health_score(
    temp_c: Optional[float], current_a: Optional[float], latch_tripped: bool
) -> int:
    penalty = 0.0
    if temp_c is None:
        penalty += 45.0
    elif temp_c >= TEMP_FAULT_C:
        penalty += 65.0
    elif temp_c >= TEMP_WARN_C:
        penalty += 20.0 + ((temp_c - TEMP_WARN_C) / (TEMP_FAULT_C - TEMP_WARN_C)) * 35.0
    elif temp_c > 28.0:
        penalty += ((temp_c - 28.0) / (TEMP_WARN_C - 28.0)) * 20.0

    abs_curr = abs(current_a) if current_a is not None else 0.0
    if abs_curr >= CURR_FAULT_A:
        penalty += 65.0
    elif abs_curr >= CURR_WARN_A:
        penalty += 15.0 + ((abs_curr - CURR_WARN_A) / (CURR_FAULT_A - CURR_WARN_A)) * 30.0
    elif abs_curr > 0.50:
        penalty += ((abs_curr - 0.50) / (CURR_WARN_A - 0.50)) * 15.0

    score = int(round(100.0 - penalty))
    if latch_tripped and score > 25:
        score = 25
    return max(0, min(100, score))


def is_valid_temp_c(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if -50.0 < num < 125.0:
        return num
    return None


def safe_float(val: Any) -> Optional[float]:
    if val is None or val == "":
        return None
    try:
        return float(val)
    except (TypeError, ValueError):
        return None


def normalize_status(
    raw_status: str,
    temp_c: Optional[float],
    current_a: Optional[float],
    latch_tripped: bool = False,
) -> str:
    upper = raw_status.strip().upper()
    temp_fault = temp_c is not None and temp_c >= TEMP_FAULT_C
    curr_fault = current_a is not None and abs(current_a) >= CURR_FAULT_A
    temp_warn = temp_c is not None and temp_c >= TEMP_WARN_C
    curr_warn = current_a is not None and abs(current_a) >= CURR_WARN_A

    if temp_c is None and upper in ("NORMAL", "SENSOR_ERR"):
        return "FAULT_CURR" if curr_fault else "SENSOR_ERR"

    if upper in VALID_STATUSES:
        return upper

    if "FAULT" in upper or "CUTOFF" in upper or latch_tripped or temp_fault or curr_fault:
        if temp_fault and curr_fault:
            return "FAULT_BOTH"
        if temp_fault:
            return "FAULT_TEMP"
        if curr_fault:
            return "FAULT_CURR"
        return "FAULT_BOTH"

    if temp_c is None or "ERR" in upper:
        return "SENSOR_ERR"
    if "WARN" in upper or temp_warn or curr_warn:
        return "WARNING"
    return "NORMAL"


def parse_telemetry_line(
    line: str, default_device_id: str, source: str
) -> Optional[Dict[str, Any]]:
    text = line.strip()
    if not text:
        return None

    # 1. Machine-readable JSON format
    if text.startswith("{") and text.endswith("}"):
        try:
            obj = json.loads(text)
        except json.JSONDecodeError:
            return None
        if not isinstance(obj, dict):
            return None
        if not any(k in obj for k in ("temp_c", "current_a", "status", "relay_on")):
            return None

        temp_c = is_valid_temp_c(obj.get("temp_c"))
        current_a = safe_float(obj.get("current_a"))
        adc_val = safe_float(obj.get("adc_mv"))
        adc_mv = int(round(adc_val)) if adc_val is not None else None
        zero_mv = safe_float(obj.get("zero_mv"))

        raw_status = str(obj.get("status") or "")
        temp_fault = temp_c is not None and temp_c >= TEMP_FAULT_C
        curr_fault = current_a is not None and abs(current_a) >= CURR_FAULT_A

        if "relay_on" in obj:
            raw_relay = obj.get("relay_on")
            if isinstance(raw_relay, bool):
                relay_on = raw_relay
            else:
                relay_on = str(raw_relay).strip().upper() == "ON"
        else:
            relay_on = not (
                bool(obj.get("latch_tripped", False))
                or temp_fault
                or curr_fault
                or "FAULT" in raw_status.upper()
                or "CUTOFF" in raw_status.upper()
            )

        if "latch_tripped" in obj:
            latch_tripped = bool(obj.get("latch_tripped"))
        else:
            latch_tripped = (
                "FAULT" in raw_status.upper()
                or "CUTOFF" in raw_status.upper()
                or (not relay_on and (temp_fault or curr_fault))
            )

        status = normalize_status(raw_status, temp_c, current_a, latch_tripped)
        buzzer_active = (
            bool(obj.get("buzzer_active"))
            if "buzzer_active" in obj
            else (latch_tripped or status == "WARNING")
        )

        health_val = safe_float(obj.get("health_score"))
        health_score = (
            int(round(health_val))
            if health_val is not None and 0 <= health_val <= 100
            else compute_health_score(temp_c, current_a, latch_tripped)
        )

        rssi_val = safe_float(obj.get("wifi_rssi"))
        wifi_rssi = int(round(rssi_val)) if rssi_val is not None and rssi_val != 0 else None

        return {
            "device_id": str(obj.get("device_id") or default_device_id),
            "temp_c": round(temp_c, 2) if temp_c is not None else None,
            "current_a": round(current_a, 2) if current_a is not None else 0.0,
            "adc_mv": adc_mv,
            "zero_mv": round(zero_mv, 1) if zero_mv is not None else None,
            "relay_on": relay_on,
            "buzzer_active": buzzer_active,
            "latch_tripped": latch_tripped,
            "status": status,
            "health_score": max(0, min(100, health_score)),
            "wifi_rssi": wifi_rssi,
            "connection_source": source,
        }

    # 2. Legacy formatted serial line fallback
    m = LEGACY_LINE_RE.match(text)
    if not m:
        return None

    temp_raw = m.group("temp").strip()
    temp_c = None if temp_raw.upper().startswith("ERR") else float(temp_raw)
    current_a = float(m.group("curr"))
    adc_mv = int(m.group("adc"))
    relay_on = m.group("relay").upper() == "ON"
    raw_status = m.group("status").strip()
    status = normalize_status(raw_status, temp_c, current_a)
    latch_tripped = status.startswith("FAULT") or "CUTOFF" in raw_status.upper()
    buzzer_active = latch_tripped or status == "WARNING"

    return {
        "device_id": default_device_id,
        "temp_c": round(temp_c, 2) if temp_c is not None else None,
        "current_a": round(current_a, 2),
        "adc_mv": adc_mv,
        "zero_mv": None,
        "relay_on": relay_on,
        "buzzer_active": buzzer_active,
        "latch_tripped": latch_tripped,
        "status": status,
        "health_score": compute_health_score(temp_c, current_a, latch_tripped),
        "wifi_rssi": None,
        "connection_source": source,
    }


class SupabaseRestClient:
    def __init__(self, base_url: str, api_key: str) -> None:
        self.base_url = base_url.rstrip("/")
        self.api_key = api_key

    def request(
        self,
        method: str,
        path: str,
        payload: Optional[Any] = None,
        prefer: str = "return=minimal",
    ) -> Any:
        url = f"{self.base_url}{path}"
        headers = {
            "apikey": self.api_key,
            "Authorization": f"Bearer {self.api_key}",
            "Content-Type": "application/json",
        }
        if prefer and method in ("POST", "PATCH"):
            headers["Prefer"] = prefer

        data = json.dumps(payload).encode("utf-8") if payload is not None else None
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        with urllib.request.urlopen(req, timeout=8) as resp:
            raw = resp.read().decode("utf-8").strip()
            if not raw:
                return None
            return json.loads(raw)

    def post_telemetry(self, reading: Dict[str, Any]) -> None:
        self.request("POST", "/rest/v1/pef_telemetry_readings", reading)

    def transition_state(
        self, device_id: str, new_state: str, source: str, reason: str
    ) -> None:
        self.request(
            "POST",
            "/rest/v1/rpc/transition_device_connection_state",
            {
                "p_device_id": device_id,
                "p_new_state": new_state,
                "p_source": source,
                "p_reason": reason,
            },
            prefer="return=representation",
        )

    def fetch_pending_commands(self, device_id: str) -> list[Dict[str, Any]]:
        path = (
            f"/rest/v1/pef_device_commands?"
            f"device_id=eq.{device_id}&status=eq.PENDING&order=created_at.asc&limit=5"
        )
        res = self.request("GET", path, prefer="")
        return res if isinstance(res, list) else []

    def ack_command(self, cmd_id: int, status: str) -> None:
        self.request(
            "PATCH",
            f"/rest/v1/pef_device_commands?id=eq.{cmd_id}",
            {"status": status},
        )


def detect_esp32_port() -> Optional[str]:
    try:
        import serial.tools.list_ports
    except ImportError:
        return None

    ports = list(serial.tools.list_ports.comports())
    preferred_keywords = ("CP210", "CH340", "CH910", "UART", "ESP32", "USB-SERIAL", "SILABS")
    for p in ports:
        desc = f"{p.description} {p.manufacturer or ''} {p.hwid}".upper()
        if any(k in desc for k in preferred_keywords):
            return p.device
    return ports[0].device if ports else None


def map_command_to_serial(command: str) -> str:
    mapping = {
        "RESET_LATCH": "RESET_LATCH\n",
        "RELAY_OFF": "RELAY_OFF\n",
        "RELAY_ON": "RELAY_ON\n",
        "PING": "PING\n",
    }
    return mapping.get(command, "")


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Forward real ESP32 USB Serial telemetry to Supabase Cloud."
    )
    parser.add_argument("--port", help="Serial port (e.g. COM3 or /dev/ttyUSB0)")
    parser.add_argument("--auto", action="store_true", help="Auto-detect ESP32 USB COM port")
    parser.add_argument("--baud", type=int, default=115200, help="Baud rate (default 115200)")
    parser.add_argument("--device-id", default="esp32-motor-node-01", help="Target device_id")
    parser.add_argument("--interval", type=float, default=2.0, help="Upload interval seconds")
    parser.add_argument("--url", help="Supabase URL (defaults to .env.local)")
    parser.add_argument("--key", help="Supabase publishable/anon key (defaults to .env.local)")
    parser.add_argument("--stdin", action="store_true", help="Read lines from stdin instead of COM port")
    args = parser.parse_args()

    env_file = Path(__file__).resolve().parent.parent / ".env.local"
    env_vars = load_env_local(env_file)

    supabase_url = (
        args.url
        or os.environ.get("VITE_SUPABASE_URL")
        or env_vars.get("VITE_SUPABASE_URL")
        or "https://trnlmokcpwbcassdggly.supabase.co"
    )
    supabase_key = (
        args.key
        or os.environ.get("VITE_SUPABASE_ANON_KEY")
        or os.environ.get("VITE_SUPABASE_PUBLISHABLE_KEY")
        or env_vars.get("VITE_SUPABASE_ANON_KEY")
        or env_vars.get("VITE_SUPABASE_PUBLISHABLE_KEY")
    )

    if not supabase_key:
        print(
            "[ERROR] Missing Supabase publishable/anon key. Set VITE_SUPABASE_ANON_KEY in .env.local or pass --key.",
            file=sys.stderr,
        )
        return 1

    client = SupabaseRestClient(supabase_url, supabase_key)
    source_name = "USB_PYTHON_BRIDGE"
    running = True

    def handle_sig(_signum: int, _frame: Any) -> None:
        nonlocal running
        running = False

    signal.signal(signal.SIGINT, handle_sig)
    signal.signal(signal.SIGTERM, handle_sig)

    ser = None
    if not args.stdin:
        try:
            import serial  # type: ignore
        except ImportError:
            print(
                "[ERROR] pyserial is not installed. Run: pip install -r bridge/requirements.txt",
                file=sys.stderr,
            )
            return 1

        port = args.port or (detect_esp32_port() if args.auto or not args.port else None)
        if not port:
            print("[ERROR] No USB serial port found. Specify --port COMx.", file=sys.stderr)
            return 1

        print(f"[BRIDGE] Opening {port} @ {args.baud} baud for device '{args.device_id}'...")
        ser = serial.Serial(port, args.baud, timeout=0.5)
        time.sleep(0.5)

    last_upload_ts = 0.0
    last_cmd_poll_ts = 0.0
    last_signature: Optional[tuple] = None
    sent_any = False

    try:
        while running:
            raw_line = ""
            if args.stdin:
                raw_line = sys.stdin.readline()
                if raw_line == "":
                    break
            else:
                assert ser is not None
                raw_bytes = ser.readline()
                raw_line = raw_bytes.decode("utf-8", errors="replace")

            now = time.monotonic()
            parsed = parse_telemetry_line(raw_line, args.device_id, source_name)
            if parsed:
                sig = (parsed["status"], parsed["relay_on"], parsed["latch_tripped"])
                state_changed = last_signature is not None and sig != last_signature
                if state_changed or (now - last_upload_ts) >= args.interval:
                    try:
                        client.post_telemetry(parsed)
                        last_upload_ts = now
                        last_signature = sig
                        sent_any = True
                        print(
                            f"[CLOUD OK] temp={parsed['temp_c']}C curr={parsed['current_a']}A "
                            f"adc={parsed['adc_mv']}mV relay={parsed['relay_on']} status={parsed['status']}"
                        )
                    except urllib.error.URLError as exc:
                        print(f"[CLOUD WARN] Failed to push telemetry: {exc}", file=sys.stderr)
            elif raw_line.strip():
                print(f"[ESP32 LOG] {raw_line.strip()}")

            if ser is not None and (now - last_cmd_poll_ts) >= 2.0:
                last_cmd_poll_ts = now
                try:
                    for cmd_row in client.fetch_pending_commands(args.device_id):
                        cmd_id = int(cmd_row["id"])
                        cmd_name = str(cmd_row["command"])
                        serial_cmd = map_command_to_serial(cmd_name)
                        if serial_cmd:
                            ser.write(serial_cmd.encode("utf-8"))
                            ser.flush()
                            client.ack_command(cmd_id, "ACKED")
                            print(f"[CMD ACKED] {cmd_name} (id={cmd_id})")
                        else:
                            client.ack_command(cmd_id, "FAILED")
                except Exception as exc:
                    print(f"[CMD WARN] Command poll error: {exc}", file=sys.stderr)

    except Exception as exc:
        print(f"[BRIDGE ERROR] {exc}", file=sys.stderr)
    finally:
        if ser is not None and ser.is_open:
            ser.close()
        if sent_any:
            try:
                client.transition_state(
                    args.device_id,
                    "DISCONNECTED",
                    source_name,
                    "USB Serial bridge stopped or hardware disconnected",
                )
                print(f"[BRIDGE] Device '{args.device_id}' transitioned to DISCONNECTED.")
            except Exception as exc:
                print(f"[BRIDGE WARN] Could not record DISCONNECTED event: {exc}", file=sys.stderr)

    return 0


if __name__ == "__main__":
    raise SystemExit(main())
