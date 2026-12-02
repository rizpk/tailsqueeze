#!/usr/bin/env python3
"""Seed TailSqueeze Stocks + Fresh snapshot data (sample-data.json).

Stocks: CoinGecko public /coins/markets?category=xstocks-ecosystem (top 20)
  + public /coins/{id}/ohlc days=30 (180 x 4h candles) for the top 12.
Fresh: trending coins' market rows (/coins/markets?ids=...) + live safety
  flags computed NOW and stored as a snapshot:
    - liquidity: GeckoTerminal total_reserve_in_usd (free, no key)
    - holders: Solana RPC getTokenLargestAccounts (public, no key) ->
      top-10 share of supply (concentration is the real risk)
    - volume: CoinGecko 24h volume + volume/market-cap ratio
  Flags are computed by the same rules as the app (see squeeze.js
  freshFlags); the app re-checks them live on demand.
Never writes any key, token or credential anywhere.

Usage: python3 tests/seed-stocks-fresh.py   (from the project root)
"""
import json
import os
import time
import urllib.request

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SAMPLE_PATH = os.path.join(ROOT, "sample-data.json")
CG = "https://api.coingecko.com/api/v3"
GT = "https://api.geckoterminal.com/api/v2"
RPC = "https://api.mainnet-beta.solana.com"
STABLE = {"tether", "usd-coin", "dai", "ethena-usde", "usds",
          "first-digital-usd", "paypal-usd", "usd1-wlfi", "global-dollar",
          "united-stables", "ripple-usd"}
HDRS = {"User-Agent": "TailSqueeze-seed/1.0", "Accept": "application/json"}


def get_json(url, timeout=30):
    req = urllib.request.Request(url, headers=HDRS)
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def post_json(url, payload, timeout=30):
    data = json.dumps(payload).encode()
    req = urllib.request.Request(url, data=data, headers={
        **HDRS, "Content-Type": "application/json"})
    with urllib.request.urlopen(req, timeout=timeout) as r:
        return json.load(r)


def cg(path):
    return get_json(CG + path)


def main():
    with open(SAMPLE_PATH) as f:
        sample = json.load(f)

    # ---- Stocks: xStocks on Solana -------------------------------------
    stock_mkts = cg("/coins/markets?vs_currency=usd&category="
                    "xstocks-ecosystem&order=volume_desc&per_page=20&page=1"
                    "&price_change_percentage=24h")
    print("xstocks rows:", len(stock_mkts))
    keep = ("id", "symbol", "name", "image", "current_price",
            "market_cap_rank", "total_volume",
            "price_change_percentage_24h", "market_cap")
    stocks = {"markets": [{k: m.get(k) for k in keep} for m in stock_mkts],
              "ohlc": {}}
    for m in stock_mkts[:12]:
        cid = m["id"]
        try:
            ohlc = cg(f"/coins/{cid}/ohlc?vs_currency=usd&days=30")
            if len(ohlc) >= 70:
                stocks["ohlc"][cid] = ohlc
                print("stock", cid, len(ohlc), "candles")
            else:
                print("stock", cid, "only", len(ohlc), "candles — skipped")
        except Exception as e:  # noqa: BLE001 - best effort per coin
            print("stock", cid, "ohlc failed:", e)
        time.sleep(3)
    sample["stocks"] = stocks

    # ---- Fresh: trending market rows + snapshot safety flags -----------
    trending_ids = [t["id"] for t in sample.get("trending", [])]
    fresh_rows = cg("/coins/markets?vs_currency=usd&ids=" +
                    ",".join(trending_ids) +
                    "&order=volume_desc&per_page=30&page=1"
                    "&price_change_percentage=24h")
    print("fresh market rows:", len(fresh_rows))
    fresh = []
    mints = {}
    for row in fresh_rows:
        if row["id"] in STABLE:
            continue
        fresh.append({k: row.get(k) for k in keep})
        try:
            detail = cg(f"/coins/{row['id']}?localization=false&tickers=false"
                        "&market_data=false&community_data=false"
                        "&developer_data=false")
            mint = (detail.get("platforms") or {}).get("solana")
            if mint:
                mints[row["id"]] = mint
        except Exception as e:  # noqa: BLE001
            print("fresh detail", row["id"], "failed:", e)
        time.sleep(2)
    print("fresh coins with Solana mint:", len(mints))

    # GeckoTerminal reserves + supply per mint (free, no key).
    gt_data = {}
    for cid, mint in mints.items():
        try:
            gt = get_json(f"{GT}/networks/solana/tokens/{mint}")
            a = gt["data"]["attributes"]
            gt_data[cid] = {
                "reserve_usd": float(a.get("total_reserve_in_usd") or 0),
                "supply": float(a.get("normalized_total_supply") or 0),
            }
        except Exception as e:  # noqa: BLE001
            print("geckoterminal", cid, "failed:", e)
        time.sleep(1)

    # Solana RPC: top-10 holder share, one call per mint (a batched call
    # was refused by the public RPC from this VM — singles work).
    top10 = {}
    for cid, mint in mints.items():
        for attempt in range(2):
            try:
                resp = post_json(RPC, {"jsonrpc": "2.0", "id": 1,
                                       "method": "getTokenLargestAccounts",
                                       "params": [mint]})
                vals = (resp.get("result") or {}).get("value") or []
                top10[cid] = sum(float(v.get("uiAmount") or 0)
                                 for v in vals[:10])
                break
            except Exception as e:  # noqa: BLE001
                print("solana rpc", cid, "attempt", attempt + 1, "failed:", e)
                time.sleep(2)

    for row in fresh:
        cid = row["id"]
        gt = gt_data.get(cid, {})
        supply = gt.get("supply") or 0
        top10_pct = (top10.get(cid) / supply * 100
                     if supply and cid in top10 else None)
        row["snapshot_flags"] = {
            "reserve_usd": gt.get("reserve_usd"),
            "top10_pct": top10_pct,
            "checked_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ",
                                            time.gmtime()),
        }
        print(cid, "reserve=$", round(gt.get("reserve_usd") or 0),
              "top10%=", None if top10_pct is None else round(top10_pct, 1))
    sample["fresh"] = {"coins": fresh}

    # ---- Fresh pools: brand-new Solana launches (GeckoTerminal) -------
    # Genuinely fresh: pools created minutes ago. Top 10 by pooled
    # liquidity, dust filtered out. Same flag rules as the trending coins.
    try:
        new_pools = get_json(f"{GT}/networks/solana/new_pools?page=1")
        pools = []
        for p in new_pools.get("data", []):
            a = p.get("attributes", {})
            reserve = float(a.get("reserve_in_usd") or 0)
            if reserve < 500:
                continue
            rel = (p.get("relationships") or {}).get("base_token", {})
            mint = (rel.get("data") or {}).get("id", "")
            mint = mint.replace("solana_", "")
            name = (a.get("name") or "").split(" / ")[0]
            pools.append({
                "mint": mint,
                "name": name,
                "pool_address": a.get("address"),
                "price_usd": float(a.get("base_token_price_usd") or 0),
                "reserve_usd": reserve,
                "volume_h24_usd": float((a.get("volume_usd") or {}).get("h24") or 0),
                "created_at": a.get("pool_created_at"),
            })
        pools.sort(key=lambda x: x["reserve_usd"], reverse=True)
        pools = pools[:10]
        for pool in pools:
            top10_amt = None
            supply = None
            try:
                gt = get_json(f"{GT}/networks/solana/tokens/{pool['mint']}")
                supply = float(gt["data"]["attributes"]
                               .get("normalized_total_supply") or 0)
            except Exception as e:  # noqa: BLE001
                print("pool token", pool["name"], "failed:", e)
            time.sleep(1)
            for attempt in range(2):
                try:
                    resp = post_json(RPC, {"jsonrpc": "2.0", "id": 1,
                                           "method": "getTokenLargestAccounts",
                                           "params": [pool["mint"]]})
                    vals = (resp.get("result") or {}).get("value") or []
                    top10_amt = sum(float(v.get("uiAmount") or 0)
                                    for v in vals[:10])
                    break
                except Exception as e:  # noqa: BLE001
                    print("pool rpc", pool["name"], "attempt", attempt + 1,
                          "failed:", e)
                    time.sleep(2)
            pool["snapshot_flags"] = {
                "reserve_usd": pool["reserve_usd"],
                "top10_pct": (top10_amt / supply * 100
                              if supply and top10_amt is not None else None),
                "checked_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ",
                                                time.gmtime()),
            }
            print("pool", pool["name"], "reserve=$",
                  round(pool["reserve_usd"]), "top10%=",
                  None if pool["snapshot_flags"]["top10_pct"] is None
                  else round(pool["snapshot_flags"]["top10_pct"], 1))
        sample["fresh"]["pools"] = pools
    except Exception as e:  # noqa: BLE001
        print("new pools failed:", e)
        sample["fresh"]["pools"] = []

    sample["generated_at_utc"] = time.strftime("%Y-%m-%dT%H:%M:%SZ",
                                               time.gmtime())
    with open(SAMPLE_PATH, "w") as f:
        json.dump(sample, f)
    print("saved: stocks", len(stocks["ohlc"]), "ohlc series;",
          "fresh", len(fresh), "coins;",
          "fresh pools", len(sample["fresh"].get("pools", [])))


if __name__ == "__main__":
    main()
