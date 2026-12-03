"""TailSqueeze v6 DOM checks (stubbed transport, same pattern as
smoke-live-stubbed.py — the VM's Chromium cannot tunnel the egress
proxy, so CoinGecko/Jupiter are answered from the real Dec 2 snapshot).
Checks the Dec 3 live-audit fixes in a real browser render:
  1. footer shows the current version (v8)
  2. a finished scan shows a visible scan summary; a manual re-scan
     with identical results says "same as the last scan, no new picks"
  3. Strategies: Range bounce 15m says "breaks even (PF 1.00…)", not
     "loses after fees"
  4. ticker strip price == card price for the same coin (one source)
  5. freshness dialog has no "ago ago" typo
  6. funnel Blocked number == blocked list total
  7. Ready filter empty message says the scan finished (when 0 Ready)
Usage: python3 -m http.server 8139 (project root) then
  TAILSQUEEZE_URL=http://localhost:8139/ python3 tests/v6-smoke.py
"""
import asyncio, json, os, re
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8139/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))

with open(os.path.join(ROOT, "sample-data.json")) as f:
    SAMPLE = json.load(f)

JUP_QUOTE = {
    "inputMint": "So11111111111111111111111111111111111111112",
    "inAmount": "100000000",
    "outputMint": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
    "outAmount": "7226000", "otherAmountThreshold": "7189870",
    "swapMode": "ExactIn", "slippageBps": 50, "platformFee": None,
    "priceImpactPct": "0.0000473856497072470027488862", "routePlan": [],
}

results = []


def check(name, ok, detail=""):
    results.append(ok)
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox"])
        page = await (await browser.new_context(
            viewport={"width": 1280, "height": 900})).new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

        async def route_handler(route):
            url = route.request.url
            if "api.coingecko.com/api/v3/coins/markets" in url:
                await route.fulfill(json=SAMPLE["markets"])
            elif "api.coingecko.com/api/v3/search/trending" in url:
                await route.fulfill(json={"coins": [
                    {"item": {"id": t["id"], "name": t["name"], "symbol": t["symbol"],
                              "market_cap_rank": t.get("market_cap_rank") or 999}}
                    for t in SAMPLE["trending"]]})
            elif "/ohlc" in url:
                cid = url.split("/coins/")[1].split("/")[0]
                if cid in SAMPLE["ohlc"]:
                    await route.fulfill(json=SAMPLE["ohlc"][cid])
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
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)
        await page.wait_for_selector(".badge-live", timeout=60000)
        # wait for the auto-scan to finish (summary appears)
        await page.wait_for_selector(".scan-summary", timeout=120000)
        body = await page.locator("body").inner_text()

        check("footer shows the current version (v8)", "TailSqueeze v8" in body)
        summary = await page.locator(".scan-summary").inner_text()
        check("scan summary visible after auto-scan",
              summary.startswith("Scan finished"), summary)
        check("first scan does not claim 'same as last'",
              "same as the last scan" not in summary, summary)

        # 4. one price: strip BTC vs BTC card price
        strip = await page.locator("#ticker-strip").inner_text()
        m_strip = re.search(r"BTC\s+(\$[\d,]+\.?\d*)", strip)
        card = page.locator('[data-coin="bitcoin"] .price')
        if m_strip and await card.count():
            card_price = await card.first.inner_text()
            check("strip price == card price (BTC)",
                  m_strip.group(1) == card_price.strip(),
                  f"strip {m_strip.group(1)} vs card {card_price.strip()}")
        else:
            check("strip price == card price (BTC)", False,
                  "BTC not found in strip or grid")

        # 5. freshness dialog: no doubled 'ago'
        await page.locator("[data-freshness]").first.click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        modal = await page.locator("#modal-body").inner_text()
        check("freshness dialog has no 'ago ago' typo", "ago ago" not in modal)
        await page.locator("#modal-close").click()

        # 6. funnel Blocked == blocked list total
        funnel = await page.locator(".funnel").inner_text()
        m_blocked = re.search(r"Blocked\s+(\d+)", funnel)
        blocked_sec = page.locator(".blocked")
        if await blocked_sec.count():
            items = await blocked_sec.locator("li").count()
            more = await blocked_sec.locator("p.muted").inner_text()
            m_more = re.search(r"and (\d+) more", more or "")
            total = items + (int(m_more.group(1)) if m_more else 0)
            check("funnel Blocked == blocked list total",
                  m_blocked and int(m_blocked.group(1)) == total,
                  f"funnel {m_blocked.group(1) if m_blocked else '?'} vs list {total}")
        else:
            check("funnel Blocked == blocked list total",
                  m_blocked and int(m_blocked.group(1)) == 0,
                  "no blocked section, funnel says " + (m_blocked.group(1) if m_blocked else "?"))

        # 2b. manual re-scan with identical stubbed data -> "same as last"
        await page.locator("#scan-btn").click()
        await page.wait_for_selector("#scan-btn:not([disabled])", timeout=120000)
        summary2 = await page.locator(".scan-summary").inner_text()
        check("re-scan says 'same as the last scan'",
              "same as the last scan, no new picks" in summary2, summary2)

        # 7. Ready filter empty message (only meaningful if 0 Ready)
        await page.locator('[data-filter="ready"]').click()
        await page.wait_for_timeout(500)
        grid_text = await page.locator("#coin-grid").inner_text()
        if "No matches" in grid_text or "0 Ready" in grid_text:
            check("Ready empty message says scan finished",
                  "Scan finished — 0 Ready right now" in grid_text, grid_text[:120])
        else:
            print("SKIP  Ready empty message — snapshot has Ready coins, message not shown")

        # 3. Strategies: Range bounce 15m verdict
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_timeout(1000)
        strat = await page.locator("body").inner_text()
        m_rb = re.search(r"Range bounce[^\n]*\n[^\n]*15m[^\n]*\n([^\n]*)", strat)
        check("Range bounce 15m says 'breaks even (PF 1.00'",
              "breaks even (PF 1.00, needs > 1.00)" in strat)
        check("no row says Range bounce 15m 'loses after fees'",
              not re.search(r"\+0\.3R · PF 1\.00[\s\S]{0,80}loses after fees", strat))

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v6 DOM checks passed")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
