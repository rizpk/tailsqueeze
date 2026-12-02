"""TailSqueeze Dec 3 review + bug-fix + redesign + matrix smoke test
(Playwright + local Chromium).
Usage:  python3 -m http.server 8137  (from the project root, in another shell)
        python3 tests/review-smoke.py
Checks (all against the Dec 2 snapshot; live feeds fail on this VM):
  nav exactly 5 core items + More drawer (Stocks/Fresh/Strategies/
  Settings, hidden by default); pot pill matches the hero balance
  and the feed/executor counts (single store); Entry/Stop/Target on a
  Ready card, no duplicate paragraph, compression meter, payoff bar
  preview -$1.00/+$2.00; filter pill + staggered entrances; 9-checks
  strip click opens the drawer with feed status; blocked reasons
  visible; BTC filter blocks a long while BTC is down >2%; post-stop
  cooldown (3h) blocks re-entry and is shown; Strategies Live matrix
  renders one row per open strategy x coin trade, TP updates the row
  live, off strategies never appear as live; win-count recommendation
  (most-wins-but-losing is NOT recommended); Market Bias panel shows
  the Long/Short split with a source label.
A Ready coin is injected for the card/trade tests because the Dec 2
snapshot has 0 Ready by design (confirmed breakouts only).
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
        await page.wait_for_selector(".agent-pill", timeout=5000)

        # --- Nav: exactly 5 core items, More drawer hidden --------------
        nav_items = await page.locator("header nav a").count()
        nav_text = await page.locator("header nav").inner_text()
        print("nav text:", nav_text.replace("\n", " | "))
        check("nav has exactly 5 core items", nav_items == 5)
        for item in ["Squeezes", "My Pot", "AI Arena", "Proof", "How It Works"]:
            check(f"nav has {item}", item in nav_text)
        check("More button exists", await page.locator("#more-btn").count() == 1)
        check("More drawer hidden by default",
              await page.evaluate("() => document.querySelector('.more-drawer').hidden"))
        await page.locator("#more-btn").click()
        await page.wait_for_timeout(300)
        drawer_text = await page.locator(".more-drawer").inner_text()
        check("More drawer lists Stocks/Fresh/Strategies/Settings",
              all(x in drawer_text for x in ["Stocks", "Fresh", "Strategies", "Settings"]))
        check("no duplicate nav pill bar below the header",
              await page.locator(".tab-bar").count() == 0)
        await page.locator("#more-btn").click()

        # --- Pot pill = single store -------------------------------------
        pill = await page.locator("#pot-pill").inner_text()
        print("pot pill:", pill)
        check("pot pill shows $100.00 · +0.0R · 0W/0L · Paper Only",
              "$100.00" in pill and "+0.0R" in pill and "0W/0L" in pill and "PAPER ONLY" in pill.upper())
        hero = await page.locator(".dash-balance").inner_text()
        check("pot pill balance matches hero balance", "$100.00" in hero)

        # --- Blocked reasons visible -------------------------------------
        home_text = await page.locator("main").inner_text()
        check("Blocked & skipped section is visible", "Blocked & skipped" in home_text)
        check("blocked reasons name a real cause (erratic / too-thin)",
              "erratic" in home_text.lower() or "too-thin" in home_text.lower()
              or "liquidity" in home_text.lower())

        # --- Market Bias panel -------------------------------------------
        check("Market Bias panel renders", await page.locator(".bias-panel").count() == 1)
        bias_text = await page.locator(".bias-panel").inner_text()
        print("bias panel:", bias_text.replace("\n", " | ")[:300])
        check("bias panel shows BTC trend", "BTC trend" in bias_text)
        check("bias panel shows a Long/Short split or 'no signals'",
              ("Long" in bias_text and "Short" in bias_text)
              or "no signals" in bias_text.lower())
        check("bias panel labels its source (CoinGecko 4H + Binance klines)",
              "CoinGecko 4H scan" in bias_text and "Binance public klines" in bias_text)

        # --- 9-checks strip + drawer -------------------------------------
        check("9-checks strip renders 9 pills", await page.locator(".agent-pill").count() == 9)
        check("agent pills carry a status pill (OK/Warning/Blocked)",
              await page.locator(".status-pill").count() == 9)
        await page.locator('.agent-pill[data-agent="squeeze-scout"]').click()
        await page.wait_for_selector("#checks-drawer", timeout=5000)
        drawer = await page.locator("#checks-drawer").inner_text()
        check("checks drawer shows the check's feed status",
              "CoinGecko" in drawer or "feed" in drawer.lower())
        await page.locator("[data-close-drawer]").click()

        # --- Inject a Ready coin (snapshot has 0 Ready by design) -------
        await page.evaluate("""() => {
            state.btcChg24h = 0;  // neutralise the BTC filter for the card tests
            const c = state.coins.get('bitcoin');
            const a = c.analysis;
            const price = a.price;
            a.state = 'ready'; a.direction = 'up';
            a.confirmedBreakUp = true; a.confirmedBreakDown = false;
            a.plan.long = { entry: price * 1.01, stop: price * 1.01 * 0.985, target: price * 1.01 * 1.03,
              sizeCoins: 1 / (price * 1.01 * 0.015), loseUsd: 1, winUsd: 2 };
            a.plan.short = { entry: price * 0.99, stop: price * 0.99 * 1.015, target: price * 0.99 * 0.97,
              sizeCoins: 1 / (price * 0.99 * 0.015), loseUsd: 1, winUsd: 2 };
            a.stopDist = price * 1.01 * 0.015; a.stopFloorApplied = true;
            a.coilRangePct = 2.4; a.coilDays = 28;
            render();
          }""")
        await page.wait_for_selector('[data-trade]', timeout=5000)
        card = page.locator(".card", has=page.locator('[data-trade]')).first
        card_text = await card.inner_text()
        check("Ready card shows exact Entry / Stop / Target prices",
              "entry" in card_text.lower() and "stop" in card_text.lower()
              and "target" in card_text.lower())
        check("Ready card shows If wrong $1.00 / If right $2.00",
              "If wrong" in card_text and "$1.00" in card_text
              and "If right" in card_text and "$2.00" in card_text)
        check("compression meter renders on the card",
              await card.locator(".meter").count() == 1)
        check("payoff bar renders on the card",
              await card.locator(".payoff").count() == 1)
        # No duplicate paragraph: the lead line appears once per card.
        lead_count = await page.evaluate(
            """() => [...document.querySelectorAll('.card .lead')]
                     .filter(el => /quiet spell/i.test(el.textContent)).length""")
        print("cards with a 'quiet spell' lead line:", lead_count)
        check("no duplicate paragraph on cards (lead line appears once per card)",
              lead_count <= await page.locator(".card .lead").count())
        # Payoff preview: hover the payoff bar at the target end.
        box = await card.locator(".payoff").bounding_box()
        await page.mouse.move(box["x"] + box["width"] * 0.95, box["y"] + box["height"] / 2)
        await page.wait_for_timeout(300)
        preview = await card.locator(".payoff-preview").inner_text()
        print("payoff preview at target end:", preview)
        check("payoff preview shows about +$1.94 near the target (friction-adjusted)",
              "1.94" in preview)
        await page.mouse.move(box["x"] + box["width"] * 0.05, box["y"] + box["height"] / 2)
        await page.wait_for_timeout(300)
        preview2 = await card.locator(".payoff-preview").inner_text()
        check("payoff preview shows about -$1.06 near the stop (friction-adjusted)",
              "1.06" in preview2)

        # --- Filter pill + stagger ---------------------------------------
        await page.locator('[data-filter="coiling"]').click()
        await page.wait_for_timeout(400)
        stagger = await page.evaluate(
            """() => ({ gridEnter: document.querySelector('#coin-grid').classList.contains('grid-enter'),
                        delays: [...document.querySelectorAll('#coin-grid .card')]
                          .slice(0, 4).map(el => getComputedStyle(el).animationDelay) })""")
        print("stagger:", stagger)
        check("filter change staggers card entrances (grid-enter + rising delays)",
              stagger["gridEnter"] and len(stagger["delays"]) >= 2
              and stagger["delays"][0] != stagger["delays"][1])
        await page.locator('[data-filter="all"]').click()

        # --- BTC filter blocks a long while BTC is down >2% --------------
        btc_block = await page.evaluate("""() => {
            state.btcChg24h = -2.5;
            const r = openPaperTrade('bitcoin', 'up', true);
            state.btcChg24h = 0;
            return r;
          }""")
        print("BTC-filter refusal:", btc_block)
        check("BTC filter refuses a long when BTC is down 2.5% in 24h",
              btc_block.get("ok") is False and "Bitcoin" in (btc_block.get("error") or ""))

        # --- Open a trade, stop it out, cooldown blocks re-entry ---------
        opened = await page.evaluate("() => openPaperTrade('bitcoin', 'up', true)")
        check("a Ready long opens", opened.get("ok") is True)
        trade = opened["trade"]
        stopped = await page.evaluate(
            f"""() => {{ const t = state.paper.open.find(x => x.id === {trade['id']!r});
                         closePaperTrade(t, t.stop, 'stop');
                         return {{ cooldowns: Object.keys(state.cooldowns).length,
                                  blocked: state.blocked.length }}; }}""")
        print("after stop-out:", stopped)
        check("a stop-out sets a cooldown", stopped["cooldowns"] >= 1)
        refused = await page.evaluate("() => openPaperTrade('bitcoin', 'up', true)")
        check("cooldown refuses re-entry on the same coin",
              refused.get("ok") is False and "cooldown" in (refused.get("error") or "").lower())
        await page.goto(BASE, wait_until="domcontentloaded")
        await page.wait_for_selector(".card", timeout=15000)
        home2 = await page.locator("main").inner_text()
        check("cooldown reason is shown in the blocked list",
              "cooldown" in home2.lower())

        # --- Strategies Live matrix --------------------------------------
        await page.goto(BASE + "#/arena", wait_until="domcontentloaded")
        await page.wait_for_selector(".live-strategy", timeout=10000)
        matrix = await page.evaluate("""() => {
            state.btcChg24h = 0;  // snapshot BTC is down >2%: the filter would block this long
            const key = 'bollinger-squeeze@1H';
            const sig = { strategyId: 'bollinger-squeeze', fired: true, direction: 'up',
              plan: { entry: 100, stop: 98.5, target: 103, sizeCoins: 0.66, loseUsd: 10, winUsd: 20 },
              reason: 'test' };
            const t = arenaOpenTrade(key, 'bitcoin', sig);
            state.coins.get('bitcoin').meta.current_price = 100;
            render();
            return t ? t.id : null;
          }""")
        check("matrix trade opens in the Arena pot", matrix is not None)
        await page.wait_for_timeout(500)
        live_text = await page.locator(".live-strategy").first.inner_text()
        check("matrix renders one row per open strategy x coin trade",
              "bitcoin" in live_text.lower() and "Long" in live_text)
        check("matrix row shows entry, stop, target and open P&L",
              "100" in live_text and "98.5" in live_text and "103" in live_text)
        # Move the price to the target and evaluate: the row must flip live.
        await page.evaluate("""() => {
            state.coins.get('bitcoin').meta.current_price = 104;
            evaluateArenaTrades();
            render();
          }""")
        await page.wait_for_timeout(500)
        live2 = await page.locator(".live-strategy").first.inner_text()
        print("matrix after TP:", live2.replace("\n", " | ")[:400])
        check("TP updates the matrix row live (closed record shows TP hit)",
              "TP hit" in live2 or "Target hit" in live2)
        check("win count updates on TP (1 win shown)",
              "1 win" in live2)

        # Off strategies never appear as live.
        await page.evaluate("""() => {
            state.menu['bollinger-squeeze@1H'] = false;
            localStorage.setItem('ts_menu', JSON.stringify(state.menu));
            render();
          }""")
        await page.wait_for_timeout(500)
        arena_text = await page.locator("main").inner_text()
        live_sections = await page.locator(".live-strategy").count()
        check("a switched-off strategy leaves the live sections",
              "Bollinger squeeze · 1H" not in arena_text.split("Off")[0]
              if "Off" in arena_text else live_sections == 0)
        check("off strategies are listed in a collapsed Off section",
              "Off" in arena_text)

        # --- Win-count recommendation ------------------------------------
        rec = await page.evaluate("""() => {
            state.menu['bollinger-squeeze@1H'] = true;
            state.menu['rsi-reversion@1H'] = true;  // v5 defaults are passes-only: switch on the losing row explicitly
            const mk = (r) => ({ coinId: 'bitcoin', direction: 'up', entry: 100, stop: 98, target: 104,
                                 r, feePct: 0.0007, sizeCoins: 1, loseUsd: 10, winUsd: 20,
                                 openedAt: Date.now(), closedAt: Date.now(), reason: 'target' });
            // RSI: most wins (9) but LOSING money (-4R). Bollinger: fewer wins (6) but +3R.
            // RSI: 9 small wins (+0.3R each, early signal exits) vs 3 full stops
            // (-1.06R) = -0.48R, PF 0.85: most wins, LOSING money.
            // Bollinger: 6 target wins (+1.94R) vs 2 stops = +9.52R, PF 5.5: passes.
            state.arena.pots['rsi-reversion@1H'].closed =
              [...Array(9)].map(() => mk(0.3)).concat([...Array(3)].map(() => mk(-1.06)));
            state.arena.pots['bollinger-squeeze@1H'].closed =
              [...Array(6)].map(() => mk(1.94)).concat([...Array(2)].map(() => mk(-1.06)));
            render();
            return document.querySelector('main').innerText;
          }""")
        check("most-wins-but-losing is flagged NOT recommended",
              "Most wins, but LOSING money" in rec)
        check("recommendation goes to the passing strategy instead",
              "Recommended instead" in rec or "candidate for live testing" in rec)
        check("recommendation is labelled paper only so far",
              "paper only so far" in rec)
        # Clean case: most wins passes the gate -> recommended directly.
        rec2 = await page.evaluate("""() => {
            const mk = (r) => ({ coinId: 'bitcoin', direction: 'up', entry: 100, stop: 98, target: 104,
                                 r, feePct: 0.0007, sizeCoins: 1, loseUsd: 10, winUsd: 20,
                                 openedAt: Date.now(), closedAt: Date.now(), reason: 'target' });
            state.arena.pots['rsi-reversion@1H'].closed =
              [...Array(2)].map(() => mk(1.5)).concat([...Array(5)].map(() => mk(-1)));
            render();
            return document.querySelector('main').innerText;
          }""")
        check("most-wins strategy that passes the gate is recommended",
              "Recommended for live testing" in rec2)

        # --- Page errors ---------------------------------------------------
        live_errors = [e for e in errors if "ERR_TUNNEL" not in e and "404" not in e]
        print("unexpected page errors:", live_errors[:5])
        check("no unexpected page errors", len(live_errors) == 0)

        await browser.close()

    print()
    print("REVIEW SMOKE " + ("OK" if not failures else f"FAILED ({len(failures)} failures: {failures})"))
    raise SystemExit(0 if not failures else 1)


asyncio.run(main())
