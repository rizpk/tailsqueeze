"""TailSqueeze v8.4 DOM checks — P&L chronology fix + Arena animation
(Dec 3: Riz reported the wallet scan works on Helius but the P&L
section stayed blank. Live diagnosis on his wallet, 200 signatures:
151 txs (75.5%) have no token balance change at all, 34 are
single-token trades, 8 stable-only, 6 failed, 1 multi-token, 0 null.
Two code bugs killed the P&L: (1) transactions were walked
NEWEST-first, so a sell was processed before the buy that funded it
and realised P&L was never recorded; (2) 200 unpaced getTransaction
calls 429 the RPC and every failure was silently skipped. v8.4
processes oldest-first, paces (150 ms) with retries, extends the
window to 500 signatures, and shows per-token Avg buy / First buy /
Last sell / Quantity / Realised / Unrealised with plain-words reasons
and the earliest scanned date when a token has no buy in the window.

Also v8.4: Arena / pot prices refresh every 12s (was 30s) with a
green/red flash + arrow on moves, a central AI orb on the Arena page
(CellGemma's page was the VISUAL reference only — CellGemma is a
DeepMind biology model and is NOT integrated; the orb is inline
SVG + CSS), and a radar scan sweep on the Squeezes tab while a scan
runs.

Run in two modes (one browser run per mode):
  RPC_MODE=pnl    Helius key pre-seeded; wallet loads; P&L table
                  shows correct realised math on stubbed txs
                  (buy 1,000,000 BONK for 0.1 SOL, sell 500,000 for
                  0.06 SOL at SOL $72.62: realised +$0.73,
                  unrealised +$6.37, avg buy $0.0000073,
                  first buy $0.0000073, last sell $0.0000087)
  RPC_MODE=anim   Arena orb present, freshness says 12 seconds,
                  scan sweep present while scanning, flash helper
                  returns green/red spans

Usage: python3 -m http.server 8140 (project root) then
  RPC_MODE=pnl python3 tests/v84-smoke.py
"""
import asyncio, json, os, random
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RPC_MODE", "pnl")
assert MODE in ("pnl", "anim"), MODE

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


# Signatures are NEWEST-first from the RPC: the sell (Apr 5) is listed
# before the buy (Apr 3). The old code processed them in that order and
# lost the realised P&L; v8.4 must process oldest-first.
# Buy: 0.1 SOL out ($7.26) for 1,000,000 BONK -> avg $0.00000726.
# Sell: 500,000 BONK for 0.06 SOL in ($4.3572) -> $0.0000087144.
# Realised = 4.3572 - 0.00000726*500000 = +$0.73.
# Unrealised = (0.00002 - 0.00000726) * 500,000 held = +$6.37.
TXS = {
    "sig-buy": tx("sig-buy", 2500000000, 2400000000, [], [(BONK_MINT, 1000000)]),
    "sig-sell": tx("sig-sell", 2400000000, 2460000000,
                   [(BONK_MINT, 1000000)], [(BONK_MINT, 500000)]),
}
SIGS = [
    {"signature": "sig-sell", "blockTime": 1712366400},  # 2024-04-06
    {"signature": "sig-buy", "blockTime": 1712102400},   # 2024-04-03
]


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

        counts = {"helius": 0, "relay": 0}

        # Pre-seed a Helius key (fake placeholder only — never a real key).
        await page.add_init_script(
            "localStorage.setItem('ts_settings', JSON.stringify("
            "{apiKey: '', keyKind: 'demo', heliusKey: 'test-key-123'}));")

        async def rpc_route(route, host):
            counts[host] += 1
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
                await route.fulfill(json=rpc_result(SIGS))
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
        body = await page.locator("body").inner_text()
        check("footer shows TailSqueeze v8.4", "TailSqueeze v8.4" in body)

        if MODE == "anim":
            # --- Arena orb + 12s freshness ---------------------------
            await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1500)
            body = await page.locator("body").inner_text()
            check("Arena page shows the AI orb",
                  "The AI core scans every strategy at once" in body)
            check("Arena orb element is in the DOM",
                  await page.locator(".ai-orb").count() == 1)
            check("Arena freshness says prices refresh every 12 seconds",
                  "refresh every 12 seconds" in body or "refreshes every 12 seconds" in body)
            check("Arena does NOT mention a 30-second refresh",
                  "30 seconds" not in body)
            # --- flash helper (green up / red down) ------------------
            up = await page.evaluate(
                "() => { state.priceFlash = {bitcoin: {dir: 'up', at: Date.now()}};"
                " return flashNowHtml('bitcoin', 50000); }")
            check("price move up flashes green with ▲",
                  "flash-up" in up and "▲" in up, up)
            down = await page.evaluate(
                "() => { state.priceFlash = {bitcoin: {dir: 'down', at: Date.now()}};"
                " return flashNowHtml('bitcoin', 49000); }")
            check("price move down flashes red with ▼",
                  "flash-down" in down and "▼" in down, down)
            plain = await page.evaluate(
                "() => { state.priceFlash = {}; return flashNowHtml('bitcoin', 50000); }")
            check("no recent move renders a plain price (no stale flash)",
                  "flash-up" not in plain and "flash-down" not in plain, plain)
            css = await page.evaluate(
                "() => fetch('styles.css').then(r => r.text())")
            check("CSS defines the flash classes + orb + sweep",
                  ".flash-up" in css and ".flash-down" in css
                  and ".ai-orb" in css and ".scan-sweep" in css)
            # --- scan sweep while the auto-scan runs -----------------
            await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_timeout(1000)
            check("scan sweep element present while scanning",
                  await page.locator(".scan-sweep").count() >= 1)
            print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
            await browser.close()
            print(f"\n{sum(results)}/{len(results)} v8.4 DOM checks passed (RPC_MODE={MODE})")
            raise SystemExit(0 if all(results) else 1)

        # --- MODE=pnl: load the wallet, check the P&L table ---------
        await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
        await page.locator("#portfolio-load-btn").click()
        await page.wait_for_selector(".pf-ring", timeout=30000)
        await page.wait_for_function(
            "() => document.body.innerText.includes('Wallet performance')",
            timeout=15000)
        await page.wait_for_function(
            "() => document.body.innerText.includes('Avg buy') "
            "|| document.body.innerText.includes('Could not read transaction history')",
            timeout=30000)
        body = await page.locator("body").inner_text()
        check("holdings load ($291.55)", "$291.55" in body)
        check("freshness line says 'via helius'", "via helius" in body)
        check("P&L table has Avg buy column", "Avg buy" in body)
        check("P&L table has First buy column", "First buy" in body)
        check("P&L table has Last sell column", "Last sell" in body)
        check("P&L table has Quantity column", "Quantity" in body)
        # Chronology fix: sell listed first in the sigs, buy second —
        # realised must still be +$0.73 (old code showed $0 / blank).
        check("BONK realised P&L is +$0.73 (sell after buy, oldest-first)",
              "+$0.73" in body, body[body.find("BONK"):body.find("BONK") + 400])
        check("BONK unrealised P&L is +$6.37",
              "+$6.37" in body)
        check("BONK avg buy price shown ($0.00000726)",
              "$0.00000726" in body)
        check("BONK last sell price shown ($0.00000871)",
              "$0.00000871" in body)
        check("BONK quantity bought/sold shown",
              "1,000,000" in body and "500,000" in body)
        check("window dates shown (03/04/2024 → 06/04/2024)",
              "03/04/2024" in body and "06/04/2024" in body)
        check("USDC row explains no buys in plain words with earliest date",
              "No buys in the scanned window" in body and "03/04/2024" in body)
        check("P&L states the realised formula",
              "Realised = (sell price" in body)
        check("P&L still labelled Estimated / rough / not tax-accurate",
              "rough estimate, not exact and not tax-accurate" in body)
        check("no RPC error shown", "Solana RPC blocked" not in body)

        print("RPC COUNTS:", json.dumps(counts))
        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.4 DOM checks passed (RPC_MODE={MODE})")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
