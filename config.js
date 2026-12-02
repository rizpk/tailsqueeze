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
    priceRefreshMs: 60 * 1000,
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
  solanaRpc: 'https://api.mainnet-beta.solana.com',

  // Live dashboard (v3) — large-trade / whale tape feeds.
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
    largeTradeMinUsd: 1000,   // rows below this are not "large"
    whaleMinUsd: 10000,       // rows at/above this count as whale trades
    pollMs: 15000,
    maxRows: 30,
  },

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
    // 1H is the backtest timeframe; 1m/5m/15m use Binance public klines
    // (CoinGecko's free /ohlc only gives 4-hour candles) for the 6 lab
    // coins only. Backtest numbers per interval are in ai.backtest below.
    intervals: ['1m', '5m', '15m', '1H', '4H'],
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
    // 1H baselines are the strategy-lab numbers (results.md, 27 May – 23 Nov
    // 2026, 1h Binance candles). 4H was never backtested — it stays
    // "Not backtested" in the menu until a 4H run exists.
    // 1m/5m/15m are the Dec 2 short-timeframe run (results_short_tf.md,
    // 180 days, 6 coins, fees in): ALL 18 rows fail — none made money
    // after fees, and fee-free PFs were 0.94–1.01 (no gross edge either).
    backtest: {
      'bollinger-squeeze': { '1m': { totalR: -3273.8, pf: 0.36, trades: 32422 },
                             '5m': { totalR: -693.5, pf: 0.61, trades: 6245 },
                             '15m': { totalR: -213.9, pf: 0.77, trades: 2008 },
                             '1H': { totalR: 57.0, pf: 1.20, trades: 452 } },
      'donchian':           { '1m': { totalR: -6904.9, pf: 0.46, trades: 70247 },
                             '5m': { totalR: -1243.8, pf: 0.65, trades: 11388 },
                             '15m': { totalR: -290.9, pf: 0.80, trades: 3353 },
                             '1H': { totalR: -0.6, pf: 0.99, trades: 779 } },
      'ema-trend':          { '1m': { totalR: -11322.3, pf: 0.47, trades: 114183 },
                             '5m': { totalR: -2094.4, pf: 0.62, trades: 18874 },
                             '15m': { totalR: -692.5, pf: 0.74, trades: 5659 },
                             '1H': { totalR: -21.3, pf: 0.97, trades: 1341 } },
      'rsi-reversion':      { '1m': { totalR: -9487.5, pf: 0.38, trades: 103851 },
                             '5m': { totalR: -1571.3, pf: 0.63, trades: 18767 },
                             '15m': { totalR: -478.5, pf: 0.78, trades: 6172 },
                             '1H': { totalR: -108.4, pf: 0.84, trades: 1462 } },
      'macd':               { '1m': { totalR: -7607.3, pf: 0.37, trades: 77437 },
                             '5m': { totalR: -1467.1, pf: 0.61, trades: 14605 },
                             '15m': { totalR: -452.3, pf: 0.75, trades: 4716 },
                             '1H': { totalR: -136.6, pf: 0.76, trades: 1098 } },
      'range-bounce':       { '1m': { totalR: -412.7, pf: 0.24, trades: 4453 },
                             '5m': { totalR: -89.2, pf: 0.45, trades: 745 },
                             '15m': { totalR: 0.3, pf: 1.00, trades: 217 },
                             '1H': { totalR: -7.3, pf: 0.65, trades: 32 } },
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
