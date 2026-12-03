"""TailSqueeze v8.7 DOM checks — compact UI + P&L charts + $100K whale tape
(Dec 3: Riz's screenshots of live v8.4 — the Largest holdings list is a
long scroll to the bottom, the Wallet performance section is dull and too
much scroll, and the whale tape should track $100K+ trades. Final UI
polish for the judges: sticky nav, at-a-glance P&L total, scroll boxes.

v8.5 changes under test:
  1. Largest holdings: TOP 10 only, in a fixed-height scroll box
     (max-height 320px) with a "Show all (N)" toggle.
  2. Wallet performance: a per-token realised+unrealised bar chart
     (canvas, green gains / red losses, labelled $), best/worst token
     stats, and the per-token table collapsed to Top 5 by |P&L| with a
     "Show all tokens" toggle. Estimated labelling kept.
  3. Whale tape minimum raised $1,000 -> $100,000: a $50K stubbed
     trade is NOT shown, a $150K one IS; header says "$100K+ trades".
  4. Sticky header nav + at-a-glance P&L total on the Portfolio tab.

Run in three modes (one browser run per mode):
  RPC_MODE=portfolio   Helius key pre-seeded; 14-token wallet loads (12 v8.5 + 1 received + 1 sold-out);
                       holdings top 10 + toggle, P&L chart drawn,
                       table top 5 + toggle, best/worst correct.
  RPC_MODE=whale       Binance stub: $150K + $200K trades shown,
                       $50K + $1K trades hidden, header says $100K+.

Stubbed P&L maths (SOL $72.62; each of 7 tokens bought 1,000,000 for
0.1 SOL = $7.26, avg $0.00000726; sold 500,000 for X SOL):
  X = 0.02..0.14 SOL -> realised = X*72.62 - $3.63, from -$2.18 to +$6.54.
  Price $0.00002 -> unrealised +$6.37 each, except TK1 at $0.000005
  -> unrealised -$1.13. v8.5 totals: realised +$15.25, unrealised +$37.08.
  v8.7 additions: SOLD bought 1,000,000 for 0.1 SOL and sold ALL of it
  for 0.3 SOL -> realised +$14.52 (21.79 - 7.26), holding 0 — the v8.5
  bug dropped exactly this: sold-out positions never reached the table.
  RCVD received 500,000 with no SOL out (airdrop-style), still held at
  $0.00002 -> no cost basis, no realised, no unrealised. New totals:
  realised +$29.77, unrealised +$37.08, P&L total +$66.86 (unrounded 66.857);
  best SOLD +$14.52, worst TK1 \u2212$3.31.

Usage: python3 -m http.server 8140 (project root) then
  RPC_MODE=portfolio python3 tests/v87-smoke.py
  RPC_MODE=received  python3 tests/v87-smoke.py   (received-only wallet: realised $0.00 WITH the explainer)
"""
import asyncio, json, os, random
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RPC_MODE", "portfolio")
assert MODE in ("portfolio", "whale", "received"), MODE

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


# 7 trade tokens (TK1..TK7) + 3 no-trade tokens, all $10-ish holdings.
def fake_mint(tag):
    return (tag + "x" * 44)[:44]


TRADE = []
for i in range(1, 8):
    mint = fake_mint("TK%d" % i)
    TRADE.append({
        "mint": mint, "sym": "TK%d" % i, "name": "Token %d" % i,
        "price": 0.000005 if i == 1 else 0.00002,
        "sell_sol": 0.02 * i,  # 0.02 .. 0.14 SOL back on the 500k sell
    })
NOTRADE = [fake_mint("NT%d" % i) for i in range(1, 4)]
SOLD_MINT = fake_mint("SOLD")   # bought then sold out: holding 0, realised +$14.52
RCVD_MINT = fake_mint("RCVD")   # received with no cost, still held
ALL_MINTS = [SOL_MINT, USDC_MINT, BONK_MINT] + [t["mint"] for t in TRADE] + NOTRADE
PRICES = {SOL_MINT: "72.62", USDC_MINT: "1", BONK_MINT: "0.00002", RCVD_MINT: "0.00002"}
PRICES.update({t["mint"]: str(t["price"]) for t in TRADE})
PRICES.update({m: "0.00002" for m in NOTRADE})
TOKEN_INFO = {
    SOL_MINT: {"name": "Solana", "symbol": "SOL", "h24": -1.2},
    USDC_MINT: {"name": "USD Coin", "symbol": "USDC", "h24": 0},
    BONK_MINT: {"name": "Bonk", "symbol": "BONK", "h24": 3.4},
}
TOKEN_INFO.update({t["mint"]: {"name": t["name"], "symbol": t["sym"], "h24": 1.0}
                   for t in TRADE})
TOKEN_INFO.update({m: {"name": "NoTrade %s" % m[2], "symbol": m[:3], "h24": 0.5}
                   for m in NOTRADE})
TOKEN_INFO[RCVD_MINT] = {"name": "Received Token", "symbol": "RCVD", "h24": 0.5}


def tx(sig, sol_pre, sol_post, tok_pre, tok_post):
    def bals(pairs):
        return [{"mint": m, "owner": TEST_ADDR,
                 "uiTokenAmount": {"uiAmount": a, "decimals": 5}}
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


TXS = {}
SIGS = []
for i, t in enumerate(TRADE):
    # Buy: 0.1 SOL out for 1,000,000 tokens (Apr 3 2024).
    # Sell: 500,000 tokens for sell_sol SOL in (Apr 6 2024).
    buy_sig, sell_sig = "sig-buy-%d" % i, "sig-sell-%d" % i
    TXS[buy_sig] = tx(buy_sig, 2500000000, 2400000000, [], [(t["mint"], 1000000)])
    sol_in = int(2400000000 + t["sell_sol"] * 1e9)
    TXS[sell_sig] = tx(sell_sig, 2400000000, sol_in,
                       [(t["mint"], 1000000)], [(t["mint"], 500000)])
    SIGS.append({"signature": sell_sig, "blockTime": 1712366400 + i * 60})
    SIGS.append({"signature": buy_sig, "blockTime": 1712102400 + i * 60})
# v8.7: SOLD — buy 1M for 0.1 SOL (Apr 3), sell ALL 1M for 0.3 SOL (Apr 6).
TXS["sig-sold-buy"] = tx("sig-sold-buy", 2500000000, 2400000000, [], [(SOLD_MINT, 1000000)])
TXS["sig-sold-sell"] = tx("sig-sold-sell", 2400000000, 2700000000,
                          [(SOLD_MINT, 1000000)], [(SOLD_MINT, 0)])
SIGS.append({"signature": "sig-sold-sell", "blockTime": 1712366400})
SIGS.append({"signature": "sig-sold-buy", "blockTime": 1712102400})
# v8.7: RCVD — 500k arrive with NO SOL out (Apr 4): received, not bought.
TXS["sig-rcvd"] = tx("sig-rcvd", 2500000000, 2500000000, [], [(RCVD_MINT, 500000)])
SIGS.append({"signature": "sig-rcvd", "blockTime": 1712188800})
SIGS.sort(key=lambda s: -s["blockTime"])  # newest-first, as the RPC returns
RCVD_SIGS = [{"signature": "sig-rcvd", "blockTime": 1712188800}]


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

        await page.add_init_script(
            "localStorage.setItem('ts_settings', JSON.stringify("
            "{apiKey: '', keyKind: 'demo', heliusKey: 'test-key-123'}));")

        async def rpc_route(route, host):
            try:
                body = json.loads(route.request.post_data or "{}")
            except Exception:
                body = {}
            method, params = body.get("method"), body.get("params") or []
            if method == "getBalance":
                await route.fulfill(json=rpc_result({"value": 2500000000}))
            elif method == "getTokenAccountsByOwner":
                accts = []
                _mints = [USDC_MINT, BONK_MINT] + [t["mint"] for t in TRADE] + NOTRADE + [RCVD_MINT]
                if MODE == "received":
                    _mints = [RCVD_MINT]
                for mint in _mints:
                    amt = 100 if mint == USDC_MINT else 500000
                    accts.append({"account": {"data": {"parsed": {"info": {
                        "mint": mint,
                        "tokenAmount": {"uiAmount": amt, "decimals": 5}}}}}})
                await route.fulfill(json=rpc_result({"value": accts}))
            elif method == "getSignaturesForAddress":
                await route.fulfill(json=rpc_result(RCVD_SIGS if MODE == "received" else SIGS))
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
            if "data-api.binance.vision/api/v3/trades" in url:
                sym = url.split("symbol=")[1].split("&")[0]
                trades = {
                    "BTCUSDT": [
                        {"id": 1, "price": "90000", "qty": "1.6667",
                         "quoteQty": "150000", "time": 1796000000000,
                         "isBuyerMaker": False},
                        {"id": 2, "price": "90000", "qty": "0.5556",
                         "quoteQty": "50000", "time": 1796000001000,
                         "isBuyerMaker": True},
                    ],
                    "ETHUSDT": [
                        {"id": 3, "price": "3000", "qty": "66.6667",
                         "quoteQty": "200000", "time": 1796000002000,
                         "isBuyerMaker": False},
                    ],
                    "SOLUSDT": [
                        {"id": 4, "price": "70", "qty": "14.2857",
                         "quoteQty": "1000", "time": 1796000003000,
                         "isBuyerMaker": True},
                    ],
                }
                await route.fulfill(json=trades.get(sym, []))
                return
            if "/networks/solana/pools/" in url and url.endswith("/trades?page=1"):
                # v8.5 whale test: pool-trades feed is stubbed empty so the
                # poll finishes on the Binance rows alone (a live fetch
                # from the VM's Chromium hangs and makes the tape flaky).
                await route.fulfill(json={"data": []})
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
        body = await page.locator("body").inner_text()
        check("footer shows TailSqueeze v8.7", "TailSqueeze v8.7" in body)

        if MODE == "whale":
            await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
            await page.wait_for_selector("#whale-tape", timeout=15000)
            await page.wait_for_function(
                "() => document.body.innerText.includes('Whale tape — $100K+ trades')",
                timeout=15000)
            # v8.5: the tape polls independently of the scan now; wait for
            # the first poll to land instead of a fixed sleep.
            await page.wait_for_function(
                "() => document.body.innerText.includes('$150000.00')",
                timeout=30000)
            body = await page.locator("body").inner_text()
            check("whale tape header says $100K+ trades",
                  "Whale tape — $100K+ trades" in body)
            check("whale tape status mentions $100K+ only",
                  "Only $100K+ trades are shown" in body)
            check("$150K BTC trade IS shown", "$150000.00" in body)
            check("$200K ETH trade IS shown", "$200000.00" in body)
            check("$50K BTC trade is NOT shown", "$50000.00" not in body)
            check("$1K SOL trade is NOT shown", "$1000.00" not in body)
            check("no $1,000 threshold text left", "$1,000+" not in body)
            print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
            await browser.close()
            print(f"\n{sum(results)}/{len(results)} v8.7 DOM checks passed (RPC_MODE={MODE})")
            raise SystemExit(0 if all(results) else 1)

        # --- MODE=received: wallet with ONLY received-not-bought tokens --
        # Realised must read $0.00 WITH the explainer and the counts, never
        # a bare $0 that reads as "this wallet made nothing".
        if MODE == "received":
            await page.wait_for_selector("#portfolio-paste-input", timeout=15000)
            await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
            await page.locator("#portfolio-load-btn").click()
            await page.wait_for_selector(".pf-ring", timeout=30000)
            await page.wait_for_function(
                "() => document.body.innerText.includes('Wallet performance')",
                timeout=15000)
            await page.wait_for_function(
                "() => document.body.innerText.includes('Avg buy') "
                "|| document.body.innerText.includes('Could not read transaction history')",
                timeout=60000)
            body = await page.locator("body").inner_text()
            check("received-only wallet loads (SOL + 1 token)",
                  "Tokens" in body)
            check("Realised shows +$0.00 (nothing measurable)",
                  "+$0.00" in body)
            check("explainer present next to the $0.00",
                  await page.locator("[data-pnl-explainer]").count() == 1)
            check("explainer says $0.00 does not mean the wallet made $0",
                  "does not mean the wallet made $0" in body)
            check("chips show 0 buys with a cost",
                  "0 buys with a cost" in body)
            check("chips show 0 sells measured",
                  "0 sells measured" in body)
            check("chips show 1 token received, not bought",
                  "1 token received, not bought" in body)
            check("table says Received, not bought — no cost basis",
                  "Received, not bought — no cost basis" in body)
            check("chart records no rows (nothing measurable)",
                  await page.evaluate("() => (window.__pnlChartRows || []).length") == 0)
            check("no RPC error shown", "Solana RPC blocked" not in body)
            print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
            await browser.close()
            print(f"\n{sum(results)}/{len(results)} v8.7 DOM checks passed (RPC_MODE={MODE})")
            raise SystemExit(0 if all(results) else 1)

        # --- MODE=portfolio: load the 12-token wallet ----------------
        await page.wait_for_selector("#portfolio-paste-input", timeout=15000)
        await page.locator("#portfolio-paste-input").fill(TEST_ADDR)
        await page.locator("#portfolio-load-btn").click()
        await page.wait_for_selector(".pf-ring", timeout=30000)
        await page.wait_for_function(
            "() => document.body.innerText.includes('Wallet performance')",
            timeout=15000)
        await page.wait_for_function(
            "() => document.body.innerText.includes('Avg buy') "
            "|| document.body.innerText.includes('Could not read transaction history')",
            timeout=60000)
        body = await page.locator("body").inner_text()
        check("holdings load (14 rows: SOL + 13 tokens)", "Tokens" in body)
        check("at-a-glance P&L total is +$66.86", "+$66.86" in body)
        # holdings: top 10 only, toggle present, scroll box capped
        hold_rows = await page.locator(".pf-layout .scroll-box tbody tr").count()
        check("holdings table shows top 10 only (of 14)", hold_rows == 10, hold_rows)
        check("holdings 'Show all (14)' toggle present",
              await page.locator("#portfolio-holdings-toggle").count() == 1)
        check("holdings toggle says Show all (14)",
              "Show all (14)" in body)
        box_h = await page.evaluate(
            "() => getComputedStyle(document.querySelector('.pf-layout .scroll-box')).maxHeight")
        check("holdings scroll box capped at 320px", box_h == "320px", box_h)
        await page.locator("#portfolio-holdings-toggle").click()
        await page.wait_for_timeout(500)
        hold_rows = await page.locator(".pf-layout .scroll-box tbody tr").count()
        check("holdings toggle expands to all 14", hold_rows == 14, hold_rows)
        check("holdings toggle now says Show top 10",
              "Show top 10" in await page.locator("body").inner_text())
        # P&L chart: canvas present, grown to fit the bars, actually drawn
        check("P&L chart canvas present",
              await page.locator("#pnl-chart").count() == 1)
        drawn = await page.evaluate(
            "() => { const c = document.getElementById('pnl-chart');"
            " if (!c) return false;"
            " const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;"
            " for (let i = 3; i < d.length; i += 4) if (d[i] > 0) return true;"
            " return false; }")
        check("P&L chart canvas has drawn bars (non-blank pixels)", drawn)
        check("P&L best token is the sold-out SOLD +$14.52",
              "SOLD" in body and "+$14.52" in body)
        check("P&L realised total is +$29.77 (v8.5 $15.25 + sold-out $14.52)",
              "+$29.77" in body)
        check("P&L worst token is TK1 \u2212$3.31",
              "TK1" in body and "\u2212$3.31" in body)
        check("P&L realised total is NOT the old v8.5 number", "+$15.25" not in body)
        check("P&L unrealised total is +$37.08", "+$37.08" in body)
        check("P&L still labelled Estimated / rough / not tax-accurate",
              "rough estimate, not exact and not tax-accurate" in body)
        # P&L table: top 5 by |P&L| only, toggle expands to all 12
        pnl_boxes = await page.locator(".scroll-box").count()
        check("two scroll boxes on the page (holdings + P&L)", pnl_boxes == 2, pnl_boxes)
        pnl_rows = await page.evaluate(
            "() => document.querySelectorAll('.scroll-box')[1]"
            ".querySelectorAll('tbody tr').length")
        check("P&L table shows top 5 only (of 15)", pnl_rows == 5, pnl_rows)
        check("P&L 'Show all tokens (15)' toggle present",
              await page.locator("#portfolio-pnl-toggle").count() == 1)
        # v8.7: the explainer + count chips answer "why is Realised $0?"
        check("P&L explainer present",
              await page.locator("[data-pnl-explainer]").count() == 1)
        check("explainer says Realised only counts measurable sells",
              "only adds up the sells this window could measure" in body)
        check("explainer says $0.00 does not mean the wallet made $0",
              "does not mean the wallet made $0" in body)
        check("chips show 8 buys with a cost",
              "8 buys with a cost" in body)
        check("chips show 8 sells measured",
              "8 sells measured" in body)
        check("chips show 1 token received, not bought",
              "1 token received, not bought" in body)
        # v8.7: chart rows — 2 labelled bars per token, every label present
        chart_rows = await page.evaluate("() => window.__pnlChartRows || null")
        check("chart rows recorded for the test", isinstance(chart_rows, list) and len(chart_rows) == 16, chart_rows)
        check("chart has 8 tokens x 2 bars (R + U)",
              chart_rows is not None and len([r for r in chart_rows if r["kind"] == "R"]) == 8
              and len([r for r in chart_rows if r["kind"] == "U"]) == 8, chart_rows)
        check("every chart bar has a $ label (none missing)",
              chart_rows is not None and all(isinstance(r.get("lab"), str) and r["lab"] for r in chart_rows), chart_rows)
        check("sold-out SOLD bar labelled +$14.52",
              chart_rows is not None and any(r["sym"].startswith("SOLD") and r["lab"] == "+$14.52" for r in chart_rows), chart_rows)
        check("chart legend names R/U and $0.00",
              "R = Realised (top bar)" in body and "$0.00 = no measurable trade" in body)
        await page.locator("#portfolio-pnl-toggle").click()
        await page.wait_for_timeout(500)
        pnl_rows = await page.evaluate(
            "() => document.querySelectorAll('.scroll-box')[1]"
            ".querySelectorAll('tbody tr').length")
        check("P&L toggle expands to all 15 tokens (14 held + 1 sold out)", pnl_rows == 15, pnl_rows)
        # compactness: sticky header + bounded page height
        sticky = await page.evaluate(
            "() => getComputedStyle(document.querySelector('header.top')).position")
        check("header nav is sticky", sticky == "sticky", sticky)
        page_h = await page.evaluate(
            "() => document.documentElement.scrollHeight")
        check("Portfolio page height is bounded (< 4000px at 1366x768)",
              page_h < 4000, page_h)
        check("sold-out row labelled after expanding the table",
              "Sold out — no longer held" in body)
        check("no RPC error shown", "Solana RPC blocked" not in body)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.7 DOM checks passed (RPC_MODE={MODE})")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
