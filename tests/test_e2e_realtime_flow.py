import json
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path
from playwright.sync_api import sync_playwright

APP_URL = "http://127.0.0.1:4173/"
ROOT_DIR = Path(r"d:\AntiGravity\predictive-failure-web")
BRAIN_DIR = Path(r"C:\Users\Mohinth\.gemini\antigravity\brain\feec6d60-cbcc-4d7d-9ba1-56d7150ca75f")
DEVICE_ID = "esp32-motor-node-01"


def load_env(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        out[k.strip()] = v.strip()
    return out


class RestClient:
    def __init__(self, url: str, key: str):
        self.url = url.rstrip("/")
        self.key = key

    def req(self, method: str, path: str, body=None, prefer="return=representation"):
        headers = {
            "apikey": self.key,
            "Authorization": f"Bearer {self.key}",
            "Content-Type": "application/json",
        }
        if prefer and method in ("POST", "PATCH"):
            headers["Prefer"] = prefer
        data = json.dumps(body).encode("utf-8") if body is not None else None
        req = urllib.request.Request(f"{self.url}{path}", data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read().decode("utf-8").strip()
                return resp.status, (json.loads(raw) if raw else None)
        except urllib.error.HTTPError as e:
            return e.code, e.read().decode("utf-8", errors="replace")


def restore_clean_baseline(rest: RestClient) -> dict:
    # Delete synthetic telemetry, commands, and non-SYSTEM_INIT connection events
    rest.req("DELETE", f"/rest/v1/pef_telemetry_readings?device_id=eq.{DEVICE_ID}", prefer="")
    rest.req("DELETE", f"/rest/v1/pef_device_commands?device_id=eq.{DEVICE_ID}", prefer="")
    rest.req("DELETE", f"/rest/v1/pef_connection_events?device_id=eq.{DEVICE_ID}", prefer="")
    rest.req(
        "PATCH",
        f"/rest/v1/pef_devices?device_id=eq.{DEVICE_ID}",
        {
            "connection_state": "NOT_CONNECTED",
            "connection_mode": None,
            "firmware_version": None,
            "ip_address": None,
            "heartbeat_timeout_sec": 15,
            "last_seen_at": None,
            "last_connected_at": None,
            "last_disconnected_at": None,
        },
    )
    rest.req(
        "POST",
        "/rest/v1/pef_connection_events",
        {
            "device_id": DEVICE_ID,
            "state": "NOT_CONNECTED",
            "source": "SYSTEM_INIT",
            "reason": "Initial baseline — awaiting live ESP32 hardware connection",
            "temp_c": None,
            "current_a": None,
            "adc_mv": None,
            "relay_on": None,
            "status": None,
            "notes": "Zero fabricated telemetry; ready for Cloud Wi-Fi, USB Web Serial, or Direct LAN",
        },
    )
    _, dev = rest.req("GET", f"/rest/v1/pef_devices?device_id=eq.{DEVICE_ID}")
    _, evts = rest.req("GET", f"/rest/v1/pef_connection_events?device_id=eq.{DEVICE_ID}")
    _, tels = rest.req("GET", f"/rest/v1/pef_telemetry_readings?device_id=eq.{DEVICE_ID}")
    _, cmds = rest.req("GET", f"/rest/v1/pef_device_commands?device_id=eq.{DEVICE_ID}")
    return {"device": dev, "events": evts, "telemetry": tels, "commands": cmds}


def main() -> int:
    env = load_env(ROOT_DIR / ".env.local")
    rest = RestClient(env["VITE_SUPABASE_URL"], env["VITE_SUPABASE_ANON_KEY"])
    report = {
        "steps": {},
        "console_errors": [],
        "page_errors": [],
        "http_errors": [],
        "defects": [],
    }

    restore_clean_baseline(rest)

    try:
        with sync_playwright() as p:
            try:
                browser = p.chromium.launch(headless=True)
            except Exception:
                browser = p.chromium.launch(
                    executable_path=r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                    headless=True,
                )

            context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            page = context.new_page()

            page.on("console", lambda msg: report["console_errors"].append(msg.text) if msg.type == "error" else None)
            page.on("pageerror", lambda err: report["page_errors"].append(str(err)))
            page.on("response", lambda res: (
                report["http_errors"].append({"url": res.url, "status": res.status})
                if res.status >= 400
                else None
            ))

            page.goto(APP_URL, wait_until="networkidle", timeout=30000)
            page.wait_for_function("() => document.body.innerText.includes('REALTIME: SUBSCRIBED')", timeout=15000)

            # Set short heartbeat timeout = 5s for watchdog verification
            code_patch, _ = rest.req(
                "PATCH",
                f"/rest/v1/pef_devices?device_id=eq.{DEVICE_ID}",
                {"heartbeat_timeout_sec": 5},
            )
            page.wait_for_timeout(400)

            # STEP 1: NOT_CONNECTED -> CONNECTED via telemetry insert (testing ESP32 header style apikey+Bearer)
            st1, row1 = rest.req(
                "POST",
                "/rest/v1/pef_telemetry_readings",
                {
                    "device_id": DEVICE_ID,
                    "temp_c": 29.8,
                    "current_a": 0.48,
                    "adc_mv": 1689,
                    "zero_mv": 2570.1,
                    "relay_on": True,
                    "buzzer_active": False,
                    "latch_tripped": False,
                    "status": "NORMAL",
                    "health_score": 98,
                    "wifi_rssi": -56,
                    "connection_source": "WIFI_CLOUD",
                },
            )
            page.wait_for_function("() => document.body.innerText.includes('29.8°C')", timeout=10000)
            page.wait_for_timeout(400)

            step1_data = page.evaluate(
                """() => ({
                    activePills: [...document.querySelectorAll('.conn-pill.is-active')].map(e => e.innerText.trim()),
                    bodyHas29_8C: document.body.innerText.includes('29.8°C'),
                    bodyHas0_48A: document.body.innerText.includes('0.48 A'),
                    bodyHas1689mV: document.body.innerText.includes('1689 mV'),
                    bodyHas98Pct: document.body.innerText.includes('98%'),
                    relayBadge: document.querySelector('.relay-safety-box .pill-tag')?.innerText?.trim(),
                    d18State: document.querySelectorAll('.pin-state')[0]?.innerText?.trim(),
                    lastConnectedText: document.querySelectorAll('.ts-mini strong')[0]?.innerText?.trim(),
                })"""
            )
            report["steps"]["step1_connect_normal"] = {"http_status": st1, **step1_data}

            # STEP 2: WARNING spike (35.2C / 1.65A)
            st2, _ = rest.req(
                "POST",
                "/rest/v1/pef_telemetry_readings",
                {
                    "device_id": DEVICE_ID,
                    "temp_c": 35.2,
                    "current_a": 1.65,
                    "adc_mv": 1756,
                    "zero_mv": 2570.1,
                    "relay_on": True,
                    "buzzer_active": True,
                    "latch_tripped": False,
                    "status": "WARNING",
                    "health_score": 52,
                    "wifi_rssi": -57,
                    "connection_source": "WIFI_CLOUD",
                },
            )
            page.wait_for_function("() => document.body.innerText.includes('35.2°C')", timeout=10000)
            report["steps"]["step2_warning"] = {
                "http_status": st2,
                "d19State": page.locator(".pin-state").nth(1).inner_text(),
                "d22State": page.locator(".pin-state").nth(3).inner_text(),
            }

            # STEP 3: FAULT spike (41.2C / 2.45A) + Relay Cutoff
            st3, _ = rest.req(
                "POST",
                "/rest/v1/pef_telemetry_readings",
                {
                    "device_id": DEVICE_ID,
                    "temp_c": 41.2,
                    "current_a": 2.45,
                    "adc_mv": 1995,
                    "zero_mv": 2570.1,
                    "relay_on": False,
                    "buzzer_active": True,
                    "latch_tripped": True,
                    "status": "FAULT_BOTH",
                    "health_score": 0,
                    "wifi_rssi": -59,
                    "connection_source": "WIFI_CLOUD",
                },
            )
            page.wait_for_function("() => document.body.innerText.includes('41.2°C')", timeout=10000)
            page.wait_for_timeout(500)

            fault_data = page.evaluate(
                """() => ({
                    banner: document.querySelector('.honest-banner')?.innerText?.trim(),
                    d21State: document.querySelectorAll('.pin-state')[2]?.innerText?.trim(),
                    d22State: document.querySelectorAll('.pin-state')[3]?.innerText?.trim(),
                    d26State: document.querySelectorAll('.pin-card')[4]?.querySelector('.pin-name')?.innerText?.trim(),
                    resetEnabled: !document.querySelector('.reset-btn')?.disabled,
                    chartDotCount: document.querySelectorAll('.recharts-area-dot, .recharts-line-dot').length,
                    chartBox: document.querySelector('.recharts-surface')?.getBoundingClientRect()?.toJSON?.() || null,
                })"""
            )
            fault_shot = BRAIN_DIR / "qa_live_fault_desktop_1440x900.png"
            page.screenshot(path=str(fault_shot), full_page=True)
            report["steps"]["step3_fault_cutoff"] = {"http_status": st3, **fault_data, "screenshot": str(fault_shot)}

            # STEP 4: Click RESET LATCH (D27) in browser -> verify command in Supabase -> ACK -> NORMAL recovery
            page.locator(".reset-btn").click()
            page.wait_for_timeout(1200)
            _, cmds = rest.req("GET", f"/rest/v1/pef_device_commands?device_id=eq.{DEVICE_ID}&order=id.desc")
            pending_cmd = cmds[0] if cmds else None
            ack_resp = None
            if pending_cmd:
                _, ack_resp = rest.req(
                    "PATCH",
                    f"/rest/v1/pef_device_commands?id=eq.{pending_cmd['id']}",
                    {"status": "ACKED"},
                )
            rest.req(
                "POST",
                "/rest/v1/pef_telemetry_readings",
                {
                    "device_id": DEVICE_ID,
                    "temp_c": 28.5,
                    "current_a": 0.41,
                    "adc_mv": 1682,
                    "zero_mv": 2570.1,
                    "relay_on": True,
                    "buzzer_active": False,
                    "latch_tripped": False,
                    "status": "NORMAL",
                    "health_score": 99,
                    "wifi_rssi": -55,
                    "connection_source": "WIFI_CLOUD",
                },
            )
            page.wait_for_function(
                "() => document.body.innerText.includes('28.5°C') && document.body.innerText.includes('ACKED')",
                timeout=10000,
            )
            report["steps"]["step4_reset_command"] = {
                "queued_command": pending_cmd,
                "acked_command": ack_resp[0] if isinstance(ack_resp, list) and ack_resp else ack_resp,
                "ui_shows_acked": "RESET_LATCH (ACKED)" in page.locator(".sensor-bus-strip").inner_text(),
            }

            # STEP 5: Wait for automatic stale-heartbeat watchdog (heartbeat_timeout_sec=5 + 3s poll interval -> <=9s)
            page.wait_for_function(
                """() => {
                    const active = [...document.querySelectorAll('.conn-pill.is-active')].map(e => e.innerText.trim());
                    return active.includes('DISCONNECTED');
                }""",
                timeout=16000,
            )
            page.wait_for_timeout(500)

            disc_data = page.evaluate(
                """() => ({
                    activePills: [...document.querySelectorAll('.conn-pill.is-active')].map(e => e.innerText.trim()),
                    gaugeTexts: [...document.querySelectorAll('.gauge-svg text')].map(e => e.textContent.trim()),
                    lastDisconnectedText: document.querySelectorAll('.ts-mini strong')[1]?.innerText?.trim(),
                    resetDisabled: document.querySelector('.reset-btn')?.disabled,
                    refAreaRects: [...document.querySelectorAll('.recharts-reference-area-rect')].map(r => r.getBoundingClientRect().toJSON()),
                })"""
            )
            report["steps"]["step5_watchdog_disconnected"] = disc_data

            # STEP 6: Reconnect with a high-current spike (11.88A legacy scenario) AFTER DISCONNECTED
            # to test BOTH mid-stream gap band width AND dynamic Current Y-axis scaling (>3.5A)!
            page.wait_for_timeout(2000)
            rest.req(
                "POST",
                "/rest/v1/pef_telemetry_readings",
                {
                    "device_id": DEVICE_ID,
                    "temp_c": 31.4,
                    "current_a": 11.88,
                    "adc_mv": 1995,
                    "zero_mv": 2570.1,
                    "relay_on": False,
                    "buzzer_active": True,
                    "latch_tripped": True,
                    "status": "FAULT_CURR",
                    "health_score": 25,
                    "wifi_rssi": -56,
                    "connection_source": "WIFI_CLOUD",
                },
            )
            page.wait_for_function("() => document.body.innerText.includes('31.4°C')", timeout=10000)
            page.wait_for_timeout(500)

            # Check mid-stream gap band rendered width in Recharts SVG & dynamic Y axis > 3.5A
            gap_band_check = page.evaluate(
                """() => {
                    const rects = [...document.querySelectorAll('.recharts-reference-area-rect')].map(r => {
                        const b = r.getBoundingClientRect();
                        return { width: Math.round(b.width * 100) / 100, height: Math.round(b.height * 100) / 100 };
                    });
                    const currTicks = [...document.querySelectorAll('.recharts-surface text')]
                        .map(t => t.textContent.trim())
                        .filter(s => /^\\d+(?:\\.\\d+)?A$/.test(s));
                    return { rects, currTicks };
                }"""
            )
            report["steps"]["step6_reconnect_gap_band"] = {
                "gap_band_pixel_rects": gap_band_check["rects"],
                "curr_axis_ticks": gap_band_check["currTicks"],
            }
            if any(g["width"] < 5 for g in gap_band_check["rects"]) or len(gap_band_check["rects"]) == 0:
                report["defects"].append(
                    f"Mid-stream offline gap ReferenceArea failed to render visible width in Recharts: {gap_band_check['rects']}"
                )
            if not any(float(t.replace('A', '')) > 3.5 for t in gap_band_check["currTicks"]):
                report["defects"].append(
                    f"Current Y-axis failed to scale above 3.5A for 11.88A sample: {gap_band_check['currTicks']}"
                )

            # Click "Mark Disconnected" button in Cloud source bar to transition back to DISCONNECTED
            page.get_by_role("button", name="Mark Disconnected").click()
            page.wait_for_function(
                """() => {
                    const active = [...document.querySelectorAll('.conn-pill.is-active')].map(e => e.innerText.trim());
                    return active.includes('DISCONNECTED');
                }""",
                timeout=10000,
            )
            page.wait_for_timeout(500)
            stale_notice_present = page.evaluate(
                "() => document.body.innerText.includes('Queued RESET_LATCH')"
            )
            if stale_notice_present:
                report["defects"].append("Stale actionNotice 'Queued RESET_LATCH' persisted after ACK/DISCONNECTED")

            # STEP 7: Inspect clickable historical timestamps (FAULT_BOTH vs DISCONNECTED vs CONNECTED)
            rows = page.locator(".log-table-wrap tbody tr")
            total_rows = rows.count()
            fault_row = page.locator(".log-table-wrap tbody tr", has_text="FAULT_BOTH").first
            fault_row.click()
            page.wait_for_timeout(150)
            insp_fault = page.locator(".inspector-card").inner_text()

            disc_row = page.locator(".log-table-wrap tbody tr", has_text="DISCONNECTED").first
            disc_row.click()
            page.wait_for_timeout(150)
            insp_disc = page.locator(".inspector-card").inner_text()

            conn_row = page.locator(".log-table-wrap tbody tr", has_text="29.80°C").first
            conn_row.click()
            page.wait_for_timeout(150)
            insp_conn = page.locator(".inspector-card").inner_text()

            # Re-select fault row for clear verification screenshot
            fault_row.click()
            page.wait_for_timeout(200)

            disc_shot_desktop = BRAIN_DIR / "qa_disconnected_history_desktop_1440x900.png"
            page.screenshot(path=str(disc_shot_desktop), full_page=True)

            page.set_viewport_size({"width": 768, "height": 1024})
            page.wait_for_timeout(500)
            disc_shot_tablet = BRAIN_DIR / "qa_disconnected_history_tablet_768x1024.png"
            page.screenshot(path=str(disc_shot_tablet), full_page=True)

            report["steps"]["step7_history_inspection"] = {
                "total_timeline_rows": total_rows,
                "fault_inspector_ok": ("41.20 °C" in insp_fault and "2.45 A" in insp_fault and "1995 mV" in insp_fault and "OFF" in insp_fault),
                "disconnected_inspector_ok": ("-- / Offline" in insp_disc and "-- mV" in insp_disc and "DISCONNECTED" in insp_disc),
                "connected_inspector_ok": ("29.80 °C" in insp_conn and "0.48 A" in insp_conn and "1689 mV" in insp_conn),
                "screenshots": [str(disc_shot_desktop), str(disc_shot_tablet)],
            }

            browser.close()
    finally:
        restored = restore_clean_baseline(rest)
        report["restored_db_state"] = {
            "connection_state": restored["device"][0]["connection_state"] if restored["device"] else None,
            "last_seen_at": restored["device"][0]["last_seen_at"] if restored["device"] else None,
            "events_count": len(restored["events"] or []),
            "telemetry_count": len(restored["telemetry"] or []),
            "commands_count": len(restored["commands"] or []),
        }

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
