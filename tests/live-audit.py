#!/usr/bin/env python3
"""TailSqueeze live-audit test (no browser, no DOM).
Fetches the PUBLIC live files from https://rizpk.github.io/tailsqueeze/
and checks for the v5 markers. Run any time; it is EXPECTED to FAIL
against the live site until Riz pushes v8 (the live site is still
the v2 tree after the Dec 3 rebase took the wrong side — see STATUS.md).
Usage: python3 tests/live-audit.py
Exit 0 = live matches the local v8.9 tree. Exit 1 = live is behind.
"""
import os
import sys
import urllib.request

# Default: the PUBLIC live site. For a local check before pushing:
#   TS_AUDIT_BASE=file:///home/hatch/workspace/long-tail-tailsqueeze/ python3 tests/live-audit.py
BASE = os.environ.get("TS_AUDIT_BASE", "https://rizpk.github.io/tailsqueeze/")
FILES = ["index.html", "app.js", "squeeze.js", "config.js", "styles.css"]

# (name, file, needle, must_be_present)
MARKERS = [
    ("theme toggle button", "index.html", 'id="theme-btn"', True),
    ("obsidian theme", "styles.css", "#0B0E14", True),
    ("4-tab nav + More drawer", "index.html", 'id="more-btn"', True),
    ("single shared counters", "app.js", "dashboardCounters()", True),
    ("lastSignal anti-churn fix", "app.js", "lastSignal", True),
    ("menu defaults are passes-only", "app.js", "d[e.key] = passesFeeTest(bt);", True),
    ("no blanket 1H-ON rule", "app.js", "e.interval === '1H' ||", False),
    ("no old duplicate card paragraph", "app.js",
     "Its quiet spell just ended and it is starting to move. The direction is not settled yet.", False),
    ("Bollinger Jun-Dec +39.2R", "app.js", "+39.2R", True),
    ("no +3.5R table row", "app.js", "<td><strong>+3.5R</strong></td>", False),
    ("Proof leads with recommendation", "app.js", "What to trade, in one paragraph.", True),
    ("Cooling Off expander", "app.js", "cooling-expander", True),
    ("freshness panel", "app.js", "showFreshnessPanel", True),
    ("win-count recommendation", "app.js", "arenaRecommend", True),
    # v6 markers (Dec 3 live-audit fixes)
    ("version in footer", "index.html", "TailSqueeze v8", True),
    ("no old v8.2 header left", "app.js", "v8.2 dashboard", False),
    ("no old v8 header left", "app.js", "v8 dashboard", False),
    ("no v7 header left", "app.js", "v7 dashboard", False),
    ("no v6 header left", "app.js", "v6 dashboard", False),
    ("no v3 header left", "app.js", "v3 dashboard", False),
    # v7 markers (Dec 3 modal fix — "Run all best trades" dialog had no
    # scroll and no visible buttons; every dialog shares one modal)
    ("modal box capped at 85vh", "styles.css", "max-height: 85vh", True),
    ("modal body scrolls on its own", "styles.css", "#modal-body { overflow-y: auto", True),
    ("modal actions are a sticky footer", "styles.css", "position: sticky; bottom: 0", True),
    ("modal close button in header", "index.html", 'id="modal-x"', True),
    ("modal body is keyboard-focusable", "index.html", 'id="modal-body" tabindex="0"', True),
    ("modal opens via openModal()", "app.js", "function openModal()", True),
    ("modal Esc + focus trap", "app.js", "modalKeyHandler", True),
    ("modal keyboard scrolling", "app.js", "PageDown') body.scrollTop +=", True),
    ("page scroll locked while dialog open", "app.js", "document.body.style.overflow = 'hidden'", True),
    ("no direct modal open left", "app.js", "$('#modal').classList.add('open')", False),
    # v7 markers (Dec 3 Strategies toggle fix — clicking a checkbox did
    # nothing visible: state saved, page never re-rendered)
    ("shared fee-test gate", "app.js", "function passesFeeTest", True),
    ("strategies toggle gated", "app.js", "function menuGate", True),
    ("gate rejection shows a reason", "app.js", "toastNote('Not enabled", True),
    ("toggle re-renders the page", "app.js", "state.menu[key] = t.checked", True),
    ("scan summary on finish", "app.js", "scanSummaryLine", True),
    ("freshness refresh on scan finish", "app.js", "finishScan(state.scan", True),
    ("freshness typo fixed", "app.js", "updated ${esc(age)} ago", False),
    ("single display price", "app.js", "displayPrice(c)", True),
    ("blocked list shared with funnel", "app.js", "blockedItems(tab)", True),
    ("fee verdict names the reason", "app.js", "breaks even (PF", True),
    ("honest empty-grid message", "app.js", "Scan finished — 0 Ready right now", True),
    ("coin can live on both tabs", "app.js", "function inTab(c, tab)", True),
    ("no single-tab filter left", "app.js", "co.tab === tab", False),
    # v8 markers (Dec 3 Portfolio tab is home + v7 follow-ups)
    ("Portfolio is the home route", "app.js", "state.lastTab = 'portfolio'", False),
    ("Squeezes has its own route", "app.js", "hash === '#/squeezes'", True),
    ("no Portfolio nav", "index.html", '<a href="#/">Portfolio</a>', False),
    ("address validation", "app.js", "function validateSolanaAddress", False),
    ("base58 decodes to 32 bytes", "app.js", "bytes.length !== 32", False),
    ("Phantom install message", "app.js", "Phantom not installed — install it here", False),
    ("Phantom install link", "app.js", "https://phantom.com/download", False),
    ("portfolio RPC holdings", "app.js", "getTokenAccountsByOwner", False),
    ("GeckoTerminal batch prices", "app.js", "token_price", False),
    ("allocation ring", "app.js", "conic-gradient", False),
    ("estimated P&L", "app.js", "function estimatePnl", False),
    ("P&L labelled estimated", "app.js", "Estimated", False),
    ("P&L window stated", "app.js", "last ${pnl.window} transactions", False),
    ("Arena freshness line", "app.js", "function arenaFreshnessHtml", True),
    ("price refresh is 12s", "config.js", "priceRefreshMs: 12 * 1000", True),
    ("no v7 version left", "index.html", "TailSqueeze v7", False),
    # v8.1 markers (Dec 3 RPC 403 fix — api.mainnet-beta 403s Riz's
    # browser; app now falls back across 3 public endpoints)
    ("RPC endpoint list in config", "config.js", "solanaRpcEndpoints", True),
    ("publicnode fallback endpoint", "config.js", "solana-rpc.publicnode.com", True),
    ("ankr fallback endpoint", "config.js", "rpc.ankr.com/solana", True),
    ("RPC timeout per endpoint", "config.js", "solanaRpcTimeoutMs", True),
    ("fallback helper", "app.js", "function solanaRpcCall", True),
    ("fallback tries each endpoint", "app.js", "for (const url of endpoints)", True),
    ("all-endpoints error names the failure", "app.js", "Solana RPC blocked on all", True),
    ("holder check shares the fallback", "app.js", "Shares solanaRpcCall's multi-endpoint fallback", True),
    ("no direct RPC fetch left in holder check", "app.js", "method: 'getTokenLargestAccounts', params: [mint],", False),
    ("no v8 footer left", "index.html", "TailSqueeze v8 ·", False),
    # v8.2 markers (Dec 3 — phpflux relay first: all 3 direct RPC
    # endpoints 403 in Riz's browser; the relay calls the RPC
    # server-side, no token because it can only read public data)
    ("relay URL in config", "config.js", "solanaRelay: 'https://phpflux.com/solana-rpc.php'", True),
    ("relay first in endpoint list", "config.js", "'https://phpflux.com/solana-rpc.php',", True),
    ("relay label for freshness line", "app.js", "if (host.includes('phpflux')) return 'relay';", True),
    ("all-endpoints error counts relay + direct", "app.js", "relay + direct", True),
    ("footer shows v8.9", "index.html", "TailSqueeze v8.9 · built 2026-12-04", True),
    ("no v8.8 footer left", "index.html", "TailSqueeze v8.8 ·", False),
    # v8.9 markers (Dec 4 — Riz: (1) the war room no longer cycles
    # stages on a 2s timer — each stage lights up ONLY when its real
    # step runs; (2) pot $10,000 / risk 10% = $1,000 per trade;
    # (3) pot + risk% changeable in Settings, pot change with open
    # trades warns first and only applies on a confirming second Save)
    ("APP_VERSION is v8.9", "app.js", "APP_VERSION = 'v8.9'", True),
    ("war event driver", "app.js", "function warEvent", True),
    ("war active stage helper", "app.js", "function warActiveStage", True),
    ("war status line", "app.js", "function warStatusHtml", True),
    ("war idle line", "app.js", "Waiting for the next scan — stages light up when their real step runs", True),
    ("no timed hand-off cycle", "app.js", "state.war.stageIdx = (state.war.stageIdx + 1)", False),
    ("scanner event at scan start", "app.js", "warEvent('scanner'", True),
    ("filter event at scan finish", "app.js", "warEvent('filter'", True),
    ("signal event on Ready", "app.js", "warEvent('signal'", True),
    ("trader event on open", "app.js", "warEvent('trader'", True),
    ("risk event on refresh", "app.js", "warEvent('risk'", True),
    ("log event on close", "app.js", "warEvent('log'", True),
    ("burst CSS", "styles.css", ".wr-burst", True),
    ("paper pot default 10000", "config.js", "potStartUsd: 10000", True),
    ("paper risk default 1000", "config.js", "riskPerTradeUsd: 1000", True),
    ("no $100 pot default left", "config.js", "potStartUsd: 100,", False),
    ("no $1 risk default left", "config.js", "riskPerTradeUsd: 1,", False),
    ("Settings pot field", "app.js", 'id="paperpot"', True),
    ("Settings risk field", "app.js", 'id="riskpct"', True),
    ("pot-change warning", "app.js", "Changing the pot closes the paper session — open trades will be cleared", True),
    ("migration marker", "app.js", "sizing: 'v8.9'", True),
    ("no old $1 risk copy", "app.js", "$1 risk", False),
    ("no old $100 pot copy", "app.js", "$100 pot", False),
    ("no old $100 play pot copy", "app.js", "$100 play pot", False),
    ("no timed cycle copy", "app.js", "handing off every 2 seconds", False),
    ("no v8.7 footer left", "index.html", "TailSqueeze v8.7 ·", False),
    ("no v8.6 footer left", "index.html", "TailSqueeze v8.6 ·", False),
    # v8.7 markers (Dec 4 — Riz's live v8.5 screenshot: 491/500 txs
    # scanned, Realised +$0.00; the chart's biggest bar had no label.
    # Diagnosis: all 7 sells-with-basis were tokens now held at 0.0,
    # and P&L was summed over holdings only, so sold-out realised
    # profit vanished. Chart rebuilt with a label on every bar.)
    ("no v8.7 APP_VERSION left", "app.js", "APP_VERSION = 'v8.7'", False),
    # v8.6 markers (Dec 3 — Riz's 3 live bugs on v8.5: pills look dead,
    # AI Mode on with no trade for 30 min, orb animation unverifiable)
    ("pill second tap jumps to section", "app.js", "tap again to jump to it", True),
    ("pill tap scrolls drawer into view", "app.js", "d.scrollIntoView({ behavior: 'auto', block: 'start' })", True),
    ("auto-run toggle", "app.js", 'id="ai-autorun-btn"', True),
    ("auto-run after scan", "app.js", "maybeAutoRunAi()", True),
    # v8.8 markers (Dec 4 — AI Arena war room ported from Riz's
    # TailSqueeze_project.zip source; Portfolio tab, wallet connect,
    # Helius key and P&L estimation all removed)
    ("war-room Arena renderer", "app.js", "function renderArena()", True),
    ("war-room stage list", "app.js", "WAR_STAGES", True),
    ("war-room 8 filter rules", "app.js", "WAR_RULES", True),
    ("war-room hand-off ticker", "app.js", "startWarTicker", True),
    ("Arena heading is the war room", "app.js", "AI Arena — war room", True),
    ("war-room CSS", "styles.css", ".wr-grid", True),
    ("war-room log never wraps", "styles.css", ".wr-log-line {", True),
    ("4 tabs: Squeezes first", "index.html", "Squeezes", True),
    ("no Portfolio tab", "index.html", "Portfolio", False),
    ("no wallet area in the page", "index.html", 'id="wallet-area"', False),
    ("no Helius key in config", "config.js", "helius", False),
    ("no Helius key in app", "app.js", "helius", False),
    ("no Phantom anywhere", "app.js", "Phantom", False),
    ("no P&L estimator left", "app.js", "estimatePnl", False),
    ("no portfolio renderer left", "app.js", "renderPortfolio", False),
    ("no invented 30W/17L", "app.js", "30W", False),
    ("no invented +64.8%", "app.js", "+64.8%", False),
    ("no v8.8 APP_VERSION left (v8.8 block)", "app.js", "APP_VERSION = 'v8.8'", False),
    ("auto-run persisted", "app.js", "ts_ai_autorun", True),
    ("AI status line", "app.js", 'data-ai-status', True),
    ("AI status names last run", "app.js", "Last run ${new Date(last.at)", True),
    ("no orb test burst button", "app.js", 'id="orb-test-btn"', False),
    ("no orb status line", "app.js", 'data-orb-status', False),
    ("orb refresh pulse", "app.js", "orbRefreshPulse", False),
    ("orb refresh pulse CSS", "styles.css", "orb-refresh-pulse", False),
    ("flash survives re-renders", "app.js", "sectionFlash", True),
    ("no v8.2 footer left", "index.html", "TailSqueeze v8.2 ·", False),
    # v8.3 markers (Dec 3 — Helius API key support: Riz's own free key,
    # pasted in Settings, stored in this browser only, tried FIRST)
    ("Helius base URL in config", "config.js", "heliusRpcBase: 'https://mainnet.helius-rpc.com/'", False),
    ("Helius key in settings defaults", "app.js", "heliusKey: ''", False),
    ("Helius key validator", "app.js", "function validateHeliusKey", False),
    ("Helius validation is one getBalance call", "app.js", "method: 'getBalance', params: ['11111111111111111111111111111111']", False),
    ("Helius key saved only after validation", "app.js", "Key works — saved in this browser", False),
    ("no Helius Forget key button", "app.js", 'id="helius-forget-btn"', False),
    ("Helius free-tier note in Settings", "app.js", "Free tier: 1M credits/month, no card", False),
    ("Helius dashboard link in Settings", "app.js", "https://dashboard.helius.dev", False),
    ("Helius URL builder", "app.js", "function heliusRpcUrl", False),
    ("Helius first in RPC order", "app.js", "list.unshift(helius)", False),
    ("Helius label for freshness line", "app.js", "if (host.includes('helius')) return 'helius';", False),
    ("all-endpoints error names helius chain", "app.js", "helius + relay + direct", False),
    ("no v8.3 APP_VERSION left", "app.js", "APP_VERSION = 'v8.3'", False),
    ("no v8.1 footer left", "index.html", "TailSqueeze v8.1 ·", False),
    ("no v8.3 footer left", "index.html", "TailSqueeze v8.3 ·", False),
    # v8.4 markers (Dec 3 — P&L chronology fix: Riz's wallet scan worked
    # but P&L stayed blank; live diagnosis on 200 sigs: 151 no token
    # delta, 34 single-token trades; sells were processed before buys
    # and unpaced tx calls 429'd silently. Plus 12s Arena flash + orb)
    ("P&L window is 500 signatures", "config.js", "pnlMaxSignatures: 500", False),
    ("P&L tx pacing", "config.js", "pnlTxDelayMs: 150", False),
    ("P&L tx retries", "config.js", "pnlTxRetries: 3", False),
    ("P&L processed oldest-first", "app.js", "OLDEST FIRST", False),
    ("P&L per-token avg buy column", "app.js", "Avg buy", False),
    ("P&L per-token first buy column", "app.js", "First buy", False),
    ("P&L per-token last sell column", "app.js", "Last sell", False),
    ("P&L no-buy reason names earliest date", "app.js", "No buys in the scanned window — earliest transaction scanned", False),
    ("P&L realised formula stated", "app.js", "Realised = (sell price", False),
    ("Arena refresh is 12s", "config.js", "priceRefreshMs: 12 * 1000", True),
    ("Arena freshness says 12 seconds", "app.js", "refreshes every 12 seconds", True),
    ("price flash helper", "app.js", "function flashNowHtml", True),
    ("price flash green/red classes", "styles.css", ".price-flash.flash-up", True),
    ("Arena orb", "app.js", "function arenaOrbHtml", False),
    ("Arena orb burst on execution", "app.js", "state.aiOrbBurst = nowMs()", False),
    ("scan sweep while scanning", "app.js", "scan-sweep", True),
    ("no CellGemma reference left", "app.js", "CellGemma itself is a", False),
    ("no 30-second Arena refresh left", "app.js", "refreshes every 30 seconds", False),
    # v8.5 markers (Dec 3 — Riz's screenshots: holdings list is a long
    # scroll, P&L is dull + too much scroll; whale tape to $100K+)
    ("no v8.4 APP_VERSION left", "app.js", "APP_VERSION = 'v8.4'", False),
    ("no v8.4 footer left", "index.html", "TailSqueeze v8.4 ·", False),
    ("no holdings top-10 slice", "app.js", "pf.holdings.slice(0, 10)", False),
    ("no holdings scroll box", "styles.css", ".scroll-box { max-height: 320px", False),
    ("no holdings Show all toggle", "app.js", 'id="portfolio-holdings-toggle"', False),
    ("no P&L chart canvas", "app.js", 'id="pnl-chart"', False),
    ("P&L chart painter", "app.js", "function drawPnlChart", False),
    ("P&L best/worst token stats", "app.js", "Best token", False),
    ("no P&L table top-5 collapse", "app.js", 'id="portfolio-pnl-toggle"', False),
    ("at-a-glance P&L total stat", "app.js", "P&amp;L total (estimated)", False),
    ("sticky tab nav", "styles.css", "position: sticky; top: 0; z-index: 50", True),
    ("whale tape min is $100K", "config.js", "largeTradeMinUsd: 100000", True),
    ("whale tape header says $100K+", "app.js", "Whale tape — $100K+ trades", True),
    ("whale tape empty state is $100K+", "app.js", "No $100K+ trades in this window yet", True),
    ("no $1,000 whale threshold left", "app.js", "Only trades of $1,000+ are shown", False),
]


def fetch(name):
    req = urllib.request.Request(BASE + name, headers={"User-Agent": "TailSqueeze-live-audit"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return r.read().decode("utf-8", "replace")


def main():
    bodies = {}
    for f in FILES:
        try:
            bodies[f] = fetch(f)
            print(f"fetched {f} ({len(bodies[f])} bytes)")
        except Exception as e:  # noqa: BLE001 - report, don't crash
            print(f"FAIL  fetch {f}: {e}")
            return 1
    fails = 0
    print("\nfeature / live:")
    for name, fname, needle, present in MARKERS:
        found = needle in bodies[fname]
        ok = found if present else not found
        print(("PASS  " if ok else "FAIL  ") + name + ("" if ok else f"  (expected {'present' if present else 'absent'} in live {fname})"))
        fails += 0 if ok else 1
    print(f"\n{len(MARKERS) - fails}/{len(MARKERS)} live markers OK")
    if fails:
        print("Live site is BEHIND the local tree — git-push v5, wait ~1 min for Pages, re-run.")
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
