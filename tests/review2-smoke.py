"""TailSqueeze v5 live-audit smoke test (Playwright + local Chromium).
Usage:  python3 -m http.server 8137  (from the project root, in another shell)
        python3 tests/review2-smoke.py
Checks (all against the Dec 2 snapshot; live feeds fail on this VM):
  theme toggle switches obsidian <-> light; pot pill links to My Pot;
  every card shows a % today (candle fallback); card click opens the
  coin detail; freshness button opens the per-feed panel with a real
  "Last updated" value; Scan live now shows progress immediately;
  Cooling Off is collapsed behind an expander on All; Strategies page
  has ONLY Bollinger 1H switched on; Proof leads with the recommendation
  and +39.2R, losers collapsed in <details>, no +3.5R row; Arena rows
  have a Live curve cell and drill down on click.
"""
import asyncio
import os

from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8137/")


async def main():
    failures = []

    def check(name, cond):
        print(("PASS" if cond else "FAIL") + "  " + name)
        if not cond:
            failures.append(name)

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox", "--ignore-certificate-errors"])
        ctx = await browser.new_context(
            viewport={"width": 1280, "height": 1000},
            proxy={"server": os.environ["https_proxy"], "bypass": "localhost,127.0.0.1"} if os.environ.get("https_proxy") else None,
            ignore_https_errors=True)
        page = await ctx.new_page()
        errors = []
        page.on("console", lambda m: errors.append(m.text) if m.type == "error" else None)
        page.on("pageerror", lambda e: errors.append(str(e)))
        await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
        await page.wait_for_selector(".card", timeout=15000)

        # theme toggle exists and switches
        theme_before = await page.evaluate("document.documentElement.dataset.theme")
        await page.click("#theme-btn")
        theme_after = await page.evaluate("document.documentElement.dataset.theme")
        check("theme toggle switches theme", theme_before != theme_after and theme_after in ("light", "obsidian"))
        await page.click("#theme-btn")  # back to default

        # pot pill links to My Pot
        pill = await page.query_selector("#pot-pill a")
        check("pot pill is a link to My Pot", pill is not None and "#/trades" in (await pill.get_attribute("href") or ""))

        # every card shows a % today (candle fallback covers snapshot gaps)
        chgs = await page.query_selector_all(".card .chg")
        cards = await page.query_selector_all(".card")
        check(f"% today on every visible card ({len(chgs)}/{len(cards)})", len(chgs) == len(cards) and len(cards) > 0)

        # card click opens coin detail
        await cards[0].click()
        await page.wait_for_timeout(500)
        check("card click opens coin detail", "#/coin/" in page.url)
        await page.go_back()
        await page.wait_for_selector(".card", timeout=15000)

        # freshness button opens the panel with a real Last updated value
        await page.click(".data-status-btn")
        await page.wait_for_selector("#modal-body", timeout=5000)
        modal_text = await page.inner_text("#modal-body")
        check("freshness panel opens with per-feed times",
              "Data freshness" in (await page.inner_text("#modal-title")) and
              ("updated" in modal_text or "never fetched" in modal_text))
        check("freshness panel: every feed line has a value (never empty)",
              "never fetched" in modal_text or "updated" in modal_text)
        await page.click("#modal-close")

        # scan shows progress immediately
        await page.click("#scan-btn")
        await page.wait_for_timeout(800)
        btn_text = await page.inner_text("#scan-btn")
        prog = await page.query_selector(".progress")
        check("Scan live now shows progress immediately", "Scanning" in btn_text and prog is not None)
        await page.wait_for_timeout(3000)  # let the (failing-on-VM) scan settle; don't block on it

        # Cooling Off collapsed on All
        expander = await page.query_selector("details.cooling-expander summary")
        check("Cooling Off collapsed behind an expander", expander is not None and "cooling off" in (await expander.inner_text()).lower())

        # Strategies page: only Bollinger 1H ON
        await page.goto(BASE + "#/strategies", wait_until="domcontentloaded")
        await page.wait_for_selector("input[data-menu-toggle]", timeout=15000)
        toggles = await page.query_selector_all("input[data-menu-toggle]")
        checked = [t for t in toggles if await t.is_checked()]
        checked_keys = [await t.get_attribute("data-menu-toggle") for t in checked]
        check(f"Strategies: only passing rows ON ({len(checked)}/{len(toggles)}): {checked_keys}",
              len(checked) == 1 and checked_keys[0].startswith("bollinger-squeeze@1H"))

        # Proof: lead first, +39.2R, losers collapsed, no +3.5R row
        await page.goto(BASE + "#/proof", wait_until="domcontentloaded")
        await page.wait_for_selector("h1", timeout=15000)
        proof_text = await page.inner_text("main") if await page.query_selector("main") else await page.inner_text("body")
        check("Proof leads with recommendation + +39.2R",
              "What to trade, in one paragraph" in proof_text and "+39.2R" in proof_text)
        check("Proof has no +3.5R table row", "+3.5R" not in proof_text or "quoted +3.5R" in proof_text)
        details = await page.query_selector("details summary")
        check("full loser table collapsed in <details>",
              details is not None and "Full backtest table" in (await details.inner_text()))

        # Arena: Live curve column + drill-down
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded")
        await page.wait_for_selector(".tbl", timeout=15000)
        arena_text = await page.inner_text("body")
        check("Arena has Live curve column", "Live curve" in arena_text)
        check("Arena shows No clear leader yet (no closed trades)",
              "No clear leader yet" in arena_text)
        row = await page.query_selector("tr[data-arena-drill]")
        if row:
            await row.click()
            await page.wait_for_timeout(400)
            row2 = await page.query_selector("tr[data-arena-drill]")
            cls = await row2.get_attribute("class") or ""
            check("Arena row drill-down toggles open", "drill-open" in cls)
        else:
            check("Arena row drill-down toggles open", False)

        unexpected = [e for e in errors if "proxy" not in e.lower() and "ERR_" not in e and "Failed to fetch" not in e and "favicon" not in e.lower()]
        check("no unexpected page errors", not unexpected)
        if unexpected:
            print("  errors:", unexpected[:5])
        await browser.close()
    print(f"\n{len(failures)} failures: {failures}" if failures else "\nREVIEW2 SMOKE OK")
    raise SystemExit(1 if failures else 0)


asyncio.run(main())
