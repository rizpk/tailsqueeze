"""TailSqueeze v8.3 DOM checks — Helius API key support
(Dec 3: Riz signed up on Helius with his own email, free plan — the
key VALUE is never in any file; tests use the fake placeholder
"test-key-123" only. The key is pasted in Settings, stored
in that browser's localStorage only, and sent only to Helius as the
RPC query parameter. When a key is saved, Helius is tried FIRST, then
the phpflux relay, then the 3 direct endpoints; with no key saved the
order is relay then direct (v8.2 behaviour, unchanged).

Run in four modes (one browser run per mode):
  RPC_MODE=helius      paste fake key in Settings -> "Key works",
                       key saved in localStorage, wallet loads
                       $291.55 with freshness "via helius", and the
                       relay + direct endpoints are never called
  RPC_MODE=invalid     paste a bad key -> validation error shown,
                       key NOT saved in localStorage
  RPC_MODE=nokey       no key saved -> relay-first order unchanged:
                       holdings load "via relay", Helius never called
  RPC_MODE=helius403   saved key, Helius 403s -> falls through to the
                       relay, holdings still load "via relay"

Usage: python3 -m http.server 8140 (project root) then
  RPC_MODE=helius python3 tests/v83-smoke.py
"""
import asyncio, json, os, random
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RPC_MODE", "helius")
assert MODE in ("helius", "invalid", "nokey", "helius403"), MODE

# Fake placeholder only — never a real key. The real key
# lives in Riz's Helius dashboard, not in any file.
FAKE_KEY = "test-key-123"
BAD_KEY = "bad-key-xyz"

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

        # Per-host RPC request counts — proves which endpoint was tried,
        # and that a first-choice endpoint was (or was not) called.
        counts = {"helius": 0, "relay": 0, "mainnet-beta": 0,
                  "publicnode": 0, "ankr": 0}

        # In helius403 mode the key is pre-seeded (as if saved in an
        # earlier session); every other mode starts with no saved key.
        if MODE == "helius403":
            await page.add_init_script(
                "localStorage.setItem('ts_settings', JSON.stringify("
                "{apiKey: '', keyKind: 'demo', heliusKey: 'test-key-123'}));")

        def helius_ok():
            # Helius answers in helius mode; 403s in invalid (validation)
            # and helius403 (portfolio load) modes.
            return MODE == "helius"

        async def rpc_route(route, host):
            counts[host] += 1
            if host == "helius" and not helius_ok():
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
            if "mainnet.helius-rpc.com" in url:
                await rpc_route(route, "helius")
                return
            if "phpflux.com/solana-rpc.php" in url:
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
        check("footer shows TailSqueeze v8.3", "TailSqueeze v8.3" in await page.locator("body").inner_text())

        async def open_settings():
            await page.locator("#more-btn").click()
            await page.locator("#settings-btn").click()
            await page.wait_for_selector("#heliuskey", timeout=10000)

        async def saved_helius_key():
            return await page.evaluate(
                "() => { try { return (JSON.parse(localStorage.getItem('ts_settings') || '{}').heliusKey) || ''; }"
                " catch (_) { return ''; } }")

        if MODE in ("helius", "invalid"):
            # --- Settings: paste a key, Save validates it --------------
            await open_settings()
            body = await page.locator("body").inner_text()
            check("Settings shows the Helius API key field",
                  "Helius API key" in body)
            check("Settings notes the free tier (1M credits, no card)",
                  "Free tier: 1M credits/month, no card" in body)
            check("Settings links dashboard.helius.dev",
                  "dashboard.helius.dev" in body)
            await page.locator("#heliuskey").fill(FAKE_KEY if MODE == "helius" else BAD_KEY)
            await page.locator("#helius-save-btn").click()
            if MODE == "helius":
                await page.wait_for_function(
                    "() => document.body.innerText.includes('Key works')",
                    timeout=15000)
                check("valid key validates — 'Key works' shown",
                      "Key works" in await page.locator("body").inner_text())
                check("valid key is saved in localStorage",
                      await saved_helius_key() == FAKE_KEY,
                      await saved_helius_key())
                # Forget key clears it again (and re-saving works).
                await page.locator("#helius-forget-btn").click()
                await page.wait_for_function(
                    "() => document.body.innerText.includes('Key forgotten')",
                    timeout=10000)
                check("Forget key clears the saved key",
                      await saved_helius_key() == "")
                await page.locator("#heliuskey").fill(FAKE_KEY)
                await page.locator("#helius-save-btn").click()
                await page.wait_for_function(
                    "() => document.body.innerText.includes('Key works')",
                    timeout=15000)
                check("key saves again after Forget",
                      await saved_helius_key() == FAKE_KEY)
            else:
                await page.wait_for_function(
                    "() => document.body.innerText.includes('Helius rejected this key')",
                    timeout=15000)
                body = await page.locator("body").inner_text()
                check("invalid key shows a validation error, not a silent save",
                      "Helius rejected this key" in body)
                check("invalid key is NOT saved in localStorage",
                      await saved_helius_key() == "",
                      repr(await saved_helius_key()))
            await page.locator("#modal-x").click()
            await page.wait_for_timeout(400)

        if MODE == "invalid":
            print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
            await browser.close()
            print(f"\n{sum(results)}/{len(results)} v8.3 DOM checks passed (RPC_MODE={MODE})")
            raise SystemExit(0 if all(results) else 1)

        # --- valid address loads holdings ------------------------------
        await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
        await page.locator("#portfolio-load-btn").click()
        await page.wait_for_selector(".pf-ring", timeout=30000)
        body = await page.locator("body").inner_text()
        check("holdings load ($291.55)", "$291.55" in body)
        if MODE == "helius":
            check("freshness line says 'via helius'", "via helius" in body,
                  body[body.find("Last updated"):body.find("Last updated") + 80] if "Last updated" in body else body[:200])
            check("Helius was tried first (Helius got the RPC calls)",
                  counts["helius"] >= 2, str(counts))
            check("relay never called when Helius answers",
                  counts["relay"] == 0, str(counts))
            check("no direct endpoint called when Helius answers",
                  counts["mainnet-beta"] == 0 and counts["publicnode"] == 0 and counts["ankr"] == 0,
                  str(counts))
        elif MODE == "nokey":
            check("freshness line says 'via relay' (no key saved)",
                  "via relay" in body)
            check("Helius never called with no key saved",
                  counts["helius"] == 0, str(counts))
            check("relay answered the RPC calls (v8.2 order unchanged)",
                  counts["relay"] >= 2, str(counts))
        elif MODE == "helius403":
            check("freshness line says 'via relay' after Helius 403",
                  "via relay" in body)
            check("Helius was tried first, then fell through",
                  counts["helius"] >= 1 and counts["relay"] >= 2, str(counts))
        check("no RPC error shown", "Solana RPC blocked" not in body)

        print("RPC COUNTS:", json.dumps(counts))
        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.3 DOM checks passed (RPC_MODE={MODE})")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
