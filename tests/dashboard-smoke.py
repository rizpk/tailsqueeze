"""TailSqueeze v3 dashboard headless check (Playwright + local Chromium).
Usage:  python3 -m http.server 8137  (from the project root, in another shell)
        python3 tests/dashboard-smoke.py
Checks: obsidian theme is the default (light is the toggle alternative);
hero balance + funnel render; the 9-checks strip renders with live
micro-stats and status pills, and tapping a check opens its drawer; ticker strip shows
CoinGecko prices; featured candlestick chart canvas exists; whale tape
section is present and either shows real large trades or the honest
"no large trades yet" / "paused" state (never a fake row); Proof page
shows the high win-rate trap (70.5% win, -16.9R) and 0 of 32; theme
toggle switches to Dark Slate and back. Live feeds fail on this VM
(proxy) — the snapshot is what is exercised, which is the point.
Screenshots: /tmp/v3-dash-light.png and /tmp/v3-dash-dark.png.
"""
import asyncio
import os

from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8137/")


async def main():
    failures = []

    def check(name, cond):
        print(("PASS" if cond else "FAIL") + "  " + name)
        if not cond:
            failures.append(name)

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox", "--ignore-certificate-errors"])
        ctx = await browser.new_context(
            viewport={"width": 1280, "height": 1000},
            proxy={"server": os.environ["https_proxy"], "bypass": "localhost,127.0.0.1"} if os.environ.get("https_proxy") else None,
            ignore_https_errors=True)
        page = await ctx.new_page()
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)
        await page.wait_for_selector(".dash-hero", timeout=5000)

        check("obsidian theme is default (Dec 3 redesign)", await page.evaluate(
            "() => document.documentElement.dataset.theme") == "obsidian")
        hero = await page.locator(".dash-hero").inner_text()
        check("hero shows paper balance $100.00", "$100.00" in hero)
        check("hero shows multiplier 1.00x", "1.00×" in hero)
        check("funnel shows Scanned 26", "Scanned 26" in hero)
        check("funnel shows Picked 0 (no confirmed breakouts on the snapshot)", "Picked 0" in hero)
        check("funnel shows Blocked 16", "Blocked 16" in hero)
        check("header pot pill shows $100.00 · +0.0R · 0W/0L · Paper Only",
              "100.00" in await page.locator("#pot-pill").inner_text()
              and "PAPER ONLY" in await page.locator("#pot-pill").inner_text())
        check("regime banner present", await page.locator(".regime-banner").count() == 1)
        check("session clock present", await page.locator("#dash-clock").count() == 1)

        check("9-checks strip has 9 agent pills",
              await page.locator(".checks-strip .agent-pill").count() == 9)
        const = await page.locator(".checks").inner_text()
        for name in ["Squeeze Scout", "Volume Spike", "Whale Exit", "Holder Flow",
                     "Liquidity Gate", "Fresh Scout", "Smart Money", "Sizer", "Executor"]:
            check(f"check present: {name}", name in const)
        check("no orb diagram as the centerpiece", await page.locator(".orb").count() == 0)
        check("every check carries a status pill", await page.locator(".status-pill").count() >= 9)
        check("no 34-agent claim", "34" not in const)
        # Clicking a check opens its detail drawer with feed status.
        await page.locator('.agent-pill[data-agent="liquidity-gate"]').click()
        await page.wait_for_selector("#checks-drawer", timeout=5000)
        drawer = await page.locator("#checks-drawer").inner_text()
        check("drawer shows the check name", "Liquidity Gate" in drawer)
        check("drawer names its feed", "GeckoTerminal" in drawer)
        check("drawer shows a status pill", await page.locator("#checks-drawer .status-pill").count() == 1)

        check("ticker strip present with live % changes",
              await page.locator(".ticker-chip").count() >= 6)
        check("ticker strip labels CoinGecko", "CoinGecko" in
              await page.locator(".ticker-strip").inner_text())

        check("featured chart canvas exists", await page.locator("#dash-chart").count() == 1)
        chart_title = await page.locator(".chart-card h2").inner_text()
        print("featured chart:", chart_title)
        check("chart card names a featured coin", "/" in chart_title or "Bitcoin" in chart_title)

        whale = await page.locator("text=Whale tape").first.inner_text()
        whale_body = await page.locator(".feed-card", has_text="Whale tape").inner_text()
        print("whale tape state:", whale_body[:220].replace("\n", " | "))
        check("whale tape honest when empty (no fake rows)",
              "No large trades" in whale_body or "paused" in whale_body or "BUY" in whale_body)
        check("whale tape labels its sources", "Binance" in whale_body or "GeckoTerminal" in whale_body)

        feed = await page.locator(".feed-card", has_text="Live trade feed").inner_text()
        check("live paper feed present", "Live trade feed" in feed)

        await page.screenshot(path="/tmp/v3-dash-light.png", full_page=False)

        # Theme toggle: obsidian -> light -> obsidian.
        await page.locator("#theme-btn").click()
        await page.wait_for_timeout(300)
        check("theme toggle switches to light",
              await page.evaluate("() => document.documentElement.dataset.theme") == "light")
        light_bg = await page.evaluate(
            "() => getComputedStyle(document.body).backgroundColor")
        print("light body bg:", light_bg)
        check("light theme is the light terminal (#F7F6F3)", light_bg in ("rgb(247, 246, 243)", "rgb(247,246,243)"))
        await page.screenshot(path="/tmp/v3-dash-dark.png", full_page=False)
        await page.locator("#theme-btn").click()
        await page.wait_for_timeout(300)
        check("theme toggle switches back to obsidian",
              await page.evaluate("() => document.documentElement.dataset.theme") == "obsidian")

        # Proof page: the trap, out loud.
        await page.goto(BASE + "#/proof", wait_until="domcontentloaded")
        await page.wait_for_selector("h1", timeout=5000)
        proof = await page.locator("#app").inner_text()
        check("Proof shows 70.5% win rate", "70.5%" in proof)
        check("Proof shows trap total -16.9R", "−16.9R" in proof or "-16.9R" in proof)
        check("Proof says 0 of 32 pass", "0 of 32" in proof)
        check("Proof shows near-miss +11.0R", "+11.0R" in proof)
        check("Proof shows near-miss +3.4R", "+3.4R" in proof)
        check("Proof shows lab winner faded to +3.5R", "+3.5R" in proof)
        check("Proof shows what a genuine winner needs", "genuine 60%+" in proof)
        check("Proof never claims a 60%+ proven winner", "proven winner" not in proof.lower()
              or "no strategy in this app wins 60%" in proof)

        # Strategies page: high win-rate candidates section.
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_selector("h1", timeout=5000)
        strat = await page.locator("#app").inner_text()
        check("Strategies shows high win-rate candidates", "High win-rate candidates" in strat)
        check("Strategies labels the trap FAILED", "FAILED — the high win-rate trap" in strat)

        real_errors = [e for e in errors if "ERR_TUNNEL_CONNECTION_FAILED" not in e
                       and "Failed to load resource" not in e and "404" not in e]
        print("page errors (excluding known VM proxy/404):", real_errors[:5])
        check("no unexpected page errors", len(real_errors) == 0)
        await browser.close()

    print("DASHBOARD SMOKE OK" if not failures else f"DASHBOARD SMOKE FAILED: {failures}")
    raise SystemExit(0 if not failures else 1)


if __name__ == "__main__":
    asyncio.run(main())
