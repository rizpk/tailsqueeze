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

## v3 dashboard — a live AI-agent terminal (added Dec 2, evening)

The home page is now a live dashboard (light terminal by default, Dark Slate
toggle in the header restores the earlier locked scheme):

- **Hero:** paper balance ($100 pot) with multiplier (× from $100) and win/loss
  record, live session clock, and a scan funnel that counts up —
  scanned → filtered → picked → blocked — from the real scan.
- **Agent constellation:** a central TailSqueeze orb with **9 named agents**
  around it, each with a live micro-stat computed from real app state:
  Squeeze Scout (Ready count), Volume Spike (24h volume, stablecoins
  excluded), Whale Exit (large sells), Holder Flow, Liquidity Gate, Fresh
  Scout, Smart Money (large buys), Sizer ($1 risked), Executor (paper
  trades placed). Nine checks, not anyone else's agent count.
- **Ticker strip:** top coins with live price + 24h % from CoinGecko.
- **Featured chart:** candlestick chart (CoinGecko OHLC) for the first Ready
  coin, with green BUY markers where a paper trade opened and red SELL
  markers where one closed.
- **Live trade feed:** BUY / SELL / SKIP / STOP rows from real paper trades,
  with $ P&L where a trade closed.
- **Whale tape — large trades ($1,000+):** CoinGecko Pro has **no**
  per-trade endpoint, so large trades come from Binance public REST
  (BTC/ETH/SOL, `quoteQty` = USD size) and GeckoTerminal pool trades
  (`volume_in_usd`, buy/sell, wallet), polled every 15s, every row labelled
  with its source. A failed poll pauses the feed ("feed paused — last seen
  …") and shows the last real rows; an empty feed shows nothing, never a
  fabricated row. Tested: `largeTrades()` drops below-threshold, duplicate,
  sourceless and size-less rows.
- **Theme:** light terminal by default; the ◐/☀ button switches to Dark
  Slate & Mint and remembers the choice in the browser.
- **Strategy selection:** AI Mode and the Arena run only the strategies you
  switched on in the Strategies menu; the dashboard shows the active
  strategies and their live paper P&L.

## AI Mode — let the app pick, then watch the race (added Dec 2, evening)

AI Mode is off by default. Turn it on from the Squeezes home page.

- **“Run all best trades”** picks the 5 tightest **Ready** squeezes (lowest
  Bollinger bandwidth percentile), shows you all 5 — entry, stop, target,
  $1 risked each — and only places them when you confirm. Skips are
  reported, with the reason (already open, 10-trade cap). Never picks a
  Cooling-off coin, a stablecoin, or a trade without a real stop/target.
- **Strategy Arena** (`#/arena`, also in the nav) runs the same live coins
  through every switched-on strategy **× interval** at once, each with its
  own **$1,000 paper pot** (the $100-to-$1,000 tournament goal — risk stays
  1% per trade, so **$10 risked, win +$20, lose −$10**). The $100 Squeezes
  home pot is unchanged for normal users. Strategies: Bollinger squeeze,
  Donchian breakout, EMA trend, RSI mean reversion, MACD momentum, Range
  bounce. Intervals: 1m / 5m / 15m / 1H / 4H. Same sizing for everyone —
  $10 risked, 1.5x ATR stop, target 2x the stop — so the race is fair.
  That is NOT the backtest: the backtest used each strategy's own exits.
  The leaderboard is sorted by live total R and shows the backtest baseline
  next to it (Bollinger at 1H +57.0R / PF 1.20 was the only winner; RSI
  −108.4R and MACD −136.6R lost). A strategy is called “Current leader —
  candidate for live testing” only with at least 5 closed trades and at
  least 2R ahead of second place. **That label is not a green light** — it
  means test it more, on paper. AI Mode never places, suggests or enables
  a real trade. Paper only, 1x, no leverage.
- **Strategies menu** (`#/strategies`, also in the nav) lists every
  strategy × interval with its backtest numbers and a toggle. Short
  intervals were backtested first (Binance klines, 180 days, fees in) and
  **all 18 rows failed** — none made money after fees (best was Range
  bounce at 15m: +0.3R, profit factor 1.00, a coin flip), so all 1m/5m/15m
  rows start switched off with their failing numbers shown. 1H is the
  backtest timeframe; 4H is the live CoinGecko scanner (never backtested
  — the menu says so). Short-interval candles come from Binance public
  klines (no key) for the 6 lab coins only (BTC/ETH/SOL/LINK/HYPE/SUI);
  if that fetch fails in a browser, the interval shows unavailable and its
  pots stay idle — never fake signals. Full short-interval table:
  `~/workspace/crypto/strategy_lab/results_short_tf.md`.
- Arena trades only while AI Mode is on and the page is open (prices
  refresh every 60s). Pots and trades are saved per wallet in the browser,
  like the main paper pot. A fixed RSI bug found by the AI Mode tests:
  RSI on a perfectly flat series read 100 (oversold logic fired on a dead
  coin) — it now reads 50 when there is no movement at all.

## The squeeze (the one idea, honestly)

Bollinger (20, 2.0) on 4-hour candles; bandwidth = (upper − lower) / middle;
**squeeze = bandwidth in the lowest 20% of the last 50 periods**; stop =
1.5× ATR(14); target = 2× the stop distance; 1% risk per trade at 1x.
On the $100 paper pot that is $1 risked: wrong ≈ −$1 (−1R), right ≈ +$2 (+2R).

Backtest (strategy lab, 1h Binance candles, 27 May – 23 Nov 2026, 6 coins,
452 trades): **+57.0R, profit factor 1.20, +0.13R/trade, win rate 40.5%** —
the only winning strategy of six tested. **No strategy wins 60%+ and makes
money** — the high win-rate run (16 candidates, 1h/4h) found 0 of 32 passing;
the closest thing to a high win rate is the trap: Bollinger TP 0.5R wins
70.5% and loses −16.9R. The **Proof** page now leads with the trap, the
near-misses (BB fade 4h 56.1% / +11.0R; BB squeeze 1.0R 55.0% / +3.4R),
the 0-of-18 short intervals, and what a genuine 60%+ winner would need.
See `~/workspace/crypto/strategy_lab/results_high_winrate.md`.

## Data sources (all reads, no keys required unless noted)

| Source | Used for | Endpoints |
|---|---|---|
| **CoinGecko** (market data — the hackathon's API) | Everything price-related | `GET /coins/markets` (top 250 by volume; `category=xstocks-ecosystem` for Stocks), `GET /search/trending`, `GET /coins/{id}/ohlc?days=30` (180 × 4h candles), `GET /coins/{id}` (Solana mint + info), `GET /coins/{id}/market_chart` (fallback history) |
| **Binance public data** (no key) | Short-interval candles for the Arena (1m / 5m / 15m / 1H) — CoinGecko's free `/ohlc` only gives 4h candles. 6 lab coins only. **Whale tape: recent trades for BTC/ETH/SOL** (`quoteQty` = USD size, `isBuyerMaker=false` = taker bought) — the large-trade feed, $1,000+ only. | `GET https://data-api.binance.vision/api/v3/klines?symbol=…&interval=…&limit=200`, `GET https://data-api.binance.vision/api/v3/trades?symbol=…&limit=20` |
| **GeckoTerminal** | Fresh: new Solana pools + pooled liquidity. **Whale tape: recent trades of the first Fresh pool** (`volume_in_usd`, buy/sell, wallet). | `GET /networks/solana/new_pools`, `GET /networks/solana/tokens/{mint}`, `GET /networks/solana/pools/{address}/trades` |
| **Jupiter** | Read-only swap preview (0.1 SOL → token/USDC). No execution, no signing. | `GET https://api.jup.ag/swap/v1/quote` (primary; v6 kept as fallback), `GET https://tokens.jup.ag/token/{mint}` (decimals) |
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

## Colour scheme (v3 — light by default, Dark Slate toggle)

**Light terminal (default):** page `#F7F6F3`, card `#FFFFFF`, border `#E7E5E0`,
text `#1C1917`, muted `#78716C`, accent teal `#0D9488`, success `#059669`,
danger `#DC2626`, warning `#B45309`. **Dark Slate & Mint (toggle):** page
`#1C1917`, deep `#0C0A09`, card `#292524`, border `#44403C`, text `#FAFAF9`,
muted `#A8A29E`, accent mint `#2DD4BF`, success `#34D399`, danger `#F87171`,
warning `#FBBF24`. Large readable text, high contrast.

## Files

```
index.html            shell + nav (3 tabs + trades/how/proof/settings) + theme boot
app.js                CoinGecko client, scans, paper trades, wallet, Jupiter, UI, v3 dashboard + whale tape
squeeze.js            pure engine: Bollinger squeeze + freshFlags + largeTrades/funnel/whale stats (Node + browser)
config.js             endpoints, thresholds, no secrets; agents, whale tape, high-winrate numbers
styles.css            Light terminal (default) + Dark Slate & Mint toggle
sample-data.json      real Dec 2 snapshot: 32 coin OHLC + 12 stock OHLC,
                      top-30 markets, 15 trending, 10 fresh pools + flags
tests/
  engine-test.js      node tests/engine-test.js  → ENGINE TEST OK
  ai-mode-test.js     node tests/ai-mode-test.js → AI MODE TEST OK (picker, signals, arena maths, leader rule)
  dashboard-test.js   node tests/dashboard-test.js → DASHBOARD TEST OK (whale feed never fabricates, funnel, exact Proof numbers, 9 agents, no copied branding)
  dashboard-smoke.py  python3 tests/dashboard-smoke.py → headless dashboard (hero, constellation, chart, whale tape, Proof, theme toggle)
  ai-smoke.py         python3 tests/ai-smoke.py → headless AI Mode flow (toggle, run-all, 5 AI trades, Arena)
  smoke-test.py       headless Chromium UI smoke test
  smoke-live-stubbed.py  live-scan pipeline with stubbed transport
  refresh-sample.py   refresh snapshot via Pro connector helper (markets/trending)
  seed-stocks-fresh.py  seed stocks + fresh (public APIs + RPC)
STATUS.md             build status, verification log, confirmed identities
```

## Tests

```bash
node tests/engine-test.js          # engine on real snapshot data
node tests/ai-mode-test.js         # AI Mode picker, strategy signals, arena maths
node tests/dashboard-test.js       # v3: whale feed never fabricates, funnel, exact Proof numbers
python3 tests/dashboard-smoke.py   # headless v3 dashboard (needs local server + Playwright + Chromium)
python3 tests/ai-smoke.py         # headless AI Mode flow (needs local server + Playwright + Chromium)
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
  (price refresh every 60s). No server, no background tracking. The same
  applies to AI Mode and the Arena — turn AI Mode on and keep the page open
  for the race to run.
- No real trades, no leverage, no financial advice.
