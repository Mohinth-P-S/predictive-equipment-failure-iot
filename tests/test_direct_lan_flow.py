import json
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from playwright.sync_api import sync_playwright
from test_e2e_realtime_flow import RestClient, load_env, restore_clean_baseline, APP_URL, ROOT_DIR, DEVICE_ID


class MockEspState:
    def __init__(self):
        self.fault_latched = False
        self.relay_on = True
        self.temp_c = 28.9
        self.current_a = 0.55
        self.status = "NORMAL"

    def payload(self):
        return {
            "device_id": DEVICE_ID,
            "temp_c": self.temp_c,
            "current_a": self.current_a,
            "adc_mv": 1695,
            "zero_mv": 2570.0,
            "relay_on": self.relay_on,
            "buzzer_active": self.fault_latched,
            "latch_tripped": self.fault_latched,
            "status": self.status,
            "health_score": 20 if self.fault_latched else 97,
            "wifi_rssi": -54,
            "firmware_version": "v2.0.0-cloud",
            "connection_source": "DIRECT_LAN",
        }


def make_handler(state: MockEspState):
    class Handler(BaseHTTPRequestHandler):
        def _cors(self):
            self.send_header("Access-Control-Allow-Origin", "*")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
            self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, apikey")
            self.send_header("Access-Control-Allow-Private-Network", "true")
            self.send_header("Cache-Control", "no-store")

        def do_OPTIONS(self):
            self.send_response(204)
            self._cors()
            self.end_headers()

        def do_GET(self):
            if self.path == "/api/status":
                body = json.dumps(state.payload()).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self._cors()
                self.end_headers()

        def do_POST(self):
            length = int(self.headers.get("Content-Length", 0))
            _ = self.rfile.read(length) if length > 0 else b""
            if self.path == "/api/reset":
                state.fault_latched = False
                state.relay_on = True
                state.temp_c = 28.9
                state.current_a = 0.55
                state.status = "NORMAL"
                body = json.dumps(state.payload()).encode("utf-8")
                self.send_response(200)
                self._cors()
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)
            else:
                self.send_response(404)
                self._cors()
                self.end_headers()

        def log_message(self, format, *args):
            return

    return Handler


def main() -> int:
    env = load_env(ROOT_DIR / ".env.local")
    rest = RestClient(env["VITE_SUPABASE_URL"], env["VITE_SUPABASE_ANON_KEY"])
    restore_clean_baseline(rest)

    esp_state = MockEspState()
    httpd = HTTPServer(("127.0.0.1", 0), make_handler(esp_state))
    port = httpd.server_address[1]
    t = threading.Thread(target=httpd.serve_forever, daemon=True)
    t.start()

    report = {"lan_port": port, "defects": []}

    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(headless=True)
            except Exception:
                browser = p.chromium.launch(
                    executable_path=r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                    headless=True,
                )
            page = browser.new_context(viewport={"width": 1440, "height": 900}).new_page()
            page.goto(APP_URL, wait_until="networkidle", timeout=30000)
            page.wait_for_function("() => document.body.innerText.includes('REALTIME: SUBSCRIBED')", timeout=15000)

            page.get_by_role("button", name="Direct Wi-Fi IP").click()
            page.locator("#esp-ip-input").fill(f"127.0.0.1:{port}")
            page.get_by_role("button", name="Connect IP").click()

            page.wait_for_function("() => document.body.innerText.includes('28.9°C')", timeout=10000)
            report["connected_via_lan"] = True

            # Shut down LAN server to force 3 failed polls (2s * 3 + 2.5s timeout -> ~10-12s)
            httpd.shutdown()
            httpd.server_close()

            # Wait up to 14s for Disconnect button to vanish (meaning stopLanPolling fired)
            page.wait_for_function(
                "() => ![...document.querySelectorAll('.action-btn.danger')].some(b => b.innerText.trim() === 'Disconnect')",
                timeout=16000,
            )
            page.wait_for_timeout(1200)

            # Now inspect UI state AND Supabase DB state immediately!
            _, db_dev = rest.req("GET", f"/rest/v1/pef_devices?device_id=eq.{DEVICE_ID}")
            _, db_evts = rest.req("GET", f"/rest/v1/pef_connection_events?device_id=eq.{DEVICE_ID}&order=id.desc")
            ui_pills = page.evaluate(
                "() => [...document.querySelectorAll('.conn-pill.is-active')].map(e => e.innerText.trim())"
            )
            report["after_3_poll_failures"] = {
                "ui_active_pills": ui_pills,
                "db_connection_state": db_dev[0]["connection_state"] if db_dev else None,
                "latest_event_state": db_evts[0]["state"] if db_evts else None,
                "latest_event_source": db_evts[0]["source"] if db_evts else None,
            }
            if db_dev and db_dev[0]["connection_state"] != "DISCONNECTED":
                report["defects"].append(
                    "BUG CONFIRMED: After 3 Direct LAN poll failures, stopLanPolling had stale closure `lanActive=false` (`wasActive=false`), so it stopped polling locally WITHOUT transitioning Supabase pef_devices to DISCONNECTED or logging a DIRECT_LAN DISCONNECTED event!"
                )
            browser.close()
    finally:
        try:
            httpd.shutdown()
            httpd.server_close()
        except Exception:
            pass
        restore_clean_baseline(rest)

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
