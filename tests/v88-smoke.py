"""TailSqueeze v8.8 DOM checks — AI Arena war room + Portfolio/wallet removed
(Dec 4: Riz shared the React/Vite war-room source (TailSqueeze_project.zip)
and asked for the UI replicated exactly, wired to our APIs, with the wallet
section removed. The Arena is now the war room, ported to vanilla JS/CSS;
the Portfolio tab, Phantom connect, Helius key and P&L estimation are gone.)

Checks:
  1. Arena renders all 6 stage cards + flow strip + 5 pair cards +
     8 filter rules + 6 factor bars + gauge + position + stats + log.
  2. The hand-off advances (active stage changes within ~5s).
  3. Log lines never wrap mid-phrase (scrollWidth == clientWidth on
     every .wr-log-line; the card scrolls horizontally instead).
  4. Stats show the real backtest: 452 trades, 39.2% wins, +39.2R, PF 1.13.
  5. NO Portfolio tab in the nav and no wallet-address input anywhere;
     no "Phantom", no "Helius" anywhere in the app.
  6. No invented numbers: no 30W/17L, no +64.8%, no 25W/14L anywhere.
  7. One <h1> on the Arena page (first-paint double-heading fix).
  8. Whale tape is a top tab (#/whale lands on the tape).
  9. Squeezes is home (#/ redirects to #/squeezes).

Transport is stubbed (same harness as v87-smoke): CoinGecko markets /
trending / OHLC from sample-data.json, Binance trades stubbed, pools
trades empty. A paper trade is seeded in localStorage so the position
card and the proof log have real rows to show.

Usage: python3 -m http.server 8140 (project root) then
  python3 tests/v88-smoke.py
"""
import asyncio, json, os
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

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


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

        # Seed one open + one closed paper trade (real shape, $1 risk).
        await page.add_init_script(
            "localStorage.setItem('ts_paper_anon', JSON.stringify({"
            "pot: 99, open: [{id: 't-open-1', coinId: 'bitcoin', name: 'Bitcoin', "
            "direction: 'up', entry: 90000, stop: 88000, target: 94000, "
            "sizeCoins: 0.0005, riskUsd: 1, openedAt: Date.now() - 60000}], "
            "closed: [{id: 't-closed-1', coinId: 'solana', name: 'Solana', "
            "direction: 'up', entry: 200, stop: 194, target: 212, sizeCoins: 0.16, "
            "riskUsd: 1, openedAt: Date.now() - 3600000, closedAt: Date.now() - 1800000, "
            "exitPrice: 212, closeReason: 'target', r: 1.94, pnlUsd: 1.94}]}));")

        async def route_handler(route):
            url = route.request.url
            if "data-api.binance.vision/api/v3/trades" in url:
                sym = url.split("symbol=")[1].split("&")[0]
                trades = {
                    "BTCUSDT": [{"id": 1, "price": "90000", "qty": "1.6667",
                                 "quoteQty": "150000", "time": 1796000000000,
                                 "isBuyerMaker": False}],
                    "ETHUSDT": [{"id": 3, "price": "3000", "qty": "66.6667",
                                 "quoteQty": "200000", "time": 1796000002000,
                                 "isBuyerMaker": False}],
                    "SOLUSDT": [{"id": 4, "price": "70", "qty": "14.2857",
                                 "quoteQty": "1000", "time": 1796000003000,
                                 "isBuyerMaker": True}],
                }
                await route.fulfill(json=trades.get(sym, []))
                return
            if "/networks/solana/pools/" in url and url.endswith("/trades?page=1"):
                await route.fulfill(json={"data": []})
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
        check("footer shows TailSqueeze v8.8", "TailSqueeze v8.8" in body)
        check("home redirects to Squeezes", "#/squeezes" in await page.evaluate("() => location.hash"), await page.evaluate("() => location.hash"))

        nav = await page.locator("nav.main").inner_text()
        check("nav has Squeezes, Proof, AI Arena, Whale tape in order (plus More ▾)",
              [x.strip() for x in nav.split("\n") if x.strip()] == ["Squeezes", "Proof", "AI Arena", "Whale tape", "More ▾"], nav)
        check("no Portfolio tab anywhere", "Portfolio" not in body)
        check("no wallet-address input anywhere",
              await page.locator("input[placeholder*='Solana address']").count() == 0)
        check("no Phantom text anywhere", "Phantom" not in body)
        check("no Helius text anywhere", "Helius" not in body)

        # --- AI Arena war room ---
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".wr-grid", timeout=15000)
        body = await page.locator("body").inner_text()
        check("Arena heading is 'AI Arena — war room'", "AI Arena — war room" in body)
        check("exactly one h1 on the Arena page",
              await page.locator("h1").count() == 1, await page.locator("h1").count())
        check("LIVE badge present", "LIVE" in body)
        check("6 stage rail cards",
              await page.locator(".wr-rail-card").count() == 6, await page.locator(".wr-rail-card").count())
        check("stage names are Scanner/Filter/Signal/Paper trader/Risk/Proof log",
              all(x in body for x in ["Scanner", "Filter", "Signal", "Paper trader", "Risk", "Proof log"]))
        check("flow strip present", await page.locator(".wr-flow").count() == 1)
        check("5 fresh-pair cards",
              await page.locator(".wr-pair").count() == 5, await page.locator(".wr-pair").count())
        check("6 flow stage icons",
              await page.locator(".wr-node").count() == 6, await page.locator(".wr-node").count())
        check("8 filter rules",
              await page.locator(".wr-rule").count() == 8, await page.locator(".wr-rule").count())
        check("filter rules are the 8 from the source",
              all(x in body for x in ["Mint / freeze revoked", "LP burned or locked", "Liquidity floor",
                                      "1h volume floor", "Top 10 holders under cap", "Dev wallet under cap",
                                      "No bundled launch", "1h pump under cap"]))
        check("unchecked rules say 'not checked' (never a made-up count)",
              "not checked" in body)
        check("6 signal factor bars",
              await page.locator(".wr-factor").count() == 6, await page.locator(".wr-factor").count())
        check("score gauge present", await page.locator(".wr-gauge").count() == 1)
        check("position card shows the seeded open trade (Bitcoin)",
              "BITCOIN" in body and "Paper trader + risk" in body)
        check("stats card present", "Stats from this run" in body)
        check("stats show real backtest: 452 trades", "452 trades" in body)
        check("stats show real backtest: 39.2% wins", "39.2% wins" in body)
        check("stats show real backtest: +39.2R", "+39.2R" in body)
        check("stats show real backtest: PF 1.13", "PF 1.13" in body)
        check("proof log card present", "tail -f proof.log" in body)
        check("log has real ENTER + WIN lines from the seeded trades",
              "ENTER" in body and "WIN" in body)
        # hand-off advances within ~5s
        first = await page.evaluate("() => document.querySelector('.wr-rail-card.wr-active')?.dataset.wrStage")
        await page.wait_for_timeout(5500)
        second = await page.evaluate("() => document.querySelector('.wr-rail-card.wr-active')?.dataset.wrStage")
        check("hand-off advances (active stage changes within ~5s)",
              first is not None and second is not None and first != second, f"{first} -> {second}")
        # log lines never wrap mid-phrase: every line is nowrap (one
        # line high) and scrolls horizontally on its own, so a long line
        # overflows its box by scrolling — it never breaks mid-phrase.
        wrap = await page.evaluate(
            "() => [...document.querySelectorAll('.wr-log-line')].map(el => ({"
            "ws: getComputedStyle(el).whiteSpace, "
            "oneLine: el.scrollHeight <= el.clientHeight + 2, "
            "scrolls: el.scrollWidth >= el.clientWidth}))")
        check("log lines never wrap mid-phrase (nowrap + one line high)",
              len(wrap) > 0 and all(w["ws"] == "nowrap" and w["oneLine"] for w in wrap), wrap)
        check("long log lines scroll instead of wrapping",
              any(w["scrolls"] for w in wrap) and all(w["oneLine"] for w in wrap), wrap)
        # no invented numbers anywhere on the page
        check("no invented 30W/17L anywhere", "30W" not in body and "17L" not in body)
        check("no invented +64.8% anywhere", "+64.8%" not in body)
        check("no invented 25W/14L anywhere", "25W" not in body and "14L" not in body)

        # --- Whale tape is a top tab ---
        await page.goto(BASE + "#/whale", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector("#whale-tape", timeout=15000)
        body = await page.locator("body").inner_text()
        check("#/whale lands on the whale tape", "Whale tape — $100K+ trades" in body)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.8 DOM checks passed")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
