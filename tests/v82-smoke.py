"""TailSqueeze v8.2 DOM checks — phpflux relay first
(Dec 3: all 3 direct RPC endpoints 403 in Riz's browser — mainnet-beta
403s his browser, publicnode blocks getTokenAccountsByOwner, Ankr needs
a key. The fix is a phpflux relay (read-only, no token) FIRST in the
chain, then the 3 direct endpoints as fallback. Only provable with
stubbed transport, as here — the VM gets a 200 from mainnet-beta.

The app now tries, in order:
  https://phpflux.com/solana-rpc.php  (relay)
  https://api.mainnet-beta.solana.com
  https://solana-rpc.publicnode.com
  https://rpc.ankr.com/solana
with an ~8s timeout per endpoint, and only throws after ALL fail.

Run in three modes (one browser run per mode):
  RPC_MODE=relay     relay answers — valid address loads, invalid
                     rejected, freshness line says "via relay"
  RPC_MODE=relay404  relay 404s (not uploaded yet) — app falls back
                     to mainnet-beta, holdings still load, freshness
                     line says "via mainnet-beta"
  RPC_MODE=all403    relay + all direct endpoints 403 — error names
                     all 4 endpoints (relay + direct) and offers the
                     demo wallet; no empty dashboard

Usage: python3 -m http.server 8140 (project root) then
  RPC_MODE=relay404 python3 tests/v82-smoke.py
"""
import asyncio, json, os, random
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RPC_MODE", "relay")
assert MODE in ("relay", "relay404", "all403"), MODE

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

SOL_MINT = "So11111111111111111111111111111111111111112"
USDC_MINT = "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v"
BONK_MINT = "DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPBw"
PRICES = {SOL_MINT: "72.62", USDC_MINT: "1", BONK_MINT: "0.00002"}
TOKEN_INFO = {
    SOL_MINT: {"name": "Solana", "symbol": "SOL", "h24": -1.2},
    USDC_MINT: {"name": "USD Coin", "symbol": "USDC", "h24": 0},
    BONK_MINT: {"name": "Bonk", "symbol": "BONK", "h24": 3.4},
}

B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz"


def random_address():
    n = int.from_bytes(random.randbytes(32), "big")
    s = ""
    while n > 0:
        n, r = divmod(n, 58)
        s = B58[r] + s
    return s or "1"


TEST_ADDR = os.environ.get("TAILSQUEEZE_TEST_ADDR") or random_address()
results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


def rpc_result(value):
    return {"jsonrpc": "2.0", "id": 1, "result": value}


def rpc_403():
    return {"jsonrpc": "2.0", "id": 1, "error": {"code": -32603, "message": "Forbidden"}}


def tx(sig, sol_pre, sol_post, tok_pre, tok_post):
    def bals(pairs):
        return [{"mint": m, "owner": TEST_ADDR,
                 "uiTokenAmount": {"uiAmount": a, "decimals": 6}}
                for m, a in pairs]
    return {
        "slot": 300000000,
        "transaction": {"message": {"accountKeys": [TEST_ADDR]}},
        "meta": {
            "err": None,
            "preBalances": [sol_pre], "postBalances": [sol_post],
            "preTokenBalances": bals(tok_pre),
            "postTokenBalances": bals(tok_post),
        },
    }


TXS = {
    "sig-buy": tx("sig-buy", 2500000000, 2400000000, [], [(BONK_MINT, 1000000)]),
    "sig-sell": tx("sig-sell", 2400000000, 2460000000,
                   [(BONK_MINT, 1000000)], [(BONK_MINT, 500000)]),
}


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

        # Which RPC host answers, per mode. In "relay" the relay
        # answers first; in "relay404" the relay 404s and the direct
        # endpoints answer; in "all403" every host 403s.
        def rpc_host_ok(host):
            if MODE == "all403":
                return False
            if MODE == "relay404":
                return host != "relay"
            return True

        async def rpc_route(route, host):
            if not rpc_host_ok(host):
                await route.fulfill(status=403, json=rpc_403())
                return
            try:
                body = json.loads(route.request.post_data or "{}")
            except Exception:
                body = {}
            method, params = body.get("method"), body.get("params") or []
            if method == "getBalance":
                await route.fulfill(json=rpc_result({"value": 2500000000}))
            elif method == "getTokenAccountsByOwner":
                await route.fulfill(json=rpc_result({"value": [
                    {"account": {"data": {"parsed": {"info": {
                        "mint": USDC_MINT,
                        "tokenAmount": {"uiAmount": 100, "decimals": 6}}}}}},
                    {"account": {"data": {"parsed": {"info": {
                        "mint": BONK_MINT,
                        "tokenAmount": {"uiAmount": 500000, "decimals": 5}}}}}},
                ]}))
            elif method == "getSignaturesForAddress":
                await route.fulfill(json=rpc_result(
                    [{"signature": "sig-buy"}, {"signature": "sig-sell"}]))
            elif method == "getTransaction":
                sig = params[0] if params else ""
                await route.fulfill(json=rpc_result(TXS.get(sig)))
            else:
                await route.fulfill(json=rpc_result(None))

        async def route_handler(route):
            url = route.request.url
            if "phpflux.com/solana-rpc.php" in url:
                if MODE == "relay404":
                    await route.fulfill(status=404, json={"error": "not found"})
                    return
                await rpc_route(route, "relay")
                return
            if "api.mainnet-beta.solana.com" in url:
                await rpc_route(route, "mainnet-beta")
                return
            if "solana-rpc.publicnode.com" in url:
                await rpc_route(route, "publicnode")
                return
            if "rpc.ankr.com/solana" in url:
                await rpc_route(route, "ankr")
                return
            if "api.geckoterminal.com/api/v2/simple/networks/solana/token_price/" in url:
                mints = url.rsplit("/", 1)[-1].split(",")
                await route.fulfill(json={"data": {"attributes": {"token_prices": {
                    m: PRICES[m] for m in mints if m in PRICES}}}})
                return
            if "api.geckoterminal.com/api/v2/networks/solana/tokens/" in url:
                mint = url.rsplit("/", 1)[-1]
                info = TOKEN_INFO.get(mint)
                if info:
                    await route.fulfill(json={"data": {"attributes": {
                        "name": info["name"], "symbol": info["symbol"],
                        "price_change_percentage": {"h24": str(info["h24"])}}}})
                else:
                    await route.fulfill(status=404, json={"error": "not found"})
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
        await page.wait_for_selector("#portfolio-paste-input", timeout=15000)
        check("footer shows TailSqueeze v8.2", "TailSqueeze v8.2" in await page.locator("body").inner_text())

        # --- invalid address rejected (regression, every mode) --------
        await page.locator("#portfolio-paste-input").fill("not-an-address!!")
        await page.locator("#portfolio-load-btn").click()
        await page.wait_for_timeout(800)
        body = await page.locator("body").inner_text()
        check("invalid address rejected with a clear message",
              "does not look like a Solana address" in body)
        check("invalid address does not load a dashboard", "Total value" not in body)

        # --- valid address ---------------------------------------------
        await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
        await page.locator("#portfolio-load-btn").click()
        if MODE == "all403":
            await page.wait_for_function(
                "() => document.body.innerText.includes('Solana RPC blocked on all 4 endpoints')",
                timeout=30000)
            body = await page.locator("body").inner_text()
            check("all-403 error names all 4 endpoints (relay + direct) + status",
                  "Solana RPC blocked on all 4 endpoints (relay + direct, 403)" in body, body[:300].replace("\n", " "))
            check("all-403 error offers the demo wallet",
                  "demo wallet" in body.lower())
            check("all-403 shows no invented dashboard",
                  await page.locator(".pf-ring").count() == 0)
            check("all-403 still shows the paste box to retry",
                  await page.locator("#portfolio-paste-input").count() == 1)
        else:
            await page.wait_for_selector(".pf-ring", timeout=30000)
            body = await page.locator("body").inner_text()
            check("holdings load via the relay" if MODE == "relay"
                  else "holdings load despite relay 404 (fallback to direct)",
                  "$291.55" in body)
            want_via = "via relay" if MODE == "relay" else "via mainnet-beta"
            check(f"freshness line names the answering endpoint ({want_via})",
                  want_via in body, body[body.find("Last updated"):body.find("Last updated") + 80] if "Last updated" in body else body[:200])
            check("no RPC error shown", "Solana RPC blocked" not in body)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.2 DOM checks passed (RPC_MODE={MODE})")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
