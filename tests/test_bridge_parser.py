import json
import sys
from pathlib import Path

ROOT_DIR = Path(r"d:\AntiGravity\predictive-failure-web")
sys.path.insert(0, str(ROOT_DIR / "bridge"))

import serial_to_supabase as bridge  # noqa: E402


def main() -> int:
    cases = []

    def check(name, fn):
        try:
            fn()
            cases.append({"name": name, "status": "PASS"})
        except Exception as exc:
            cases.append({"name": name, "status": "FAIL", "error": str(exc)})

    check("Bridge JSON normal telemetry", lambda: _assert_json_normal())
    check("Bridge legacy FAULT (CUTOFF) line", lambda: _assert_legacy_fault())
    check("Bridge legacy ERR(-127) line", lambda: _assert_legacy_err())
    check("Bridge non-telemetry boot line ignored", lambda: _assert_ignored())
    check("Bridge JSON minimal payload without relay_on/status", lambda: _assert_minimal_json())

    passed = all(c["status"] == "PASS" for c in cases)
    print(json.dumps({"passed": passed, "cases": cases}, indent=2))
    return 0 if passed else 1


def _assert_json_normal():
    line = '{"device_id":"esp32-motor-node-01","temp_c":30.12,"current_a":0.42,"adc_mv":1663,"zero_mv":2570.1,"relay_on":true,"buzzer_active":false,"latch_tripped":false,"status":"NORMAL","health_score":96,"wifi_rssi":-58}'
    res = bridge.parse_telemetry_line(line, "esp32-motor-node-01", "USB_PYTHON_BRIDGE")
    assert res is not None
    assert res["temp_c"] == 30.12
    assert res["current_a"] == 0.42
    assert res["status"] == "NORMAL"


def _assert_legacy_fault():
    line = "Temp: 30.62 C  |  Current: 11.88 A (ADC: 1663 mV)  |  Relay: OFF  |  Status: FAULT (CUTOFF)"
    res = bridge.parse_telemetry_line(line, "esp32-motor-node-01", "USB_PYTHON_BRIDGE")
    assert res is not None, "Expected legacy line parse"
    assert res["temp_c"] == 30.62
    assert res["current_a"] == 11.88
    assert res["adc_mv"] == 1663
    assert res["relay_on"] is False
    assert res["latch_tripped"] is True
    assert res["status"] == "FAULT_CURR"


def _assert_legacy_err():
    line = "Temp: ERR(-127) |  Current: 0.00 A (ADC: 1663 mV)  |  Relay: ON   |  Status: NORMAL"
    res = bridge.parse_telemetry_line(line, "esp32-motor-node-01", "USB_PYTHON_BRIDGE")
    assert res is not None
    assert res["temp_c"] is None
    assert res["status"] == "SENSOR_ERR"


def _assert_ignored():
    assert bridge.parse_telemetry_line("[CAL] Zero baseline = 2570.1 mV", "esp32-motor-node-01", "USB_PYTHON_BRIDGE") is None
    assert bridge.parse_telemetry_line("", "esp32-motor-node-01", "USB_PYTHON_BRIDGE") is None


def _assert_minimal_json():
    line = '{"temp_c": 31.5, "current_a": 0.4}'
    res = bridge.parse_telemetry_line(line, "esp32-motor-node-01", "USB_PYTHON_BRIDGE")
    assert res is not None, "Bridge dropped valid JSON telemetry missing optional relay_on/status keys"


if __name__ == "__main__":
    raise SystemExit(main())
