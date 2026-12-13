import json
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

APP_URL = "http://127.0.0.1:4173/"
BRAIN_DIR = Path(r"C:\Users\Mohinth\.gemini\antigravity\brain\feec6d60-cbcc-4d7d-9ba1-56d7150ca75f")
BRAIN_DIR.mkdir(parents=True, exist_ok=True)


def run_initial_ui_audit() -> int:
    report = {
        "url": APP_URL,
        "console_errors": [],
        "console_warnings": [],
        "page_errors": [],
        "http_errors": [],
        "viewports": {},
    }

    with sync_playwright() as p:
        # Use bundled chromium (or fallback to chrome executable if needed)
        try:
            browser = p.chromium.launch(headless=True)
        except Exception:
            browser = p.chromium.launch(
                executable_path=r"C:\Program Files\Google\Chrome\Application\chrome.exe",
                headless=True,
            )

        context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
        page = context.new_page()

        page.on("console", lambda msg: (
            report["console_errors"].append(msg.text)
            if msg.type == "error"
            else report["console_warnings"].append(msg.text)
            if msg.type == "warning"
            else None
        ))
        page.on("pageerror", lambda err: report["page_errors"].append(str(err)))
        page.on("response", lambda res: (
            report["http_errors"].append({"url": res.url, "status": res.status})
            if res.status >= 400
            else None
        ))

        page.goto(APP_URL, wait_until="networkidle", timeout=30000)
        # Wait for Realtime subscription + fonts
        page.wait_for_function(
            """() => {
                const body = document.body.innerText || '';
                return body.includes('REALTIME: SUBSCRIBED') || body.includes('REALTIME: CHANNEL_ERROR') || body.includes('REALTIME: TIMED_OUT');
            }""",
            timeout=15000,
        )
        page.evaluate("() => document.fonts.ready")
        page.wait_for_timeout(800)

        for vp_name, vp_size, shot_name in [
            ("desktop_1440x900", {"width": 1440, "height": 900}, "qa_initial_desktop_1440x900.png"),
            ("tablet_768x1024", {"width": 768, "height": 1024}, "qa_initial_tablet_768x1024.png"),
            ("mobile_390x844", {"width": 390, "height": 844}, "qa_initial_mobile_390x844.png"),
        ]:
            page.set_viewport_size(vp_size)
            page.wait_for_timeout(600)

            audit = page.evaluate(
                """() => {
                    const docEl = document.documentElement;
                    const bodyText = document.body.innerText;

                    // 1. Fonts loaded check
                    const loadedFonts = [];
                    for (const f of document.fonts) {
                        loadedFonts.push({ family: f.family.replace(/["']/g, ''), status: f.status, weight: f.weight });
                    }
                    const uniqueLoaded = [...new Set(loadedFonts.filter(f => f.status === 'loaded').map(f => f.family))];

                    const titleEl = document.querySelector('.brand-title');
                    const monoEl = document.querySelector('.mono');
                    const computedFonts = {
                        body: getComputedStyle(document.body).fontFamily,
                        title: titleEl ? getComputedStyle(titleEl).fontFamily : null,
                        mono: monoEl ? getComputedStyle(monoEl).fontFamily : null,
                        bgColor: getComputedStyle(document.body).backgroundColor,
                        textColor: getComputedStyle(document.body).color,
                    };

                    // 2. Connection state & zero fake data check
                    const activePills = [...document.querySelectorAll('.conn-pill.is-active')].map(el => el.innerText.trim());
                    const gaugeTexts = [...document.querySelectorAll('.gauge-svg text')].map(el => el.textContent.trim());
                    const disabledCmdButtons = [...document.querySelectorAll('.mini-cmd-btn, .reset-btn')].map(b => ({
                        text: b.innerText.trim(),
                        disabled: b.disabled
                    }));

                    // 3. Bounding boxes check
                    const selectors = [
                        '.top-bar',
                        '.gauges-row .card',
                        '.gauge-svg',
                        '.charts-row .card',
                        '.recharts-wrapper',
                        '.recharts-surface',
                        '.stacked-bar',
                        '.fault-bars',
                        '.hw-grid .pin-card',
                        '.timeline-track',
                        '.log-table-wrap table',
                        '.inspector-card',
                    ];
                    const boxes = {};
                    const zeroSizeElements = [];
                    for (const sel of selectors) {
                        const els = [...document.querySelectorAll(sel)];
                        boxes[sel] = els.map((el, idx) => {
                            const r = el.getBoundingClientRect();
                            const item = { idx, width: Math.round(r.width), height: Math.round(r.height), left: Math.round(r.left), right: Math.round(r.right) };
                            if (r.width <= 0 || r.height <= 0) {
                                zeroSizeElements.push({ sel, idx, ...item });
                            }
                            return item;
                        });
                    }

                    // 4. SVG text overlap inside each gauge-svg
                    const svgOverlaps = [];
                    document.querySelectorAll('.gauge-svg').forEach((svg, sIdx) => {
                        const texts = [...svg.querySelectorAll('text')].map(t => ({
                            text: t.textContent.trim(),
                            rect: t.getBoundingClientRect(),
                        }));
                        for (let i = 0; i < texts.length; i++) {
                            for (let j = i + 1; j < texts.length; j++) {
                                const a = texts[i].rect;
                                const b = texts[j].rect;
                                const overlapX = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                                const overlapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                                if (overlapX > 2 && overlapY > 2) {
                                    svgOverlaps.push({ svg: sIdx, a: texts[i].text, b: texts[j].text, overlapX, overlapY });
                                }
                            }
                        }
                    });

                    // 5. Horizontal overflow & clipping checks
                    const overflowElements = [];
                    document.querySelectorAll('*').forEach(el => {
                        const r = el.getBoundingClientRect();
                        if (r.width > 0 && r.right > window.innerWidth + 2) {
                            overflowElements.push({
                                tag: el.tagName,
                                cls: el.className?.toString?.().slice(0, 60) || '',
                                right: Math.round(r.right),
                                innerWidth: window.innerWidth,
                            });
                        }
                    });

                    // Check clipped text in cards / pills / table headers
                    const clippedTexts = [];
                    document.querySelectorAll('.conn-pill, .pill-tag, .src-btn-title, .src-btn-sub, .tl-seg').forEach(el => {
                        if (el.scrollWidth > el.clientWidth + 2) {
                            clippedTexts.push({
                                cls: el.className,
                                text: el.innerText.trim(),
                                scrollW: el.scrollWidth,
                                clientW: el.clientWidth,
                            });
                        }
                    });

                    const tableWrap = document.querySelector('.log-table-wrap');
                    const tableEl = document.querySelector('.log-table-wrap table');
                    const tableOverflow = tableWrap && tableEl ? {
                        wrapClientW: tableWrap.clientWidth,
                        tableScrollW: tableEl.scrollWidth,
                        hasOverflow: tableEl.scrollWidth > tableWrap.clientWidth + 2,
                    } : null;

                    // Check Recharts text labels overlap on X/Y axes
                    const rechartsOverlaps = [];
                    document.querySelectorAll('.recharts-surface').forEach((svg, idx) => {
                        const texts = [...svg.querySelectorAll('text')].map(t => ({
                            text: t.textContent.trim(),
                            rect: t.getBoundingClientRect(),
                        }));
                        for (let i = 0; i < texts.length; i++) {
                            for (let j = i + 1; j < texts.length; j++) {
                                const a = texts[i].rect;
                                const b = texts[j].rect;
                                const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left);
                                const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
                                if (ox > 1 && oy > 1) {
                                    rechartsOverlaps.push({ svg: idx, a: texts[i].text, b: texts[j].text, ox, oy });
                                }
                            }
                        }
                    });

                    return {
                        scrollWidth: docEl.scrollWidth,
                        innerWidth: window.innerWidth,
                        scrollHeight: docEl.scrollHeight,
                        horizontalOverflow: docEl.scrollWidth > window.innerWidth,
                        uniqueLoadedFonts: uniqueLoaded,
                        computedFonts,
                        activePills,
                        realtimeBadge: document.querySelector('.source-config-left .pill-tag')?.innerText?.trim() || null,
                        gaugeTexts,
                        disabledCmdButtons,
                        zeroSizeElements,
                        svgOverlaps,
                        rechartsOverlaps,
                        overflowElementsCount: overflowElements.length,
                        overflowElementsSample: overflowElements.slice(0, 10),
                        clippedTexts,
                        tableOverflow,
                        hasNoLiveSignalText: bodyText.includes('NO LIVE SIGNAL'),
                        hasZeroLiveSamplesText: bodyText.includes('0 LIVE SAMPLES'),
                        hasAwaitingTelemetryOverlay: bodyText.includes('NO LIVE DATA') || bodyText.includes('Waiting for ESP32 hardware signal'),
                    };
                }"""
            )
            report["viewports"][vp_name] = audit

            shot_path = BRAIN_DIR / shot_name
            page.screenshot(path=str(shot_path), full_page=True)
            report["viewports"][vp_name]["screenshot"] = str(shot_path)

        # Test source tabs & timestamp row click at desktop
        page.set_viewport_size({"width": 1440, "height": 900})
        page.get_by_role("button", name="Direct Wi-Fi IP").click()
        page.wait_for_timeout(150)
        lan_visible = page.locator("#esp-ip-input").is_visible()

        page.get_by_role("button", name="USB Web Serial").click()
        page.wait_for_timeout(150)
        serial_btn_visible = page.get_by_role("button", name="Connect USB Port").is_visible()

        page.get_by_role("button", name="Cloud Supabase").click()
        page.wait_for_timeout(150)

        # Click the NOT_CONNECTED row in timestamp table
        rows = page.locator(".log-table-wrap tbody tr")
        row_count = rows.count()
        if row_count > 0:
            rows.first.click()
            page.wait_for_timeout(150)
        inspector_text = page.locator(".inspector-card").inner_text()

        report["interactions"] = {
            "lan_input_visible": lan_visible,
            "serial_button_visible": serial_btn_visible,
            "timestamp_row_count": row_count,
            "inspector_has_offline_temp": "-- / Offline" in inspector_text,
            "inspector_has_offline_relay": "-- / Offline" in inspector_text,
        }

        browser.close()

    print(json.dumps(report, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(run_initial_ui_audit())
