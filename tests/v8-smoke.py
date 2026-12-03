"""TailSqueeze v8 DOM checks (stubbed transport, same pattern as
v7-smoke.py — the VM's Chromium cannot tunnel the egress proxy, so
CoinGecko/Jupiter/Solana RPC/GeckoTerminal are answered from stubs).
Covers the Dec 3 v8 build — Portfolio is the HOME tab now, Squeezes
second — plus the two v7 follow-ups:
  1. Home (#/) is the Portfolio tab: paste box + "Connect Phantom" +
     "Try a demo wallet" shown prominently with no wallet loaded
  2. Squeezes is one tap away (nav link #/squeezes, cards render)
  3. Invalid address rejected with a clear message
  4. Valid address loads holdings + allocation ring + largest holdings
     (stubbed: 2.5 SOL @ $72.62, 100 USDC, 500,000 BONK @ $0.00002
     = $291.55 total; SOL 62% / tokens 38%)
  5. P&L labelled Estimated with the window shown (last 200 txs);
     stubbed history is one BONK buy (0.1 SOL) + one sell (0.06 SOL)
     -> realised +$0.73, unrealised +$6.37 (average-cost, SOL spent
     at today's SOL price — the estimate method stated on the page)
  6. Phantom-absent shows the install message + link (no silent fail)
  7. Demo wallet shows the labelled sample portfolio
  8. Arena shows "last updated HH:MM:SS" + refreshes every 30s, and a
     Stale label when a refresh fails (forced via state, label check)
  9. Footer shows TailSqueeze v8; header paste box exists
The wallet address under test comes from TAILSQUEEZE_TEST_ADDR when
set (the temp test wallet, passed at runtime only — never written to
a file); otherwise a fresh random valid address is generated, so no
real wallet address lives in this file or the zip.
Usage: python3 -m http.server 8140 (project root) then
  TAILSQUEEZE_TEST_ADDR=<addr> python3 tests/v8-smoke.py
"""
import asyncio, json, os, random
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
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
    # A fresh valid address (32 random bytes, base58) — not a real wallet.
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


TXS = {
    # Buy: 0.1 SOL out, 1,000,000 BONK in.
    "sig-buy": tx("sig-buy", 2500000000, 2400000000, [], [(BONK_MINT, 1000000)]),
    # Sell: 500,000 BONK out, 0.06 SOL in.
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

        async def route_handler(route):
            url = route.request.url
            # v8.4: the app tries the phpflux relay FIRST (then mainnet-beta),
            # so both hosts must be stubbed or every call pays a slow
            # real-network failure in this VM's Chromium before falling through.
            if "api.mainnet-beta.solana.com" in url or "phpflux.com/solana-rpc.php" in url:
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
                    # Real shape: result IS the array (not {value: [...]}),
                    # NEWEST first — the sell (Apr 5) is listed before the
                    # buy (Apr 3). v8.4 processes oldest-first, so the
                    # realised P&L still comes out +$0.73.
                    await route.fulfill(json=rpc_result(
                        [{"signature": "sig-sell"}, {"signature": "sig-buy"}]))
                elif method == "getTransaction":
                    sig = params[0] if params else ""
                    await route.fulfill(json=rpc_result(TXS.get(sig)))
                else:
                    await route.fulfill(json=rpc_result(None))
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

        # --- 1. Home is the Portfolio tab, first-launch state ---------
        body = await page.locator("body").inner_text()
        check("home is the Portfolio tab", "Portfolio — your wallet, read-only" in body)
        check("paste box shown with no wallet loaded",
              await page.locator("#portfolio-paste-input").count() == 1)
        check("Connect Phantom shown on the empty Portfolio tab",
              await page.locator("#portfolio-connect-btn").count() == 1)
        check("Try a demo wallet shown on the empty Portfolio tab",
              await page.locator("#portfolio-demo-btn").count() == 1)
        check("header paste box exists next to Connect Phantom",
              await page.locator("#header-paste-addr").count() == 1)
        check("empty state points at Squeezes one tap away",
              "Squeezes" in body and await page.locator('nav.main a[href="#/squeezes"]').count() == 1)

        # --- 2. Squeezes is one tap away ------------------------------
        await page.locator('nav.main a[href="#/squeezes"]').click()
        await page.wait_for_selector(".card", timeout=15000)
        check("Squeezes tab loads cards on one tap",
              await page.locator(".card").count() > 0)
        await page.goto(BASE, wait_until="domcontentloaded")
        await page.wait_for_selector("#portfolio-paste-input", timeout=15000)

        # --- 3. Invalid address rejected -------------------------------
        await page.locator("#portfolio-paste-input").fill("not-an-address!!")
        await page.locator("#portfolio-load-btn").click()
        await page.wait_for_timeout(800)
        body = await page.locator("body").inner_text()
        check("invalid address rejected with a clear message",
              "does not look like a Solana address" in body, body[:200].replace("\n", " "))
        check("invalid address does not load a dashboard",
              "Total value" not in body)

        # --- 4. Valid address loads holdings + ring --------------------
        await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
        await page.locator("#portfolio-load-btn").click()
        # .pf-ring only exists once the loaded dashboard renders —
        # "Total value" also appears in the empty-state lede, so it
        # cannot be the wait (it resolves before the load finishes).
        await page.wait_for_selector(".pf-ring", timeout=15000)
        body = await page.locator("body").inner_text()
        check("total value $291.55 on stubbed data", "$291.55" in body)
        check("largest holdings show SOL, USDC and BONK",
              "SOL" in body and "USDC" in body and "BONK" in body)
        check("allocation ring present", await page.locator(".pf-ring").count() == 1)
        check("SOL vs tokens split shown (62% / 38%)", "62% / 38%" in body)
        check("token count shown", "Tokens" in body)
        check("last updated time shown",
              "Last updated:" in body and "Stale" not in body)
        check("Solscan verify link present",
              await page.locator('a[href^="https://solscan.io/account/"]').count() >= 1)

        # --- 5. P&L labelled Estimated, window shown -------------------
        await page.wait_for_function(
            "() => document.body.innerText.includes('last 500 transactions')",
            timeout=15000)
        # P&L numbers arrive with the history walk, after the holdings:
        # wait for the realised figure itself, not just the section.
        await page.wait_for_function(
            "() => document.body.innerText.includes('+$0.73')",
            timeout=15000)
        body = await page.locator("body").inner_text()
        check("P&L labelled Estimated", "Estimated" in body)
        check("P&L window stated (last 500 transactions)",
              "last 500 transactions" in body)
        check("P&L method stated (average-cost)",
              "average-cost" in body)
        check("realised P&L +$0.73 on stubbed history", "+$0.73" in body)
        check("unrealised P&L +$6.37 on stubbed history", "+$6.37" in body)
        check("P&L says it is not exact / not tax-accurate",
              "not exact" in body and "not tax-accurate" in body)

        # --- 6. Phantom-absent install message --------------------------
        await page.locator("#portfolio-connect-btn").click()
        await page.wait_for_selector(".wallet-error", timeout=20000)
        err_html = await page.locator(".wallet-error").inner_html()
        check("Phantom-absent shows the install message",
              "Phantom not installed" in err_html, err_html)
        check("install message links to phantom.com/download",
              "https://phantom.com/download" in err_html, err_html)

        # --- 7. Demo wallet ---------------------------------------------
        await page.locator("#portfolio-forget-btn").click()
        await page.wait_for_selector("#portfolio-paste-input", timeout=10000)
        await page.locator("#portfolio-demo-btn").click()
        await page.wait_for_selector(".pf-ring", timeout=10000)
        body = await page.locator("body").inner_text()
        check("demo wallet shows the labelled sample portfolio",
              "Sample portfolio" in body and "$291.55" in body)
        check("demo P&L says it is not available",
              "Not available for the sample portfolio" in body)

        # --- 8. Arena freshness: 30s + last updated + stale ------------
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded")
        await page.wait_for_selector("[data-arena-freshness]", timeout=15000)
        fresh = await page.locator("[data-arena-freshness]").inner_text()
        check("Arena shows a last-updated line", "last updated" in fresh.lower(), fresh)
        check("Arena says it refreshes every 12 seconds",
              "12 seconds" in fresh, fresh)
        refresh_ms = await page.evaluate(
            "() => window.TailSqueezeConfig.scan.priceRefreshMs")
        check("price refresh interval is 12s", refresh_ms == 12000, refresh_ms)
        await page.evaluate(
            "() => { state.arenaRefresh = { at: Date.now(), ok: false, stale: true }; render(); }")
        fresh2 = await page.locator("[data-arena-freshness]").inner_text()
        check("Arena shows a Stale label when a refresh fails",
              "Stale" in fresh2, fresh2)

        # --- 9. Footer version ------------------------------------------
        body = await page.locator("body").inner_text()
        check("footer shows TailSqueeze v8", "TailSqueeze v8" in body)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8 DOM checks passed")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
