"""TailSqueeze headless smoke test (Playwright + local Chromium).
Usage:  python3 -m http.server 8137  (from the project root, in another shell)
        python3 tests/smoke-test.py
The VM's egress proxy is picked up from the https_proxy env var at runtime
(never hardcoded here). No secrets in this file.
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
        errors, failed = [], []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("requestfailed", lambda r: failed.append(r.url))
        await page.goto(BASE, wait_until="networkidle", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)
        print("HOME cards:", await page.locator(".card").count())
        # The Dec 2 snapshot has 0 Ready coins under the confirmed-
        # breakout rule (Dec 3 review) — no trade button exists, and
        # that is the rule working, not a bug. Skip the trade click
        # when there is nothing tradeable; review-smoke.py covers the
        # trade flow with an injected Ready coin.
        trade_buttons = await page.locator("[data-trade]").count()
        print("trade buttons (Ready cards):", trade_buttons)
        if trade_buttons:
            await page.locator("[data-trade]").first.click()
            await page.wait_for_selector("#modal.open", timeout=5000)
            print("modal title:", await page.locator("#modal-title").inner_text())
            await page.locator("#modal-confirm").click()
            await page.wait_for_timeout(800)
            print("after trade hash:", await page.evaluate("location.hash"),
                  "| open rows:", await page.locator("table.tbl tbody tr").count())
        else:
            print("no Ready coins — trade click skipped (expected on this snapshot)")
        await page.goto(BASE + "#/proof", wait_until="domcontentloaded")
        await page.wait_for_timeout(500)
        txt = await page.locator("#app").inner_text()
        print("proof +57.0R:", "+57.0R" in txt, "| selloff caveat:", "selloff" in txt.lower())
        await page.goto(BASE + "#/how", wait_until="domcontentloaded")
        await page.wait_for_timeout(300)
        print("how has 5 steps:", "5 steps" in (await page.locator("#app").inner_text()))
        await page.goto(BASE + "#/coin/bitcoin", wait_until="domcontentloaded")
        await page.wait_for_selector("#chart", timeout=5000)
        await page.wait_for_timeout(8000)
        detail = await page.locator(".detail").inner_text()
        print("coin h2s:", await page.locator(".detail h2").all_inner_texts())
        print("jupiter quote shown:", "0.1 SOL" in detail)
        # back home: live scan should have converted some snapshot cards
        await page.goto(BASE, wait_until="domcontentloaded")
        await page.wait_for_timeout(20000)
        badges = await page.locator(".badge").all_inner_texts()
        print("badges after ~30s:", {b: badges.count(b) for b in set(badges)})
        await page.screenshot(path="/tmp/ts-home.png")
        print("CONSOLE ERRORS:", json.dumps(errors) if errors else "none")
        print("FAILED REQUESTS:", json.dumps(failed) if failed else "none")
        await browser.close()

asyncio.run(main())
