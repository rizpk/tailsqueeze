"""TailSqueeze v8.9 DOM checks — event-driven war room + $10,000 pot /
10% risk + Settings sizing (Dec 4: Riz's two decisions, 16:54–16:55 PKT).

Checks:
  (e) No old copy anywhere in the shipped files: no "$1 risk",
      "$100 pot", "$100 play pot", "handing off every 2 seconds",
      "advances every 2 seconds", "1% of the pot", "one percent risked".
  (d) Pot shows $10,000 everywhere; a trade risks $1,000, TP +$2,000.
  (a) Arena stages do NOT advance on their own — with no scan/trade
      running, all stages stay IDLE for 10s, with the "Waiting for the
      next scan" line and a last-event line.
  (b) Starting a scan lights Scanner, then Filter, then Signal (the
      stubbed SOL feed is doctored so its last candle breaks out of
      the coil — a real Ready coin, so the Signal event is real).
  (c) Placing a paper trade lights Paper trader + fires the burst.
  (s) Settings: pot 5000 -> risk shows $500; risk 15% -> $1,500 on a
      $10,000 pot; a pot change with an open trade warns first
      ("Changing the pot closes the paper session — open trades will
      be cleared") and only applies on a confirming second Save.
  (r) v8.8 regression subset: 6 rail cards, 8 rules, real backtest
      numbers, no Portfolio/Phantom/Helius, log lines never wrap,
      one h1 on the Arena page, whale tab is a top tab.

Transport is stubbed (same harness as v88-smoke): CoinGecko markets /
trending / OHLC from sample-data.json, Binance trades stubbed, pools
trades empty. Paper state is seeded EMPTY with the v8.9 sizing marker
(pot $10,000, no trades) so the migration path is not triggered.

Usage: python3 -m http.server 8140 (project root) then
  python3 tests/v89-smoke.py
"""
import asyncio, json, os
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

with open(os.path.join(ROOT, "sample-data.json")) as f:
    SAMPLE = json.load(f)

# SOL last candle, doctored: -5% tight candle closing below the
# Bollinger lower band, small wick, range inside 2x ATR — the engine
# reads it as a confirmed breakout (Ready, DOWN). It must be DOWN:
# the BTC trend filter demotes Ready LONGs to Coiling while BTC is
# down >2% in 24h (the sample is from the Dec selloff), and shorts
# are untouched by that veto. Verified in node: E.analyse -> ready/down.
# Original last candle: [1796198400000, 72.39, 72.85, 72.18, 72.72].
SOL_READY_LAST = [1796198400000, 69.2222, 69.2913, 68.9458, 69.084]

JUP_QUOTE = {
    "inputMint": "So11111111111111111111111111111111111111112",
    "inAmount": "100000000",
    "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "outAmount": "7226000", "otherAmountThreshold": "7189870",
    "swapMode": "ExactIn", "slippageBps": 50, "platformFee": None,
    "priceImpactPct": "0.0000473856497072470027488862", "routePlan": [],
}

SHIPPED = ["index.html", "app.js", "squeeze.js", "config.js", "styles.css"]
FORBIDDEN = ["$1 risk", "$100 pot", "$100 play pot", "$1,000 play pot",
             "lose about $1", "make about $2",
             "handing off every 2 seconds", "advances every 2 seconds",
             "every 2 seconds", "1% of the pot", "one percent risked",
             "stageIdx = (state.war.stageIdx + 1)"]

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


async def main():
    # (e) static copy check on the shipped files — before the browser.
    for fname in SHIPPED:
        text = open(os.path.join(ROOT, fname)).read()
        for phrase in FORBIDDEN:
            check(f"no {phrase!r} in {fname}", phrase not in text)
    check("footer shows TailSqueeze v8.9",
          "TailSqueeze v8.9" in open(os.path.join(ROOT, "index.html")).read())
    check("APP_VERSION is v8.9",
          "APP_VERSION = 'v8.9'" in open(os.path.join(ROOT, "app.js")).read())

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox"])
        ctx = await browser.new_context(viewport={"width": 1366, "height": 768})
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))

        # Empty v8.9 paper state: $10,000 pot, no trades.
        await page.add_init_script(
            "localStorage.setItem('ts_paper_anon', JSON.stringify({"
            "pot: 10000, open: [], closed: [], sizing: 'v8.9'}));")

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
                await route.fulfill(json=SAMPLE["markets"])
            elif "api.coingecko.com/api/v3/search/trending" in url:
                await route.fulfill(json={"coins": [
                    {"item": {"id": t["id"], "name": t["name"], "symbol": t["symbol"],
                              "market_cap_rank": t.get("market_cap_rank") or 999}}
                    for t in SAMPLE["trending"]]})
            elif "/ohlc" in url:
                cid = url.split("/coins/")[1].split("/")[0]
                if cid in SAMPLE["ohlc"]:
                    ohlc = list(SAMPLE["ohlc"][cid])
                    if cid == "solana":
                        ohlc = ohlc[:-1] + [SOL_READY_LAST]
                    await route.fulfill(json=ohlc)
                else:
                    await route.fulfill(status=404, json={"error": "not in sample"})
            elif "api.coingecko.com/api/v3/coins/" in url:
                cid = url.split("/coins/")[1].split("?")[0]
                await route.fulfill(json={"id": cid, "platforms": {"solana": None}})
            elif "api.jup.ag/swap/v1/quote" in url or "quote-api.jup.ag/v6/quote" in url:
                await route.fulfill(json=JUP_QUOTE)
            elif "tokens.jup.ag/token/" in url:
                await route.fulfill(json={"decimals": 6})
            else:
                await route.continue_()

        await page.route("**/*", route_handler)

        async def open_settings():
            hidden = await page.evaluate(
                "() => document.getElementById('more-drawer')?.hidden")
            if hidden:
                await page.click("#more-btn")
                await page.wait_for_timeout(300)
            await page.click("#settings-btn")

        async def scan_button_text():
            return await page.evaluate(
                "() => { const b = document.querySelector('#scan-btn'); "
                "return b ? b.textContent.trim() : 'no-btn'; }")

        async def arena_state():
            return await page.evaluate(
                "() => ({ active: document.querySelector('.wr-rail-card.wr-active')"
                "?.dataset.wrStage || null,"
                " status: document.querySelector('.wr-status')?.textContent || '',"
                " burst: !!document.querySelector('.wr-burst') })")

        async def wait_load_scan_done(timeout_s=150):
            for _ in range(timeout_s // 2):
                await page.wait_for_timeout(2000)
                if await scan_button_text() == "Scan live now":
                    return True
            return False

        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        check("footer shows TailSqueeze v8.9 on the page",
              "TailSqueeze v8.9" in await page.locator("body").inner_text())
        check("load scan finishes", await wait_load_scan_done(),
              "scan button never re-enabled")
        body = await page.locator("body").inner_text()
        # (d) money math on the home page
        check("pot shows $10,000", "$10,000" in body)
        check("risk shows $1,000 risked", "$1,000 risked" in body)
        check("AI run button names the Ready count",
              "Ready now" in body)
        check("SOL is Ready (doctored breakout candle)",
              await page.locator("[data-trade]").count() >= 1,
              await page.locator("[data-trade]").count())

        # (s) Settings sizing — before any trade is open.
        await open_settings()
        await page.wait_for_selector("#paperpot", timeout=5000)
        check("Settings has Paper pot size field",
              await page.locator("#paperpot").input_value() == "10000")
        check("Settings has Risk per trade field",
              await page.locator("#riskpct").input_value() == "10")
        await page.fill("#paperpot", "5000")
        await page.click("#modal-confirm")
        await page.wait_for_timeout(500)
        body = await page.locator("body").inner_text()
        check("pot 5000 -> risk shows $500", "$500 risked" in body, body[:400])
        await open_settings()
        await page.wait_for_selector("#paperpot", timeout=5000)
        await page.fill("#paperpot", "10000")
        await page.fill("#riskpct", "15")
        await page.click("#modal-confirm")
        await page.wait_for_timeout(500)
        body = await page.locator("body").inner_text()
        check("risk 15% on $10,000 pot -> risk shows $1,500",
              "$1,500 risked" in body)
        await open_settings()
        await page.wait_for_selector("#paperpot", timeout=5000)
        await page.fill("#riskpct", "10")
        await page.click("#modal-confirm")
        await page.wait_for_timeout(500)
        body = await page.locator("body").inner_text()
        check("risk back to 10% -> risk shows $1,000 again",
              "$1,000 risked" in body)

        # (a) Arena stages stay IDLE for 10s with nothing running.
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".wr-grid", timeout=15000)
        # wait for the load-scan events (filter/signal) to age out first
        idle_since = None
        for _ in range(30):
            st = await arena_state()
            if st["active"] is None:
                idle_since = True
                break
            await page.wait_for_timeout(1000)
        check("stages fall back to IDLE after the load scan", bool(idle_since))
        stayed_idle = True
        for _ in range(10):
            await page.wait_for_timeout(1000)
            st = await arena_state()
            if st["active"] is not None:
                stayed_idle = False
                break
        check("stages stay IDLE for 10s with nothing running", stayed_idle)
        st = await arena_state()
        check("idle line shown while waiting",
              "Waiting for the next scan" in st["status"], st["status"])
        check("last-event line names the most recent real event",
              "Last event:" in st["status"], st["status"])

        # (b) Starting a scan lights Scanner -> Filter -> Signal, in order.
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_timeout(1000)
        await page.click("#scan-btn")
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".wr-grid", timeout=15000)
        seen = []
        for _ in range(60):
            await page.wait_for_timeout(500)
            st = await arena_state()
            if st["active"] and (not seen or seen[-1] != st["active"]):
                seen.append(st["active"])
            if len(seen) >= 3 and seen[-1] == "signal":
                break
            if "Scan finished" in st["status"] and "signal" in seen:
                break
        check("scan lights Scanner, then Filter, then Signal in order",
              seen[:3] == ["scanner", "filter", "signal"], seen)
        st = await arena_state()
        check("Signal last event names the Ready coin",
              "Ready breakout confirmed" in st["status"], st["status"])

        # (c) Placing a paper trade lights Paper trader + fires the burst.
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_timeout(1000)
        n_trade = await page.locator("[data-trade]").count()
        check("Ready card has a Paper trade button", n_trade >= 1, n_trade)
        if n_trade >= 1:
            await page.locator("[data-trade]").first.click()
            await page.wait_for_selector("#modal-body", timeout=5000)
            modal = await page.locator("#modal-body").inner_text()
            check("trade modal: lose about $1,000", "$1,000" in modal, modal[:300])
            check("trade modal: make about $2,000", "$2,000" in modal, modal[:300])
            await page.click("#modal-confirm")
            await page.wait_for_timeout(800)
            await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector(".wr-grid", timeout=15000)
            st = await arena_state()
            check("Paper trader lights up when the trade is placed",
                  st["active"] == "trader", st)
            check("burst fires on the Paper trader card", st["burst"], st)
            check("last event names the placed trade",
                  "Paper trade opened" in st["status"], st["status"])
            arena_body = await page.locator("body").inner_text()
            check("position card shows the placed trade",
                  "Paper trader + risk" in arena_body and "$SOL" in arena_body,
                  arena_body[:400])
            check("proof log shows the real ENTER line for the placed trade",
                  "ENTER" in arena_body)
            # (d) the placed trade is sized $1,000 risk / +$2,000 target
            paper = await page.evaluate(
                "() => JSON.parse(localStorage.getItem('ts_paper_anon') || '{}')")
            check("open trade recorded with $1,000 risk",
                  paper.get("open") and paper["open"][0].get("riskUsd") == 1000, paper)
            check("pot stays $10,000 after the trade",
                  paper.get("pot") == 10000, paper)
            await page.goto(BASE + "#/trades", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(500)
            body = await page.locator("body").inner_text()
            check("trades page shows the $10,000 pot", "$10,000" in body)
            check("trades page shows the open trade", "Open (1)" in body)

            # (s) pot change WITH an open trade warns first, applies on confirm.
            await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
            await open_settings()
            await page.wait_for_selector("#paperpot", timeout=5000)
            await page.fill("#paperpot", "5000")
            await page.click("#modal-confirm")
            await page.wait_for_timeout(500)
            warn = await page.evaluate(
                "() => ({ hidden: document.querySelector('#pot-warning')?.hidden,"
                " text: document.querySelector('#pot-warning')?.textContent || '',"
                " confirm: document.querySelector('#modal-confirm')?.textContent || '' })")
            check("pot change with open trade shows the warning",
                  warn["hidden"] is False and
                  "Changing the pot closes the paper session — open trades will be cleared" in warn["text"],
                  warn)
            check("confirm button arms to 'Clear trades and change pot'",
                  warn["confirm"] == "Clear trades and change pot", warn)
            paper_before = await page.evaluate(
                "() => JSON.parse(localStorage.getItem('ts_paper_anon') || '{}')")
            check("first Save does NOT apply the pot change",
                  paper_before.get("pot") == 10000 and len(paper_before.get("open") or []) == 1,
                  paper_before)
            await page.click("#modal-confirm")
            await page.wait_for_timeout(500)
            paper_after = await page.evaluate(
                "() => JSON.parse(localStorage.getItem('ts_paper_anon') || '{}')")
            check("second Save applies the pot change and clears open trades",
                  paper_after.get("pot") == 5000 and len(paper_after.get("open") or []) == 0,
                  paper_after)

        # (r) v8.8 regression subset — war-room layout kept.
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".wr-grid", timeout=15000)
        body = await page.locator("body").inner_text()
        check("6 stage rail cards",
              await page.locator(".wr-rail-card").count() == 6,
              await page.locator(".wr-rail-card").count())
        check("8 filter rules",
              await page.locator(".wr-rule").count() == 8,
              await page.locator(".wr-rule").count())
        check("exactly one h1 on the Arena page",
              await page.locator("h1").count() == 1, await page.locator("h1").count())
        check("stats show real backtest: 452 trades", "452 trades" in body)
        check("stats show real backtest: 39.2% wins", "39.2% wins" in body)
        check("stats show real backtest: +39.2R", "+39.2R" in body)
        check("stats show real backtest: PF 1.13", "PF 1.13" in body)
        check("no Portfolio tab anywhere", "Portfolio" not in body)
        check("no Phantom text anywhere", "Phantom" not in body)
        check("no Helius text anywhere", "Helius" not in body)
        wrap = await page.evaluate(
            "() => [...document.querySelectorAll('.wr-log-line')].map(el => ({"
            "ws: getComputedStyle(el).whiteSpace, "
            "oneLine: el.scrollHeight <= el.clientHeight + 2}))")
        check("log lines never wrap mid-phrase (nowrap + one line high)",
              len(wrap) > 0 and all(w["ws"] == "nowrap" and w["oneLine"] for w in wrap), wrap)
        await page.goto(BASE + "#/whale", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector("#whale-tape", timeout=15000)
        check("#/whale lands on the whale tape",
              "Whale tape — $100K+ trades" in await page.locator("body").inner_text())

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.9 DOM checks passed")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
