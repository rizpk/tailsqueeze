"""TailSqueeze live-pipeline test with stubbed transport.
The VM's Chromium cannot tunnel through the egress proxy (curl/Node can,
Chromium cannot — ERR_TUNNEL_CONNECTION_FAILED on every external host),
so this test intercepts CoinGecko/Jupiter requests at the browser layer and
answers them with the real Dec 2 CoinGecko snapshot + a real canned Jupiter
quote. It exercises the app's REAL fetch -> analyse -> render -> badge
pipeline; only the transport is stubbed. No secrets in this file.
Usage: python3 -m http.server 8137 (project root) then python3 tests/smoke-live-stubbed.py
"""
import asyncio, json, os
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8137/")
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
        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)
        # live scan runs in background; wait for cards to flip to Live
        await page.wait_for_selector(".badge-live", timeout=60000)
        badges = await page.locator(".badge").all_inner_texts()
        print("badges after live scan:", {b: badges.count(b) for b in set(badges)})
        print("scan error shown:", await page.locator(".error").count())
        # coin detail: bitcoin has no Solana mint -> SOL->USDC fallback quote
        await page.goto(BASE + "#/coin/bitcoin", wait_until="domcontentloaded")
        await page.wait_for_timeout(6000)
        detail = await page.locator(".detail").inner_text()
        print("jupiter quote shown:", "0.1 SOL" in detail)
        print("quote line:", [ln for ln in detail.splitlines() if "0.1 SOL" in ln])
        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

asyncio.run(main())
