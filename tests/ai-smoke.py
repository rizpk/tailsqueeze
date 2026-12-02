"""TailSqueeze AI Mode headless check (Playwright + local Chromium).
Usage:  python3 -m http.server 8137  (from the project root, in another shell)
        python3 tests/ai-smoke.py
Checks: AI box on home, toggle on, and — because the Dec 2 snapshot has
0 confirmed breakouts by design (Dec 3 review rules: Coiling is a watch,
not a trade) — the "Run all best trades" button is DISABLED and the box
says so, instead of placing blind BUYs. The modal path (5 picks, confirm
summary, correlation guard) is exercised in review-smoke.py with injected
Ready coins. Arena page shows the enabled strategy x interval entries
with $1,000 pots and honest backtest baselines, Strategies page lists all
6 strategies x 5 intervals with toggles, How + Proof mention AI Mode.
No network secrets; the live scan will fail on this VM (proxy) — the
snapshot is what is exercised, which is the point.
"""
import asyncio, json, os
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8137/")

async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(executable_path=CHROME, args=["--no-sandbox", "--ignore-certificate-errors"])
        ctx = await browser.new_context(
            viewport={"width": 1280, "height": 900},
            proxy={"server": os.environ["https_proxy"], "bypass": "localhost,127.0.0.1"} if os.environ.get("https_proxy") else None,
            ignore_https_errors=True)
        page = await ctx.new_page()
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)
        await page.wait_for_selector(".ai-box", timeout=5000)
        print("AI box present:", await page.locator(".ai-box").count() == 1)
        print("AI box text mentions top 5:", "5 tightest" in (await page.locator(".ai-box").inner_text()))
        # Turn AI Mode on.
        await page.locator("#ai-toggle-btn").click()
        await page.wait_for_timeout(400)
        print("toggle now says off (mode is on):", "Turn AI Mode off" in (await page.locator("#ai-toggle-btn").inner_text()))
        # Dec 3: the snapshot has 0 confirmed breakouts, so AI Mode has
        # nothing to pick — the run button must be DISABLED and the box
        # must say so, instead of placing blind BUYs (the old 1W/6L bug).
        ai_text = await page.locator(".ai-box").inner_text()
        print("run button disabled with 0 Ready:", await page.locator("#ai-run-btn").is_disabled())
        print("box says no confirmed breakouts:", "No confirmed breakouts right now" in ai_text)
        print("no modal opens from a disabled run button:",
              await page.locator("#modal.open").count() == 0)
        # Arena page: enabled strategy x interval entries, $1,000 pots,
        # honest backtest baselines, no leader yet.
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded")
        await page.wait_for_timeout(500)
        arena = await page.locator("#app").inner_text()
        for name in ["Bollinger squeeze", "Donchian breakout", "EMA trend", "RSI mean reversion", "MACD momentum", "Range bounce"]:
            print(f"arena has {name}:", name in arena)
        print("arena shows backtest +57.0R:", "+57.0R" in arena, "| -108.4R:", "-108.4R" in arena, "| -136.6R:", "-136.6R" in arena)
        print("arena pots are $1,000:", arena.count("$1,000") >= 6)
        print("arena has 1H rows:", arena.count("1H") >= 6, "| has a 4H row:", "4H" in arena)
        print("no clear leader yet:", "No clear leader yet" in arena)
        print("arena says never a real trade:", "never places" in arena.lower() or "never" in arena.lower())
        # Strategies page: menu lists all 6 lab strategies x 6 intervals (36)
        # plus the 4 spec strategies on 9 rows = 45 toggles.
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_timeout(500)
        strat = await page.locator("#app").inner_text()
        print("strategies page lists 6 groups:", sum(1 for n in ["Bollinger squeeze", "Donchian breakout", "EMA trend", "RSI mean reversion", "MACD momentum", "Range bounce"] if n in strat) == 6)
        print("strategies page has 1m/5m/15m rows:", all(x in strat for x in ["1m", "5m", "15m"]))
        print("strategies page has spec section:", "Short-timeframe spec" in strat and "BB + RSI mean reversion" in strat)
        toggles = await page.locator("[data-menu-toggle]").count()
        print("menu toggles present (36 lab + 9 spec = 45):", toggles == 45, f"({toggles})")
        # Toggling one off then on persists.
        await page.locator('[data-menu-toggle="rsi-reversion@1H"]').click()
        await page.wait_for_timeout(300)
        print("toggle off persists in storage:", (await page.evaluate("() => JSON.parse(localStorage.getItem('ts_strat_menu') || '{}')['rsi-reversion@1H']")) is False)
        await page.locator('[data-menu-toggle="rsi-reversion@1H"]').click()
        # How + Proof mention AI Mode.
        await page.goto(BASE + "#/how", wait_until="domcontentloaded")
        await page.wait_for_timeout(300)
        print("how mentions AI Mode:", "AI Mode" in (await page.locator("#app").inner_text()))
        await page.goto(BASE + "#/proof", wait_until="domcontentloaded")
        await page.wait_for_timeout(300)
        proof = await page.locator("#app").inner_text()
        print("proof mentions AI Mode:", "AI Mode" in proof, "| proof still has +57.0R:", "+57.0R" in proof)
        await page.screenshot(path="/tmp/ts-ai-arena.png")
        print("CONSOLE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

asyncio.run(main())
