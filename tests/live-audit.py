#!/usr/bin/env python3
"""TailSqueeze live-audit test (no browser, no DOM).
Fetches the PUBLIC live files from https://rizpk.github.io/tailsqueeze/
and checks for the v5 markers. Run any time; it is EXPECTED to FAIL
against the live site until Riz pushes v7 (the live site is still
the v2 tree after the Dec 3 rebase took the wrong side — see STATUS.md).
Usage: python3 tests/live-audit.py
Exit 0 = live matches the local v7 tree. Exit 1 = live is behind.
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
    ("5-item nav + More drawer", "index.html", 'id="more-btn"', True),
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
    ("Arena sparkline + drill-down", "app.js", "sparklineSvg", True),
    ("freshness panel", "app.js", "showFreshnessPanel", True),
    ("Strategies Live matrix", "app.js", "Strategies Live", True),
    ("win-count recommendation", "app.js", "arenaRecommend", True),
    # v6 markers (Dec 3 live-audit fixes)
    ("version in footer", "index.html", "TailSqueeze v7", True),
    ("v7 header in app.js", "app.js", "v7 dashboard", True),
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
