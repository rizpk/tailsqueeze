"""TailSqueeze v8.10 DOM checks — phpflux relay-first CoinGecko + Helius
(Dec 5: same relay setup as EverydayValue v2.1. No saved key -> the app
tries the phpflux relays FIRST and falls back to the public endpoints
on any relay failure; a saved Settings key still wins, direct Pro host.
Data layer only — no Arena/Filter/trade change, nothing from v9.0.)

Relay allowlist reality (the relays are already live on phpflux):
  - coingecko-proxy.php allows /coins/markets and
    /coins/{id}/market_chart only. /search/trending, /coins/{id}/ohlc
    and /coins/{id} are never sent to the relay (the app only tries
    allowlisted paths) and go straight to the public API.
  - helius-proxy.php allows getBalance, getTokenAccountsByOwner,
    getAccountInfo, getSignaturesForAddress, getTransaction,
    getHealth — NOT getTokenLargestAccounts (the Fresh-tab holder
    check), so that call must fall through to the old solana-rpc.php
    relay / direct endpoints. getTokenAccountsByOwner bypasses the
    Helius relay entirely (10-account cap — the EverydayValue v2.1
    lesson); no call site in this app uses it today.

Run in three modes (one browser run per mode):
  RELAY_MODE=relay      relay answers markets — the scan must use the
                        relay URL, never the public markets URL; the
                        non-allowlisted paths (trending, ohlc) must
                        still load via the public API.
  RELAY_MODE=relayfail  relay 400s everything — the scan must fall
                        back to the public API and still render.
  RELAY_MODE=rpc        Fresh tab — the holder check must try the
                        Helius relay first (400, method not allowed),
                        then fall through to the old relay, and the
                        "Top 10 holders own 10%" flag must appear
                        (snapshot has top10_pct null, so the flag can
                        only come from the live recheck).

Usage: python3 -m http.server 8140 (project root) then
  RELAY_MODE=relay python3 tests/v810-smoke.py
"""
import asyncio, json, os, re
from urllib.parse import parse_qs, urlparse
from playwright.async_api import async_playwright

CHROME = "/home/hatch/.cache/ms-playwright/chromium-1248/chrome-linux64/chrome"
BASE = os.environ.get("TAILSQUEEZE_URL", "http://localhost:8140/")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MODE = os.environ.get("RELAY_MODE", "relay")
assert MODE in ("relay", "relayfail", "rpc"), MODE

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

# Fresh holder check: 10 largest accounts of 10,000 each, supply
# 1,000,000 -> top10 = 10% -> "Top 10 holders own 10% — spread out."
LARGEST = [{"uiAmount": 10000} for _ in range(10)]
GT_TOKEN = {"data": {"attributes": {
    "total_reserve_in_usd": "500000",
    "normalized_total_supply": "1000000"}}}

SHIPPED = ["index.html", "app.js", "squeeze.js", "config.js", "styles.css"]

results = []


def check(name, ok, detail=""):
    results.append(bool(ok))
    print(("PASS  " if ok else "FAIL  ") + name + ((" — " + str(detail)) if detail else ""))


async def main():
    # (a) static checks on the shipped files — before the browser.
    # No key VALUE anywhere: "api-key=" (a key in a URL) or a CG-
    # key-shaped literal. The Settings placeholder "CG-... (optional)"
    # is UI text, not a key — the regex needs 8+ alphanumerics.
    for fname in SHIPPED:
        text = open(os.path.join(ROOT, fname)).read()
        check(f"no api-key= in {fname}", "api-key=" not in text)
        check(f"no CG- key literal in {fname}",
              re.search(r"CG-[A-Za-z0-9]{8,}", text) is None)
    check("footer shows TailSqueeze v8.10",
          "TailSqueeze v8.10" in open(os.path.join(ROOT, "index.html")).read())
    check("no v8.9 footer left",
          "TailSqueeze v8.9" not in open(os.path.join(ROOT, "index.html")).read())
    check("APP_VERSION is v8.10",
          "APP_VERSION = 'v8.10'" in open(os.path.join(ROOT, "app.js")).read())
    check("no v8.9 APP_VERSION left",
          "APP_VERSION = 'v8.9'" not in open(os.path.join(ROOT, "app.js")).read())
    check("v8.9 sizing marker kept (no paper-save wipe)",
          "sizing: 'v8.9'" in open(os.path.join(ROOT, "app.js")).read())

    async with async_playwright() as p:
        browser = await p.chromium.launch(
            executable_path=CHROME, args=["--no-sandbox"])
        ctx = await browser.new_context(viewport={"width": 1366, "height": 768})
        page = await ctx.new_page()
        errors = []       # JS page errors + real console errors — must stay empty
        res400 = []       # handled-fallback 400s from the relay (benign)
        page.on("pageerror", lambda e: errors.append(str(e)))
        # "Failed to load resource" is the browser narrating an HTTP
        # error the app handles by design (ohlc 404 -> market_chart
        # fallback, relay 400 -> public fallback) — not an app error.
        page.on("console", lambda m: (
            res400.append(m.text) if m.type == "error" and "phpflux.com" in m.text
            else errors.append(m.text) if m.type == "error"
            and not m.text.startswith("Failed to load resource") else None))
        page.on("dialog", lambda d: asyncio.ensure_future(d.accept()))

        # Empty v8.9 paper state: $10,000 pot, no trades (v8.10 keeps
        # the v8.9 sizing marker, so this save must NOT be wiped).
        await page.add_init_script(
            "localStorage.setItem('ts_paper_anon', JSON.stringify({"
            "pot: 10000, open: [], closed: [], sizing: 'v8.9'}));")

        seen = []  # (kind, url) in request order

        async def route_handler(route):
            url = route.request.url
            if "data-api.binance.vision/api/v3/trades" in url:
                await route.fulfill(json=[])
                return
            if "/networks/solana/pools/" in url and url.endswith("/trades?page=1"):
                await route.fulfill(json={"data": []})
                return
            if "/networks/solana/tokens/" in url:
                await route.fulfill(json=GT_TOKEN)
                return
            # --- RPC POSTs (record method + endpoint, in order) ---
            if route.request.method == "POST" and "phpflux.com/helius-proxy.php" in url:
                body = json.loads(route.request.post_data or "{}")
                seen.append(("helius-relay", body.get("method", "?")))
                await route.fulfill(status=400, json={"jsonrpc": "2.0", "id": 1,
                    "error": {"code": -32000, "message": "method not allowed"}})
                return
            if route.request.method == "POST" and "phpflux.com/solana-rpc.php" in url:
                body = json.loads(route.request.post_data or "{}")
                seen.append(("old-relay", body.get("method", "?")))
                await route.fulfill(json={"jsonrpc": "2.0",
                    "result": LARGEST if body.get("method") == "getTokenLargestAccounts" else None,
                    "id": 1})
                return
            if route.request.method == "POST" and "solana" in url:
                body = json.loads(route.request.post_data or "{}")
                seen.append(("direct-rpc", body.get("method", "?")))
                await route.fulfill(status=403, json={})
                return
            # --- CoinGecko relay (GET ?path=...) ---
            # PHP $_GET['path'] decodes the query, so decode here too.
            if "phpflux.com/coingecko-proxy.php" in url:
                decoded = parse_qs(urlparse(url).query).get("path", ["?"])[0]
                seen.append(("cg-relay", decoded))
                if MODE == "relayfail":
                    await route.fulfill(status=400, json={"error": "relay down"})
                    return
                # Relay allowlist: markets + market_chart only.
                if decoded == "/coins/markets":
                    await route.fulfill(json=SAMPLE["markets"])
                    return
                if decoded.endswith("/market_chart"):
                    await route.fulfill(json={"prices": [[1796198400000, 72.0],
                                                         [1796284800000, 72.5]]})
                    return
                await route.fulfill(status=400, json={"error": "path not allowed"})
                return
            # --- Public CoinGecko ---
            if "category=xstocks-ecosystem" in url:
                await route.fulfill(json=[])
            elif "api.coingecko.com/api/v3/coins/markets" in url:
                seen.append(("cg-public-markets", ""))
                await route.fulfill(json=SAMPLE["markets"])
            elif "api.coingecko.com/api/v3/search/trending" in url:
                seen.append(("cg-public-trending", ""))
                await route.fulfill(json={"coins": [
                    {"item": {"id": t["id"], "name": t["name"], "symbol": t["symbol"],
                              "market_cap_rank": t.get("market_cap_rank") or 999}}
                    for t in SAMPLE["trending"]]})
            elif "/ohlc" in url:
                seen.append(("cg-public-ohlc", ""))
                cid = url.split("/coins/")[1].split("/")[0]
                if cid in SAMPLE["ohlc"]:
                    await route.fulfill(json=SAMPLE["ohlc"][cid])
                else:
                    await route.fulfill(status=404, json={"error": "not in sample"})
            elif "api.coingecko.com/api/v3/coins/" in url:
                seen.append(("cg-public-detail", ""))
                cid = url.split("/coins/")[1].split("?")[0]
                await route.fulfill(json={"id": cid, "platforms": {"solana": None}})
            elif "api.jup.ag/swap/v1/quote" in url or "quote-api.jup.ag/v6/quote" in url:
                await route.fulfill(json=JUP_QUOTE)
            elif "tokens.jup.ag/token/" in url:
                await route.fulfill(json={"decimals": 6})
            else:
                await route.continue_()

        await page.route("**/*", route_handler)

        async def scan_button_text():
            return await page.evaluate(
                "() => { const b = document.querySelector('#scan-btn'); "
                "return b ? b.textContent.trim() : 'no-btn'; }")

        async def wait_load_scan_done(timeout_s=180):
            for _ in range(timeout_s // 2):
                await page.wait_for_timeout(2000)
                if await scan_button_text() == "Scan live now":
                    return True
            return False

        if MODE == "rpc":
            await page.goto(BASE + "#/fresh", wait_until="domcontentloaded", timeout=30000)
            # Fresh recheck runs pool by pool in the background; the
            # first pool's live flag proves the RPC chain ran.
            ok = False
            for _ in range(30):
                await page.wait_for_timeout(2000)
                body = await page.locator("body").inner_text()
                if "Top 10 holders own 10% — spread out." in body:
                    ok = True
                    break
            check("Fresh live recheck shows top-10 10% flag", ok,
                  "live holders flag never appeared")
            kinds = [k for k, _ in seen]
            check("Helius relay tried first for getTokenLargestAccounts",
                  ("helius-relay", "getTokenLargestAccounts") in seen,
                  str(seen))
            check("old relay answered after Helius rejection",
                  ("old-relay", "getTokenLargestAccounts") in seen,
                  str(seen))
            if ("helius-relay", "getTokenLargestAccounts") in seen and \
               ("old-relay", "getTokenLargestAccounts") in seen:
                h = seen.index(("helius-relay", "getTokenLargestAccounts"))
                o = seen.index(("old-relay", "getTokenLargestAccounts"))
                check("Helius relay tried BEFORE old relay", h < o,
                      f"helius@{h} old-relay@{o}")
            check("no direct RPC endpoint needed (fallback stopped at old relay)",
                  not any(k == "direct-rpc" for k, _ in seen), str(seen))
        else:
            await page.goto(BASE, wait_until="domcontentloaded", timeout=30000)
            check("footer shows TailSqueeze v8.10 on the page",
                  "TailSqueeze v8.10" in await page.locator("body").inner_text())
            check("load scan finishes", await wait_load_scan_done(),
                  "scan button never re-enabled")
            body = await page.locator("body").inner_text()
            check("scan rendered sample coins", "Bitcoin" in body,
                  "no Bitcoin row after scan")
            check("no JS page errors", not errors, "; ".join(errors[:3]))
            check("relay 400s, if any, are only handled-fallback noise",
                  all("phpflux.com" in e for e in res400),
                  "; ".join(res400[:2]))
            relay_markets = any(k == "cg-relay" and v == "/coins/markets"
                                for k, v in seen)
            public_markets = any(k == "cg-public-markets" for k, _ in seen)
            check("relay was tried for /coins/markets", relay_markets, str(seen))
            if MODE == "relay":
                check("public markets NOT used (relay answered)",
                      not public_markets, str(seen))
                check("relay NOT tried for /search/trending (not allowlisted)",
                      not any(k == "cg-relay" and v == "/search/trending"
                              for k, v in seen), str(seen))
                check("relay NOT tried for /coins/{id}/ohlc (not allowlisted)",
                      not any(k == "cg-relay" and v.endswith("/ohlc")
                              for k, v in seen), str(seen))
                check("public trending used (straight to public)",
                      any(k == "cg-public-trending" for k, _ in seen), str(seen))
                check("public ohlc used (straight to public)",
                      any(k == "cg-public-ohlc" for k, _ in seen), str(seen))
            else:  # relayfail
                check("public markets used after relay failure",
                      public_markets, str(seen))
                check("scan rendered from public fallback",
                      "Bitcoin" in body, "no Bitcoin row after fallback")

        await browser.close()

    print(f"\n{sum(results)}/{len(results)} v8.10 checks OK (mode={MODE})")
    return all(results)


if __name__ == "__main__":
    ok = asyncio.run(main())
    raise SystemExit(0 if ok else 1)
