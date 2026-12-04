# TailSqueeze — Long Tail hackathon (Trading track)

**Quiet coins, before they move.** One dapp, four tabs, one Trading-track
submission. Built for the CoinGecko API × Superteam **Long Tail** hackathon
(Solana), 1–15 Dec 2026. For a normal user: plain English, no jargon,
paper trading only — no real money, ever, in this version.

## The four tabs

| Tab | What it does | Data |
|---|---|---|
| **Squeezes** (home) | Bollinger squeeze scanner on the 250 biggest coins + trending long-tail coins. 3 states only: **Coiling / Ready to move / Cooling off**. Each card: price, what usually happens next, entry, "if wrong you lose about $1,000", "if right you make about $2,000" on a $10,000 play pot. | CoinGecko `/coins/markets`, `/search/trending`, `/coins/{id}/ohlc` |
| **AI Arena** | War room: the pipeline live — scanner, filter, signal, paper trader, risk and proof log lighting up only when their real step runs (no timed cycle), with the real backtest and the live paper record underneath. No wallet, no real money. | Current scan + paper pot + Bollinger backtest (452 trades, 39.2% wins, +39.2R, PF 1.13) |
| **Proof** | The honest scoreboard: every strategy's backtest, caveats included. No strategy here wins 60%+. | Strategy lab, Binance candles, 180 days |
| **Stocks** | Same squeeze engine, same cards, on tokenised US stocks that live on Solana (BackedFi xStocks: Tesla, Apple, Nvidia, SP500, Gold…). | CoinGecko `/coins/markets?category=xstocks-ecosystem`, `/coins/{id}/ohlc` |
| **Fresh** | Brand-new Solana launches (GeckoTerminal new pools) + trending coins, with **3 safety flags up front**: Liquidity (pooled money), Top holders (top-10 share via Solana RPC), Volume (24h trading + volume/market-cap sanity). Flags are a smell test, never a fake Pass — a check that cannot run shows **Unknown**. | GeckoTerminal new pools + token, Solana RPC `getTokenLargestAccounts`, CoinGecko markets |

Shared across tabs: the same Bollinger engine, the same $10,000 paper
pot with automatic TP/SL tracking (saved on this device only — no wallet,
no account), and the same read-only Jupiter swap preview.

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

- **Hero:** paper balance ($10,000 pot) with multiplier (× from $10,000) and win/loss
  record, live session clock, and a scan funnel that counts up —
  scanned → filtered → picked → blocked — from the real scan.
- **9 checks, one pipeline:** a strip of **9 named checks**, each with a
  live micro-stat computed from real app state:
  Squeeze Scout (Ready count), Volume Spike (24h volume, stablecoins
  excluded), Whale Exit (large sells), Holder Flow, Liquidity Gate, Fresh
  Scout, Smart Money (large buys), Sizer ($1,000 risked), Executor (paper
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
  $1,000 risked each — and only places them when you confirm. Skips are
  reported, with the reason (already open, 10-trade cap). Never picks a
  Cooling-off coin, a stablecoin, or a trade without a real stop/target.
- **Strategy Arena** (`#/arena`, also in the nav) runs the same live coins
  through every switched-on strategy **× interval** at once, each with its
  own **$10,000 paper pot** — risk is 10% per trade, so **$1,000 risked, win +$2,000, lose −$1,000**. The $10,000 Squeezes
  home pot is the same pot. Strategies: Bollinger squeeze,
  Donchian breakout, EMA trend, RSI mean reversion, MACD momentum, Range
  bounce. Intervals: 1m / 5m / 15m / 1H / 4H. Same sizing for everyone —
  $1,000 risked, 1.5x ATR stop, target 2x the stop — so the race is fair.
  That is NOT the backtest: the backtest used each strategy's own exits.
  The leaderboard is sorted by live total R and shows the backtest baseline
  next to it (Bollinger at 1H +39.2R / PF 1.13 was the only winner; RSI
  −90.8R and MACD −108.9R lost — one window, 5 Jun – 2 Dec 2026). A strategy is called “Current leader —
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
  refresh every 12s). Pots and trades are saved on this device only —
  one anonymous pot, no wallet, no account. A fixed RSI bug found by the AI Mode tests:
  RSI on a perfectly flat series read 100 (oversold logic fired on a dead
  coin) — it now reads 50 when there is no movement at all.

## Short-timeframe spec (A–D) + risk engine (added Dec 2, night)

Riz's Short-Timeframe Crypto Algorithmic Trading Specification (1m–15m),
integrated as four more strategies in the Arena and the Strategies menu —
with the spec's own rules, and its own backtest, run first and reported
honestly.

- **Strategy A — BB + RSI mean reversion** (5m/15m): Bollinger 20/2.2,
  RSI 14, ADX < 25; long on close under the lower band + RSI < 28 + a
  bullish confirmation candle (mirror short, RSI > 72). Target 1R (middle
  band / 1.5× ATR), stop 1.5× ATR.
- **Strategy B — Keltner squeeze breakout** (5m/15m): Bollinger 20/2.0
  inside Keltner 20/1.5 ATR for ≥3 candles, breakout close outside the
  band, volume > 1.8× its 20-period average, close on the EMA200 side.
  Stop 1.5× ATR, target 2R. The Chandelier trailing stop is NOT modelled
  in the live signal (the app says so) — the hard stop is what is shown.
- **Strategy C — VWAP + dual-EMA pullback** (1m/3m/5m): VWAP resetting
  daily at 00:00 UTC, EMA 9/21, RSI 14, ADX > 25; long above VWAP with
  EMA9 > EMA21, a pullback touching EMA9 with RSI 40–50 (never under 35),
  entry on the break above the pullback high (mirror short). Stop 1.2×
  ATR, target 2R. The 50%-at-1:1.5 scale-out is NOT modelled (app says so).
- **Strategy D — Funding + order-book fade** (1m/5m): **data-gated — never
  traded in the app.** It needs order-book imbalance, funding rate and
  open-interest delta; CoinGecko has none of those, so the signal function
  always returns "no trade" and the menu row is disabled with the reason
  shown. The lab backtests D on Binance futures funding + OI history
  where that data exists (no order book — labelled partial), or reports it
  as not backtested. **No OBI/funding value is ever invented.**
- **Global rules (spec §1), applied to every spec signal:** indicators on
  closed candles only (no lookahead); liquidity filter — 24h volume over
  $50M **and** ATR(14)/close over 0.15% — and the filter **fails closed**:
  unknown volume blocks the trade instead of letting it through.
- **Risk engine (spec §6), wrapped around every strategy, main pot and
  Arena pots alike:** position size = equity × risk% ÷ |entry − stop|
  (default 1% risk); circuit breakers — **halt new trades for 24h if the
  day's loss passes 3% of the day's starting equity; pause 60 minutes
  after 4 consecutive losses**. A loss that trips both counts once (at 1%
  risk the 3% daily halt fires on the 4th loss before the cooldown can —
  the cooldown only bites at ≤0.75% risk). Leverage caps are shown, not
  used: ≤10× BTC/ETH, ≤5× alts — the app is 1x paper, always. The
  dashboard has a live **Risk panel** (risk per trade, today's loss vs the
  3% limit, consecutive losses, status, caps).
- **Backtest (lab, Binance klines, 180 days, 6 coins, 0.05% taker fee +
  0.02% slippage per leg, no lookahead, liquidity filter as an entry gate,
  risk engine as a post-filter): DONE — 0 of 8 pass.** A 5m −31.8R (PF 0.28,
  144 trades), A 15m −9.5R (PF 0.53, 58); B 5m −56.8R (PF 0.59, 317), B 15m
  −23.6R (PF 0.80, 247 — closest near-miss); C 1m −331.6R (PF 0.49, 2,336),
  C 3m −335.5R (PF 0.55, 2,466), C 5m −294.0R (PF 0.60, 2,194) with ~70%
  max drawdown per coin; D-partial 0 trades (funding never reached the
  ±0.03–0.05% thresholds; no order book exists in any public Binance dump,
  so D is not meaningfully tested). Risk-filtered numbers are the menu
  numbers. Pass bar is the same as before (total R > 0, profit factor > 1,
  ≥30 trades, fees + slippage on, risk-filtered). Every row is OFF with its
  failing number shown, exactly like the 0/18 short-interval rows.
  Expectancies (−0.10 to −0.22R/trade) exceed the ~0.10–0.14R fee cost, so
  the gross edge is negative before fees. Full table:
  `~/workspace/crypto/strategy_lab/results_short_tf_spec.md` (+ `.json`).
  Nothing was tuned.
- **Lab codebases:** the lab can reuse Freqtrade / Jesse / CCXT / pandas-ta
  / TA-Lib as references. They are **not** app dependencies — the app is a
  static site with no build step and no dependencies at all.

## Dashboard interactivity (added Dec 2, night)

- **Whale tape shows 5 trades, no more** — the rest scroll inside a
  fixed-height list ("Showing 5 of N — scroll the list for more").
- **Every agent pill is a button and does something:** Squeeze Scout
  filters to Ready coins and jumps to the coin grid; Volume Spike sorts by
  24h volume and jumps to the grid; Whale Exit / Smart Money jump to the
  whale tape; Holder Flow / Liquidity Gate / Fresh Scout open the Fresh
  tab; Sizer jumps to the risk panel; Executor jumps to the trade feed.
  Each target flashes for ~2s so you
  can see where you landed. (Fixed during testing: the first version used
  smooth scrolling, which moved the page under a fast second tap — the
  scroll is now instant.)
- **Trade notifications — sound + toast, on every event:** opening a trade,
  closing one, hitting a target (green, +$ P&L) or hitting a stop (red,
  −$ P&L) plays a short WebAudio tone (no audio file; open = one blip,
  target = rising two notes, stop = falling two notes) **and** shows a
  toast with the coin, the $ P&L and the reason. Toasts stack (max 4) and
  stay 8s or until dismissed. The header 🔊 Sound button mutes/unmutes
  (remembered per browser); Settings has the same switch. Sound starts on
  (default ON) but browsers only allow audio after you tap something —
  the first tap on the page unlocks it.

## The squeeze (the one idea, honestly)

Bollinger (20, 2.0) on 4-hour candles; bandwidth = (upper − lower) / middle;
**squeeze = bandwidth in the lowest 20% of the last 50 periods**; stop =
1.5× ATR(14); target = 2× the stop distance; 1% risk per trade at 1x.
On the $10,000 paper pot that is $1,000 risked: wrong ≈ −$1,000 (−1R), right ≈ +$2,000 (+2R).

Backtest (strategy lab, 1h Binance candles, **5 Jun – 2 Dec 2026**, 6 coins,
462 trades): **+39.2R, profit factor 1.13, +0.085R/trade, win rate 39.2%** —
the only winning strategy of six tested. **No strategy wins 60%+ and makes
money** — the high win-rate run (16 candidates, 1h/4h) found 0 of 32 passing;
the closest thing to a high win rate is the trap: Bollinger TP 0.5R wins
70.5% and loses −16.9R. The **Proof** page leads with the recommendation
(Bollinger 1h, +39.2R, 462 trades, 39.2% win, +0.085R/trade) + the trap
+ the near-misses (BB fade 4h 56.1% / +11.0R; BB squeeze 1.0R 55.0% / +3.4R),
then the 0-of-18 short intervals and what a genuine 60%+ winner would need;
the full loser table is collapsed, not hidden. The original lab window
(27 May – 23 Nov 2026, 452 trades, +57.0R, PF 1.20) is kept in Proof as a
historical note. See `~/workspace/crypto/strategy_lab/results_high_winrate.md`.

## Data sources (all reads, no keys required unless noted)

| Source | Used for | Endpoints |
|---|---|---|
| **CoinGecko** (market data — the hackathon's API) | Everything price-related | `GET /coins/markets` (top 250 by volume; `category=xstocks-ecosystem` for Stocks), `GET /search/trending`, `GET /coins/{id}/ohlc?days=30` (180 × 4h candles), `GET /coins/{id}` (Solana mint + info), `GET /coins/{id}/market_chart` (fallback history) |

Large trades come from **CoinGecko + GeckoTerminal + public exchange tape** — CoinGecko has no per-trade endpoint, so the whale tape is Binance public trades + GeckoTerminal pool trades, every row source-labelled, $1,000+ only, polled every 15s.
| **Binance public data** (no key) | Short-interval candles for the Arena (1m / 5m / 15m / 1H) — CoinGecko's free `/ohlc` only gives 4h candles. 6 lab coins only. **Whale tape: recent trades for BTC/ETH/SOL** (`quoteQty` = USD size, `isBuyerMaker=false` = taker bought) — the large-trade feed, $1,000+ only. | `GET https://data-api.binance.vision/api/v3/klines?symbol=…&interval=…&limit=200`, `GET https://data-api.binance.vision/api/v3/trades?symbol=…&limit=20` |
| **GeckoTerminal** | Fresh: new Solana pools + pooled liquidity. **Whale tape: recent trades of the first Fresh pool** (`volume_in_usd`, buy/sell, wallet). | `GET /networks/solana/new_pools`, `GET /networks/solana/tokens/{mint}`, `GET /networks/solana/pools/{address}/trades` |
| **Jupiter** | Read-only swap preview (0.1 SOL → token/USDC). No execution, no signing. | `GET https://api.jup.ag/swap/v1/quote` (primary; v6 kept as fallback), `GET https://tokens.jup.ag/token/{mint}` (decimals) |
| **Solana RPC** | Fresh: top-10 holder share | `POST https://api.mainnet-beta.solana.com` — `getTokenLargestAccounts` |

**API keys:** the app works with no key (free tier, ~10–30 calls/min; a
full 30-coin scan takes ~40s, so a real Dec 2 CoinGecko snapshot ships in
`sample-data.json` and live cards replace it). An optional key can be pasted
in Settings (stored in the browser only, sent only to CoinGecko).
**Host matters:** demo/free keys → `api.coingecko.com` with
`x-cg-demo-api-key`; **Pro/Analyst keys → `pro-api.coingecko.com` with
`x-cg-pro-api-key`** (a Pro key on the public host returns error 10010).
Never commit a key — see `.env.example`.

## v4 — Dec 3 review, bug fixes, obsidian redesign, Strategies Live (local only, NOT deployed)

### The Dec 3 review, implemented (in priority order)
1. **CoinGecko caching + stale-data badge.** Markets and trending are
   cached like OHLC already was (localStorage, per-endpoint TTL). The
   dashboard shows "CoinGecko: Live / Cached / Stale / Snapshot" plus
   "updated X min ago". A 429 keeps the last good data on screen with a
   Stale badge and its age — stale prices are never shown as live.
   Only when nothing exists to show does a fetch error surface.
2. **Arena leaderboard: Expectancy (R/trade) + Max Drawdown (R)**
   columns, next to Net R, Win Rate, Closed Trades — plus a **Wins**
   column (7W / 3L). Sort toggles between Total R and Expectancy,
   labelled; the leader gate is unchanged (+2R AND ≥5 closed trades).
3. **Breakout confirmation.** A setup is Ready only on a **closed
   candle breaking above the coil high (Long) or below the coil low
   (Short)**, with a wick guard (the break candle's wick in the break
   direction ≤ 1× ATR) and volume confirmation where candles carry
   volume (CoinGecko /ohlc has no volume column, so that check is
   skipped on the main scanner and the card says so). Coiling alone
   stays Coiling. **Guards:** last-candle range > 2× ATR → `erratic`
   (blocked); known 24h volume < $10M → `too-thin` (blocked); unknown
   volume passes. **Stops widen with volatility:** 1.5× ATR normally,
   2.0× ATR when ATR/price > 3%, never tighter than the last candle's
   range. The rule is stated on the card and in How It Works.
4. **AI Mode "Run all best trades".** (a) **Correlation guard** —
   greedy cap at 0.7 on the top picks' return correlation, flagged in
   the confirm sheet. (b) **Confirmation summary BEFORE placing:**
   total capital at risk ($5,000 of $10,000), max loss if all 5 stop out
   (about −$5,300 with friction), expected payout if all 5 hit target
   (about +$9,700), expected wins 2.025 at the 40.5% lab win rate.
   (c) **Dedup:** never a second trade for the same coin+direction
   while one is open — the button reads "Already open".
5. **Paper fill friction, everywhere, one number: 0.07% per fill**
   (0.05% taker + 0.02% slippage). Trigger lines sit 0.07% past the
   stop/target, so a price that merely touches the line and reverses
   does not count. A target pays about +1.94R and a stop about −1.06R
   on $1,000 risked (about +$1,940 / −$1,060).
   Applied identically in the main pot and every Arena pot.
6. **Proof — direction / regime stats.** Every trade is labelled
   Long vs Short / breakout vs breakdown. Proof §6 shows the lab
   split (Bollinger 1h, 452 trades: Longs 230, 42.2% win, +38.1R,
   +0.17R/trade; Shorts 222, 38.7% win, +18.9R, +0.09R/trade) and
   the walk-forward regime folds (rally −9.0R, grind +4.6R, selloff
   +37.5R) — the edge is selloff-skewed. Honest +0.13R/trade, 1x
   paper-only, "not financial advice" framing kept.
7. **UX.** (a) Every card has a **"Why this setup"** line computed
   from its real data, never a canned line. (b) The wallet note says
   plainly whether watchlist/paper trades live only in this browser
   or are synced to Phantom, and what a disconnect/account switch
   does. (c) Cadence is stated: the core scan is hourly (4H
   CoinGecko candles); sub-hourly Arena intervals come from Binance
   public klines sampled once a minute — no tick-level data anywhere.

### The Dec 3 screenshot bugs — what they were, what fixed them
1. **Instant stop-out (critical).** Chainlink "hit stop at $8.95"
   while the card showed $8.95: pre-review, Coiling coins were
   traded with direction defaulting to "up", so entry was the coil-
   high price while live price sat inside the coil — the stop was
   already breached at open. **Fix:** minimum stop-distance floor
   `max(1.5× ATR, 1.0% of price, last candle range)` in `analyse()`
   and in every Arena plan, **plus a 3-hour post-stop cooldown** —
   no re-entry on the same coin for 3h after a stop-out. A trade can
   no longer stop out in the same poll cycle it opened.
2. **Directional blindness (critical).** Every Ready card said
   "direction is not settled yet" while the feed placed BUY on all
   of them in a red market (1W/6L, −4R). **Fix:** the breakout-
   confirmation rule above — no direction, no trade — **plus a BTC
   trend filter: longs pause when BTC is down more than 2% in 24h**
   (shorts still allowed; unknown BTC move never blocks).
3. **"Bollinger squeeze 4H −74.0R · 74 closed" (critical).** Root
   cause found: `refreshPrices` runs every 60s and called
   `arenaSignalCheck()` each time, while `strategySignal` re-fired
   on unchanged candles — a churn loop (open → instant stop-out →
   re-open next minute, −1R each). **No seed data exists** —
   `freshArena()` starts with empty `closed: []` and backtest
   numbers live only in a separate column, so the 74 were live
   churn, not seed leakage. **Fix:** a signal fires at most once
   per signal candle (`lastSignal` per entry, keyed by candle
   time), plus the stop floor and the cooldown. Stop-before-target
   on the same candle is kept as the conservative tie-break, with a
   comment that the 1.0% floor makes both trigger lines
   unbreachable by one live price.
4. **Duplicate copy on cards.** The `stateBlurb` + `nextLine` pair
   repeated the same paragraph. **Fix:** one plain-English lead
   line, then concrete metrics — coil range % (tightest in Nd),
   breakout trigger price — and **exact Entry / Stop / Target
   prices on the card**, never hidden behind a link.
5. **Agent Hub counters out of sync.** **Fix:** `dashboardCounters()`
   is now the ONE shared store (pot, total R, W/L, placed, Arena R,
   whale, pools, coins, ready, volume) — the pot pill, the hero, the
   feed and the Executor all read it. Each of the 9 checks carries a
   status pill (OK / Warning / Blocked).
6. **Nav / mode duplication.** **Fix:** 5 core nav items (Squeezes,
   My Pot, AI Arena, Proof, How It Works); Stocks, Fresh,
   Strategies, Settings moved into a "More ▾" drawer; the duplicate
   Squeezes/Stocks/Fresh pill bar is deleted. One mode only: **Live
   Paper Mode** (real-time CoinGecko prices, play money) — "Try demo
   mode" is now "Try without a wallet" (a demo wallet is a simulated
   identity, not a second mode).
7. **Copy consistency.** The exact phrase **"CoinGecko +
   GeckoTerminal + public exchange tape"** is used everywhere
   (landing copy, dashboard note, README) — CoinGecko has no
   per-trade endpoint; large trades are Binance public trades +
   GeckoTerminal pool trades.

### Redesign (v4, vanilla CSS/JS only — no React/Tailwind/Framer)
- **Dark obsidian is the new default:** canvas `#0B0E14`, card
  `#121722`, elevated/active `#182030`, 1px hairline borders
  `#232B3A`, tabular numerals everywhere
  (`font-variant-numeric: tabular-nums`) so live prices never
  jitter. Light terminal kept as the toggle alternative; Dark Slate
  & Mint is retired as a separate theme (an old saved `dark` maps
  to obsidian). Accents restrained: emerald confirmed breakouts /
  wins, amber coiling / caution, soft coral stops.
- **Single source of truth:** one Play Pot Pill in the top bar
  (`$96.00 · −4R · 1W/6L · Paper Only` — values from real state),
  synced with the live feed and the Executor.
- **Progressive disclosure:** cards lead with plain-English
  outcomes ("Tightest quiet spell in 28 days", "$1,000 risk → $2,000 target
  on a $10,000 play pot"), exact Entry/Stop/Target on the card, and a
  toggle for indicator/ATR details.
- **Signature motion (spring/ease-out 200–380ms, purposeful only,
  `prefers-reduced-motion` respected):** spring-compression meter
  on squeeze cards (boundary ticks squeeze inward as volatility
  compresses, subtle pulse when price tests a breakout level);
  interactive payoff bar (hover/drag Stop → Entry → Target, preview
  −$1.06 / +$1.94 after friction); staggered card entrances (180ms,
  12px y-offset) with a shared-layout filter pill across All / Ready
  / Coiling / Cooling Off; live feed rows slide in from the top with
  a brief border highlight, and a floating −$1.00 / +$2.00 delta
  badge appears next to the pot balance on a close.
- **9 Checks pipeline drawer:** the big circular agent diagram is
  gone as the above-the-fold centrepiece; the 9 checks are a sleek
  status strip — clicking any check opens a drawer with its real
  CoinGecko / GeckoTerminal / exchange feed status and why coins
  passed or were blocked. All 9 agent names and real stats kept.
- **Screens:** Squeeze Deck with filter pills + market regime banner
  (BTC move & cooldown status); Featured Chart + Feed with
  ENTRY/STOP/TARGET lines and reason tags on feed rows ("Cooldown
  active" instead of instant re-entry); AI Arena pots with Net R /
  Expectancy / Win Rate / Max DD / Leader badge (≥+2R and ≥5
  closed) plus an animated progress bar toward the leader
  threshold; Proof & How It Works with interactive step/regime tabs
  (how a squeeze forms / breaks / fails).
- **Guardrails in plain English:** a visible "Blocked & skipped"
  list gives the reason per coin ("Already open", "Post-stop
  cooldown", "Low liquidity", "Erratic candle") — never a silent
  filter.

### Strategies Live (inside AI Arena) + win-count recommendation + Market Bias
- **Strategies Live** is a strategies × coins live matrix: for every
  switched-on entry, its risk-engine state (consecutive losses,
  cooldown with countdown, daily loss vs the 3% halt), its open
  trades (coin, direction, entry, current price, stop, target, live
  open P&L in $ and R, status) and its closed-trade record grouped
  by coin (count, W/L, total R/$, last outcomes TP hit / SL hit /
  Closed). Rows update on the same poll as the feed, with the same
  sound + green/red toast on TP/SL, from the same single store.
  Switched-off entries sit in a collapsed "Off" section with their
  backtest numbers, never as live.
- **Win-count leaderboard.** The Arena table has a Wins column
  (wins / losses) beside Net R, Expectancy and Max Drawdown, and a
  recommendation callout: a strategy is recommended for live
  testing only when it also has **Net R > 0 AND profit factor > 1
  AND ≥5 closed trades**. If the most-wins strategy is losing money
  (high win rate, negative R — the trap Proof §1 shows), it is named
  **"Most wins, but LOSING money — NOT recommended"** and the
  recommendation goes to the best strategy that passes the gate, or
  to "No strategy qualifies yet" if none does. A money-losing
  strategy is never recommended. Labelled "Candidate for live
  testing — paper only so far".
- **Market Bias panel (dashboard).** BTC trend (up/down/flat + %
  move), Long vs Short signal split per timeframe (1m/3m/5m/15m/1H/
  4H) from the switched-on strategies, and an overall bias (Long ≥
  60% Long signals, Short ≤ 40%, else Neutral) with whether it
  agrees with BTC's direction. Sources labelled: CoinGecko 4H scan
  + Binance public klines, sampled once a minute. Signals are not
  predictions — see the direction backtest below.
- **Direction / bias backtest** (`strategy_lab/run_direction_bias.py`,
  `results_direction_bias.md` + `.json`): per strategy × short
  interval, the Long/Short signal split, direction accuracy
  (TP-before-SL among decisive exits) and BTC alignment. **LANDED
  Dec 3 — 26 cells, 405,296 signals in the 1m aggregate alone.**
  Verdict: **direction is worse than a coin flip.** Mean accuracy
  per timeframe 31.7–34.1% (1m 31.8%, 3m 34.1%, 5m 31.7%, 15m
  33.4%); best lab cell MACD 5m 39.6%, best overall Spec A 46.0%
  (5m and 15m); RSI mean reversion 6.1–11.0% — its targets almost
  never land before its stops. Aggregate Long share 47.6–50.4% per
  timeframe — **Neutral everywhere**, even though BTC fell 4.6–7.0%
  over the window; the only real leans are small cells (Spec A 5m
  61.1% Long, Range 1m 57.1% Long, Range 15m 39.6% Long). BTC-hold
  alignment 34.8–52.1% — at or below a flip: the bias does not
  predict the next move. Spec B/C agree with BTC's *prior* 24h move
  70–75% of the time but hold-align only 35–47% (they chase the
  trend, then it reverses). Totals in that report are raw engine
  trades (C 1m raw −366.2R vs risk-filtered −331.6R). The Market Bias
  panel is labelled a read on strategy behaviour, not a call — and
  the app inverts nothing: a systematically-wrong signal is not a
  tested edge.

### Snapshot impact of the review rules
On the Dec 2 snapshot the confirmed-breakout rule changes the funnel
to **Scanned 26, Filtered 10, Picked 0, Blocked 16** (3 erratic:
ritual, evaa-protocol, monad; 3 too-stable; the rest Coiling without
a break or thin). AI Mode correctly picks nothing on this snapshot —
that is the rule working, not a bug.

### Bollinger discrepancy — RESOLVED Dec 3 (lab re-run, evidence in hand)
Recomputing the Bollinger 1h lab window from the backup data gives
Longs +38.1R / Shorts +18.9R = +57.0R (matches the published table
exactly — the original window reproduces). The same recompute on the
current Jun–Dec window gives **+39.2R** (Longs 232 trades, 41.4% win,
+32.8R; Shorts 230 trades, 37.0% win, +6.4R). The **+3.5R** Jun–Dec
figure quoted earlier in Proof/config was wrong and does not reproduce
from any run — it is removed everywhere. One window is now used for
every app number: **5 Jun – 2 Dec 2026** (462 trades, +39.2R, PF 1.13);
the original May–Nov window (+57.0R, 452 trades) stays in Proof only
as a labelled historical note. Direction split: 84% of the edge comes
from longs. Lab files: `~/workspace/crypto/strategy_lab/results.md` +
`results.json` (re-run Dec 3).

## v5 — Dec 3 live-audit fixes (local only, NOT deployed — ready for Riz to git-push)

The live site did **not** match the v4 build report: Riz's Dec 3 00:58 PKT
push (commit `235471c`) carried the v4 message but the v2 core files —
during the rebase onto `541adb6` the six core files were resolved taking
the wrong side (`git checkout --ours` is correct for a merge but wrong
for a rebase, where `--ours` is the upstream v2). Live audit
(`python3 tests/live-audit.py`, 16 markers) scores the live site **1/16**;
the same markers score the local tree **16/16**. Safe push route: plain
merge, or a fresh clone + copy + push — never a rebase with
`checkout --ours` on these files. Full audit table in STATUS.md.

- **Strategies menu defaults fixed (honest):** `menuDefaults()` had an
  operator-precedence bug (`d[e.key] = e.interval === '1H' || ... || !!passes`
  made every 1H row ON). It is now passes-only — **1 of 45 rows ON**
  (Bollinger 1H, the only fee-test pass); stored menus are versioned
  (`ts_strat_menu_v2`) and sanitised, failing rows forced OFF.
- **Proof restructured, numbers unchanged in honesty:** leads with the
  recommendation (Bollinger 1h, Jun–Dec, +39.2R, 462 trades, 39.2% win,
  +0.085R/trade, Longs +32.8R / Shorts +6.4R), then the high win-rate trap
  (RSI 1H wins 51.4% and still loses −90.8R), then the full loser table
  inside a collapsed `<details>` — visible, not first. The wrong +3.5R
  figure is gone everywhere (lab re-run: Jun–Dec is +39.2R; the original
  May–Nov window reproduces exactly at +57.0R). One window everywhere:
  **5 Jun – 2 Dec 2026**.
- **Compact home:** Cooling Off (21 coins) collapses behind a
  "Show cooling off" expander; Ready + Coiling visible by default;
  cards denser (smaller padding, 15px title, smaller meters/payoff).
- **No dead controls:** card click → coin detail; pot pill → My Pot;
  freshness line → per-feed panel with a real last-updated value per
  feed (never an empty "Last updated:"); "Scan live now" shows a
  spinner + "Scanning N/29…" from the first second + a finished
  timestamp. Arena rows have a sparkline (last 30 equity points) and
  a Live curve column, and drill down to their recent trades on click.
- **Cards fixed:** "% today" falls back to the 4h candles when
  CoinGecko gives no 24h change (was blank on Beldex, Super Inu);
  payoff bar is labelled "Fixed 1:2 payoff template — the same on
  every card"; Run-all dialog lists the same Ready set as the filter.
- **Two real bugs found by the v5 smoke test and fixed:** the freshness
  panel called `openModal()`, which does not exist (modals open via
  `classList.add('open')`); and the freshness check read
  `dataset.freshness`, which is `""` for a valueless attribute
  (now `hasAttribute`). A missing favicon 404 is fixed with an inline
  SVG icon.
- **Arena churn, explained honestly:** the live −74.0R / 74 closed /
  0 wins was the v2 re-fire bug (`refreshPrices` every 60s re-fired
  `arenaSignalCheck()` on unchanged candles; local v4/v5 has the
  `lastSignal` once-per-candle fix). Remaining short-TF losses after
  the fix are genuine strategy losses — the lab says all short
  intervals lose; the app does not hide that.

## v6 — Dec 3 live-audit fixes (local only, NOT deployed — ready for Riz to upload / git-push)

Built from the cloud-browser live audit of v5 (Dec 3, 01:41–01:49 PKT):
scan button looked dead, freshness timestamp froze, Blocked count
disagreed with the list, strip vs card prices differed, Ready filter
message was stale, no version on the site, Range bounce 15m's verdict
contradicted its numbers. All fixed; the Proof timeframe caveat was
already on the page. Two more real bugs surfaced in the v6 DOM test
and were fixed too: the background Stocks scan flipped shared coins'
single `tab` field to 'stocks', stealing 12 coins off the Squeezes
home (coins now carry a `tabs` list); and "same as the last scan"
never fired because `runLiveScan` replaces the scan object (the
previous summary is now carried across). Verified locally: node tests
6/6, `tests/live-audit.py` 28/28 against the local tree
(`TS_AUDIT_BASE=file://…`), new `tests/v6-smoke.py` 10/10 in real
Chromium (stubbed transport). Full list in STATUS.md.

## v8.10 — Dec 5: phpflux relay-first CoinGecko + Helius (built, verified, NOT deployed yet — ready for Riz to upload / git-push)
Same relay setup as EverydayValue v2.1: the app now tries the phpflux relays FIRST and falls back to the public endpoints on any relay failure, so judges/users get Pro/Helius-grade data with nothing to type and no key anywhere in the app. (1) CoinGecko: with no saved key, cgFetch tries `coingecko-proxy.php?path=…` first (Pro key server-side, 15s abort) — the relay's path allowlist covers /coins/markets and /coins/{id}/market_chart, so the scan's markets call and the history fallback go via the relay; /search/trending, /coins/{id}/ohlc and /coins/{id} are never sent to the relay and go straight to the public API. A saved Settings key still wins (direct Pro host + header, unchanged). After 31 Dec 2026 the Pro key expires and the relay returns errors — the app then silently uses the public API until the renewed key is pasted into coingecko-proxy.php on the server. (2) Solana RPC: `helius-proxy.php` is now FIRST in the endpoint chain (Helius key server-side), then the old solana-rpc.php relay, then the 3 direct endpoints — used only by the Fresh-tab holder checks (`getTokenLargestAccounts`, which is NOT in the Helius allowlist, so it gets a relay error and falls through to the old relay/direct by design). `getTokenAccountsByOwner` BYPASSES the Helius relay (the relay caps its responses at 10 accounts — EverydayValue v2.1 collapsed a wallet to 3 holdings through it); no call site in this app uses that method today, the filter guards the method for any future caller. (3) DATA LAYER ONLY: no Arena/Filter/trade-placement change, nothing from the blocked v9.0. (4) Version is v8.10 (APP_VERSION + footer, built 2026-12-05) but the 'v8.9' sizing markers are DELIBERATELY unchanged — renaming them would wipe existing v8.9 paper saves. (5) TWO REAL BUGS FOUND BY THE v8.10 TEST AND FIXED: (a) `lastRpcEndpointLabel` was assigned bare in solanaRpcCall but its declaration was deleted with the v8.8 Portfolio removal — under app.js's 'use strict' that threw a ReferenceError on EVERY successful RPC response, so the loop fell through all endpoints and the Fresh holder check could never succeed (flags stayed at snapshot/unknown) — declared now; (b) a direct #/fresh load marked the recheck "started" while the pool list was still empty (snapshot loads after the first render), so the live flags never ran on a deep link — ensureFreshLive now only claims the run once pools exist. Optional follow-up (not in this build): add /search/trending, /coins/{id}/ohlc, /coins/{id} and getTokenLargestAccounts to the two relays' allowlists and re-upload the PHP files (keys must be re-pasted on the server after any re-upload).

## v8.9 — Dec 4: event-driven war room + $10,000 pot / 10% risk + Settings sizing (built, verified, NOT deployed yet — ready for Riz to upload / git-push)
Riz's two decisions (16:54–16:55 PKT): (1) the Arena war room no longer cycles stages on a 2s timer — each stage lights up ONLY when its real step runs (Scanner while a scan runs, Filter when the 9-check results land, Signal when a Ready breakout confirms, Paper trader + burst when a paper trade is actually placed, Risk while an open trade is managed on the 12s refresh, Proof log when a real log line is written); between events all stages sit IDLE with the line "Waiting for the next scan — stages light up when their real step runs" plus a last-event line naming the most recent real event + time. The travelling dot moves only on a real hand-off. Layout, colours, cards and real-data wiring unchanged. (2) Money math: paper pot $100 → **$10,000**, risk 1% → **10% = $1,000 per trade**, TP +$2,000 / SL −$1,000, payoff bar anchors and every $1/$100 string updated (tests assert none remain). Old saved paper state migrates cleanly on load (pots reset to $10,000, old $1 trades cleared) with a one-line note on the Squeezes home. (3) Settings now has **Paper pot size ($)** (default 10000, min 100, max 1000000) and **Risk per trade (%)** (default 10, min 1, max 50), stored in localStorage and applied live on save; a pot change with open trades shows the plain warning "Changing the pot closes the paper session — open trades will be cleared" and only applies on a second confirming Save; a risk-% change applies to NEW trades only and says so. The daily-loss halt scales to 3× the risk% (30% at the 10% default) so the first $1,000 loss does not trip it. Backtest copy ("1% risk per trade" in the lab) is untouched — that is lab methodology, not app sizing. `tests/v89-smoke.py` covers idle stages, scan → filter → signal, trade burst, $10,000/$1,000/+$2,000, no old copy, and both Settings fields.

## v8.8 — Dec 4: AI Arena war room + Portfolio/wallet REMOVED (built, verified, NOT deployed yet — ready for Riz to upload / git-push)

Riz shared the React/Vite source of the war-room Arena (`war-room-source/`, from TailSqueeze_project.zip) and asked for the UI replicated exactly, wired to our APIs, with the wallet section removed. The Arena tab is now the war room, ported to the vanilla stack (no React/Vite/framer-motion): "AI Arena — war room" header with pulsing LIVE dot + running timer, 6 stage cards in a left rail (Scanner / Filter / Signal / Paper trader / Risk / Proof log) with pulsing status badges, live-flow strip with 5 fresh-pair cards + 6 stage icons and a dot travelling the connector after the active stage, Filter card with the 8 hard rules, Signal card with 6 factor bars + SVG score gauge, Position card with an SVG sparkline, Stats card, and a `tail -f proof.log` card. The hand-off advances every 2 seconds (JS ticker, DOM updated in place so animations never restart); the log never wraps mid-phrase (nowrap + horizontal scroll) and the top line is never half-cut. The first-paint double-heading glitch from the video is gone — one `<h1>`, rendered once.
Wiring is all real data — NOT the source's simulation (its invented win/loss, best-trade and random symbols were never copied): fresh pairs are the top 5 coins from the current live scan (real volume/market cap); filter counts come from the Fresh flags + scan (the five rules no feed checks — mint/freeze, LP lock, dev wallet, bundled launch, 1h pump — say "not checked" instead of a made-up ×count); the signal score is computed from real analysis fields (momentum, squeeze tightness, breakout strength, volume multiple, volatility, BTC trend — holder/buyer counts are not in the CoinGecko feed, so they are not shown); the position is the open paper trade (or most recent closed one) with real size/stop/price-move P&L; stats show the real backtest (452 trades, 39.2% wins, +39.2R, PF 1.13) plus live run counts and the live paper W/L; the log is real KILL/SCORE/ENTER/WIN/LOSS events from scans and paper trades. The 12s Arena price refresh and green/red flashes still run underneath.
**Portfolio/wallet removed entirely:** no Portfolio tab (tabs are now Squeezes, Proof, AI Arena, Whale tape — Squeezes first), no Phantom connect, no paste-an-address, no Helius key field, no RPC holdings fetching, no P&L estimation (the v8.7 P&L chart/explainer goes with it). Paper/arena pots are now one anonymous device pot. The Solana RPC call survives only for the Fresh-tab holder checks (relay + direct, no Helius). `tests/live-audit.py` 156/156 (local tree), new `tests/v88-smoke.py` 35/35 (real Chromium, stubbed transport), node tests 6/6, v86-smoke regressions pills 8/9 + autorun 10/11 (only the obsolete v8.6 footer string fails in each; orb mode retired — the orb is gone), v87-smoke whale 7/8 (only the obsolete v8.7 footer string fails; portfolio mode retired — the Portfolio tab is gone).
## v8.7 — Dec 4: P&L chart + "why is Realised $0?" fix (built, verified, NOT deployed yet — ready for Riz to upload / git-push)
Riz's Dec 4 screenshot of live v8.5: 491/500 txs scanned, Realised +$0.00, Unrealised −$0.21, best 73xs…VebG +$0.96, worst PAWS…n6ZQ −$0.19 — "doesn't make sense after 400+ transactions" + "the red and green bar need to improved". Diagnosis (live mainnet-beta data, wallet 6Pqo…eKU1, 491 sigs = the wallet's entire history, 2021-10-26 → 2026-07-10): 354 txs no token change · 46 stable-only · 1 multi-token · 37 buys with a cost · 24 receives with no cost · 7 sells with a buy to measure against · 3 sells with no basis · 2 transfers-out · 17 unreadable. The bug: all 7 sells-with-basis were tokens now held at 0.0, and P&L was summed over holdings only, so their realised profit vanished — the same method over all mints measures ~$1,788 (rough, SOL at a flat $72 across 2021–2026). Fixed: sold-out positions get their own P&L rows and the totals sum over all rows; a plain-words explainer + count chips on the page ("Realised only adds up the sells this window could measure… $0.00 does not mean the wallet made $0"); the chart rebuilt with two labelled bars per token (R = Realised top, U = Unrealised bottom), a $ label on every bar (inside the bar when it fits, otherwise just outside), $0.00 bars as a tick at the zero line, and the legend as HTML text under the canvas. `tests/live-audit.py` 153/153 (local tree), new `tests/v87-smoke.py` portfolio 36/36 + received-only 11/11, v86-smoke regression (only its obsolete "v8.6" footer string fails). Everything else unchanged, including the v8.6 pills / Auto-run / orb fixes.

## v8.6 — Dec 3: pills scroll into view + AI Auto-run + orb status & Test burst (built, verified, NOT deployed yet — ready for Riz to upload / git-push)
Riz's 3 live bugs on v8.5 (23:49 PKT): (1) the "9 checks, one pipeline" pills looked dead — the drawer opened below the fold after render(), so the tap did nothing visible. Fixed: the tap now scrolls the drawer into view (top of viewport) with a flash highlight, and a SECOND tap on the same pill jumps to the section (same as the drawer's "Go to it" button); the pill title says so. (2) AI Mode on with no trade for 30 minutes — the toggle only ENABLES AI Mode; trades only happened on a manual "Run all best trades" tap and nothing on screen said that. Fixed: an "Auto-run" toggle next to it (default OFF, stored in this browser) that places the best Ready trades automatically after each scan with no blocking dialog — same guarded picks, same $1 risk, same correlation guard, at most once per scan; plus a live AI status line naming AI Mode / Auto-run state, the Ready count, the last run (time + placed count + auto/manual), and that scans are manual ("next scan: tap 'Scan live now'"). (3) The Arena orb animation couldn't be verified — it only burst on a trade execution. Fixed: a live orb status line (prices last refreshed / next refresh in Xs / last execution, or "no executions yet"), a "Test burst" button that fires the burst on demand, and a visible ring pulse on every 12s price refresh. Real bug found by the test and FIXED: the flash highlight was wiped by the next 12s poll re-render — flashes are now recorded in state and re-applied by render() while active. Also fixed in passing: the orb status used to read "next refresh in —s" before the first refresh. Everything else unchanged: Helius key first, relay + direct fallback, P&L oldest-first 500-tx + charts, top-10 holdings, $100K whale tape, honest numbers (+39.2R Bollinger 1H Jun–Dec, 462 trades, PF 1.13). `tests/live-audit.py` 142/142, new `tests/v86-smoke.py` pills 9/9 + autorun 11/11 + orb 10/10, v85-smoke regression (only its obsolete "v8.5" footer string fails), v84-smoke regression (only its obsolete "v8.4" footer string fails). Note for the live test: the 12s price poll only starts after the ~45s load scan finishes, so the first orb refresh pulse lands ~60s after load.

## v8.5 — Dec 3: compact UI + P&L charts + $100K whale tape + final polish (built, verified, NOT deployed yet — ready for Riz to upload / git-push)
Riz's screenshots of live v8.4: the Largest holdings list is a long scroll to the bottom, the Wallet performance section is dull and too much scroll, and the whale tape should track $100K+ trades. Fixed: holdings show TOP 10 only in a fixed-height scroll box (max-height 320px, sticky header row) with a "Show all (N)" toggle; the P&L section now leads with a per-token realised+unrealised bar chart (plain canvas, no library — green gains, red losses, labelled $), best/worst token stats and an at-a-glance P&L total in the header stats, and the per-token table is collapsed to Top 5 by |P&L| with a "Show all tokens" toggle (Avg buy / First buy / Last sell / Quantity columns kept, Estimated labelling kept); the header nav is sticky. Whale tape minimum raised $1,000 → $100,000 (config largeTradeMinUsd), labelled "$100K+ trades" everywhere, with a plain-words empty state ("No $100K+ trades in this window yet") and a last-update timestamp — the threshold is never lowered silently to fill the tape. The futuristic war-room image Riz shared was used as a LAYOUT reference only (compact cards, clear hierarchy, glowing accents, central visual) — the app stays a single-page web app, not a 3D scene. Everything else unchanged: Helius key first, relay + direct fallback, P&L oldest-first 500-tx, Arena 12s green/red flash + AI orb, Portfolio first tab, honest numbers (+39.2R Bollinger 1H Jun–Dec, 462 trades, PF 1.13).

## v8.4 — Dec 3: P&L chronology fix + 12s Arena flash + AI orb (built, verified, NOT deployed yet — ready for Riz to upload / git-push)

Riz reported the wallet scan works on Helius but the P&L section stayed blank. Live diagnosis on his wallet, all 200 signatures: 151 (75.5%) have no token balance change at all, 34 are single-token trades, 8 stable-only, 6 failed, 1 multi-token, 0 null. Two code bugs: transactions were walked NEWEST-first, so a sell was processed before the buy that funded it and realised P&L was never recorded; and 200 unpaced `getTransaction` calls 429 the RPC and every failure was silently skipped. Fixed: transactions are now processed oldest-first, paced 150 ms with retries, window extended to 500 signatures (paginated, progress shown), and the P&L table now shows per token Avg buy / First buy / Last sell / Quantity (bought + sold) / Realised / Unrealised, with the realised formula stated and plain-words reasons plus the earliest scanned date when a token has no buy in the window — never a bare "—". Arena / My Pot prices now refresh every 12s (was 30s, price poll only) and every move flashes green ▲ / red ▼ in the "Now" cell. The Arena has a central AI orb (inline SVG + CSS: pulsing rings, radiating scan lines/nodes, a burst on every trade execution) and the Squeezes tab has a radar scan sweep while scanning. CellGemma was the VISUAL reference only — it is a DeepMind biology model for cell responses to medicine and is NOT integrated. Everything else unchanged: Helius key in Settings (first endpoint), relay + direct fallback, Portfolio first tab, estimated P&L labelling, honest numbers (+39.2R Bollinger 1H Jun–Dec, 462 trades, PF 1.13). `tests/live-audit.py` 114/114, new `tests/v84-smoke.py` pnl 17/17 + anim 10/10, v83-smoke regression (only its obsolete "v8.3" footer string fails).

## v8.3 — Dec 3: Helius API key support (built, verified, NOT deployed yet — app only; relay still not live)

Riz signed up on Helius with his own email (free plan, 1M credits/month, no card) and a free Mainnet key already exists. The app now has a "Helius API key (optional)" field in Settings (password input): the key is stored in that browser's localStorage only, sent only to Helius as the RPC query parameter, and never in code, repo or zip. Its own "Save Helius key" button validates the pasted key with a single `getBalance` call first — "Key works" saves it, a 401/403 shows the error and the dead key is never saved silently — plus a "Forget key" button. When a key is saved, Helius (`https://mainnet.helius-rpc.com/?api-key=…`) is tried FIRST, then the phpflux relay, then the 3 direct endpoints; with no key saved the order is relay then direct (v8.2 behaviour, unchanged). The Portfolio freshness line names the endpoint that answered ("via helius" / "via relay" / "via mainnet-beta"), and the all-endpoints error names the count tried (5 with a key, 4 without). Everything else unchanged: Portfolio first tab, paste + Phantom, estimated P&L, honest numbers (+39.2R Bollinger 1H Jun–Dec, 462 trades, PF 1.13). `tests/live-audit.py` 95/95, new `tests/v83-smoke.py` across helius / invalid / nokey / helius403 modes, v82/v8/v7/v6 smoke regressions green (v82's only failures are its own obsolete "v8.2" footer string).

## v8.2 — Dec 3: phpflux Solana RPC relay first (built, verified, NOT deployed yet — relay first, then app)

The v8.1 fallback did not fix Riz's 403: in his browser all three direct endpoints fail — mainnet-beta 403s, publicnode blocks `getTokenAccountsByOwner`, Ankr needs a key. The app now tries the phpflux relay FIRST (`https://phpflux.com/solana-rpc.php`), then the 3 direct endpoints. The relay is read-only and tokenless by design (it can only call 6 public read methods — balances, token accounts, signatures, one transaction — so there is nothing to steal; any token in the public repo would be visible to everyone anyway), rate-limited to 30 req/min per IP, and returns the upstream JSON verbatim. If the relay is not live yet (404 / non-JSON) the app falls through to the direct endpoints silently. Freshness line shows "via relay" when the relay answers. Relay files live in `~/workspace/solana-relay/` (relay + probe + README); Riz uploads `test-solana.php` first (must return 200), then `solana-rpc.php`, then the app. `tests/live-audit.py` 80/80, new `tests/v82-smoke.py` across relay / relay404 / all403 modes, v8.1-smoke regression.

## v8.1 — Dec 3: Solana RPC 403 fallback (built, verified, NOT deployed yet — ready for Riz to upload / git-push)

Riz got a "Solana RPC 403 error" connecting/pasting a wallet on the live site: `api.mainnet-beta.solana.com` 403s some browsers/regions behind Cloudflare bot protection (the VM gets a 200). The app now tries three public endpoints in order — mainnet-beta, `solana-rpc.publicnode.com`, `rpc.ankr.com/solana` — with an ~8s timeout each, shared by every RPC call (portfolio holdings, P&L history, Fresh holder checks). Only after all three fail does it error, naming the failure ("Solana RPC blocked on all 3 public endpoints (403) — try again, or use the demo wallet"). The Portfolio freshness line shows which endpoint answered ("via publicnode"), and cached holdings stay up labelled Stale when a refresh fails. `tests/live-audit.py` 74/74, new `tests/v81-smoke.py` 6/6 + 6/6 + 7/7 across its three RPC modes, v8-smoke 31/31 regression.

## v8 — Dec 3: Portfolio tab is home (built, verified, NOT deployed yet — ready for Riz to upload / git-push)

Portfolio is the first tab now (Riz, Dec 3 19:12 PKT — its total value + ring + largest holdings is the
video's first-launch impression); Squeezes is second. Paste any public Solana address (validated:
base58, 32–44 chars, decodes to 32 bytes) or connect Phantom — "Use my connected wallet" loads it in
one tap — or try the labelled sample portfolio. Holdings from the public Solana RPC (keyless),
prices from GeckoTerminal `token_price` (30 mints/call, keyless), cached 5 min with a visible
last-updated + Stale label. P&L is an **estimate** (average-cost over the last 200 transactions,
SOL spent at today's SOL price, multi-hop swaps skipped not guessed, airdrops show "—" with the
reason) and every P&L number on the page says so. Also in v8: Phantom-not-installed now shows an
install message + link instead of failing silently, and Arena / My Pot prices refresh every 30s
(was 60s) with a last-updated line + Stale label when a refresh fails. Squeezes scan, paper trades,
Strategies gating, Arena pots and Proof numbers untouched. Verified locally: node tests 6/6,
`tests/live-audit.py` 61/61, new `tests/v8-smoke.py` 31/31 in real Chromium (stubbed transport),
full regression green. Full list in STATUS.md.

## v7 — Dec 3 modal fix + Strategies toggle fix (built, verified, NOT deployed yet — ready for Riz to upload / git-push)

Two bugs Riz reported from the live v6 site, both fixed in the one shared
modal / one shared toggle handler:

1. **"Run all best trades" dialog had no scroll and no visible buttons**
   (Dec 3, 16:55 PKT, screenshot). The dialog box had no max-height and
   no scroll, so a tall confirm dialog ran past the bottom of the screen
   and Confirm/Cancel sat below the fold; arrow keys and mouse drag did
   not scroll it either. Fix, applied to the one modal every dialog in
   the app shares (AI confirm, paper trade, freshness, Settings): box
   capped at 85vh, body scrolls on its own (`overflow-y: auto`), action
   buttons pinned at the bottom by the flex layout + `position: sticky`,
   visible × in the header, page behind locked while open, focus goes
   into the dialog body, Esc closes, Tab is trapped inside, and arrow
   keys / Page Down / End scroll the body by an explicit key handler
   (a focused scrollable div does NOT scroll on arrow keys in headless
   Chromium — verified with a minimal page — so the app scrolls by hand
   instead of relying on the default). Trade math and copy unchanged.
2. **Strategies checkboxes did nothing** (Dec 3, 16:58 PKT, screenshot).
   The change handler saved the new state but never re-rendered, so the
   On/Off label, the "N strategies active" header and the Arena never
   moved. Fix: the handler now re-renders (label, header count and Arena
   update immediately, focus returns to the row), and turning a row ON is
   gated by one shared `menuGate()` / `passesFeeTest()` — a row that
   failed the fee test, or has no backtest yet (3m/4H), stays Off and a
   toast says why ("Failed the fee test — loses after fees (−3273.8R) —
   cannot enable"). Turning OFF is always free. Only Bollinger 1H
   (+39.2R, PF 1.13) can be toggled on. Verified locally: node tests
   6/6 (review2 22/22), `tests/live-audit.py` 43/43 against the local
   tree, new `tests/v7-smoke.py` 36/36 in real Chromium (stubbed
   transport) at 1366×768 and 390×844, `tests/v6-smoke.py` 10/10.
   Test note: the stub answers the xstocks category call with an empty
   list, so the Stocks scan cannot re-analyse crypto coins and wipe the
   seeded Ready state (a stub artifact, not an app bug — in production
   the category call returns real xstocks).

## Colour scheme (v4 — dark obsidian by default, light toggle)

## Files

```
index.html            shell + nav (6 core items + More drawer) + theme boot (obsidian default)
app.js                CoinGecko client, scans, paper trades, Jupiter, UI, v8 dashboard + war-room Arena + whale tape + spec A–D signals, risk engine, sounds + toasts, pot pill, checks drawer, bias panel, win-count recommendation
squeeze.js            pure engine: Bollinger squeeze + freshFlags + largeTrades/funnel/whale stats + spec A–D (Keltner, VWAP, liquidity filter) + risk engine + confirmed-breakout/stop-floor/cooldown/BTC-filter/correlation/friction/arenaRecommend/biasVerdict (Node + browser)
config.js             endpoints, thresholds, no secrets; agents, whale tape, high-winrate numbers, spec fees/slippage/risk, sound + whale max-visible
styles.css            Dark obsidian (default) + light terminal toggle; compression meter, payoff bar, checks strip/drawer, bias panel, stagger, pot pill
sample-data.json      real Dec 2 snapshot: 32 coin OHLC + 12 stock OHLC,
                      top-30 markets, 15 trending, 10 fresh pools + flags
tests/
  engine-test.js      node tests/engine-test.js  → ENGINE TEST OK
  ai-mode-test.js     node tests/ai-mode-test.js → AI MODE TEST OK (picker, signals, arena maths, leader rule)
  dashboard-test.js   node tests/dashboard-test.js → DASHBOARD TEST OK (whale feed never fabricates, funnel, exact Proof numbers, 9 agents, no copied branding)
  spec-test.js        node tests/spec-test.js → SPEC TEST OK (A–D signals, Keltner/VWAP, liquidity filter, risk engine, whale 5-visible)
  review-test.js      node tests/review-test.js → REVIEW TEST OK (caching/stale badge, expectancy+drawdown, confirmed breakout, correlation guard, summary math, dedup, fill friction, direction stats, "Why this setup", stop floor, 3h cooldown, BTC filter, once-per-candle signals, live counter excludes seed data, win-count recommendation, bias verdict)
  review2-test.js     node tests/review2-test.js → 22 checks (Bollinger Jun–Dec +39.2R, menu defaults passes-only, Proof lead + collapsed losers, card/freshness/scan/cooling-off/Arena/payoff fixes)
  review2-smoke.py    python3 tests/review2-smoke.py → REVIEW2 SMOKE OK (theme toggle, pot pill link, % today on every card, card → coin detail, freshness panel, scan progress, cooling-off expander, 1/45 menu toggles ON, Proof lead + no +3.5R, Arena curve + drill-down, no unexpected page errors)
  live-audit.py       python3 tests/live-audit.py → fetches the live GitHub Pages files and checks 16 v5 markers; FAILS while the live site is still v2 — re-run after the git-push
  review-smoke.py     python3 tests/review-smoke.py → REVIEW SMOKE OK (5-item nav + More drawer, pot pill = single store, Entry/Stop/Target on card, compression meter, payoff preview −$1.06/+$1.94, stagger, checks drawer, blocked reasons, BTC filter, cooldown, Strategies Live matrix + live TP, off strategies, win-count recommendation, bias panel)
  spec-smoke.py       python3 tests/spec-smoke.py → SPEC SMOKE OK (9 pills, whale tape ≤5, risk panel, open/TP/SL toasts, sound toggle)
  dashboard-smoke.py  python3 tests/dashboard-smoke.py → headless dashboard (hero, checks strip, chart, whale tape, Proof, theme toggle)
  ai-smoke.py         python3 tests/ai-smoke.py → headless AI Mode flow (toggle, run-all, 5 AI trades, Arena, 45 menu toggles incl. spec)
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
node tests/spec-test.js            # spec A–D signals, liquidity filter, risk engine
node tests/review-test.js          # Dec 3 review + bug-fix + win-count + bias verdict tests
node tests/review2-test.js         # v5 audit fixes: Bollinger +39.2R, menu defaults, Proof lead, compact home, no dead controls
python3 tests/live-audit.py        # fetches live GitHub Pages files, checks 16 v5 markers (expected FAIL until v5 is pushed)
python3 tests/review2-smoke.py     # headless v5 UI test (needs local server + Playwright + Chromium)
python3 tests/review-smoke.py        # headless Dec 3 UI test (needs local server + Playwright + Chromium)
python3 tests/spec-smoke.py        # headless spec interactivity (needs local server + Playwright + Chromium)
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
- **Strategy D never trades in the app** — it needs order-book imbalance,
  funding and open interest, and no honest feed for those exists from
  CoinGecko. The row stays visible, labelled data-gated, so the gap is
  shown, not hidden.
- No real trades, no leverage, no financial advice.
