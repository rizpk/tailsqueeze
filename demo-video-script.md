# Demo video script — TailSqueeze v8.4 (≤ 3:00, one take per section)

**RE-RECORD (v8.9, Dec 4): the v7 video (2:53) is now five versions behind. v8.9 opens on the Squeezes tab (Portfolio/wallet is gone — no wallet section anywhere in the app), and the Arena is now the war room. New Arena beat (1:25–1:55): the pipeline lights up ONLY when its real step runs — Scanner → Filter → Signal → Paper trader → Risk → Proof log — run a live scan on camera and watch Scanner, then Filter, then Signal light up for real; place a paper trade and watch Paper trader fire the burst; between events every stage sits idle and the status line says so. Point at the Filter rules (five say "not checked" honestly) and the real backtest strip (452 trades, 39.2% wins, +39.2R, PF 1.13). Money math is now a $10,000 play pot with $1,000 risked per trade (target +$2,000, stop −$1,000) — say the numbers out loud, and show the Settings fields (Paper pot size / Risk per trade) once. The video opens on Squeezes (0:00–0:30): the 9-checks strip, the scan funnel, the market regime banner. Everything after that follows the v7 script, shifted ~30s; keep the total ≤ 3:00 by trimming the three-tabs pass to a quick mention. The footer shows v8.9 — point at it once so what you're watching is checkable against the repo.**

Record the live deployed app (not localhost) in a real browser, **dark
obsidian theme (default)** — the dark terminal look is the point; the
light terminal is still there on the toggle, but don't switch mid-take.
Talk like you are explaining it to a friend who has never traded.
Total: 2:55. Captions on. No background music needed.

## 0:00–0:20 — Hook (show the dashboard)
> "Most trading apps are built for pros. TailSqueeze is built for normal
> people — one dashboard, nine little checks doing the watching for you.
> It watches hundreds of coins for the quiet moment before a big move,
> and tells you what to do in plain English, with play money. Up here is
> your play pot — one number, everywhere in the app, so the balance, the
> feed and the trade history can never disagree."

Show: the header pot pill, the hero balance, the scan funnel counting
up, the market regime banner (BTC's move today), the 9-checks strip.
Point at the pot pill, not the numbers. The home is compact now —
Ready and Coiling cards first, the cooling-off coins behind a
"Show cooling off" expander. When a scan finishes, it says so in
plain words — how many scanned, how many cards, how many Ready —
so a re-scan that finds nothing new is visible, not silent.
Tap the freshness line once: it opens a panel saying when each feed
was last updated, so a stale feed never passes as live. The footer
shows the version — v7 — so what you're watching is checkable
against the repo.

## 0:20–0:55 — The checks + the chart (show the strip, then the chart)
> "Each check is one guard — and every one is a button. Tap Squeeze
> Scout and it shows you the Ready coins. Tap Whale Exit and it jumps
> to the big trades — those come from CoinGecko, GeckoTerminal and the
> public exchange tape, live, five at a time, and every row says where
> it came from. Liquidity Gate blocks pools too thin to sell into.
> Nothing here is invented — if a feed stops, it says so instead of
> making numbers up. And this is the market bias panel: which way the
> strategies are leaning, long or short, per timeframe, next to what
> Bitcoin itself is doing — a read on what the strategies are doing,
> not a prediction."

Show: tap Squeeze Scout (grid filters + flashes), tap a check to open
its drawer (feed status + why coins passed or were blocked), then the
featured chart (Bitcoin).
> "This is the featured coin. Green candles, red candles — and the
> teal, red and green lines are the entry, the stop and the target of
> the featured setup. You can see the whole plan on one chart."

Show: the chart card with the ENTRY / STOP / TARGET lines, the live
trade feed next to it (note a row's reason tag — e.g. "Cooldown
active" — instead of a silent re-entry).

## 0:55–1:25 — A card + AI Mode: one tap, five trades (with sound + toasts)
> "A card leads with the plain-English outcome — the tightest quiet
> spell in twenty-eight days, one thousand dollars risked for a two-thousand-dollar
> target on a ten-thousand-dollar play pot. Tap the card and the detail
> page shows the exact entry, stop and target, and this bar is the
> payoff: drag across it and it shows you what you lose if you're
> wrong and what you make if you're right, before you tap anything. And this meter
> is the squeeze itself — the band squeezing inward as the coin goes
> quiet."

Show: a Ready card — the compression meter, the payoff bar dragged
from stop to target — then tap the card to open its detail page
with the Entry/Stop/Target boxes.
> "Now the fun part. AI Mode picks the five tightest confirmed
> breakouts and paper-trades all of them at once — but first it shows
> you the deal: five thousand dollars at risk, the most you can lose, the most
> you can make, and it flags it if all five picks are really the same
> bet in disguise. One thousand dollars risked on each, stops and targets
> already set. Play money only — nothing here ever touches a real
> account. And when a trade opens, or hits its target, or hits its
> stop, you hear it — and you see it: green for a win, red for a
> loss, with the dollars on it. There's a mute button up here if you
> don't want the sound."

Show: turn AI Mode on, tap "Run all best trades", the confirm sheet
(correlation note + worst/best case), confirm — a green toast pops
("Opened"), the trades appear in the live feed and in My paper
trades. If a target/stop hits on camera, point at the toast and at
the floating delta badge next to the pot.

## 1:25–1:55 — The Arena + Strategies Live (show the race, then the matrix)
> "And while those run, the Arena races every strategy you switched
> on against each other — each with its own ten-thousand-dollar play pot,
> ranked by expectancy, not by win rate, because win rate lies. This
> is the new part: Strategies Live — every strategy, every coin it's
> actually trading right now, entry, stop, target, open profit in
> dollars and in R, live. And if a strategy is paused, it says why —
> a cooldown, a losing streak, a daily loss limit. You pick the
> strategies on the Strategies page. Short timeframes like one-minute
> charts are there too, but they start switched off — we backtested
> them and all eighteen lost money, so the app shows you the failing
> numbers instead of hiding them. Four more strategies came from a
> short-timeframe spec — mean reversion, squeeze breakout, VWAP
> pullback, and a funding fade that needs exchange data we don't
> have, so that one never trades and the app says so. And every
> strategy runs under one risk engine: ten percent risked per trade,
> and it stops you for the day if you lose thirty percent. Oh — and
> the app only ever recommends a strategy for live testing when it
> has five closed trades, positive R and a profit factor over one.
> The strategy with the most wins but losing money gets named as NOT
> recommended. Never the other way round."

Show: the Arena war room — run a live scan and watch Scanner → Filter → Signal light up for real (the dot travels the flow strip only on a real hand-off), the Filter rules and the Signal gauge, then the Stats card with the real backtest (452 trades, 39.2% wins, +39.2R) and the proof log; prices refresh every 12 seconds and flash green ▲ on an up tick, red ▼ on a down tick.
Then the Strategies page toggles.

## 1:55–2:30 — The three tabs (quick pass)
> "The Squeezes tab is the core. Stocks does the same squeeze scan on
> tokenised US stocks on Solana. Fresh watches brand-new launches and
> flags the three things that matter first — liquidity, holders,
> volume — before you even look at a chart. Same engine, same play
> pot, same paper rules everywhere."

Show: switch Squeezes → Stocks → Fresh (one card each, quick).

## 2:30–2:55 — Proof + close (the honest part)
> "And this is the part most apps hide: Proof. It opens with the
> recommendation, not the losers: the only strategy that ever won in
> our backtests was the Bollinger squeeze — plus thirty-nine R over
> the last six months, four hundred and sixty-two trades, most of
> the edge from longs. The first backtest, on an earlier window,
> gave fifty-seven R — the edge thinned, it did not vanish. The
> losing strategies are still on the page, in a section you can open
> — nothing is hidden, the losers just aren't the first thing you
> see. Win rate lies: a strategy that won seventy percent of its
> trades still lost money, because its wins were small and its losses
> were big. Short timeframes were worse than a coin flip on
> direction — about a third of trades hit their target before their
> stop. The edge, what there is of it, came from selloffs, not from
> calm markets. Paper only, one-times, play money — and if you want
> to check any of this, the numbers are all on this page."

Show: the Proof page (the recommendation callout first, the win-rate
trap, the collapsed full table — open it once on camera so the
losers are seen — the regime tabs, the direction split). End on the
dashboard.
> "TailSqueeze. The quiet before the move — in plain English."

## Recording notes
- If the snapshot has no Ready coins on the day, inject nothing on
  camera — use the "No confirmed breakouts right now" state honestly
  and show a Coiling card's compression meter instead; do not fake a
  Ready card for the video.
- On the Strategies page, only Bollinger 1H is switched on — that is
  the only row that passed the fee test, and the page says so. Do not
  switch failing rows on for the camera.
- The live app needs a real browser: CoinGecko/Jupiter calls fail
  from the VM's datacenter egress, so record on a normal machine.
- Keep the sound on for the toast beat; mute is in the header.
- Do not show any API key, wallet address, or personal name on
  camera. The app never displays them.
