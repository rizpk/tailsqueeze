# TailSqueeze — Long Tail hackathon (Trading track)

**Quiet coins, before they move.** One dapp, three tabs, one Trading-track
submission. Built for the CoinGecko API × Superteam **Long Tail** hackathon
(Solana), 1–15 Dec 2026. For a normal user: plain English, no jargon,
paper trading only — no real money, ever, in this version.

## The three tabs

| Tab | What it does | Data |
|---|---|---|
| **Squeezes** (home) | Bollinger squeeze scanner on the 250 biggest coins + trending long-tail coins. 3 states only: **Coiling / Ready to move / Cooling off**. Each card: price, what usually happens next, entry, "if wrong you lose about $1", "if right you make about $2" on a $100 play pot. | CoinGecko `/coins/markets`, `/search/trending`, `/coins/{id}/ohlc` |
| **Stocks** | Same squeeze engine, same cards, on tokenised US stocks that live on Solana (BackedFi xStocks: Tesla, Apple, Nvidia, SP500, Gold…). | CoinGecko `/coins/markets?category=xstocks-ecosystem`, `/coins/{id}/ohlc` |
| **Fresh** | Brand-new Solana launches (GeckoTerminal new pools) + trending coins, with **3 safety flags up front**: Liquidity (pooled money), Top holders (top-10 share via Solana RPC), Volume (24h trading + volume/market-cap sanity). Flags are a smell test, never a fake Pass — a check that cannot run shows **Unknown**. | GeckoTerminal new pools + token, Solana RPC `getTokenLargestAccounts`, CoinGecko markets |

Shared across tabs: the same Bollinger engine, the same Phantom wallet
connect (watchlist + paper trades tied to the wallet), the same $100 paper
pot with automatic TP/SL tracking, and the same read-only Jupiter swap preview.

## Run it

```bash
cd ~/workspace/long-tail-tailsqueeze
python3 -m http.server 8137
# open http://localhost:8137/
```

No build step, no npm install, no Rust. Static files only — deploy by
dragging this folder into Netlify Drop, or `vercel` as a static site.

## The squeeze (the one idea, honestly)

Bollinger (20, 2.0) on 4-hour candles; bandwidth = (upper − lower) / middle;
**squeeze = bandwidth in the lowest 20% of the last 50 periods**; stop =
1.5× ATR(14); target = 2× the stop distance; 1% risk per trade at 1x.
On the $100 paper pot that is $1 risked: wrong ≈ −$1 (−1R), right ≈ +$2 (+2R).

Backtest (strategy lab, 1h Binance candles, 27 May – 23 Nov 2026, 6 coins,
452 trades): **+57.0R, profit factor 1.20, +0.13R/trade, win rate 40.5%** —
the only winning strategy of six tested. The **Proof** page in the app shows
the full table plus the caveats: thin edge, all out-of-sample profit came
from the selloff fold (rally fold −9.0R), narrow parameter pocket
(Bollinger 20 + 1.5× ATR stop are load-bearing), single 180-day window,
no slippage/funding modelled. Live the app scans **4h** CoinGecko candles
(free `/ohlc` gives 180 of them over 30 days) — same formula, different
clock. See `~/workspace/crypto/strategy_lab/results.md`.

## Data sources (all reads, no keys required unless noted)

| Source | Used for | Endpoints |
|---|---|---|
| **CoinGecko** (market data — the hackathon's API) | Everything price-related | `GET /coins/markets` (top 250 by volume; `category=xstocks-ecosystem` for Stocks), `GET /search/trending`, `GET /coins/{id}/ohlc?days=30` (180 × 4h candles), `GET /coins/{id}` (Solana mint + info), `GET /coins/{id}/market_chart` (fallback history) |
| **Jupiter** | Read-only swap preview (0.1 SOL → token/USDC). No execution, no signing. | `GET https://api.jup.ag/swap/v1/quote` (primary; v6 kept as fallback), `GET https://tokens.jup.ag/token/{mint}` (decimals) |
| **GeckoTerminal** | Fresh: new Solana pools + pooled liquidity | `GET /networks/solana/new_pools`, `GET /networks/solana/tokens/{mint}` |
| **Solana RPC** | Fresh: top-10 holder share | `POST https://api.mainnet-beta.solana.com` — `getTokenLargestAccounts` |
| **Phantom** | Wallet connect (Wallet Adapter first, injected provider fallback, demo mode fallback). Watchlist + paper trades are stored per wallet, in the browser only. | — |

**API keys:** the app works with no key (free tier, ~10–30 calls/min; a
full 30-coin scan takes ~40s, so a real Dec 2 CoinGecko snapshot ships in
`sample-data.json` and live cards replace it). An optional key can be pasted
in Settings (stored in the browser only, sent only to CoinGecko).
**Host matters:** demo/free keys → `api.coingecko.com` with
`x-cg-demo-api-key`; **Pro/Analyst keys → `pro-api.coingecko.com` with
`x-cg-pro-api-key`** (a Pro key on the public host returns error 10010).
Never commit a key — see `.env.example`.

## Colour scheme (locked Dec 2)

**Dark Slate & Mint, dark mode only.** Page `#1C1917`, deep `#0C0A09`,
card `#292524`, border `#44403C`, text `#FAFAF9`, muted `#A8A29E`,
accent mint `#2DD4BF` (dark text `#0C0A09` on mint), success `#34D399`,
danger `#F87171`, warning `#FBBF24`. Large readable text, high contrast.

## Files

```
index.html            shell + nav (3 tabs + trades/how/proof/settings)
app.js                CoinGecko client, scans, paper trades, wallet, Jupiter, UI
squeeze.js            pure engine: Bollinger squeeze + freshFlags (Node + browser)
config.js             endpoints, thresholds, no secrets
styles.css            Dark Slate & Mint
sample-data.json      real Dec 2 snapshot: 32 coin OHLC + 12 stock OHLC,
                      top-30 markets, 15 trending, 10 fresh pools + flags
tests/
  engine-test.js      node tests/engine-test.js  → ENGINE TEST OK
  smoke-test.py       headless Chromium UI smoke test
  smoke-live-stubbed.py  live-scan pipeline with stubbed transport
  refresh-sample.py   refresh snapshot via Pro connector helper (markets/trending)
  seed-stocks-fresh.py  seed stocks + fresh (public APIs + RPC)
STATUS.md             build status, verification log, confirmed identities
```

## Tests

```bash
node tests/engine-test.js          # engine on real snapshot data
python3 tests/smoke-test.py        # needs: local server + Playwright + Chromium
python3 tests/smoke-live-stubbed.py
```

## Known limits (honest)

- **Live scan is rate-limited on the free tier** (~1 coin/sec, ~40s for a
  full scan). Snapshot first, live cards replace it; OHLC cached 1h.
- **Solana public RPC rate-limits hard** (HTTP 429 from this VM during
  seeding) — Fresh holder flags fall back to **Unknown**, never a fake Pass.
- **Local Chromium on this VM cannot tunnel the egress proxy**, so live
  CoinGecko/Jupiter fetches are verified via curl + the Pro connector
  helper + the stubbed-transport browser test — not by a live in-browser
  fetch here. Re-verify live in a real browser before demo day.
- `/ohlc?days=90` returns 4-day candles (23 points) — too coarse. The app
  uses `days=30` (180 × 4h candles).
- Paper trades close on live CoinGecko prices only while the page is open
  (price refresh every 60s). No server, no background tracking.
- No real trades, no leverage, no financial advice.
