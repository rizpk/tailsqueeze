"""TailSqueeze v8.6 DOM checks — Riz's 3 live bugs on v8.5 (Dec 3, 23:49 PKT):
  1. "9 checks, one pipeline" pills look dead: tapping Squeeze Scout /
     Volume Spike etc. did nothing visible — the drawer opened BELOW the
     pills, out of view (render() left it below the fold). Fix: the tap
     scrolls the drawer into view + flashes it; a SECOND tap on the same
     pill jumps to the section (same as "Go to it").
  2. AI Mode on, no trade for 30 minutes: the toggle only ENABLES AI Mode;
     trades only happened on a manual "Run all best trades" tap, and
     nothing on screen said that. Fix: an "Auto-run" toggle (default OFF,
     localStorage) that places the best Ready trades automatically after
     each scan (no blocking dialog), plus a live AI status line naming
     the last run, the Ready count, and that scans are manual.
  3. AI Arena orb animation can't be verified: the orb only burst on a
     trade execution, and with no trades the user saw a static picture
     and a caption claiming it pulses. Fix: a live orb status line
     (last refresh / next refresh in Xs / last execution), a "Test burst"
     button that fires the burst on demand, and a visible ring pulse on
     every 12s price refresh.

Run in three modes (one browser run per mode):
  RPC_MODE=pills    click Squeeze Scout pill -> drawer in viewport +
                    feed text; click again -> coin grid in viewport +
                    flashed.
  RPC_MODE=autorun  AI Mode + Auto-run pre-seeded on; stubbed bitcoin
                    OHLC is a synthetic confirmed breakout (Ready, up)
                    with BTC +1% in 24h so the trend filter does not
                    pause longs. The load scan ends -> auto-run places
                    1 paper trade, status line says "placed 1".
  RPC_MODE=orb      Arena page: orb status line present, Test burst
                    fires the burst class, and a 12s price refresh
                    fires the refresh-pulse class.

Usage: python3 -m http.server 8140 (project root) then
  RPC_MODE=pills python3 tests/v86-smoke.py
"""
import asyncio
import json
import math
import os

from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RPC_MODE", "pills")
assert MODE in ("pills", "autorun", "orb"), MODE

with open(os.path.join(ROOT, "sample-data.json")) as f:
    SAMPLE = json.load(f)

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


def ready_candles():
    # 180 x 4h candles, base 100 with tiny noise (tight Bollinger coil),
    # then a last candle closing above the upper band with big volume.
    # Verified against the engine in Node: E.analyse -> "ready up",
    # plan valid (stop floored at 1% of price).
    out = []
    t = 1796000000000
    p = 100.0
    for i in range(179):
        c = p + math.sin(i * 0.7) * 0.15
        out.append([t, p, c + 0.05, c - 0.05, c, 1000])
        p = c
        t += 14400000
    last_close = p + 1.2
    out.append([t, p, last_close + 0.05, last_close - 0.05, last_close, 5000])
    return out


READY_OHLC = ready_candles()
MARKETS = json.loads(json.dumps(SAMPLE["markets"]))
for m in MARKETS:
    if m["id"] == "bitcoin":
        m["price_change_percentage_24h"] = 1.0  # BTC up: trend filter lets longs through


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox"])
        ctx = await browser.new_context(viewport={"width": 1366, "height": 768})
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))

        if MODE == "autorun":
            await page.add_init_script(
                "localStorage.setItem('ts_ai_mode', 'true');"
                "localStorage.setItem('ts_ai_autorun', 'true');")

        async def route_handler(route):
            url = route.request.url
            if "data-api.binance.vision/api/v3/trades" in url:
                await route.fulfill(json=[])
                return
            if "/networks/solana/pools/" in url and url.endswith("/trades?page=1"):
                await route.fulfill(json={"data": []})
                return
            if "category=xstocks-ecosystem" in url:
                await route.fulfill(json=[])
            elif "api.coingecko.com/api/v3/coins/markets" in url:
                await route.fulfill(json=MARKETS)
            elif "api.coingecko.com/api/v3/search/trending" in url:
                await route.fulfill(json={"coins": [
                    {"item": {"id": t["id"], "name": t["name"], "symbol": t["symbol"],
                              "market_cap_rank": t.get("market_cap_rank") or 999}}
                    for t in SAMPLE["trending"]]})
            elif "/ohlc" in url:
                cid = url.split("/coins/")[1].split("/")[0]
                if MODE == "autorun" and cid == "bitcoin":
                    await route.fulfill(json=READY_OHLC)
                elif cid in SAMPLE["ohlc"]:
                    await route.fulfill(json=SAMPLE["ohlc"][cid])
                else:
                    await route.fulfill(status=404, json={"error": "not in sample"})
            elif "api.coingecko.com/api/v3/coins/" in url:
                cid = url.split("/coins/")[1].split("?")[0]
                await route.fulfill(json={"id": cid, "platforms": {"solana": None}})
            else:
                await route.continue_()

        await page.route("**/*", route_handler)
        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        body = await page.locator("body").inner_text()
        check("footer shows TailSqueeze v8.6", "TailSqueeze v8.6" in body)

        if MODE == "pills":
            await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector(".agent-pill", timeout=15000)
            # Let the load scan finish so re-renders stop moving the page.
            try:
                await page.wait_for_function(
                    "() => document.body.innerText.includes('Scan finished')",
                    timeout=90000)
            except Exception:
                pass  # scan still running — pills still work, timing only
            await page.locator('button[data-agent="squeeze-scout"]').click()
            await page.wait_for_selector("#checks-drawer", timeout=15000)
            await page.wait_for_timeout(400)
            drawer = await page.evaluate(
                "() => { const d = document.getElementById('checks-drawer');"
                " if (!d) return null; const r = d.getBoundingClientRect();"
                " return {top: r.top, bottom: r.bottom, vh: window.innerHeight,"
                " flash: d.classList.contains('flash')}; }")
            check("drawer exists after pill tap", drawer is not None, drawer)
            check("drawer is inside the viewport after tap",
                  drawer and drawer["top"] >= 0 and drawer["bottom"] <= drawer["vh"], drawer)
            check("drawer flashes on open", drawer and drawer["flash"], drawer)
            body = await page.locator("body").inner_text()
            check("drawer shows the Squeeze Scout feed text",
                  "Ready" in body and "closed 4-hour candle breaks out" in body)
            check("pill title says second tap jumps",
                  "tap again to jump to it" in
                  (await page.locator('button[data-agent="squeeze-scout"]')
                   .get_attribute("title") or ""))
            # Second tap on the same pill: jumps to the section.
            await page.locator('button[data-agent="squeeze-scout"]').click()
            await page.wait_for_timeout(600)
            grid = await page.evaluate(
                "() => { const g = document.getElementById('coin-grid');"
                " if (!g) return null; const r = g.getBoundingClientRect();"
                " return {top: r.top, vh: window.innerHeight,"
                " flash: g.classList.contains('flash')}; }")
            check("coin grid exists after second tap", grid is not None, grid)
            check("coin grid scrolled into view after second tap",
                  grid and grid["top"] >= 0 and grid["top"] < grid["vh"], grid)
            check("coin grid flashes after second tap", grid and grid["flash"], grid)

        elif MODE == "autorun":
            await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector("#ai-autorun-btn", timeout=15000)
            check("Auto-run toggle present", True)
            check("Auto-run toggle reads on (pre-seeded)",
                  "Auto-run on" in await page.locator("body").inner_text())
            check("AI status line present",
                  await page.locator("[data-ai-status]").count() == 1)
            # The load scan runs on page load; auto-run fires at its end.
            await page.wait_for_function(
                "() => document.body.innerText.includes('placed 1')",
                timeout=120000)
            body = await page.locator("body").inner_text()
            check("auto-run placed 1 paper trade after the scan", "placed 1" in body)
            check("status line says the run was auto",
                  "(auto-run)" in body or "(auto)" in body)
            check("status line says Auto-run on", "Auto-run on" in body)
            check("status line says scans are manual",
                  'tap "Scan live now"' in body)
            check("no confirm dialog blocked the run",
                  await page.locator("#modal-title").count() == 0
                  or "place all best trades" not in body.lower())
            # Toggling auto-run off persists and the status line follows.
            await page.locator("#ai-autorun-btn").click()
            await page.wait_for_timeout(400)
            body = await page.locator("body").inner_text()
            check("Auto-run toggle turns off", "Auto-run off" in body)
            check("auto-run off persisted to localStorage",
                  await page.evaluate(
                      "() => localStorage.getItem('ts_ai_autorun')") == "false")

        elif MODE == "orb":
            await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector(".ai-orb", timeout=15000)
            check("orb status line present",
                  await page.locator("[data-orb-status]").count() == 1)
            orb_txt = await page.locator("[data-orb-status]").inner_text()
            check("orb status names last refresh", "prices last refreshed" in orb_txt, orb_txt)
            check("orb status names next refresh", "next refresh in" in orb_txt, orb_txt)
            check("orb status names last execution", "last execution" in orb_txt, orb_txt)
            check("orb status says no executions yet (no trades)",
                  "no executions yet" in orb_txt, orb_txt)
            check("Test burst button present",
                  await page.locator("#orb-test-btn").count() == 1)
            await page.locator("#orb-test-btn").click()
            await page.wait_for_timeout(300)
            burst = await page.evaluate(
                "() => document.querySelector('.ai-orb').classList.contains('orb-burst')")
            check("Test burst fires the burst class", burst)
            # The 12s price poll only starts AFTER the load scan finishes
            # (init awaits runLiveScan, ~45s of paced CoinGecko calls),
            # so the first pulse lands ~60s after load. ("Scan finished"
            # text only renders on the Squeezes tab, never here, so wait
            # for the pulse itself, not for that text.)
            await page.wait_for_function(
                "() => document.querySelector('.ai-orb')"
                " && document.querySelector('.ai-orb').classList.contains('orb-refresh')",
                timeout=180000)
            check("12s price refresh fires the orb refresh pulse", True)
            orb_txt = await page.locator("[data-orb-status]").inner_text()
            check("orb status updates after a refresh (last refreshed time shown)",
                  "prices last refreshed" in orb_txt and "not yet" not in orb_txt, orb_txt)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.6 DOM checks passed (RPC_MODE={MODE})")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
