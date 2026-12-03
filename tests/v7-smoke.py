"""TailSqueeze v7 DOM checks (stubbed transport, same pattern as
v6-smoke.py — the VM's Chromium cannot tunnel the egress proxy, so
CoinGecko/Jupiter are answered from the real Dec 2 snapshot).
Checks the Dec 3 modal fix (Riz: the "Run all best trades" confirm
dialog ran past the bottom of the screen with no scroll and no visible
buttons — arrow keys and mouse drag did not scroll it either):
  1. AI confirm dialog opens via the real #ai-run-btn; Confirm + Cancel
     are visible WITHOUT scrolling, and stay visible after scrolling the
     dialog body to the bottom
  2. dialog body scrolls (scrollHeight > clientHeight at phone size),
     arrow keys / PageDown / End move it
  3. Esc closes the dialog; the x button closes it; backdrop click
     closes it; Tab stays trapped inside the dialog
  4. the same holds for the freshness dialog (buttons visible, Esc closes)
  5. Strategies toggles: a failed row (Bollinger 1m) and a not-backtested
     row (Bollinger 3m) stay Off when clicked, with a reason shown; the
     one passing row (Bollinger 1H) toggles Off and back On, and the
     "N strategies active" header count follows it
Note: the stubbed Dec 2 snapshot has 0 Ready coins, so the test seeds
two Ready coins into the scanned state (real coins, real plan shape)
and re-renders — the dialog itself is then opened through the real
button, with the real trade math and copy unchanged.
Note 2: the stub answers the tokenised-stocks category call with an
empty list — in production it returns real xstocks, but the stub cannot
tell a category call from the main markets call, and returning the
crypto markets there would let the Stocks scan re-analyse BTC/ETH and
wipe the seeded Ready state (a stub artifact, not an app bug).
Usage: python3 -m http.server 8139 (project root) then
  TAILSQUEEZE_URL=http://localhost:8139/ python3 tests/v7-smoke.py
"""
import asyncio, json, os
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

# Two real scanned coins become Ready (Short) so the dialog has the
# same tall content Riz saw: 2 picks + Ready list + "Before you confirm".
SEED_JS = """() => {
  const coins = [...state.coins.values()].filter(c => c.analysis && c.analysis.plan && c.meta && c.meta.id);
  const seeded = [];
  for (const c of coins.slice(0, 2)) {
    const a = c.analysis, p = a.price || 1;
    a.ok = true; a.state = 'ready'; a.direction = 'down';
    a.atr = p * 0.02; a.squeezeStrength = 0.9;
    a.bandwidthPct = 0.05 + seeded.length * 0.01;
    const entry = p * 0.99, stop = p * 1.04, target = p * 0.91;
    a.plan.short = { entry, stop, target,
      sizeCoins: 1 / Math.abs(entry - stop), positionUsd: entry / Math.abs(entry - stop) };
    seeded.push(c.meta.name);
  }
  render();
  return seeded;
}"""

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


async def buttons_visible(page):
    """Confirm + Cancel bounding boxes fully inside the viewport."""
    vp = page.viewport_size
    out = {}
    for sel in ("#modal-confirm", "#modal-close"):
        box = await page.locator(sel).bounding_box()
        out[sel] = bool(box and box["y"] >= 0 and box["y"] + box["height"] <= vp["height"]
                        and box["x"] >= 0 and box["x"] + box["width"] <= vp["width"])
    return out


async def main():
    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox"])
        ctx = await browser.new_context(viewport={"width": 1366, "height": 768})
        page = await ctx.new_page()
        errors = []
        page.on("pageerror", lambda e: errors.append(str(e)))
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)

        async def route_handler(route):
            url = route.request.url
            if "category=xstocks-ecosystem" in url:
                # tokenised stocks: no stubbed data — an empty list keeps
                # the Stocks scan from re-analysing crypto coins (see Note 2)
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
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".scan-summary", timeout=120000)

        seeded = await page.evaluate(SEED_JS)
        check("seeded 2 Ready coins for the dialog", len(seeded) == 2, seeded)
        check("Run all best trades button enabled after seeding",
              not await page.locator("#ai-run-btn").is_disabled(),
              await page.locator("#ai-run-btn").inner_text())

        # --- AI confirm dialog at desktop size -----------------------
        await page.locator("#ai-run-btn").click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        body_text = await page.locator("#modal-body").inner_text()
        check("dialog shows the picks + Before you confirm",
              "AI Mode picked the" in body_text and "Before you confirm" in body_text
              and seeded[0] in body_text, body_text[:80].replace("\n", " "))
        check("dialog body gets keyboard focus on open",
              await page.evaluate("document.activeElement.id") == "modal-body")
        vis = await buttons_visible(page)
        check("Confirm visible without scrolling (1366x768)", vis["#modal-confirm"])
        check("Cancel visible without scrolling (1366x768)", vis["#modal-close"])
        dims = await page.evaluate(
            "() => { const b = document.querySelector('#modal-body');"
            " return { sh: b.scrollHeight, ch: b.clientHeight, st: b.scrollTop }; }")
        check("dialog body has its own scroll region", dims["ch"] > 0, dims)

        # keyboard scrolling: arrows + PageDown move the body
        await page.keyboard.press("ArrowDown")
        await page.keyboard.press("PageDown")
        st1 = await page.evaluate("document.querySelector('#modal-body').scrollTop")
        check("ArrowDown/PageDown scroll the dialog body", st1 > 0, f"scrollTop {st1}")
        await page.keyboard.press("End")
        st2 = await page.evaluate(
            "() => { const b = document.querySelector('#modal-body');"
            " return b.scrollTop + b.clientHeight >= b.scrollHeight - 2; }")
        check("End scrolls the dialog body to the bottom", st2)
        vis2 = await buttons_visible(page)
        check("Confirm still visible after scrolling to bottom", vis2["#modal-confirm"])
        check("Cancel still visible after scrolling to bottom", vis2["#modal-close"])

        # Tab stays trapped inside the dialog
        await page.keyboard.press("Tab")
        await page.keyboard.press("Tab")
        await page.keyboard.press("Tab")
        trapped = await page.evaluate(
            "() => document.querySelector('#modal').contains(document.activeElement)")
        check("Tab stays trapped inside the dialog", trapped,
              await page.evaluate("document.activeElement.id"))

        # Esc closes
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(300)
        check("Esc closes the dialog",
              await page.locator("#modal.open").count() == 0)

        # x button closes
        await page.locator("#ai-run-btn").click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        await page.locator("#modal-x").click()
        await page.wait_for_timeout(300)
        check("x button closes the dialog",
              await page.locator("#modal.open").count() == 0)

        # backdrop click closes
        await page.locator("#ai-run-btn").click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        await page.mouse.click(10, 10)
        await page.wait_for_timeout(300)
        check("backdrop click closes the dialog",
              await page.locator("#modal.open").count() == 0)

        # --- freshness dialog: same pattern --------------------------
        await page.locator("[data-freshness]").first.click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        vis3 = await buttons_visible(page)
        check("freshness dialog Close visible without scrolling", vis3["#modal-confirm"])
        check("freshness dialog Cancel visible without scrolling", vis3["#modal-close"])
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(300)
        check("Esc closes the freshness dialog",
              await page.locator("#modal.open").count() == 0)

        # --- phone size: content is taller than the viewport ---------
        await page.set_viewport_size({"width": 390, "height": 844})
        await page.wait_for_timeout(500)
        await page.locator("#ai-run-btn").click()
        await page.wait_for_selector("#modal.open", timeout=10000)
        dims_p = await page.evaluate(
            "() => { const b = document.querySelector('#modal-body');"
            " return { sh: b.scrollHeight, ch: b.clientHeight }; }")
        check("dialog body scrolls at phone size (390x844)",
              dims_p["sh"] > dims_p["ch"], dims_p)
        vis4 = await buttons_visible(page)
        check("Confirm visible without scrolling (390x844)", vis4["#modal-confirm"])
        check("Cancel visible without scrolling (390x844)", vis4["#modal-close"])
        await page.evaluate(
            "() => { const b = document.querySelector('#modal-body'); b.scrollTop = b.scrollHeight; }")
        vis5 = await buttons_visible(page)
        check("Confirm still visible at bottom (390x844)", vis5["#modal-confirm"])
        check("Cancel still visible at bottom (390x844)", vis5["#modal-close"])
        await page.keyboard.press("Escape")
        await page.wait_for_timeout(300)
        check("Esc closes the dialog at phone size",
              await page.locator("#modal.open").count() == 0)

        # --- Strategies toggles ---------------------------------------
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_timeout(1000)
        row_1h = page.locator('[data-menu-toggle="bollinger-squeeze@1H"]')
        check("Bollinger 1H starts On (only passing row)", await row_1h.is_checked())
        # failed row: Bollinger 1m loses after fees — click to turn On
        row_1m = page.locator('[data-menu-toggle="bollinger-squeeze@1m"]')
        check("Bollinger 1m starts Off", not await row_1m.is_checked())
        await row_1m.click()
        await page.wait_for_timeout(500)
        check("failed row stays Off after click", not await row_1m.is_checked())
        toast = await page.locator("#toasts").inner_text()
        check("failed row shows a reason", "Not enabled" in toast and "Failed the fee test" in toast, toast[:160])
        # not-backtested row: Bollinger 3m
        row_3m = page.locator('[data-menu-toggle="bollinger-squeeze@3m"]')
        check("Bollinger 3m starts Off", not await row_3m.is_checked())
        await row_3m.click()
        await page.wait_for_timeout(500)
        check("3m Not-backtested row stays Off", not await row_3m.is_checked())
        toast2 = await page.locator("#toasts").inner_text()
        check("3m row shows 'Not backtested yet'", "Not backtested yet" in toast2, toast2[:160])
        # spec row: Spec A 5m also failed
        row_spec = page.locator('[data-menu-toggle="spec-a@5m"]')
        await row_spec.click()
        await page.wait_for_timeout(500)
        check("spec A 5m failed row stays Off", not await row_spec.is_checked())
        # the one passing row toggles Off, header count follows, then back On
        await row_1h.click()
        await page.wait_for_timeout(500)
        check("Bollinger 1H toggles Off", not await row_1h.is_checked())
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded")
        await page.wait_for_timeout(800)
        home = await page.locator("body").inner_text()
        check("header count drops to 0 strategies active", "0 strategies active" in home)
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_timeout(800)
        row_1h2 = page.locator('[data-menu-toggle="bollinger-squeeze@1H"]')
        await row_1h2.click()
        await page.wait_for_timeout(500)
        check("Bollinger 1H toggles back On", await row_1h2.is_checked())
        await page.goto(BASE + "#/squeezes", wait_until="domcontentloaded")
        await page.wait_for_timeout(800)
        home2 = await page.locator("body").inner_text()
        check("header count back to 1 strategies active", "1 strategies active" in home2)

        print("PAGE ERRORS:", json.dumps(errors) if errors else "none")
        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v7 DOM checks passed")
    raise SystemExit(0 if all(results) else 1)


asyncio.run(main())
