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
  },
  solanaRpc: 'https://api.mainnet-beta.solana.com',

  paper: {
    potStartUsd: 100,
    riskPerTradeUsd: 1, // 1% of the $100 pot, 1x, no leverage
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
