/**
 * TailSqueeze — configuration. No secrets in this file.
 * Optional CoinGecko key is NEVER committed: set it in the app's Settings
 * panel (stored in your browser only) or inject window.TAILSQUEEZE_API_KEY
 * before app.js loads. See .env.example.
 */
window.TailSqueezeConfig = {
  appName: 'TailSqueeze',
  hackathon: 'Long Tail — CoinGecko API x Superteam (Solana), 1–15 Dec 2026',
  track: 'Trading & Financial Markets',

  coingecko: {
    base: 'https://api.coingecko.com/api/v3',
    // Pro / Analyst keys MUST use the Pro host (a Pro key on the public
    // host returns error 10010). Demo/free keys stay on the public host.
    proBase: 'https://pro-api.coingecko.com/api/v3',
    // Free public endpoints used (no key required):
    //   GET /coins/markets?vs_currency=usd&order=volume_desc&per_page=250
    //   GET /search/trending
    //   GET /coins/{id}/ohlc?vs_currency=usd&days=30   (180 candles, 4h)
    //   GET /coins/{id}                                 (Solana mint + info)
    //   GET /coins/{id}/market_chart?vs_currency=usd&days=30  (fallback history)
  },

  jupiter: {
    // Read-only swap quotes. NO execution, NO signing, NO money movement.
    // swap/v1 is the live endpoint (verified 2026-12-02, HTTP 200).
    // quote-api v6 returned no connection from this VM, kept as fallback.
    quoteV1: 'https://api.jup.ag/swap/v1/quote',
    quoteV6: 'https://quote-api.jup.ag/v6/quote',
    tokenInfo: 'https://tokens.jup.ag/token', // + /<mint> -> decimals
    solMint: 'So11111111111111111111111111111111111111112',
    usdcMint: 'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v',
    quoteSolLamports: 100000000, // 0.1 SOL preview quote
  },

  solana: {
    cluster: 'mainnet-beta',
    // Phantom connect: @solana/wallet-adapter (PhantomWalletAdapter) via
    // esm.sh dynamic import, with window.solana injected-provider fallback.
    walletAdapterEsm:
      'https://esm.sh/@solana/wallet-adapter-wallets@0.19.32?bundle-deps',
  },

  scan: {
    topByVolume: 25,
    trendingMax: 5,
    ohlcDays: 30,
    cacheTtlMs: 60 * 60 * 1000, // OHLC cache: 1 hour
    marketsTtlMs: 5 * 60 * 1000, // markets list cache: 5 min
    callGapMsNoKey: 1200, // free tier pacing between CoinGecko calls
    callGapMsWithKey: 400,
    priceRefreshMs: 12 * 1000, // v8.4: Arena / pot prices refresh every 12s (was 30s) — price poll only, not a re-scan
  },

  // v8 — Portfolio tab (read-only wallet tracker, no key, no signing).
  // Holdings: public Solana RPC (keyless). Prices: GeckoTerminal
  // token_price (30 mints/call, keyless) + CoinGecko simple/price for
  // SOL as a fallback. P&L is an ESTIMATE from the last N signatures
  // (average-cost, SOL spent valued at today's SOL price — see app.js).
  portfolio: {
    pnlMaxSignatures: 500, // v8.4: history window for the estimated P&L (was 200 — buys for current holdings fell outside it)
    pnlTxDelayMs: 150, // v8.4: pacing between getTransaction calls — unpaced bursts 429 the RPC and silently dropped txs
    pnlTxRetries: 3, // v8.4: retries per transaction on 429/5xx before it counts as skipped
    priceCacheTtlMs: 5 * 60 * 1000, // holdings + prices cache: 5 min
    tokenProgram: 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA',
    geckoTokenPrice: 'https://api.geckoterminal.com/api/v2/simple/networks/solana/token_price',
    geckoTokenInfo: 'https://api.geckoterminal.com/api/v2/networks/solana/tokens',
    // Known mints, so the big names never depend on a metadata fetch.
    knownTokens: {
      'So11111111111111111111111111111111111111112': { symbol: 'SOL', name: 'Solana' },
      'EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v': { symbol: 'USDC', name: 'USD Coin' },
      'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB': { symbol: 'USDT', name: 'Tether USD' },
    },
  },

  // Tab 2 — Stocks: tokenised US stocks on Solana (BackedFi xStocks).
  // Same squeeze engine, same card format, different universe.
  stocks: {
    category: 'xstocks-ecosystem',
    topByVolume: 12,
  },

  // Tab 3 — Fresh: brand-new Solana launches (GeckoTerminal new pools)
  // + trending coins with a Solana contract. Lighter by design: safety
  // flags up front, squeeze only where 4h history exists.
  fresh: {
    poolsMax: 10,
    minReserveUsd: 500,
    coinsMax: 8, // trending coins with a Solana mint, max to flag-check live
  },

  // Free, no-key data for Fresh (GeckoTerminal) and holder checks (Solana RPC).
  geckoterminal: {
    base: 'https://api.geckoterminal.com/api/v2',
    network: 'solana',
    // Large-trade feed (verified live Dec 2): GET /networks/solana/pools/{address}/trades
    // returns the most recent trades with volume_in_usd, kind (buy/sell), wallet.
    // Poll, filter by USD volume, label the source. Never fabricate a row.
    tradesPath: (poolAddress) => `/networks/solana/pools/${poolAddress}/trades`,
  },
  // v8.3 — Helius (optional, user's own free key, pasted in Settings).
  // The key is NEVER in this file: it lives in the browser's
  // localStorage only (ts_settings.heliusKey) and is sent only to
  // Helius as the RPC query parameter (?api-key=...). When a key is
  // saved, Helius is tried FIRST (see solanaRpcEndpoints in app.js),
  // then the relay, then the direct endpoints. Free tier: 1M
  // credits/month, no card — dashboard.helius.dev.
  heliusRpcBase: 'https://mainnet.helius-rpc.com/',
  // Solana RPC endpoints (v8.2, Dec 3): the phpflux relay is FIRST —
  // api.mainnet-beta 403s some browsers/regions behind Cloudflare bot
  // protection, publicnode blocks getTokenAccountsByOwner and Ankr
  // needs a key, so all three direct endpoints 403 in Riz's browser.
  // The relay (solana-rpc.php on phpflux, read-only, no token — see
  // ~/workspace/solana-relay/README.md) calls the RPC server-side
  // where it answers 200. If the relay is not live yet (404 / non-JSON)
  // the app falls through to the direct endpoints silently.
  // No key on any endpoint below. solanaRpc stays as the first direct one.
  // v8.3: when the user saves a Helius key in Settings, Helius goes
  // FIRST, ahead of this list (app.js solanaRpcEndpoints).
  solanaRelay: 'https://phpflux.com/solana-rpc.php',
  solanaRpc: 'https://api.mainnet-beta.solana.com',
  solanaRpcEndpoints: [
    'https://phpflux.com/solana-rpc.php',
    'https://api.mainnet-beta.solana.com',
    'https://solana-rpc.publicnode.com',
    'https://rpc.ankr.com/solana',
  ],
  solanaRpcTimeoutMs: 8000, // per endpoint, before trying the next one

  // Live dashboard (v6) — large-trade / whale tape feeds.
  // CoinGecko Pro has NO per-trade endpoint, so large trades come from
  // the two sources that do have one (both free, no key, verified live):
  //   Binance public REST for the 6 lab coins (quoteQty = USD size,
  //   isBuyerMaker=false means the taker bought);
  //   GeckoTerminal for Solana pools (volume_in_usd, kind buy/sell).
  // Every row is labelled with its source. A failed poll pauses the
  // feed ("feed paused — last seen …") and never invents trades.
  whaleTape: {
    binanceTradesBase: 'https://data-api.binance.vision/api/v3/trades',
    binanceSymbols: ['BTCUSDT', 'ETHUSDT', 'SOLUSDT'],
    largeTradeMinUsd: 100000, // v8.5: only $100K+ trades are "large"
    whaleMinUsd: 100000,      // rows at/above this count as whale trades
    pollMs: 15000,
    maxRows: 30,
    maxVisible: 5,            // only 5 rows are shown; the rest scroll
  },

  // Short-timeframe spec (Riz, Dec 2, 23:36 PKT) — strategies A–D,
  // 1m–15m, fees 0.02% maker / 0.05% taker + 0.01–0.03% slippage,
  // no lookahead (closed candles only), liquidity filter 24h volume
  // > $50M and ATR(14)/close > 0.15%. Backtest numbers live in
  // strategy_lab/results_short_tf_spec.md and are copied into
  // specBacktest below once the run lands (null = run not finished).
  // Strategy D is data-gated: CoinGecko has no order-book, funding or
  // open-interest feed, so D can never fire in the app.
  spec: {
    feeMakerPct: 0.0002,
    feeTakerPct: 0.0005,
    slippagePct: 0.0002,      // 0.02% per leg, mid-range of 0.01–0.03%
    minVol24hUsd: 50000000,
    minAtrPct: 0.0015,
    // Risk engine (spec §3, mandatory for every strategy).
    risk: {
      riskPct: 0.01,          // 1% per trade (spec range 0.5–1.0%)
      maxDailyLossPct: 0.03,  // halt new entries for 24h past 3% daily loss
      cooldownLosses: 4,      // pause 60 min after 4 consecutive losses
      cooldownMinutes: 60,
      leverageCap: { btcEth: 10, alts: 5 }, // shown only — app trades 1x
    },
    // Backtest results for A–D, keyed by strategy id then interval.
    // Copied from strategy_lab/results_short_tf_spec.json (risk-filtered
    // column — the menu number). A row passes when totalR > 0 AND profit
    // factor > 1 AND trades >= 30, fees+slippage in, risk-engine filtered.
    // RESULT Dec 2, night: 0 of 8 pass. Every row is OFF by default.
    backtest: {
      // A: BB+RSI mean reversion. Raw = filtered (risk engine changed nothing).
      'spec-a': {
        '5m':  { totalR: -31.8, pf: 0.28, trades: 144, winRate: 40.3 },
        '15m': { totalR: -9.5,  pf: 0.53, trades: 58,  winRate: 46.6 },
      },
      // B: Keltner/BB squeeze breakout. Closest near-miss is 15m (PF 0.80).
      'spec-b': {
        '5m':  { totalR: -56.8, pf: 0.59, trades: 317, winRate: 29.3 },
        '15m': { totalR: -23.6, pf: 0.80, trades: 247, winRate: 36.4 },
      },
      // C: VWAP+EMA pullback. Worst of the four — ~70% max drawdown per coin.
      // Risk engine saved 34.6R on 1m (61 daily-halt + 306 cooldown skips)
      // and still lost −331.6R: the breakers cap damage, they don't make edge.
      'spec-c': {
        '1m': { totalR: -331.6, pf: 0.49, trades: 2336, winRate: 32.8 },
        '3m': { totalR: -335.5, pf: 0.55, trades: 2466, winRate: 33.9 },
        '5m': { totalR: -294.0, pf: 0.60, trades: 2194, winRate: 33.0 },
      },
      // D: funding fade, partial (no order book). 0 trades — funding never
      // reached the thresholds all window (long < −0.03% hit by exactly 1
      // print, SOL once; short > +0.05% by zero). Not meaningfully tested.
      'spec-d': {
        '15m': { totalR: 0, pf: null, trades: 0, winRate: 0,
                 note: 'funding+OI only, no order book; 0 trades — funding never reached the thresholds' },
      },
    },
  },

  // Trade notifications: WebAudio beeps (no external file) + a green/red
  // toast. Sound is on by default but only plays after the user has
  // interacted with the page (browser autoplay rules); the toast always
  // shows. Toggle in the header (🔊) and in Settings.
  sound: { defaultMuted: false },

  // Agent constellation (v3 dashboard) — OUR nine checks, not anyone
  // else's agent count. Each pill shows a live micro-stat computed
  // from real app state (see app.js agentStats()). Never "34 agents".
  agents: [
    { id: 'squeeze-scout', name: 'Squeeze Scout', plain: 'Finds the coils', icon: '◉' },
    { id: 'volume-spike', name: 'Volume Spike', plain: 'Watches 24h volume', icon: '▮' },
    { id: 'whale-exit', name: 'Whale Exit', plain: 'Tracks large trades', icon: '↘' },
    { id: 'holder-flow', name: 'Holder Flow', plain: 'Top-10 holder share', icon: '⚑' },
    { id: 'liquidity-gate', name: 'Liquidity Gate', plain: 'Blocks thin pools', icon: '◆' },
    { id: 'fresh-scout', name: 'Fresh Scout', plain: 'Sees new Solana pools', icon: '◎' },
    { id: 'smart-money', name: 'Smart Money', plain: 'Counts large buys', icon: '⬢' },
    { id: 'sizer', name: 'Sizer', plain: 'Risks $1 per trade', icon: '▤' },
    { id: 'executor', name: 'Executor', plain: 'Places paper trades', icon: '⚡' },
  ],

  // High win-rate run (results_high_winrate.md, Binance 1h/4h, 180 days,
  // 6 coins, fees on, 1% risk). Verdict: 0 of 32 pass. These numbers are
  // copied EXACTLY into the Proof page and the Strategies menu — no
  // rounding into a better story.
  highWinrate: {
    bar: { winRate: 60, totalR: 0, pf: 1.15, minTrades: 30 },
    trap: { name: 'Bollinger squeeze, TP 0.5R (1h)', trades: 644, winRate: 70.5, totalR: -16.9, expR: -0.026, pf: 0.91 },
    trapFeeFree: { name: 'Bollinger squeeze, TP 0.5R (1h, fees removed)', trades: 644, winRate: 70.7, totalR: 33.9, pf: 1.20 },
    nearMiss1: { name: 'Bollinger squeeze, TP 1.0R (1h)', trades: 549, winRate: 55.0, totalR: 3.4, expR: 0.006, pf: 1.01 },
    nearMiss2: { name: 'BB fade, TP 1.0R (4h)', trades: 314, winRate: 56.1, totalR: 11.0, expR: 0.035, pf: 1.08 },
    labWinner: { name: 'Bollinger squeeze, TP 2R (1h, lab window)', trades: 452, winRate: 40.5, totalR: 57.0, expR: 0.13, pf: 1.20 },
    labWinnerSameWindow: { name: 'Bollinger squeeze, TP 2R (1h, Jun–Dec window)', trades: null, winRate: null, totalR: 3.5, expR: null, pf: null },
  },

  paper: {
    potStartUsd: 100,
    riskPerTradeUsd: 1, // 1% of the $100 pot, 1x, no leverage
  },

  // AI Mode: one-tap top picks + Strategy Arena (paper only, 1x).
  ai: {
    topPicks: 5,          // "Run all best trades" places at most this many
    maxOpenPerStrategy: 5, // arena: at most this many open trades per pot
    leaderMinTrades: 5,   // a leader needs at least this many closed trades
    leaderMarginR: 2,     // ...and at least this much R ahead of 2nd place
    // Arena pots: $1,000 each (10x the $100 home pot — the $100-to-$1,000
    // tournament goal). Risk stays 1% per trade, so $10 risked, +$20 on a win.
    // The $100 Squeezes home pot is unchanged for normal users.
    potStartUsd: 1000,
    riskPerTradeUsd: 10,
    // Intervals in the Strategies menu. 4H is the live CoinGecko scanner;
    // 1H is the backtest timeframe; 1m/3m/5m/15m use Binance public klines
    // (CoinGecko's free /ohlc only gives 4-hour candles) for the 6 lab
    // coins only. Backtest numbers per interval are in ai.backtest below.
    intervals: ['1m', '3m', '5m', '15m', '1H', '4H'],
    // CoinGecko id -> Binance symbol, for the short-interval arena universe.
    intervalCoins: {
      bitcoin: 'BTCUSDT', ethereum: 'ETHUSDT', solana: 'SOLUSDT',
      chainlink: 'LINKUSDT', hyperliquid: 'HYPEUSDT', sui: 'SUIUSDT',
    },
    binanceBase: 'https://data-api.binance.vision/api/v3',
    binanceCacheTtlMs: 5 * 60 * 1000,
    // Backtest baselines per strategy x interval (filled in from the
    // Dec 2 short-timeframe run; see strategy_lab/results_short_tf.md).
    // totalR / pf are WITH fees (0.05%/leg), 180 days, 6 coins, 1x.
    // An entry passes the fee test when totalR > 0, pf > 1 and trades >= 30.
    // 1H baselines are the strategy-lab numbers, re-run 2026-12-03 on the
    // 2026-06-05 → 2026-12-02 window (the original 27 May – 23 Nov 2026
    // window gave Bollinger +57.0R — see Proof). 4H was never backtested — it stays
    // "Not backtested" in the menu until a 4H run exists.
    // 1m/5m/15m are the Dec 2 short-timeframe run (results_short_tf.md,
    // 180 days, 6 coins, fees in): ALL 18 rows fail — none made money
    // after fees, and fee-free PFs were 0.94–1.01 (no gross edge either).
    backtest: {
      'bollinger-squeeze': { '1m': { totalR: -3273.8, pf: 0.36, trades: 32422 },
                             '5m': { totalR: -693.5, pf: 0.61, trades: 6245 },
                             '15m': { totalR: -213.9, pf: 0.77, trades: 2008 },
                             '1H': { totalR: 39.2, pf: 1.13, trades: 462, winRate: 39.2 } },
      'donchian':           { '1m': { totalR: -6904.9, pf: 0.46, trades: 70247 },
                             '5m': { totalR: -1243.8, pf: 0.65, trades: 11388 },
                             '15m': { totalR: -290.9, pf: 0.80, trades: 3353 },
                             '1H': { totalR: -21.4, pf: 0.94, trades: 780, winRate: 34.9 } },
      'ema-trend':          { '1m': { totalR: -11322.3, pf: 0.47, trades: 114183 },
                             '5m': { totalR: -2094.4, pf: 0.62, trades: 18874 },
                             '15m': { totalR: -692.5, pf: 0.74, trades: 5659 },
                             '1H': { totalR: -86.4, pf: 0.89, trades: 1367, winRate: 33.3 } },
      'rsi-reversion':      { '1m': { totalR: -9487.5, pf: 0.38, trades: 103851 },
                             '5m': { totalR: -1571.3, pf: 0.63, trades: 18767 },
                             '15m': { totalR: -478.5, pf: 0.78, trades: 6172 },
                             '1H': { totalR: -90.8, pf: 0.86, trades: 1467, winRate: 51.4 } },
      'macd':               { '1m': { totalR: -7607.3, pf: 0.37, trades: 77437 },
                             '5m': { totalR: -1467.1, pf: 0.61, trades: 14605 },
                             '15m': { totalR: -452.3, pf: 0.75, trades: 4716 },
                             '1H': { totalR: -108.9, pf: 0.80, trades: 1097, winRate: 30.6 } },
      'range-bounce':       { '1m': { totalR: -412.7, pf: 0.24, trades: 4453 },
                             '5m': { totalR: -89.2, pf: 0.45, trades: 745 },
                             '15m': { totalR: 0.3, pf: 1.00, trades: 217 },
                             '1H': { totalR: -5.4, pf: 0.74, trades: 33, winRate: 27.3 } },
    },
  },

  // Coins never scanned (pegged / wrapped / staked mirrors, not tradeable setups).
  stableIds: new Set([
    'tether', 'usd-coin', 'dai', 'ethena-usde', 'usds', 'first-digital-usd',
    'paypal-usd', 'usd1-wlfi', 'global-dollar', 'united-stables', 'ripple-usd',
    'lido-staked-ether', 'wrapped-bitcoin', 'wrapped-steth', 'coinbase-wrapped-btc',
    'rocket-pool-eth', 'staked-ether', 'frax', 'liquity-usd', 'true-usd',
    'gemini-dollar', 'pax-gold', 'tether-gold',
  ]),
};
