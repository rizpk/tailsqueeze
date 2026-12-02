#!/usr/bin/env python3
"""Refresh TailSqueeze's bundled snapshot (sample-data.json) with real data.

- Markets (top 250 by volume) + trending: CoinGecko Pro connector helper
  (~/workspace/custom-connectors/custom.coingecko/bin/client.py). The helper
  owns the credential; this script only ever sees public market JSON.
- OHLC history: public api.coingecko.com /coins/{id}/ohlc (no key), 30 days
  of 4h candles. Only fetched for trending coins missing from the snapshot.
- Existing OHLC series are kept (they are from the same day unless stale).
- Never writes any key, token or credential anywhere.

Usage: python3 tests/refresh-sample.py   (from the project root)
"""
import json
import os
import subprocess
import sys
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE_PATH = os.path.join(ROOT, "sample-data.json")
HELPER = os.path.expanduser(
    "~/workspace/custom-connectors/custom.coingecko/bin/client.py")
PUBLIC_BASE = "https://api.coingecko.com/api/v3"
STABLE = {"tether", "usd-coin", "dai", "ethena-usde", "usds",
          "first-digital-usd", "paypal-usd", "usd1-wlfi", "global-dollar",
          "united-stables", "ripple-usd"}


def helper(*args):
    out = subprocess.run(
        [sys.executable, HELPER, *args],
        capture_output=True, text=True, timeout=120, check=True)
    return json.loads(out.stdout)


def public_get(path):
    req = urllib.request.Request(
        PUBLIC_BASE + path,
        headers={"User-Agent": "TailSqueeze-refresh/1.0",
                 "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.load(r)


def main():
    with open(SAMPLE_PATH) as f:
        sample = json.load(f)

    markets = helper("markets", "--vs", "usd", "--per-page", "250",
                     "--page", "1", "--order", "volume_desc")
    trending_raw = helper("trending")
    print("pro markets:", len(markets),
          "| trending:", len(trending_raw.get("coins", [])))

    keep = ("id", "symbol", "name", "image", "current_price",
            "market_cap_rank", "total_volume",
            "price_change_percentage_24h")
    sample["markets"] = [{k: m.get(k) for k in keep} for m in markets[:30]]
    sample["trending"] = [
        {"id": c["item"]["id"], "name": c["item"]["name"],
         "symbol": c["item"]["symbol"],
         "market_cap_rank": c["item"].get("market_cap_rank")}
        for c in trending_raw.get("coins", [])]
    sample["generated_at_utc"] = time.strftime(
        "%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    sample["source"] = ("CoinGecko Pro API (markets + trending, via Muse "
                        "connector helper) + public /ohlc history")

    # OHLC for new trending coins not already in the snapshot.
    for t in sample["trending"]:
        cid = t["id"]
        if cid in sample["ohlc"] or cid in STABLE:
            continue
        try:
            ohlc = public_get(
                f"/coins/{cid}/ohlc?vs_currency=usd&days=30")
            if len(ohlc) >= 70:
                sample["ohlc"][cid] = ohlc
                print(cid, len(ohlc), "candles added")
            else:
                print(cid, "only", len(ohlc), "candles — skipped")
        except Exception as e:  # noqa: BLE001 - best effort per coin
            print(cid, "ohlc failed:", e)
        time.sleep(3)  # free-tier pacing

    with open(SAMPLE_PATH, "w") as f:
        json.dump(sample, f)
    print("saved:", len(sample["ohlc"]), "ohlc series,",
          len(sample["markets"]), "market rows")


if __name__ == "__main__":
    main()
