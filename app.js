/* TailSqueeze — Trading track, Long Tail hackathon.
 * Plain-English squeeze scanner for normal users. Paper trading only.
 * Market data: CoinGecko API only. Solana: Phantom connect + Jupiter
 * read-only quotes. No real trades, no money movement, no secrets.
 */
'use strict';

const E = window.TailSqueezeEngine;
const CFG = window.TailSqueezeConfig;

/* ------------------------------------------------------------------ */
/* small helpers                                                       */
/* ------------------------------------------------------------------ */
const $ = (sel, el) => (el || document).querySelector(sel);
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const nowMs = () => Date.now();
const truncAddr = (a) => (a ? a.slice(0, 4) + '…' + a.slice(-4) : '');

function storeGet(key, fallback) {
  try {
    const v = localStorage.getItem(key);
    return v == null ? fallback : JSON.parse(v);
  } catch (_) { return fallback; }
}
function storeSet(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); } catch (_) { /* storage full/blocked */ }
}

/* ------------------------------------------------------------------ */
/* state                                                               */
/* ------------------------------------------------------------------ */
const state = {
  settings: Object.assign({ apiKey: '', keyKind: 'demo' }, storeGet('ts_settings', {})),
  wallet: null,            // { address, source: 'adapter'|'phantom'|'demo' }
  markets: [],             // /coins/markets rows (top 250 by volume)
  marketsAt: 0,
  trending: [],            // [{id,name,symbol,market_cap_rank}]
  coins: new Map(),        // id -> { meta, analysis, source, tab, scannedAt }
  scan: { running: false, done: 0, total: 0, error: '' },
  stockMarkets: [],        // xStocks markets rows (Tab 2)
  stocksScan: { running: false, done: 0, total: 0, error: '', started: false },
  fresh: { coins: [], pools: [] }, // Tab 3 (snapshot flags + live re-checks)
  freshLiveStarted: false,
  lastTab: 'squeezes',     // 'squeezes' | 'stocks' | 'fresh' (back-link context)
  filter: 'all',
  query: '',
  paper: { pot: CFG.paper.potStartUsd, open: [], closed: [] },
  watchlist: new Set(storeGet('ts_watch_anon', [])),
  candles: new Map(),     // coinId -> OHLC candles (for AI Mode / Arena signals)
  ai: { enabled: storeGet('ts_ai_mode', false), lastRun: storeGet('ts_ai_lastrun', null) },
  arena: null,            // { pots: { 'strategy@interval': { pot, open, closed } } }
  menu: {},               // arena entry key -> on/off (Strategies menu)
  jupiter: {},             // coinId -> { mint, quote, at, error }
  coinDetail: {},          // coinId -> /coins/{id} detail (for Solana mint)
  // v3 dashboard — live, labelled feeds. Whale tape rows are REAL trades
  // from Binance / GeckoTerminal only; an empty or failed feed shows
  // "paused", never a fabricated row.
  dash: {
    sessionStart: nowMs(),
    featuredId: null,
    whale: [],             // large trades, newest first (see squeeze.largeTrades)
    whaleAt: 0,            // last successful poll
    whalePaused: false,    // true when the last poll failed
    whalePolling: false,
  },
};

function walletKey() { return state.wallet ? state.wallet.address : 'anon'; }
function paperKey() { return 'ts_paper_' + walletKey(); }
function watchKey() { return 'ts_watch_' + walletKey(); }
function arenaKey() { return 'ts_arena_' + walletKey(); }

function arenaEntryKey(strategyId, interval) { return strategyId + '@' + interval; }
function arenaEntries() {
  const out = [];
  for (const s of E.STRATEGIES) for (const iv of CFG.ai.intervals) out.push({ key: arenaEntryKey(s.id, iv), strategy: s, interval: iv });
  return out;
}
/** Which arena entries are switched on. Defaults: 1H all six + 4H Bollinger.
 *  Short intervals start OFF until the fee backtest says they pass. */
function menuDefaults() {
  const d = {};
  for (const e of arenaEntries()) {
    const bt = (CFG.ai.backtest[e.strategy.id] || {})[e.interval];
    const passes = bt && bt.totalR > 0 && bt.pf > 1 && bt.trades >= 30;
    d[e.key] = e.interval === '1H' || e.interval === '4H' && e.strategy.id === 'bollinger-squeeze' || !!passes;
  }
  return d;
}
function loadMenu() {
  state.menu = Object.assign(menuDefaults(), storeGet('ts_strat_menu', {}));
}
function saveMenu() { storeSet('ts_strat_menu', state.menu); }

function freshArena() {
  const pots = {};
  for (const e of arenaEntries()) pots[e.key] = { pot: CFG.ai.potStartUsd, open: [], closed: [], strategy: e.strategy.id, interval: e.interval };
  return { pots };
}
function loadArena() {
  const saved = storeGet(arenaKey(), null);
  state.arena = saved && saved.pots ? saved : freshArena();
  // Migrate pre-interval pots (keyed by strategy only) into 4H pots,
  // and add any entry added later.
  for (const s of E.STRATEGIES) {
    if (state.arena.pots[s.id] && !state.arena.pots[arenaEntryKey(s.id, '4H')]) {
      state.arena.pots[arenaEntryKey(s.id, '4H')] = state.arena.pots[s.id];
    }
    delete state.arena.pots[s.id];
  }
  for (const e of arenaEntries()) {
    if (!state.arena.pots[e.key]) state.arena.pots[e.key] = { pot: CFG.ai.potStartUsd, open: [], closed: [], strategy: e.strategy.id, interval: e.interval };
    // Old pots were $100 — top them up to the $1,000 arena size once.
    if (state.arena.pots[e.key].pot === CFG.paper.potStartUsd && !state.arena.pots[e.key].open.length && !state.arena.pots[e.key].closed.length) {
      state.arena.pots[e.key].pot = CFG.ai.potStartUsd;
    }
  }
}
function saveArena() { storeSet(arenaKey(), state.arena); }
loadArena();
loadMenu();

function loadPaper() {
  const saved = storeGet(paperKey(), null);
  state.paper = saved || { pot: CFG.paper.potStartUsd, open: [], closed: [] };
  state.watchlist = new Set(storeGet(watchKey(), []));
  loadArena();
}
function savePaper() {
  storeSet(paperKey(), state.paper);
  storeSet(watchKey(), [...state.watchlist]);
}
loadPaper();

/* ------------------------------------------------------------------ */
/* CoinGecko client — queued, cached, key-aware, rate-limit polite     */
/* ------------------------------------------------------------------ */
let lastCallAt = 0;
function callGap() {
  return state.settings.apiKey ? CFG.scan.callGapMsWithKey : CFG.scan.callGapMsNoKey;
}

async function cgFetch(path, { retries = 2 } = {}) {
  const gap = callGap();
  const wait = gap - (nowMs() - lastCallAt);
  if (wait > 0) await sleep(wait);
  lastCallAt = nowMs();
  const headers = { Accept: 'application/json' };
  // Host follows the key: Pro/Analyst keys go to pro-api.coingecko.com,
  // demo/free keys (or no key) go to api.coingecko.com.
  const base = state.settings.apiKey && state.settings.keyKind === 'pro'
    ? CFG.coingecko.proBase : CFG.coingecko.base;
  if (state.settings.apiKey) {
    headers[state.settings.keyKind === 'pro' ? 'x-cg-pro-api-key' : 'x-cg-demo-api-key'] =
      state.settings.apiKey;
  }
  for (let attempt = 0; attempt <= retries; attempt++) {
    const res = await fetch(base + path, { headers });
    if (res.status === 429) {
      const retryAfter = parseInt(res.headers.get('Retry-After') || '20', 10);
      if (attempt < retries) { await sleep(Math.min(retryAfter, 60) * 1000); continue; }
      throw new Error('CoinGecko rate limit (429). Free tier allows ~10–30 calls/min — wait a minute and press Scan again.');
    }
    if (!res.ok) throw new Error('CoinGecko error ' + res.status + ' on ' + path);
    return res.json();
  }
  throw new Error('CoinGecko request failed');
}

function cacheGet(key, ttlMs) {
  const row = storeGet(key, null);
  if (!row || !row.at || nowMs() - row.at > ttlMs) return null;
  return row.data;
}
function cacheSet(key, data) { storeSet(key, { at: nowMs(), data }); }

async function fetchMarkets() {
  const cached = cacheGet('ts_cache_markets', CFG.scan.marketsTtlMs);
  if (cached) { state.markets = cached; state.marketsAt = nowMs(); return cached; }
  const rows = await cgFetch(
    '/coins/markets?vs_currency=usd&order=volume_desc&per_page=250&page=1&price_change_percentage=24h');
  state.markets = rows;
  state.marketsAt = nowMs();
  cacheSet('ts_cache_markets', rows);
  return rows;
}

async function fetchTrending() {
  const data = await cgFetch('/search/trending');
  state.trending = (data.coins || []).map((c) => ({
    id: c.item.id, name: c.item.name, symbol: c.item.symbol,
    market_cap_rank: c.item.market_cap_rank || null,
  }));
  return state.trending;
}

async function fetchOhlc(id) {
  const key = 'ts_ohlc_' + id;
  const cached = cacheGet(key, CFG.scan.cacheTtlMs);
  if (cached) return { candles: cached, source: 'cached' };
  const candles = await cgFetch(`/coins/${encodeURIComponent(id)}/ohlc?vs_currency=usd&days=${CFG.scan.ohlcDays}`);
  cacheSet(key, candles);
  return { candles, source: 'live' };
}

async function fetchMarketChart(id) {
  // Fallback history when /ohlc is unavailable: closes only, ATR is proxied.
  const data = await cgFetch(`/coins/${encodeURIComponent(id)}/market_chart?vs_currency=usd&days=${CFG.scan.ohlcDays}&interval=daily`);
  return (data.prices || []).map(([ts, price]) => [ts, price, price, price, price]);
}

async function fetchCoinDetail(id) {
  if (state.coinDetail[id]) return state.coinDetail[id];
  const cached = cacheGet('ts_detail_' + id, CFG.scan.cacheTtlMs);
  if (cached) { state.coinDetail[id] = cached; return cached; }
  const d = await cgFetch(`/coins/${encodeURIComponent(id)}?localization=false&tickers=false&market_data=false&community_data=false&developer_data=false`);
  state.coinDetail[id] = d;
  cacheSet('ts_detail_' + id, d);
  return d;
}

/* ------------------------------------------------------------------ */
/* Jupiter — read-only swap quotes (no execution, no signing)          */
/* ------------------------------------------------------------------ */
async function jupiterQuote(inputMint, outputMint, amount) {
  const qs = new URLSearchParams({
    inputMint, outputMint, amount: String(amount), slippageBps: '50',
  });
  for (const base of [CFG.jupiter.quoteV1, CFG.jupiter.quoteV6]) {
    try {
      const res = await fetch(base + '?' + qs.toString());
      if (!res.ok) continue;
      const q = await res.json();
      if (q && q.outAmount) return { ...q, endpoint: base };
    } catch (_) { /* try next endpoint */ }
  }
  return null;
}

async function jupiterTokenDecimals(mint) {
  try {
    const res = await fetch(CFG.jupiter.tokenInfo + '/' + mint);
    if (!res.ok) return null;
    const t = await res.json();
    return typeof t.decimals === 'number' ? t.decimals : null;
  } catch (_) { return null; }
}

function humanAmount(raw, decimals) {
  if (decimals == null) return null;
  return Number(raw) / Math.pow(10, decimals);
}

/** Load (and cache in state) a SOL -> token preview quote for a coin. */
async function loadJupiterFor(coinId) {
  if (state.jupiter[coinId]) return state.jupiter[coinId];
  const entry = { at: nowMs(), mint: null, quote: null, error: '' };
  state.jupiter[coinId] = entry;
  try {
    const detail = await fetchCoinDetail(coinId);
    const mint = detail && detail.platforms ? detail.platforms.solana : null;
    entry.mint = mint || null;
    if (!mint) {
      // No Solana contract on CoinGecko: fall back to a SOL -> USDC quote
      // so the panel still shows a real Jupiter price.
      const q = await jupiterQuote(CFG.jupiter.solMint, CFG.jupiter.usdcMint, CFG.jupiter.quoteSolLamports);
      entry.quote = q ? { ...q, outDecimals: 6, outSymbol: 'USDC', fallback: true } : null;
      if (!q) entry.error = 'Jupiter quote unavailable right now.';
      return entry;
    }
    const q = await jupiterQuote(CFG.jupiter.solMint, mint, CFG.jupiter.quoteSolLamports);
    if (!q) { entry.error = 'Jupiter quote unavailable right now.'; return entry; }
    const decimals = await jupiterTokenDecimals(mint);
    const meta = state.coins.get(coinId);
    entry.quote = {
      ...q, outDecimals: decimals,
      outSymbol: meta ? (meta.meta.symbol || '').toUpperCase() : '',
      fallback: false,
    };
    return entry;
  } catch (err) {
    entry.error = 'Jupiter quote failed: ' + err.message;
    return entry;
  }
}

/* ------------------------------------------------------------------ */
/* Phantom / Solana wallet                                             */
/* ------------------------------------------------------------------ */
async function connectWallet() {
  // 1) Try the official Solana Wallet Adapter (PhantomWalletAdapter).
  try {
    const mod = await Promise.race([
      import(CFG.solana.walletAdapterEsm),
      sleep(6000).then(() => { throw new Error('adapter-timeout'); }),
    ]);
    const Adapter = mod.PhantomWalletAdapter;
    if (Adapter) {
      const adapter = new Adapter();
      await adapter.connect();
      const address = adapter.publicKey.toBase58();
      state.wallet = { address, source: 'adapter' };
      onWalletChanged();
      return { ok: true, source: 'adapter' };
    }
  } catch (_) { /* fall through to injected provider */ }
  // 2) Phantom's injected provider (window.solana) — same provider the
  //    adapter wraps for Phantom.
  try {
    const provider = window.solana;
    if (provider && provider.isPhantom) {
      const resp = await provider.connect();
      const address = resp.publicKey.toString();
      state.wallet = { address, source: 'phantom' };
      onWalletChanged();
      return { ok: true, source: 'phantom' };
    }
  } catch (err) {
    return { ok: false, error: 'Phantom connect was rejected or failed: ' + err.message };
  }
  return { ok: false, error: 'No Phantom wallet found in this browser. Install Phantom, or use demo mode below.' };
}

function connectDemo() {
  let addr = storeGet('ts_demo_addr', null);
  if (!addr) {
    const bytes = new Uint8Array(16);
    crypto.getRandomValues(bytes);
    addr = 'demo-' + [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
    storeSet('ts_demo_addr', addr);
  }
  state.wallet = { address: addr, source: 'demo' };
  onWalletChanged();
  return { ok: true, source: 'demo' };
}

function disconnectWallet() {
  state.wallet = null;
  loadPaper(); // back to the anonymous device pot
  render();
}

function onWalletChanged() {
  loadPaper();
  render();
}

/* ------------------------------------------------------------------ */
/* scan: universe -> OHLC -> squeeze analysis                          */
/* ------------------------------------------------------------------ */
function scanTargets() {
  const byVol = state.markets
    .filter((m) => !CFG.stableIds.has(m.id))
    .slice(0, CFG.scan.topByVolume)
    .map((m) => m.id);
  const ids = [...byVol];
  for (const t of state.trending) {
    if (ids.length >= CFG.scan.topByVolume + CFG.scan.trendingMax) break;
    if (!ids.includes(t.id) && !CFG.stableIds.has(t.id)) ids.push(t.id);
  }
  return ids;
}

function upsertCoin(id, analysis, source, tab) {
  const meta = state.markets.find((m) => m.id === id)
    || state.stockMarkets.find((m) => m.id === id)
    || state.trending.find((t) => t.id === id)
    || { id, name: id, symbol: id };
  state.coins.set(id, {
    meta: {
      id, name: meta.name, symbol: (meta.symbol || '').toUpperCase(),
      image: meta.image || '',
      current_price: meta.current_price ?? (analysis ? analysis.price : null),
      price_change_percentage_24h: meta.price_change_percentage_24h ?? null,
      total_volume: meta.total_volume ?? null,
      market_cap: meta.market_cap ?? null,
      market_cap_rank: meta.market_cap_rank ?? null,
    },
    analysis, source, tab: tab || 'squeezes', scannedAt: nowMs(),
  });
}

/** Load the bundled real CoinGecko snapshot (generated 2026-12-02) so the
 *  page is useful instantly, then the live scan replaces cards one by one. */
async function loadSampleSnapshot() {
  try {
    const res = await fetch('sample-data.json');
    if (!res.ok) return false;
    const snap = await res.json();
    state.markets = (snap.markets || []).map((m) => ({
      id: m.id, symbol: m.symbol, name: m.name, image: m.image,
      current_price: m.current_price, market_cap_rank: m.market_cap_rank,
      total_volume: m.total_volume, price_change_percentage_24h: m.price_change_percentage_24h,
      market_cap: m.market_cap ?? null,
    }));
    state.trending = snap.trending || [];
    for (const [id, ohlc] of Object.entries(snap.ohlc || {})) {
      if (CFG.stableIds.has(id)) continue;
      state.candles.set(id, ohlc);
      const a = E.analyse(ohlc);
      if (a.ok) upsertCoin(id, a, 'snapshot', 'squeezes');
    }
    // Tab 2 — Stocks snapshot (xStocks OHLC, same engine).
    state.stockMarkets = (snap.stocks?.markets || []).map((m) => ({
      id: m.id, symbol: m.symbol, name: m.name, image: m.image,
      current_price: m.current_price, market_cap_rank: m.market_cap_rank,
      total_volume: m.total_volume, price_change_percentage_24h: m.price_change_percentage_24h,
      market_cap: m.market_cap ?? null,
    }));
    for (const [id, ohlc] of Object.entries(snap.stocks?.ohlc || {})) {
      state.candles.set(id, ohlc);
      const a = E.analyse(ohlc);
      if (a.ok) upsertCoin(id, a, 'snapshot', 'stocks');
    }
    // Tab 3 — Fresh snapshot (trending rows + new pools, flags pre-checked).
    state.fresh.coins = (snap.fresh?.coins || []).map((c) => ({
      ...c, flags: E.freshFlags({
        volume24h: c.total_volume ?? null, marketCap: c.market_cap ?? null,
        reserveUsd: c.snapshot_flags?.reserve_usd ?? null,
        top10Pct: c.snapshot_flags?.top10_pct ?? null,
      }),
      flagsSource: 'snapshot', mint: null, liveChecking: false,
    }));
    state.fresh.pools = (snap.fresh?.pools || []).map((p) => ({
      ...p, flags: E.freshFlags({
        volume24h: p.volume_h24_usd ?? null, marketCap: null,
        reserveUsd: p.snapshot_flags?.reserve_usd ?? p.reserve_usd ?? null,
        top10Pct: p.snapshot_flags?.top10_pct ?? null,
      }),
      flagsSource: 'snapshot', liveChecking: false,
    }));
    return true;
  } catch (_) { return false; }
}

async function runLiveScan() {
  if (state.scan.running) return;
  state.scan = { running: true, done: 0, total: 0, error: '' };
  render();
  try {
    await fetchMarkets();
    try { await fetchTrending(); } catch (_) { /* trending is a bonus, not fatal */ }
    const ids = scanTargets();
    state.scan.total = ids.length;
    render();
    for (const id of ids) {
      try {
        let candles, source;
        try {
          ({ candles, source } = await fetchOhlc(id));
        } catch (_) {
          candles = await fetchMarketChart(id);
          source = 'live';
        }
        const a = E.analyse(candles);
        if (a.ok) upsertCoin(id, a, source);
        state.candles.set(id, candles);
      } catch (err) {
        state.scan.error = 'Some coins failed to load (' + err.message + '). Showing what scanned so far.';
      }
      state.scan.done++;
      render();
    }
  } catch (err) {
    state.scan.error = 'Live scan failed: ' + err.message;
  }
  state.scan.running = false;
  render();
}

/* ------------------------------------------------------------------ */
/* Tab 2 — Stocks: same engine, xStocks universe                       */
/* ------------------------------------------------------------------ */
async function fetchStockMarkets() {
  const cached = cacheGet('ts_cache_stock_markets', CFG.scan.marketsTtlMs);
  if (cached) { state.stockMarkets = cached; return cached; }
  const rows = await cgFetch(
    `/coins/markets?vs_currency=usd&category=${CFG.stocks.category}&order=volume_desc&per_page=20&page=1&price_change_percentage=24h`);
  state.stockMarkets = rows;
  cacheSet('ts_cache_stock_markets', rows);
  return rows;
}

async function runStockScan() {
  if (state.stocksScan.running) return;
  state.stocksScan = { running: true, done: 0, total: 0, error: '', started: true };
  render();
  try {
    await fetchStockMarkets();
    const ids = state.stockMarkets
      .filter((m) => !CFG.stableIds.has(m.id))
      .slice(0, CFG.stocks.topByVolume)
      .map((m) => m.id);
    state.stocksScan.total = ids.length;
    render();
    for (const id of ids) {
      try {
        let candles, source;
        try {
          ({ candles, source } = await fetchOhlc(id));
        } catch (_) {
          candles = await fetchMarketChart(id);
          source = 'live';
        }
        const a = E.analyse(candles);
        if (a.ok) upsertCoin(id, a, source, 'stocks');
        state.candles.set(id, candles);
      } catch (err) {
        state.stocksScan.error = 'Some stocks failed to load (' + err.message + '). Showing what scanned so far.';
      }
      state.stocksScan.done++;
      render();
    }
  } catch (err) {
    state.stocksScan.error = 'Stocks scan failed: ' + err.message;
  }
  state.stocksScan.running = false;
  render();
}

/* ------------------------------------------------------------------ */
/* Tab 3 — Fresh: live safety-flag re-checks (GeckoTerminal + Solana   */
/* RPC). Both are free and keyless. Any failure leaves the flag as      */
/* Unknown — never a fake Pass.                                         */
/* ------------------------------------------------------------------ */
async function geckoToken(mint) {
  const res = await fetch(`${CFG.geckoterminal.base}/networks/${CFG.geckoterminal.network}/tokens/${mint}`);
  if (!res.ok) throw new Error('GeckoTerminal ' + res.status);
  const d = await res.json();
  const a = d.data.attributes;
  return {
    reserveUsd: parseFloat(a.total_reserve_in_usd) || null,
    supply: parseFloat(a.normalized_total_supply) || null,
  };
}

async function rpcTop10Share(mint, supply) {
  const res = await fetch(CFG.solanaRpc, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      jsonrpc: '2.0', id: 1,
      method: 'getTokenLargestAccounts', params: [mint],
    }),
  });
  if (!res.ok) throw new Error('Solana RPC ' + res.status);
  const d = await res.json();
  const vals = (d.result && d.result.value) || [];
  if (!vals.length || !supply) return null;
  const top10 = vals.slice(0, 10).reduce((s, v) => s + (v.uiAmount || 0), 0);
  return (top10 / supply) * 100;
}

/** Re-check one fresh coin's flags live (needs its Solana mint). */
async function recheckFreshCoin(coin) {
  if (coin.liveChecking) return;
  coin.liveChecking = true;
  render();
  try {
    if (!coin.mint) {
      const detail = await fetchCoinDetail(coin.id);
      coin.mint = (detail.platforms && detail.platforms.solana) || null;
    }
    let reserveUsd = coin.snapshot_flags?.reserve_usd ?? null;
    let top10Pct = coin.snapshot_flags?.top10_pct ?? null;
    if (coin.mint) {
      try {
        const gt = await geckoToken(coin.mint);
        if (gt.reserveUsd != null) reserveUsd = gt.reserveUsd;
        try { top10Pct = await rpcTop10Share(coin.mint, gt.supply); } catch (_) { /* stays snapshot/unknown */ }
      } catch (_) { /* keep snapshot values */ }
    }
    coin.flags = E.freshFlags({
      volume24h: coin.total_volume ?? null, marketCap: coin.market_cap ?? null,
      reserveUsd, top10Pct,
    });
    coin.flagsSource = 'live';
  } catch (_) { /* keep snapshot flags */ }
  coin.liveChecking = false;
  render();
}

/** Re-check one fresh pool's flags live. */
async function recheckFreshPool(pool) {
  if (pool.liveChecking || !pool.mint) return;
  pool.liveChecking = true;
  render();
  try {
    const gt = await geckoToken(pool.mint);
    let top10Pct = pool.snapshot_flags?.top10_pct ?? null;
    try { top10Pct = await rpcTop10Share(pool.mint, gt.supply); } catch (_) { /* keep snapshot */ }
    pool.flags = E.freshFlags({
      volume24h: pool.volume_h24_usd ?? null, marketCap: null,
      reserveUsd: gt.reserveUsd ?? pool.reserve_usd ?? null, top10Pct,
    });
    pool.flagsSource = 'live';
  } catch (_) { /* keep snapshot flags */ }
  pool.liveChecking = false;
  render();
}

/** First Fresh open: re-check pools one by one, in the background. */
async function ensureFreshLive() {
  if (state.freshLiveStarted) return;
  state.freshLiveStarted = true;
  for (const pool of state.fresh.pools) {
    await recheckFreshPool(pool);
    await sleep(1200); // be polite to the free APIs
  }
}

async function refreshPrices() {
  try {
    await fetchMarkets();
    const updateFrom = (rows) => {
      for (const row of rows) {
        const c = state.coins.get(row.id);
        if (c) {
          c.meta.current_price = row.current_price;
          c.meta.price_change_percentage_24h = row.price_change_percentage_24h;
        }
      }
    };
    updateFrom(state.markets);
    try { updateFrom(await fetchStockMarkets()); } catch (_) { /* stocks refresh is a bonus */ }
    evaluatePaperTrades();
    evaluateArenaTrades();
    if (state.ai.enabled) arenaSignalCheck();
    render();
  } catch (_) { /* silent: next refresh retries */ }
}

/* ------------------------------------------------------------------ */
/* paper trades — $100 virtual pot, 1% risk, TP +2R / SL -1R           */
/* ------------------------------------------------------------------ */
function trackRecord() {
  const closed = state.paper.closed;
  const wins = closed.filter((t) => t.r > 0).length;
  const losses = closed.filter((t) => t.r < 0).length;
  const totalR = closed.reduce((s, t) => s + (t.r || 0), 0);
  return {
    trades: closed.length, wins, losses, totalR,
    winRate: closed.length ? (100 * wins) / closed.length : null,
    pot: state.paper.pot,
  };
}

function openPaperTrade(coinId, direction) {
  const c = state.coins.get(coinId);
  if (!c || !c.analysis) return { ok: false, error: 'No squeeze data for this coin yet.' };
  if (state.paper.open.length >= 10) return { ok: false, error: 'You already have 10 open paper trades — close some first.' };
  const a = c.analysis;
  const side = direction === 'down' ? a.plan.short : a.plan.long;
  const trade = {
    id: 'pt-' + nowMs().toString(36) + '-' + Math.floor(Math.random() * 1e4),
    coinId, symbol: c.meta.symbol, name: c.meta.name,
    direction, entry: side.entry, stop: side.stop, target: side.target,
    sizeCoins: side.sizeCoins, riskUsd: E.RISK_PER_TRADE_USD,
    openedAt: nowMs(), status: 'open', openPrice: a.price,
  };
  state.paper.open.push(trade);
  savePaper();
  return { ok: true, trade };
}

function closePaperTrade(trade, exitPrice, reason) {
  trade.status = 'closed';
  trade.exitPrice = exitPrice;
  trade.closedAt = nowMs();
  trade.closeReason = reason;
  const won = reason === 'target';
  trade.r = won ? 2 : -1;
  trade.pnlUsd = won ? 2 : -1;
  state.paper.pot = Math.max(0, +(state.paper.pot + trade.pnlUsd).toFixed(2));
  state.paper.open = state.paper.open.filter((t) => t.id !== trade.id);
  state.paper.closed.unshift(trade);
  savePaper();
}

/** Check open paper trades against live CoinGecko prices. */
function evaluatePaperTrades() {
  if (!state.paper.open.length) return;
  for (const t of [...state.paper.open]) {
    const c = state.coins.get(t.coinId);
    const price = c && c.meta.current_price != null ? c.meta.current_price : null;
    if (price == null) continue;
    if (t.direction === 'up') {
      if (price <= t.stop) closePaperTrade(t, price, 'stop');
      else if (price >= t.target) closePaperTrade(t, price, 'target');
    } else {
      if (price >= t.stop) closePaperTrade(t, price, 'stop');
      else if (price <= t.target) closePaperTrade(t, price, 'target');
    }
  }
}

function resetPaperPot() {
  state.paper = { pot: CFG.paper.potStartUsd, open: [], closed: [] };
  savePaper();
  render();
}

/* ------------------------------------------------------------------ */
/* AI Mode — one-tap top 5 + Strategy Arena. Paper only, 1x, no real   */
/* money. The arena is a test to FIND a winner, not a promise of one.  */
/* ------------------------------------------------------------------ */

/** All Ready squeezes on the Squeezes tab, ignoring the search/filter. */
function aiCandidates() {
  return [...state.coins.values()]
    .filter((c) => c.tab === 'squeezes' && c.analysis)
    .map((c) => ({ id: c.meta.id, analysis: c.analysis }));
}

function aiTopPicks() {
  return E.pickTopReady(aiCandidates(), CFG.ai.topPicks);
}

/** Why a Ready coin did NOT make the top 5 (shown in the summary). */
function aiSkippedReasons(picks) {
  const picked = new Set(picks.map((p) => p.id));
  const skipped = [];
  for (const c of aiCandidates()) {
    const a = c.analysis;
    if (picked.has(c.id)) continue;
    if (a.state !== 'ready') continue; // only Ready coins are candidates at all
    skipped.push({ name: c.meta.name, reason: 'Not in the top 5 tightest coils this scan' });
  }
  return skipped;
}

function showAiConfirm() {
  const picks = aiTopPicks();
  if (!picks.length) {
    alert('No Ready squeezes right now — AI Mode has nothing to pick. Try again after the next scan.');
    return;
  }
  const rows = picks.map((p) => {
    const c = state.coins.get(p.id);
    const name = c ? c.meta.name : p.id;
    const word = p.direction === 'down' ? 'down' : 'up';
    return `<li><strong>${esc(name)}</strong> — bet ${word}, entry ${E.fmtPrice(p.plan.entry)}, ` +
      `get out at ${E.fmtPrice(p.plan.stop)} (lose about $1), take profit at ${E.fmtPrice(p.plan.target)} (make about $2)</li>`;
  }).join('');
  const alreadyOpen = picks.filter((p) => state.paper.open.some((t) => t.coinId === p.id)).length;
  $('#modal-title').textContent = 'AI Mode — place all best trades?';
  $('#modal-body').innerHTML = `
    <p>AI Mode picked the <strong>${picks.length} tightest Ready squeezes</strong> and will paper-trade all of them at once.
    Each risks $1 of your $100 play pot — $5 risked in total. Play money only, no real trades.</p>
    <ul class="ai-list">${rows}</ul>
    ${alreadyOpen ? `<p class="muted">${alreadyOpen} of these is already open as a paper trade — it will be skipped, not doubled.</p>` : ''}
    <p class="muted">Every trade has a stop and a target, and closes itself when the live price hits one of them. You can close any of them by hand on My paper trades.</p>`;
  const confirmBtn = $('#modal-confirm');
  confirmBtn.textContent = `Place all ${picks.length} paper trades`;
  confirmBtn.onclick = () => {
    const summary = placeAiTrades(picks);
    closeModal();
    state.ai.lastRun = { at: nowMs(), placed: summary.placed.map((t) => t.name), skipped: summary.skipped };
    storeSet('ts_ai_lastrun', state.ai.lastRun);
    render();
  };
  $('#modal').classList.add('open');
}

/** Place the confirmed top picks as paper trades. Returns placed + skipped. */
function placeAiTrades(picks) {
  const placed = [], skipped = [];
  for (const p of picks) {
    const c = state.coins.get(p.id);
    const name = c ? c.meta.name : p.id;
    if (state.paper.open.some((t) => t.coinId === p.id)) {
      skipped.push({ name, reason: 'Already open — not doubled' });
      continue;
    }
    if (state.paper.open.length >= 10) {
      skipped.push({ name, reason: '10 open paper trades already — close some first' });
      continue;
    }
    const res = openPaperTrade(p.id, p.direction);
    if (!res.ok) { skipped.push({ name, reason: res.error }); continue; }
    res.trade.ai = true;
    res.trade.strategy = 'bollinger-squeeze';
    placed.push(res.trade);
  }
  savePaper();
  return { placed, skipped };
}

/** One arena pot's live stats, with its backtest baseline attached. */
function arenaStatsById() {
  const out = {};
  for (const e of arenaEntries()) {
    const pot = state.arena.pots[e.key];
    out[e.key] = { ...E.arenaStats(pot.closed), pot: pot.pot, open: pot.open.length,
      strategy: e.strategy, interval: e.interval,
      backtest: (CFG.ai.backtest[e.strategy.id] || {})[e.interval] || null };
  }
  return out;
}

function arenaLeaderId() {
  const stats = {};
  for (const e of arenaEntries()) {
    if (!state.menu[e.key]) continue; // only switched-on entries can lead
    stats[e.key] = E.arenaStats(state.arena.pots[e.key].closed);
  }
  return E.arenaLeader(stats, CFG.ai.leaderMinTrades, CFG.ai.leaderMarginR);
}

/** Candles for one arena entry: 4H from the CoinGecko scan, everything
 *  else from Binance public klines (CoinGecko's free feed only gives
 *  4-hour candles). Short intervals cover the 6 lab coins only. */
async function intervalCandles(coinId, interval) {
  if (interval === '4H') return state.candles.get(coinId) || null;
  const symbol = CFG.ai.intervalCoins[coinId];
  if (!symbol) return null;
  const key = 'ts_bin_' + symbol + '_' + interval;
  const cached = cacheGet(key, CFG.ai.binanceCacheTtlMs);
  if (cached) return cached;
  const res = await fetch(`${CFG.ai.binanceBase}/klines?symbol=${symbol}&interval=${interval.toLowerCase()}&limit=200`);
  if (!res.ok) throw new Error('Binance klines ' + res.status);
  const rows = await res.json();
  const candles = rows.map((k) => [k[0], +k[1], +k[2], +k[3], +k[4]]);
  cacheSet(key, candles);
  return candles;
}

/** Open one arena trade for an entry (never more than maxOpen per pot).
 *  Arena risk is $10 per trade (1% of the $1,000 pot): the engine's plan
 *  is sized for $1, so scale it x10. Win is +$20, loss is −$10. */
function arenaOpenTrade(entryKey, coinId, signal) {
  const pot = state.arena.pots[entryKey];
  if (!pot || pot.open.length >= CFG.ai.maxOpenPerStrategy) return null;
  if (pot.open.some((t) => t.coinId === coinId)) return null;
  const c = state.coins.get(coinId);
  if (!c) return null;
  const scale = CFG.ai.riskPerTradeUsd / E.RISK_PER_TRADE_USD;
  const trade = {
    id: 'ar-' + entryKey + '-' + nowMs().toString(36) + '-' + Math.floor(Math.random() * 1e4),
    coinId, symbol: c.meta.symbol, name: c.meta.name,
    direction: signal.direction, entry: signal.plan.entry, stop: signal.plan.stop,
    target: signal.plan.target, sizeCoins: signal.plan.sizeCoins * scale,
    riskUsd: CFG.ai.riskPerTradeUsd, openedAt: nowMs(), status: 'open',
    strategy: entryKey, reason: signal.reason || '',
  };
  pot.open.push(trade);
  saveArena();
  return trade;
}

function arenaCloseTrade(entryKey, trade, exitPrice, reason) {
  const pot = state.arena.pots[entryKey];
  trade.status = 'closed';
  trade.exitPrice = exitPrice;
  trade.closedAt = nowMs();
  trade.closeReason = reason;
  const won = reason === 'target';
  trade.r = won ? 2 : -1;
  trade.pnlUsd = trade.r * trade.riskUsd;
  pot.pot = Math.max(0, +(pot.pot + trade.pnlUsd).toFixed(2));
  pot.open = pot.open.filter((t) => t.id !== trade.id);
  pot.closed.unshift(trade);
  saveArena();
}

/** Close arena trades whose stop/target was hit at the live price. */
function evaluateArenaTrades() {
  for (const e of arenaEntries()) {
    const pot = state.arena.pots[e.key];
    for (const t of [...pot.open]) {
      const c = state.coins.get(t.coinId);
      const price = c && c.meta.current_price != null ? c.meta.current_price : null;
      if (price == null) continue;
      if (t.direction === 'up') {
        if (price <= t.stop) arenaCloseTrade(e.key, t, price, 'stop');
        else if (price >= t.target) arenaCloseTrade(e.key, t, price, 'target');
      } else {
        if (price >= t.stop) arenaCloseTrade(e.key, t, price, 'stop');
        else if (price <= t.target) arenaCloseTrade(e.key, t, price, 'target');
      }
    }
  }
}

/** Run every switched-on strategy x interval over its candles; open a
 *  paper trade in that entry's own pot when its rules fire. Runs only
 *  while AI Mode is on. Guarded against overlapping runs. */
async function arenaSignalCheck() {
  if (!state.ai.enabled || state.arenaChecking) return;
  state.arenaChecking = true;
  try {
    for (const e of arenaEntries()) {
      if (!state.menu[e.key]) continue;
      if (e.interval === '4H') {
        // 4H uses the full scanned universe, not just the 6 lab coins.
        for (const [id, candles] of state.candles) {
          const coin = state.coins.get(id);
          if (!coin || coin.tab !== 'squeezes') continue;
          let signal = null;
          try { signal = E.strategySignal(e.strategy.id, candles); } catch (_) { signal = null; }
          if (signal && signal.fired) arenaOpenTrade(e.key, id, signal);
        }
        continue;
      }
      for (const coinId of Object.keys(CFG.ai.intervalCoins)) {
        let candles = null;
        try { candles = await intervalCandles(coinId, e.interval); } catch (_) { candles = null; }
        if (!candles) continue;
        let signal = null;
        try { signal = E.strategySignal(e.strategy.id, candles); } catch (_) { signal = null; }
        if (signal && signal.fired) arenaOpenTrade(e.key, coinId, signal);
      }
    }
  } finally {
    state.arenaChecking = false;
  }
}

function resetArena() {
  state.arena = freshArena();
  saveArena();
  render();
}

/* ------------------------------------------------------------------ */
/* v3 dashboard — live, labelled feeds. CoinGecko Pro has NO per-trade */
/* endpoint, so large trades come from Binance public REST (lab coins)  */
/* and GeckoTerminal pool trades (Solana pools). Both free, no key.     */
/* A failed poll pauses the feed — it never invents a trade.            */
/* ------------------------------------------------------------------ */

/** One poll of both large-trade sources. Rows are filtered by the
 *  engine's largeTrades() (min $1,000, deduped, newest first). */
async function pollWhaleTape() {
  if (state.dash.whalePolling) return;
  state.dash.whalePolling = true;
  const rows = [];
  let ok = false;
  // Binance: recent trades for BTC/ETH/SOL. quoteQty is the USD size;
  // isBuyerMaker=false means the taker bought (aggressive buy).
  for (const symbol of CFG.whaleTape.binanceSymbols) {
    try {
      const res = await fetch(`${CFG.whaleTape.binanceTradesBase}?symbol=${symbol}&limit=20`);
      if (!res.ok) continue;
      const trades = await res.json();
      ok = true;
      for (const t of trades || []) {
        rows.push({
          id: 'bin-' + symbol + '-' + t.id, source: 'Binance · ' + symbol,
          symbol: symbol.replace('USDT', ''), side: t.isBuyerMaker ? 'sell' : 'buy',
          usd: parseFloat(t.quoteQty) || 0, price: parseFloat(t.price) || null,
          wallet: null, at: t.time || null,
        });
      }
    } catch (_) { /* this symbol failed; the other sources still count */ }
  }
  // GeckoTerminal: most recent trades of the first Fresh pool (Solana).
  const pool = state.fresh.pools && state.fresh.pools[0];
  if (pool && pool.pool_address) {
    try {
      const res = await fetch(`${CFG.geckoterminal.base}${CFG.geckoterminal.tradesPath(pool.pool_address)}?page=1`);
      if (res.ok) {
        const d = await res.json();
        ok = true;
        for (const item of (d.data || [])) {
          const a = item.attributes || {};
          rows.push({
            id: 'gt-' + item.id, source: 'GeckoTerminal · ' + (pool.name || 'Solana pool'),
            symbol: pool.name || '', side: a.kind === 'sell' ? 'sell' : 'buy',
            usd: parseFloat(a.volume_in_usd) || 0,
            price: parseFloat(a.price_to_in_usd) || null,
            wallet: a.tx_from_address ? a.tx_from_address.slice(0, 4) + '…' + a.tx_from_address.slice(-4) : null,
            at: a.block_timestamp ? new Date(a.block_timestamp).getTime() : null,
          });
        }
      }
    } catch (_) { /* pool feed failed; Binance rows still count */ }
  }
  if (ok) {
    const merged = E.largeTrades([...state.dash.whale, ...rows], CFG.whaleTape.largeTradeMinUsd)
      .slice(0, CFG.whaleTape.maxRows);
    state.dash.whale = merged;
    state.dash.whaleAt = nowMs();
    state.dash.whalePaused = false;
  } else {
    state.dash.whalePaused = true; // keep the last real rows, show "paused"
  }
  state.dash.whalePolling = false;
  if ((location.hash || '#/') === '#/') render();
}

/** Live micro-stats for the 9 agent pills — every number is computed
 *  from real app state (scan results, feeds, paper trades). */
function agentStats() {
  // Squeeze universe only (Squeezes tab) — same count as the funnel.
  const coins = [...state.coins.values()].filter((c) => c.analysis && c.tab === 'squeezes');
  const ready = coins.filter((c) => c.analysis.state === 'ready').length;
  // 24h volume of tradeable coins only — stablecoins excluded, or the
  // number is mostly Tether/USDC and means nothing.
  const vol24h = state.markets
    .filter((m) => !CFG.stableIds.has(m.id))
    .reduce((s, m) => s + (m.total_volume || 0), 0);
  const whale = E.whaleTapeStats(state.dash.whale);
  const pools = state.fresh.pools || [];
  const liquid = pools.filter((p) => (p.reserve_usd || 0) >= 100000).length;
  const unknownHolders = pools.filter((p) => !(p.flags && p.flags.holders && p.flags.holders.level !== 'unknown')).length;
  const arenaOn = arenaEntries().filter((e) => state.menu[e.key]).length;
  const arenaR = arenaEntries()
    .filter((e) => state.menu[e.key])
    .reduce((s, e) => s + E.arenaStats(state.arena.pots[e.key].closed).totalR, 0);
  return {
    'squeeze-scout': `${ready} Ready now · ${coins.length} scanned`,
    'volume-spike': `${E.fmtCompact(vol24h)} traded in 24h`,
    'whale-exit': `${whale.rows} large trades · ${whale.sells} sells`,
    'holder-flow': `${unknownHolders} of ${pools.length} pools need a holder check`,
    'liquidity-gate': `${liquid} of ${pools.length} pools pass $100K pooled`,
    'fresh-scout': `${pools.length} new pools seen`,
    'smart-money': `${whale.buys} large buys · ${E.fmtCompact(whale.buyUsd)}`,
    'sizer': '$1 risked per trade · 1% of pot',
    'executor': `${state.paper.open.length + state.paper.closed.length} paper trades placed`,
    _arena: { on: arenaOn, totalR: arenaR },
  };
}

/** Featured coin for the dashboard chart: first Ready squeeze, else BTC, else first coin with candles. */
function featuredCoinId() {
  const ready = [...state.coins.values()].find((c) => c.analysis && c.analysis.state === 'ready' && c.tab === 'squeezes');
  if (ready) return ready.meta.id;
  if (state.coins.get('bitcoin')) return 'bitcoin';
  const withCandles = [...state.candles.keys()][0];
  return withCandles || null;
}

function fmtClock(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  const h = String(Math.floor(s / 3600)).padStart(2, '0');
  const m = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
  const sec = String(s % 60).padStart(2, '0');
  return h + ':' + m + ':' + sec;
}

function fmtTime(at) {
  if (!at) return '—';
  return new Date(at).toLocaleTimeString('en-GB');
}

/** The v3 dashboard: hero balance, agent constellation, ticker strip,
 *  featured candlestick chart, live paper feed + whale tape. */
function dashboardHtml() {
  const r = trackRecord();
  const mult = state.paper.pot / CFG.paper.potStartUsd;
  const funnel = E.dashboardFunnel([...state.coins.values()]
    .filter((c) => c.tab === 'squeezes').map((c) => c.analysis));
  const stats = agentStats();
  const featuredId = featuredCoinId();
  const featured = featuredId ? state.coins.get(featuredId) : null;
  const ticker = state.markets
    .filter((m) => !CFG.stableIds.has(m.id))
    .slice(0, 8)
    .map((m) => {
      const pct = m.price_change_percentage_24h;
      return `<span class="ticker-chip"><span class="tk-sym">${esc((m.symbol || '').toUpperCase())}</span> ` +
        `${E.fmtPrice(m.current_price)} ` +
        (pct == null ? '' : `<span class="${pct >= 0 ? 'up' : 'down'}">${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%</span>`) +
        ` <span class="feed-src">CoinGecko</span></span>`;
    }).join('');
  const arenaChips = arenaEntries()
    .filter((e) => state.menu[e.key])
    .map((e) => {
      const st = E.arenaStats(state.arena.pots[e.key].closed);
      return `<span class="strat-chip"><strong>${esc(e.strategy.name)} ${e.interval}</strong> ` +
        `${st.totalR >= 0 ? '+' : ''}${st.totalR.toFixed(1)}R · ${st.trades} closed</span>`;
    }).slice(0, 6).join('');
  const pills = CFG.agents.map((a, i) => {
    const active = a.id === 'squeeze-scout' || a.id === 'executor';
    return `<div class="agent-pill ${active ? 'active' : ''}"><div class="ap-name"><span class="ap-icon">${a.icon}</span>${esc(a.name)}</div><div class="ap-stat">${esc(stats[a.id] || a.plain)}</div></div>`;
  });
  const orb = `<div class="orb"><div class="orb-name">TailSqueeze</div><div class="orb-balance">$${state.paper.pot.toFixed(2)}</div><div class="orb-status">${state.ai.enabled ? 'AI Mode on · scanning…' : 'AI Mode off · snapshot'}</div></div>`;
  // Orb sits in the middle cell of the 3x3 grid (5th item, row 2 col 2);
  // the 9th pill wraps to a fourth row, centred by the grid.
  const gridCells = [...pills.slice(0, 4), orb, ...pills.slice(4)];
  const feedRows = paperFeedRows();
  const whale = state.dash.whale;
  const whaleRows = whale.map((t) => `
    <div class="feed-row"><span class="feed-tag ${t.side}">${t.side === 'buy' ? 'BUY' : 'SELL'}</span>
      <span><strong>${esc(t.symbol || '—')}</strong> ${t.wallet ? esc(t.wallet) : ''}</span>
      <span class="feed-src">${esc(t.source)}</span>
      <span class="feed-pnl ${t.side === 'buy' ? 'win' : 'lose'}">${E.fmtUsd(t.usd)}</span></div>`).join('');
  const whaleStatus = !state.dash.whaleAt && !state.dash.whalePaused
    ? `<p class="muted">Connecting to Binance + GeckoTerminal…</p>`
    : state.dash.whalePaused
    ? `<p class="muted">Whale tape paused — last seen ${fmtTime(state.dash.whaleAt)}. The feed failed to refresh; showing the last real trades, no new rows invented.</p>`
    : `<p class="muted">Live-ish: Binance + GeckoTerminal, polled every 15s. Only trades of $1,000+ are shown${whale.length ? '; last update ' + fmtTime(state.dash.whaleAt) : '; nothing large yet'}.</p>`;
  return `
  <section class="dash-hero" aria-label="Paper balance">
    <div>
      <div class="balance-label">Paper balance · play money only</div>
      <div class="dash-balance">$${state.paper.pot.toFixed(2)} <small>${mult.toFixed(2)}× from $100</small></div>
      <div class="dash-sub">${r.trades} paper trades · <span class="win">${r.wins}W</span> / <span class="lose">${r.losses}L</span>${r.winRate == null ? '' : ` · ${r.winRate.toFixed(0)}% win rate`} · ${r.totalR >= 0 ? '+' : ''}${r.totalR}R total</div>
      <div class="funnel" aria-label="Scan funnel">
        <span class="funnel-step">Scanned <strong>${funnel.scanned}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Filtered <strong>${funnel.filtered}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Picked <strong>${funnel.picked}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Blocked <strong>${funnel.blocked}</strong></span>
      </div>
      <div class="active-strats">${arenaChips || '<span class="muted">No strategies switched on — pick some on the Strategies page.</span>'}</div>
    </div>
    <div class="dash-clock"><span class="live-dot"></span><span id="dash-clock">${fmtClock(nowMs() - state.dash.sessionStart)}</span> this session<br>
      <span class="muted">${new Date().toLocaleTimeString('en-GB')} · ${state.ai.enabled ? 'AI Mode on' : 'AI Mode off'} · ${stats._arena.on} strategies active · Arena ${stats._arena.totalR >= 0 ? '+' : ''}${stats._arena.totalR.toFixed(1)}R</span></div>
  </section>
  <section class="constellation" aria-label="Agent constellation">
    <h2>9 agents → one TailSqueeze</h2>
    <p class="const-sub">Each agent is one real check in this app — squeeze, volume, holders, liquidity, fresh pools, large trades, sizing, execution. No invented agents, no invented numbers.</p>
    <div class="orb-grid">${gridCells.join('')}</div>
  </section>
  <div class="ticker-strip" aria-label="Live prices">${ticker || '<span class="muted">Prices load with the scan — CoinGecko.</span>'}</div>
  <div class="dash-grid">
    <section class="chart-card" aria-label="Featured coin chart">
      <h2>${featured ? esc(featured.meta.name) + ' / USD — featured squeeze' : 'Featured squeeze'}</h2>
      <p class="muted">${featured ? `${esc(featured.meta.symbol)} · ${E.stateLabel(featured.analysis.state)} · ${E.fmtPrice(featured.analysis.price)} · 4h candles, CoinGecko` : 'Waiting for the scan…'}</p>
      <canvas id="dash-chart" width="860" height="300" aria-label="Candlestick chart with paper-trade markers"></canvas>
      <p class="muted">Green BUY markers are where a paper trade opened; red SELL markers where one closed. Chart data: CoinGecko OHLC (snapshot until the live scan replaces it).</p>
    </section>
    <section class="feed-card" aria-label="Live paper trade feed">
      <h2>Live trade feed <span class="muted">· paper</span></h2>
      ${feedRows || '<p class="muted">No paper trades yet — turn AI Mode on or paper-trade a card.</p>'}
    </section>
  </div>
  <div class="dash-grid">
    <section class="feed-card" aria-label="Whale tape">
      <h2>Whale tape — large trades <span class="muted">· $1,000+</span></h2>
      ${whaleStatus}
      ${whaleRows || '<p class="muted">No large trades in the current window yet. Binance BTC/ETH/SOL + the first Fresh Solana pool, polled every 15 seconds.</p>'}
    </section>
    <section class="feed-card" aria-label="About this dashboard">
      <h2>What you are looking at</h2>
      <p class="muted">This dashboard is a <strong>paper-trading terminal</strong>. The balance is play money, the trades are paper, and every number has a source label. Prices and volume: CoinGecko (Pro key when set, free endpoints otherwise). Large trades: Binance public trades + GeckoTerminal pool trades — CoinGecko has no per-trade endpoint, so nothing here pretends otherwise. If a feed fails it says so and shows its last real rows.</p>
      <p class="muted">The strategies are yours to pick on the <a href="#/strategies">Strategies</a> page — AI Mode only runs what you switched on. The honest scoreboard is on <a href="#/proof">Proof</a>: no strategy here wins 60%+ of trades and makes money. The best honest number is Bollinger at 1H, 40.5% wins, +57.0R in the lab window.</p>
    </section>
  </div>`;
}

/** Paper-trade feed rows (BUY / SELL / SKIP / STOP) from real app state:
 *  open trades = BUY, closed by target = SELL, closed by stop = STOP,
 *  AI picks skipped in the last run = SKIP. $ P&L where a trade closed. */
function paperFeedRows() {
  const rows = [];
  for (const t of state.paper.open) {
    rows.push({ at: t.openedAt, tag: 'buy', label: `${t.name} — bet ${t.direction === 'up' ? 'up' : 'down'} at ${E.fmtPrice(t.entry)}`, pnl: null });
  }
  for (const t of state.paper.closed.slice(0, 10)) {
    const tag = t.closeReason === 'stop' ? 'stop' : t.closeReason === 'target' ? 'sell' : 'sell';
    const how = t.closeReason === 'target' ? 'hit target' : t.closeReason === 'stop' ? 'hit stop' : 'closed by hand';
    rows.push({ at: t.closedAt, tag, label: `${t.name} — ${how} at ${E.fmtPrice(t.exitPrice)}`, pnl: t.pnlUsd });
  }
  if (state.ai.lastRun) {
    for (const s of state.ai.lastRun.skipped || []) {
      rows.push({ at: state.ai.lastRun.at, tag: 'skip', label: `${s.name} — skipped: ${s.reason}`, pnl: null });
    }
  }
  rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  return rows.slice(0, 12).map((r) => `
    <div class="feed-row"><span class="feed-tag ${r.tag}">${r.tag.toUpperCase()}</span>
      <span>${esc(r.label)}</span>
      ${r.pnl == null ? '' : `<span class="feed-pnl ${r.pnl >= 0 ? 'win' : 'lose'}">${r.pnl >= 0 ? '+' : ''}$${r.pnl.toFixed(2)}</span>`}
      <span class="feed-src">${fmtTime(r.at)}</span></div>`).join('');
}

/** Candlestick chart for the featured coin, with BUY/SELL markers from
 *  real paper trades on that coin. Plain canvas, no library. */
function drawDashboardChart() {
  const canvas = $('#dash-chart');
  if (!canvas) return;
  const id = featuredCoinId();
  if (!id) return;
  const candles = state.candles.get(id);
  const coin = state.coins.get(id);
  if (!candles || !coin || !coin.analysis) return;
  const data = candles.slice(-60);
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, pad = 44, volH = 36;
  ctx.clearRect(0, 0, W, H);
  let lo = Infinity, hi = -Infinity, maxVol = 0;
  for (const c of data) { lo = Math.min(lo, c[3]); hi = Math.max(hi, c[2]); maxVol = Math.max(maxVol, c[5] || 0); }
  if (!isFinite(lo) || hi <= lo) return;
  const cw = (W - 2 * pad) / data.length;
  const y = (v) => H - pad - volH - ((v - lo) / (hi - lo)) * (H - 2 * pad - volH);
  const dark = document.documentElement.dataset.theme === 'dark';
  const gridCol = dark ? '#44403C' : '#E7E5E0';
  const upCol = '#059669', downCol = '#DC2626';
  ctx.strokeStyle = gridCol; ctx.lineWidth = 1;
  for (let g = 0; g <= 3; g++) {
    const gv = lo + ((hi - lo) * g) / 3;
    ctx.beginPath(); ctx.moveTo(pad, y(gv)); ctx.lineTo(W - pad, y(gv)); ctx.stroke();
    ctx.fillStyle = dark ? '#A8A29E' : '#78716C'; ctx.font = '11px system-ui';
    ctx.fillText(E.fmtPrice(gv), 4, y(gv) + 4);
  }
  data.forEach((c, i) => {
    const x = pad + i * cw + cw / 2;
    const up = c[4] >= c[1];
    ctx.strokeStyle = up ? upCol : downCol;
    ctx.fillStyle = up ? upCol : downCol;
    ctx.beginPath(); ctx.moveTo(x, y(c[2])); ctx.lineTo(x, y(c[3])); ctx.stroke();
    const bw = Math.max(2, cw * 0.6);
    ctx.fillRect(x - bw / 2, y(Math.max(c[1], c[4])), bw, Math.max(1, Math.abs(y(c[1]) - y(c[4]))));
    if (c[5]) {
      const vh = (c[5] / (maxVol || 1)) * volH;
      ctx.globalAlpha = 0.35;
      ctx.fillRect(x - bw / 2, H - pad - vh, bw, vh);
      ctx.globalAlpha = 1;
    }
  });
  // BUY / SELL markers from real paper trades on this coin.
  const trades = [...state.paper.open, ...state.paper.closed].filter((t) => t.coinId === id);
  for (const t of trades) {
    const idx = data.findIndex((c) => c[0] >= (t.openedAt || 0));
    const i = idx === -1 ? data.length - 1 : idx;
    const x = pad + i * cw + cw / 2;
    ctx.fillStyle = upCol;
    ctx.beginPath(); ctx.moveTo(x, y(t.entry) - 14); ctx.lineTo(x - 5, y(t.entry) - 24); ctx.lineTo(x + 5, y(t.entry) - 24); ctx.closePath(); ctx.fill();
    ctx.fillStyle = '#FFFFFF'; ctx.font = 'bold 8px system-ui'; ctx.fillText('BUY', x - 9, y(t.entry) - 16);
    if (t.status === 'closed' && t.exitPrice != null) {
      ctx.fillStyle = downCol;
      ctx.beginPath(); ctx.moveTo(x, y(t.exitPrice) + 14); ctx.lineTo(x - 5, y(t.exitPrice) + 24); ctx.lineTo(x + 5, y(t.exitPrice) + 24); ctx.closePath(); ctx.fill();
      ctx.fillStyle = '#FFFFFF'; ctx.fillText('SELL', x - 10, y(t.exitPrice) + 22);
    }
  }
  // Last price line.
  const last = data[data.length - 1][4];
  ctx.strokeStyle = upCol; ctx.setLineDash([4, 4]);
  ctx.beginPath(); ctx.moveTo(pad, y(last)); ctx.lineTo(W - pad, y(last)); ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = upCol; ctx.fillRect(W - pad + 2, y(last) - 8, 40, 16);
  ctx.fillStyle = '#FFFFFF'; ctx.font = '11px system-ui'; ctx.fillText(E.fmtPrice(last), W - pad + 5, y(last) + 4);
}

/* ------------------------------------------------------------------ */
/* sorting / filtering                                                 */
/* ------------------------------------------------------------------ */
function stateRank(a) {
  return a.state === 'ready' ? 0 : a.state === 'coiling' ? 1 : 2;
}

function visibleCoins(tab) {
  const rows = [...state.coins.values()].filter((c) => c.analysis && c.tab === (tab || 'squeezes'));
  const q = state.query.trim().toLowerCase();
  const filtered = rows.filter((c) => {
    if (state.filter !== 'all' && c.analysis.state !== state.filter) return false;
    if (q && !(c.meta.name.toLowerCase().includes(q) || c.meta.symbol.toLowerCase().includes(q))) return false;
    return true;
  });
  filtered.sort((x, y) => {
    const r = stateRank(x.analysis) - stateRank(y.analysis);
    if (r) return r;
    return y.analysis.squeezeStrength - x.analysis.squeezeStrength;
  });
  return filtered;
}

function counts(tab) {
  const c = { coiling: 0, ready: 0, cooling: 0 };
  for (const coin of state.coins.values()) {
    if (coin.tab !== (tab || 'squeezes')) continue;
    if (coin.analysis && c[coin.analysis.state] != null) c[coin.analysis.state]++;
  }
  return c;
}

/* ------------------------------------------------------------------ */
/* rendering                                                           */
/* ------------------------------------------------------------------ */
function sourceBadge(source) {
  return source === 'live' ? '<span class="badge badge-live">Live · CoinGecko</span>'
    : source === 'cached' ? '<span class="badge badge-cached">Cached · CoinGecko</span>'
    : '<span class="badge badge-snap">Snapshot · Dec 2</span>';
}

function changeHtml(pct) {
  if (pct == null) return '';
  const cls = pct >= 0 ? 'up' : 'down';
  const sign = pct >= 0 ? '+' : '';
  return `<span class="chg ${cls}">${sign}${pct.toFixed(1)}% today</span>`;
}

function cardHtml(c) {
  const a = c.analysis;
  const m = c.meta;
  const watched = state.watchlist.has(m.id);
  const plan = a.direction === 'down' ? a.plan.short : a.plan.long;
  const dirWord = a.direction === 'up' ? 'up' : a.direction === 'down' ? 'down' : 'either way';
  const nextLine = a.state === 'coiling'
    ? `If it wakes up, it usually makes a big move ${dirWord} — nobody knows which way until it breaks out.`
    : a.state === 'ready'
      ? (a.direction === 'up'
        ? 'It just broke upwards out of its quiet spell. If the move holds, it can run further.'
        : a.direction === 'down'
          ? 'It just broke downwards out of its quiet spell. If the move holds, it can fall further.'
          : 'Its quiet spell just ended and it is starting to move. The direction is not settled yet.')
      : 'No quiet spell here right now — the price is swinging widely, so there is no setup to trade.';
  const otherSide = a.direction === 'down' ? a.plan.long : a.plan.short;
  return `
  <article class="card state-${a.state}">
    <div class="card-top">
      <div class="coin-id">
        ${m.image ? `<img class="coin-img" src="${esc(m.image)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
        <div><div class="coin-name">${esc(m.name)}</div>
        <div class="coin-sym">${esc(m.symbol)} · #${m.market_cap_rank || '—'}</div></div>
      </div>
      <button class="star ${watched ? 'on' : ''}" data-watch="${esc(m.id)}" title="Watchlist">${watched ? '★' : '☆'}</button>
    </div>
    <div class="state-row"><span class="state-badge state-${a.state}">${E.stateLabel(a.state)}</span>${sourceBadge(c.source)}${c.tab === 'stocks' ? '<span class="badge">Tokenised stock · Solana</span>' : ''}</div>
    <div class="price-row"><span class="price">${E.fmtPrice(a.price)}</span>${changeHtml(m.price_change_percentage_24h)}</div>
    <p class="blurb">${esc(E.stateBlurb(a))}</p>
    <p class="next">${esc(nextLine)}</p>
    <div class="money">
      <div><span class="money-label">If wrong, you lose about</span><strong class="lose">${E.fmtUsd(plan.loseUsd)}</strong></div>
      <div><span class="money-label">If right, you make about</span><strong class="win">${E.fmtUsd(plan.winUsd)}</strong></div>
    </div>
    <p class="pot-note">On a $100 play pot, risking $1 per trade. No real money.</p>
    <details class="details">
      <summary>See the exact prices</summary>
      <dl>
        <dt>Entry (the breakout price)</dt><dd>${E.fmtPrice(plan.entry)}</dd>
        <dt>Get out if wrong (stop)</dt><dd>${E.fmtPrice(plan.stop)}</dd>
        <dt>Take profit if right (target)</dt><dd>${E.fmtPrice(plan.target)}</dd>
        <dt>Other side, if it breaks ${a.direction === 'down' ? 'up' : 'down'} instead</dt>
        <dd>Entry ${E.fmtPrice(otherSide.entry)} · stop ${E.fmtPrice(otherSide.stop)} · target ${E.fmtPrice(otherSide.target)}</dd>
        <dt>How tight is the coil?</dt><dd>Bandwidth in the tightest ${Math.round(a.bandwidthPct * 100)}% of the last 30 days (4-hour candles)</dd>
      </dl>
    </details>
    <div class="card-actions">
      <button class="btn btn-primary" data-trade="${esc(m.id)}" data-dir="${a.direction || 'up'}">Paper trade this</button>
      <a class="btn btn-ghost" href="#/coin/${esc(m.id)}">Details</a>
    </div>
  </article>`;
}

function tabBar(active) {
  return `<nav class="tabs" aria-label="Tabs">
    <a href="#/" class="tab ${active === 'squeezes' ? 'on' : ''}">Squeezes</a>
    <a href="#/stocks" class="tab ${active === 'stocks' ? 'on' : ''}">Stocks</a>
    <a href="#/fresh" class="tab ${active === 'fresh' ? 'on' : ''}">Fresh</a>
  </nav>`;
}

/** AI Mode box on the Squeezes home page. Plain English, no jargon. */
function aiBoxHtml() {
  const on = state.ai.enabled;
  const readyCount = aiCandidates().filter((c) => c.analysis.state === 'ready').length;
  const last = state.ai.lastRun;
  const lastHtml = last ? `<p class="ai-summary muted">Last run: ${new Date(last.at).toLocaleTimeString()} — placed ${last.placed.length} trade(s)${last.placed.length ? ' (' + last.placed.map((n) => esc(n)).join(', ') + ')' : ''}${last.skipped.length ? '; skipped ' + last.skipped.length + ' (' + last.skipped.map((s) => esc(s.name) + ': ' + esc(s.reason)).join('; ') + ')' : '; nothing skipped'}.</p>` : '';
  return `
  <section class="ai-box ${on ? '' : 'off'}" aria-label="AI Mode">
    <h2>AI Mode ${on ? '— on' : '— off'}</h2>
    <p class="muted">Let the app pick the best trades for you. It takes the ${CFG.ai.topPicks} tightest
    Ready squeezes and paper-trades all of them at once — $1 risked on each, stops and targets
    already set. It also runs every strategy and interval you switched on side by side in the Arena,
    each with its own $1,000 play pot ($10 risked per trade). Play money only. Nothing here ever
    touches a real account.</p>
    <div class="ai-row">
      <button class="btn ${on ? 'btn-ghost' : 'btn-primary'} ai-toggle" id="ai-toggle-btn">${on ? 'Turn AI Mode off' : 'Turn AI Mode on'}</button>
      <button class="btn btn-primary" id="ai-run-btn" ${readyCount ? '' : 'disabled'}>Run all best trades (${readyCount} Ready now)</button>
      <a class="btn btn-ghost" href="#/arena">See the Arena leaderboard</a>
      <a class="btn btn-ghost" href="#/strategies">Pick strategies &amp; intervals</a>
    </div>
    ${lastHtml}
  </section>`;
}

function renderArena() {
  const stats = arenaStatsById();
  const leaderKey = arenaLeaderId();
  const rows = arenaEntries()
    .filter((e) => state.menu[e.key])
    .map((e) => ({ e, st: stats[e.key] }))
    .sort((a, b) => b.st.totalR - a.st.totalR)
    .map(({ e, st }) => {
      const isLeader = e.key === leaderKey;
      const fmtR = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + 'R');
      const fmtPf = (v) => (v == null ? '—' : v.toFixed(2));
      const bt = st.backtest;
      return `<tr class="${isLeader ? 'leader-row' : ''}">
      <td><strong>${esc(e.strategy.name)}</strong><br><span class="muted">${esc(e.strategy.plain)}</span>
        ${isLeader ? '<br><span class="leader-badge">Current leader — candidate for live testing</span>' : ''}</td>
      <td>${e.interval}</td>
      <td>$${st.pot.toLocaleString('en-US')}<br><span class="muted">${st.trades} closed (${st.open} open)</span></td>
      <td>${st.winRate == null ? '—' : st.winRate.toFixed(0) + '%'}</td>
      <td class="${st.totalR >= 0 ? 'win' : 'lose'}"><strong>${fmtR(st.totalR)}</strong></td>
      <td>${st.expectancy == null ? '—' : (st.expectancy > 0 ? '+' : '') + st.expectancy.toFixed(2) + 'R'}</td>
      <td>${fmtPf(st.profitFactor)}</td>
      <td>${bt ? fmtR(bt.totalR) + ' · ' + bt.trades + ' trades' : 'Not backtested'}</td>
      <td>${bt ? fmtPf(bt.pf) : '—'}</td>
    </tr>`;
    }).join('');
  return `
  <h1>AI Arena — strategies × intervals, one race</h1>
  <p class="lede">AI Mode runs the same live coins through every switched-on strategy and interval at once,
  each with its own <strong>$1,000 play pot</strong> (the $100-to-$1,000 goal). Same rules for everyone:
  $10 risked per trade (1%), stop 1.5x the usual move, target twice the stop — win +$20, lose −$10.
  The table is sorted by live total. The backtest column is there so you can compare, not to predict.</p>
  <p class="muted">AI Mode is currently <strong>${state.ai.enabled ? 'on' : 'off'}</strong>.
  ${state.ai.enabled ? 'The Arena trades automatically while this page is open and prices refresh.' : 'Turn it on from the Squeezes page to start the race.'}
  ${leaderKey ? '' : 'No clear leader yet — a leader needs at least ' + CFG.ai.leaderMinTrades + ' closed trades and ' + CFG.ai.leaderMarginR + 'R ahead of second place.'}
  Switch entries on/off on the <a href="#/strategies">Strategies</a> page.</p>
  <table class="tbl"><thead><tr><th>Strategy</th><th>Interval</th><th>Pot</th><th>Win rate</th><th>Live total</th><th>Per trade</th><th>Profit factor</th><th>Backtest total</th><th>Backtest PF</th></tr></thead><tbody>${rows}</tbody></table>
  <h2>How to read this</h2>
  <ul>
    <li><strong>Live total</strong> is what matters — it is real paper trades on live prices, since you turned AI Mode on.</li>
    <li><strong>Backtest total</strong> is history (180 days, Binance candles, fees included). Only Bollinger at 1H won there (+57.0R). RSI lost 108.4R and MACD lost 136.6R — they start the race behind, and may stay there. Short intervals mostly lose to fees — see the Strategies page.</li>
    <li><strong>“Candidate for live testing” is not a green light.</strong> It means “this one is ahead so far — test it more, on paper, before you ever risk real money.” AI Mode never places, suggests or enables a real trade.</li>
    <li>Live arena numbers are NOT the backtest numbers: every entry uses the same $10 / 1.5x stop / 2x target sizing here, so the race is fair. The backtest used each strategy's own exits.</li>
  </ul>
  <p><button class="btn btn-ghost" id="reset-arena">Reset the Arena (all pots back to $1,000)</button></p>`;
}

/** Strategies menu: every strategy x interval, each toggleable. */
function renderStrategies() {
  const groups = E.STRATEGIES.map((s) => {
    const rows = CFG.ai.intervals.map((iv) => {
      const key = arenaEntryKey(s.id, iv);
      const bt = (CFG.ai.backtest[s.id] || {})[iv];
      const on = !!state.menu[key];
      const verdict = !bt ? 'Not backtested yet'
        : (bt.totalR > 0 && bt.pf > 1 && bt.trades >= 30) ? 'Passed the fee test'
        : 'Failed the fee test — loses after fees';
      const btText = bt ? `${bt.totalR > 0 ? '+' : ''}${bt.totalR.toFixed(1)}R · PF ${bt.pf.toFixed(2)} · ${bt.trades} trades` : '—';
      return `<tr>
        <td>${iv}</td>
        <td>${btText}</td>
        <td class="${bt && bt.totalR > 0 ? 'win' : 'lose'}">${verdict}</td>
        <td><label class="menu-toggle"><input type="checkbox" data-menu-toggle="${esc(key)}" ${on ? 'checked' : ''}> ${on ? 'On' : 'Off'}</label></td>
      </tr>`;
    }).join('');
    return `<h2>${esc(s.name)} <span class="muted">— ${esc(s.plain)}</span></h2>
      <table class="tbl"><thead><tr><th>Interval</th><th>Backtest (180 days, fees in)</th><th>Verdict</th><th>Arena</th></tr></thead><tbody>${rows}</tbody></table>`;
  }).join('');
  return `
  <h1>Strategies — pick what the Arena runs</h1>
  <p class="lede">Every strategy, on every interval. Switch any row on or off — the Arena only runs
  what is on. Short intervals (1m / 5m / 15m) were backtested first: most lose to fees, because a
  0.10% round-trip fee is a big slice of a tiny 15-minute stop. Only the rows that passed the fee
  test start switched on. 1H is the backtest timeframe; 4H is the live CoinGecko scanner.</p>
  <p class="muted">Backtests: Binance public candles, 2026-06-05 → 2026-12-02 (180 days, HYPE from Sep 24),
  BTC/ETH/SOL/LINK/HYPE/SUI, 1% risk per trade, 0.05% fee per leg, 1x. Full table in the repo:
  strategy_lab/results_short_tf.md. A row passes when it makes money after fees (total &gt; 0R),
  with profit factor above 1 and at least 30 trades.</p>
  ${groups}
  <h2>High win-rate candidates — the 60%+ hunt (0 of 32 pass)</h2>
  <p class="lede">We ran 8 strategy families × 2 payoffs × 2 timeframes looking for a strategy that wins
  60%+ of trades <em>and</em> makes money (bar: win ≥ 60%, total &gt; 0R, profit factor ≥ 1.15, ≥ 30 trades).
  <strong>None passed.</strong> The three rows below are the honest answer — shown here, not hidden —
  and they are <strong>not</strong> switched on in the Arena. Full run: strategy_lab/results_high_winrate.md.</p>
  <table class="tbl"><thead><tr><th>Candidate</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Profit factor</th><th>Verdict</th></tr></thead><tbody>
    <tr><td><strong>Bollinger squeeze, TP 0.5R (1h)</strong> — wins most often</td><td>644</td><td><strong>70.5%</strong></td><td class="lose"><strong>−16.9R</strong></td><td>0.91</td><td class="lose">FAILED — the high win-rate trap</td></tr>
    <tr><td><strong>BB fade, TP 1.0R (4h)</strong> — closest near-miss</td><td>314</td><td>56.1%</td><td class="win">+11.0R</td><td>1.08</td><td class="lose">FAILED the bar (win &lt; 60%, PF &lt; 1.15)</td></tr>
    <tr><td><strong>Bollinger squeeze, TP 1.0R (1h)</strong> — closest near-miss</td><td>549</td><td>55.0%</td><td class="win">+3.4R</td><td>1.01</td><td class="lose">FAILED the bar (win &lt; 60%, PF &lt; 1.15)</td></tr>
  </tbody></table>
  <p class="muted">What would a genuine 60%+ winner need? Lower fees (Bollinger 0.5R already passes fee-free:
  +33.9R, PF 1.20, 70.7% win — the 0.10% round trip kills it), wider targets on 4h+, or a genuinely
  different edge (order flow / funding / on-chain), not a 9th price pattern. See the Proof page.</p>
  <p class="muted">Changing a toggle takes effect on the next Arena check (within a minute while AI Mode is on).
  Turning a row off does not erase its pot or history — turn it back on to resume it.</p>`;
}

function renderHome(tab) {
  tab = tab || 'squeezes';
  const isStocks = tab === 'stocks';
  const list = visibleCoins(tab);
  const n = counts(tab);
  const scan = isStocks ? state.stocksScan : state.scan;
  const scanBtnId = isStocks ? 'scan-stocks-btn' : 'scan-btn';
  return `
  ${tabBar(tab)}
  ${isStocks ? '' : dashboardHtml()}
  <section class="hero">
    <h1>${isStocks ? 'Quiet stocks, before they move.' : 'Quiet coins, before they move.'}</h1>
    <p class="lede">${isStocks
      ? 'The same squeeze check, on tokenised US stocks that live on Solana (xStocks): Tesla, Apple, Nvidia and friends. Same plain-English cards, same $100 play pot. Prices come from CoinGecko.'
      : 'TailSqueeze watches the 250 biggest coins (plus what\'s trending) for the quiet-before-the-move pattern, then tells you in plain English what to do — with play money only. Prices come from CoinGecko.'}</p>
    <div class="pot-chip">Your play pot: <strong>$${state.paper.pot.toFixed(2)}</strong> · ${state.paper.open.length} open paper trade(s)</div>
  </section>
  ${isStocks ? '' : aiBoxHtml()}
  <section class="toolbar">
    <div class="filters" role="tablist">
      ${['all', 'ready', 'coiling', 'cooling'].map((f) => `
        <button class="chip ${state.filter === f ? 'on' : ''}" data-filter="${f}">${f === 'all' ? 'All' : E.stateLabel(f)}${f !== 'all' ? ` (${n[f]})` : ''}</button>`).join('')}
    </div>
    <input id="search" type="search" placeholder="Search…" value="${esc(state.query)}" aria-label="Search">
    <button class="btn btn-primary" id="${scanBtnId}" ${scan.running ? 'disabled' : ''}>${scan.running ? 'Scanning…' : 'Scan live now'}</button>
  </section>
  ${scan.running && scan.total > 0 ? `<div class="progress"><div class="bar" style="width:${Math.round(100 * scan.done / scan.total)}%"></div></div>
  <p class="muted">Scanning CoinGecko, ${scan.done} of ${scan.total} checked… (free tier: about 1 per second)</p>` : ''}
  ${scan.error ? `<p class="error">${esc(scan.error)}</p>` : ''}
  <p class="muted">Sorted: breaking out first, then tightest coils. ${list.length} ${isStocks ? 'stocks' : 'coins'} analysed.</p>
  <div class="grid">${list.length ? list.map(cardHtml).join('') : '<p class="muted">No matches yet — the scan is still running, or try clearing the search.</p>'}</div>`;
}

function fmtAgo(iso) {
  if (!iso) return '—';
  const s = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return s + 's ago';
  if (s < 3600) return Math.floor(s / 60) + ' min ago';
  if (s < 86400) return Math.floor(s / 3600) + ' h ago';
  return Math.floor(s / 86400) + ' d ago';
}

function flagHtml(label, flag) {
  const icon = { pass: '✓', caution: '!', risky: '✕', unknown: '?' }[flag.level] || '?';
  return `<div class="flag flag-${flag.level}"><span class="flag-icon">${icon}</span>
    <div><strong>${label}</strong><span>${esc(flag.text)}</span></div></div>`;
}

function verdictHtml(flags, source) {
  const v = flags.verdict;
  return `<p class="verdict verdict-${v.level}">${esc(v.text)}</p>
    <p class="muted">Flags ${source === 'live' ? 're-checked live just now' : 'from the Dec 2 snapshot — tap “Recheck live” for fresh numbers'}.</p>`;
}

function renderFresh() {
  const pools = state.fresh.pools;
  const coins = state.fresh.coins;
  const poolRows = pools.map((p) => `
    <article class="fresh-row">
      <div class="fresh-head">
        <div><div class="coin-name">${esc(p.name)}</div>
        <div class="coin-sym">New pool · ${fmtAgo(p.created_at)} · ${E.fmtPrice(p.price_usd)} · ${E.fmtCompact(p.reserve_usd)} pooled</div></div>
        <button class="btn btn-ghost" data-recheck-pool="${esc(p.mint)}" ${p.liveChecking ? 'disabled' : ''}>${p.liveChecking ? 'Checking…' : 'Recheck live'}</button>
      </div>
      <div class="flags">
        ${flagHtml('Liquidity', p.flags.liquidity)}
        ${flagHtml('Top holders', p.flags.holders)}
        ${flagHtml('Volume', p.flags.volume)}
      </div>
      ${verdictHtml(p.flags, p.flagsSource)}
    </article>`).join('');
  const coinRows = coins.map((c) => {
    const inApp = state.coins.get(c.id);
    return `
    <article class="fresh-row">
      <div class="fresh-head">
        <div><div class="coin-name">${esc(c.name)} <span class="coin-sym">${esc((c.symbol || '').toUpperCase())}</span></div>
        <div class="coin-sym">${E.fmtPrice(c.current_price)} · ${E.fmtCompact(c.total_volume)} traded in 24h</div></div>
        <div class="fresh-actions">
          <button class="btn btn-ghost" data-recheck-coin="${esc(c.id)}" ${c.liveChecking ? 'disabled' : ''}>${c.liveChecking ? 'Checking…' : 'Recheck live'}</button>
          ${inApp ? `<a class="btn btn-ghost" href="#/coin/${esc(c.id)}">Details</a>` : ''}
        </div>
      </div>
      <div class="flags">
        ${flagHtml('Liquidity', c.flags.liquidity)}
        ${flagHtml('Top holders', c.flags.holders)}
        ${flagHtml('Volume', c.flags.volume)}
      </div>
      ${verdictHtml(c.flags, c.flagsSource)}
    </article>`;
  }).join('');
  return `
  ${tabBar('fresh')}
  <h1>Fresh on Solana — new launches, checked first.</h1>
  <p class="lede">Brand-new pools and trending long-tail coins, with three safety checks
  up front — before any squeeze talk. A flag is a smell test, not a verdict:
  “Unknown” means the check could not run, not that it passed.</p>
  <ul class="muted">
    <li><strong>Liquidity:</strong> pooled money on GeckoTerminal — can you actually sell?</li>
    <li><strong>Top holders:</strong> Solana RPC — how much do the biggest 10 wallets own?</li>
    <li><strong>Volume:</strong> CoinGecko 24h trading — is anyone actually trading it?</li>
  </ul>
  <h2>Just launched (new Solana pools)</h2>
  ${pools.length ? poolRows : '<p class="muted">No new pools in the snapshot yet — open this tab after a live refresh.</p>'}
  <h2>Trending long-tail coins</h2>
  ${coins.length ? coinRows : '<p class="muted">Nothing trending right now.</p>'}
  <p class="muted">New launches are the riskiest corner of crypto. Most go to zero.
  TailSqueeze never paper-trades Fresh coins automatically — watch the flags, then decide.</p>`;
}

function renderCoin(id) {
  const c = state.coins.get(id);
  if (!c || !c.analysis) return `<p class="muted">No data for this coin yet. <a href="#/">Back to today's squeezes</a></p>`;
  const a = c.analysis, m = c.meta;
  const j = state.jupiter[id];
  let jHtml = '<p class="muted">Loading Jupiter quote…</p>';
  if (j) {
    if (j.error) jHtml = `<p class="muted">${esc(j.error)}</p>`;
    else if (j.quote) {
      const out = humanAmount(j.quote.outAmount, j.quote.outDecimals);
      const impact = j.quote.priceImpactPct != null ? (parseFloat(j.quote.priceImpactPct) * 100).toFixed(3) : '—';
      jHtml = `<p><strong>0.1 SOL → ${out != null ? out.toLocaleString('en-US', { maximumFractionDigits: 4 }) + ' ' + esc(j.quote.outSymbol || '') : j.quote.outAmount + ' (raw units)'}</strong>
        · price impact ${impact}% · via Jupiter (read-only preview)</p>
        ${j.quote.fallback ? '<p class="muted">This coin has no Solana contract listed on CoinGecko, so the preview shows SOL → USDC instead.</p>' : ''}
        <p class="muted">No swap happens here. This is a price preview only — TailSqueeze never signs or sends a transaction.</p>`;
    }
  }
  return `
  <p><a href="#/${state.lastTab === 'squeezes' ? '' : state.lastTab}">&larr; Back to ${state.lastTab === 'stocks' ? 'Stocks' : state.lastTab === 'fresh' ? 'Fresh' : 'today\'s squeezes'}</a></p>
  <section class="detail">
    <div class="coin-id">
      ${m.image ? `<img class="coin-img big" src="${esc(m.image)}" alt="" onerror="this.style.display='none'">` : ''}
      <div><h1>${esc(m.name)} <span class="coin-sym">${esc(m.symbol)}</span></h1>
      <div class="state-row"><span class="state-badge state-${a.state}">${E.stateLabel(a.state)}</span>${sourceBadge(c.source)}${c.tab === 'stocks' ? '<span class="badge">Tokenised stock · Solana</span>' : ''}</div></div>
    </div>
    <div class="price-row big"><span class="price">${E.fmtPrice(a.price)}</span>${changeHtml(m.price_change_percentage_24h)}</div>
    <p class="blurb">${esc(E.stateBlurb(a))}</p>
    <canvas id="chart" width="860" height="300" aria-label="Price chart with Bollinger bands"></canvas>
    <p class="muted">4-hour candles, last 30 days. The two grey lines are the range the price has been stuck inside — a close outside them is the breakout.</p>
    <h2>Your plan on a $100 play pot</h2>
    <div class="plan-grid">
      <div class="plan"><h3>If it goes up</h3>
        <dl><dt>Entry</dt><dd>${E.fmtPrice(a.plan.long.entry)}</dd><dt>Get out if wrong</dt><dd>${E.fmtPrice(a.plan.long.stop)}</dd><dt>Take profit if right</dt><dd>${E.fmtPrice(a.plan.long.target)}</dd></dl>
        <button class="btn btn-primary" data-trade="${esc(m.id)}" data-dir="up">Paper trade up — risk $1</button></div>
      <div class="plan"><h3>If it goes down</h3>
        <dl><dt>Entry</dt><dd>${E.fmtPrice(a.plan.short.entry)}</dd><dt>Get out if wrong</dt><dd>${E.fmtPrice(a.plan.short.stop)}</dd><dt>Take profit if right</dt><dd>${E.fmtPrice(a.plan.short.target)}</dd></dl>
        <button class="btn btn-primary" data-trade="${esc(m.id)}" data-dir="down">Paper trade down — risk $1</button></div>
    </div>
    <h2>Swap preview on Solana (Jupiter)</h2>
    ${jHtml}
    <p class="muted">Solana contract: ${j && j.mint ? `<code>${esc(j.mint.slice(0, 8))}…${esc(j.mint.slice(-4))}</code> (from CoinGecko)` : 'not listed on CoinGecko for this coin'}</p>
  </section>`;
}

function renderTrades() {
  const r = trackRecord();
  const openRows = state.paper.open.map((t) => {
    const c = state.coins.get(t.coinId);
    const price = c && c.meta.current_price != null ? c.meta.current_price : null;
    return `<tr><td>${esc(t.name)}${t.ai ? ' <span class="leader-badge">AI</span>' : ''}</td><td>${t.direction === 'up' ? 'Up' : 'Down'}</td>
      <td>${E.fmtPrice(t.entry)}</td><td>${price != null ? E.fmtPrice(price) : '—'}</td>
      <td>${E.fmtPrice(t.stop)}</td><td>${E.fmtPrice(t.target)}</td>
      <td><button class="btn btn-ghost" data-close-trade="${esc(t.id)}">Close now</button></td></tr>`;
  }).join('');
  const closedRows = state.paper.closed.map((t) => `
    <tr><td>${esc(t.name)}${t.ai ? ' <span class="leader-badge">AI</span>' : ''}</td><td>${t.direction === 'up' ? 'Up' : 'Down'}</td>
    <td>${t.closeReason === 'target' ? 'Hit target' : t.closeReason === 'stop' ? 'Hit stop' : 'Closed by hand'}</td>
    <td class="${t.r > 0 ? 'win' : 'lose'}">${t.r > 0 ? '+' : ''}${t.r}R (${t.pnlUsd > 0 ? '+' : ''}$${t.pnlUsd.toFixed(2)})</td></tr>`).join('');
  return `
  <h1>My paper trades</h1>
  <p class="lede">Play money only. Every trade risks $1 of your $100 pot. Targets and stops are checked automatically against live CoinGecko prices.</p>
  <div class="stats">
    <div class="stat"><span>Play pot</span><strong>$${r.pot.toFixed(2)}</strong></div>
    <div class="stat"><span>Closed trades</span><strong>${r.trades}</strong></div>
    <div class="stat"><span>Wins / losses</span><strong>${r.wins} / ${r.losses}</strong></div>
    <div class="stat"><span>Win rate</span><strong>${r.winRate == null ? '—' : r.winRate.toFixed(0) + '%'}</strong></div>
    <div class="stat"><span>Total</span><strong class="${r.totalR >= 0 ? 'win' : 'lose'}">${r.totalR > 0 ? '+' : ''}${r.totalR}R</strong></div>
  </div>
  <h2>Open (${state.paper.open.length})</h2>
  ${state.paper.open.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Bet</th><th>Entry</th><th>Now</th><th>Stop</th><th>Target</th><th></th></tr></thead><tbody>${openRows}</tbody></table>` : '<p class="muted">Nothing open. Pick a coin on the home page and paper-trade it.</p>'}
  <h2>Closed (${state.paper.closed.length})</h2>
  ${state.paper.closed.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Bet</th><th>How it ended</th><th>Result</th></tr></thead><tbody>${closedRows}</tbody></table>` : '<p class="muted">No closed trades yet.</p>'}
  <p><button class="btn btn-ghost" id="reset-pot">Reset pot to $100 (clears history)</button></p>`;
}

function renderHow() {
  return `
  <h1>How it works — in 3 steps</h1>
  <ol class="steps">
    <li><strong>We watch for quiet coins.</strong> Every hour we check the 250 biggest coins plus what's trending, using CoinGecko prices. When a coin's price range shrinks to one of the tightest in the last month, we call it <em>Coiling</em>. Quiet spells like this are usually followed by a big move.</li>
    <li><strong>You get a plain plan.</strong> Each card tells you the entry price, the price where you get out if you're wrong, and the price where you take profit if you're right. On a $100 play pot you risk $1 per trade: wrong costs about $1, right makes about $2.</li>
    <li><strong>You paper-trade — never with real money.</strong> Tap "Paper trade this" and we track it against live prices. If it hits your target or your stop, it closes itself and goes on your public track record. Connect Phantom (optional) to tie your watchlist and trades to your wallet; without it, they're saved on this device only.</li>
  </ol>
  <h2>What is a "squeeze", in one sentence?</h2>
  <p>Imagine a spring being pressed down: the price moves less and less for days, the spring gets tighter, and then it jumps — the jump is the breakout we trade.</p>
  <h2>What TailSqueeze does NOT do</h2>
  <ul>
    <li>No real trading, no real money, no leverage. The backtest that inspired this used 1x only.</li>
    <li>No promises. The backtest edge is thin (+0.13R per trade) and it mostly earned in a selloff — see the Proof page.</li>
    <li>No financial advice. This is a hackathon demo and a learning tool.</li>
  </ul>
  <h2>AI Mode — let the app pick, then watch the race</h2>
  <ol class="steps">
    <li><strong>Turn AI Mode on</strong> (on the Squeezes page). It stays on in this browser until you turn it off.</li>
    <li><strong>Tap “Run all best trades”.</strong> It shows you the 5 tightest Ready squeezes first — entry, stop and target for each — and only places them when you confirm. Each risks $1 of your $100 play pot.</li>
    <li><strong>Watch the Arena.</strong> The same live coins run through every strategy and interval you switched on (see the Strategies page), each with its own $1,000 pot — $10 risked per trade, win +$20, lose −$10. The leaderboard shows which one is actually winning on live prices. A strategy only gets called a leader when it is at least 2R ahead with at least 5 closed trades — and even then it is only a candidate for more paper testing, never a signal to trade for real.</li>
  </ol>`;
}

function renderProof() {
  return `
  <h1>Proof — the backtest, honestly</h1>
  <p class="lede">No strategy in this app wins 60% of its trades and makes money.
  We ran 16 high win-rate candidates and 18 short-interval combinations looking for one —
  and the honest answer is that there is not one to show you. Here is what we found instead.</p>

  <div class="proof-callout"><strong>The high win-rate trap, shown live.</strong>
  A 70.5% win rate can still lose money. Bollinger squeeze with a tiny 0.5R target won
  70.5% of its trades (644 trades, 1h) and lost <strong>−16.9R, profit factor 0.91</strong>.
  Small wins, full-stop losses: the breakeven win rate at a 0.5R target is 66.7% before fees
  and about 70% after, so the strategy lands just under it and bleeds about −0.03R per trade.
  A 65% win rate that loses money is worse than a 40% win rate that makes money — it feels
  good and empties the account slowly.</div>

  <h2>1. The high win-rate run — 0 of 32 pass</h2>
  <p>8 strategy families × 2 payoffs (TP 0.5R / TP 1.0R) × 2 timeframes (1h / 4h), Binance
  public candles, 2026-06-05 → 2026-12-02 (180 days, HYPE from Sep 24), BTC/ETH/SOL/LINK/HYPE/SUI,
  1% risk per trade, 0.05% fee per leg, 1x. The bar, set before the run: win rate ≥ 60% AND
  total &gt; 0R AND profit factor ≥ 1.15 AND ≥ 30 trades. <strong>None of the 32 passed.</strong></p>
  <table class="tbl"><thead><tr><th>Candidate</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Per trade</th><th>Profit factor</th><th>Verdict</th></tr></thead><tbody>
    <tr><td><strong>Bollinger squeeze, TP 0.5R (1h)</strong></td><td>644</td><td><strong>70.5%</strong></td><td><strong>−16.9R</strong></td><td>−0.03R</td><td>0.91</td><td class="lose">Wins most, still loses</td></tr>
    <tr><td><strong>BB fade, TP 1.0R (4h)</strong></td><td>314</td><td>56.1%</td><td><strong>+11.0R</strong></td><td>+0.04R</td><td>1.08</td><td class="lose">Closest near-miss — fails the bar</td></tr>
    <tr><td><strong>Bollinger squeeze, TP 1.0R (1h)</strong></td><td>549</td><td>55.0%</td><td><strong>+3.4R</strong></td><td>+0.01R</td><td>1.01</td><td class="lose">Closest near-miss — fails the bar</td></tr>
    <tr><td>BB fade, TP 0.5R (1h)</td><td>1,399</td><td>64.5%</td><td>−123.2R</td><td>−0.09R</td><td>0.75</td><td class="lose">Fails</td></tr>
    <tr><td>RSI bounce, TP 0.5R (1h)</td><td>1,815</td><td>66.3%</td><td>−124.3R</td><td>−0.07R</td><td>0.79</td><td class="lose">Fails</td></tr>
    <tr><td>EMA pullback, TP 0.5R (1h)</td><td>2,121</td><td>64.9%</td><td>−232.9R</td><td>−0.11R</td><td>0.62</td><td class="lose">Fails</td></tr>
    <tr><td>EMA scalp, TP 0.5R (1h)</td><td>5,178</td><td>64.5%</td><td>−579.9R</td><td>−0.11R</td><td>0.63</td><td class="lose">Fails — worst of the run</td></tr>
  </tbody></table>
  <p>At TP 0.5R, six families cleared 60% at 1h — and all six lost money (profit factor 0.62–0.91).
  It is not only the fees: fee-free, BB fade 0.5R 1h is still −20.6R and EMA scalp 0.5R 1h is −108.9R.
  The one exception proves the point the other way: Bollinger squeeze 0.5R 1h is +33.9R / PF 1.20 / 70.7% win
  <em>fee-free</em> — it passes all four bars gross — but with the 0.10% round-trip fee it is −16.9R / PF 0.91.
  The edge is real but smaller than the fee on 1h-sized moves. 4h is uniformly less bad than 1h
  (losses per trade shrink from −0.07…−0.11R to −0.01…−0.05R) because bigger moves make the fixed fee
  a smaller fraction of the trade. VWAP was the worst family — even at 0.5R it only won 54–55%.</p>

  <h2>2. The honest winners and near-misses</h2>
  <table class="tbl"><thead><tr><th>Strategy</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Per trade</th><th>Profit factor</th></tr></thead><tbody>
    <tr><td><strong>Bollinger squeeze breakout, TP 2R (1h, lab window 27 May – 23 Nov 2026)</strong></td><td>452</td><td>40.5%</td><td><strong>+57.0R</strong></td><td>+0.13R</td><td>1.20</td></tr>
    <tr><td>Bollinger squeeze breakout, TP 2R (1h, same Jun–Dec window)</td><td>—</td><td>—</td><td><strong>+3.5R</strong></td><td>—</td><td>—</td></tr>
    <tr><td>BB fade, TP 1.0R (4h)</td><td>314</td><td>56.1%</td><td>+11.0R</td><td>+0.04R</td><td>1.08</td></tr>
    <tr><td>Bollinger squeeze, TP 1.0R (1h)</td><td>549</td><td>55.0%</td><td>+3.4R</td><td>+0.01R</td><td>1.01</td></tr>
    <tr><td>Donchian breakout (20, 1h)</td><td>779</td><td>35.7%</td><td>−0.6R</td><td>0.00R</td><td>0.99</td></tr>
    <tr><td>EMA trend (20/50, 1h)</td><td>1,341</td><td>34.9%</td><td>−21.3R</td><td>−0.02R</td><td>0.97</td></tr>
    <tr><td>RSI mean reversion (14, 1h)</td><td>1,462</td><td>50.9%</td><td>−108.4R</td><td>−0.07R</td><td>0.84</td></tr>
    <tr><td>MACD momentum (12, 26, 9, 1h)</td><td>1,098</td><td>29.5%</td><td>−136.6R</td><td>−0.12R</td><td>0.76</td></tr>
  </tbody></table>
  <p>Only the squeeze won in the lab window — and even that edge faded to +3.5R in the Jun–Dec window.
  The two near-misses (BB fade 4h, +11.0R; BB squeeze 1.0R, +3.4R) are the most a rule-based strategy
  honestly gives in this window: 55–56% wins, and only with a 1:1 payoff. Two single-coin cells passed
  the bar on their own (SUI, BB fade 1.0R 4h: 60 trades, 65.0%, +11.7R, PF 1.53) — 3 cells out of 36,
  treated as noise, not as proven strategies.</p>

  <h2>3. Short intervals — 0 of 18 pass</h2>
  <p>1m, 5m and 15m were backtested on the same 180-day window before they were offered in the Strategies
  menu — all six strategies, all six coins, fees in. <strong>None of the 18 combinations passed.</strong>
  Bollinger at 15m lost 213.9R; at 1m it lost 3,273.8R across 32,422 trades. EMA at 1m lost 11,322.3R.
  The closest thing to a pass was Range bounce at 15m: +0.3R, profit factor exactly 1.00 — a coin flip.
  And it is not only the fees: with fees removed, profit factors were 0.94–1.01, so there is no underlying
  edge for fees to kill. Short intervals stay switched off in the menu, with their failing numbers shown.
  Full table: strategy_lab/results_short_tf.md.</p>

  <h2>4. What a genuine 60%+ winner would need</h2>
  <ul>
    <li><strong>Lower fees.</strong> Bollinger squeeze 0.5R already passes fee-free (+33.9R, PF 1.20, 70.7% win) — a maker or zero-fee venue would turn the trap into a winner. On a normal 0.10% round trip, it loses.</li>
    <li><strong>Wider targets on 4h+.</strong> Bigger moves make the fixed fee a smaller fraction of the trade — that is why 4h loses less per trade than 1h across the board.</li>
    <li><strong>A genuinely different edge.</strong> 8 price-pattern families × 2 payoffs × 2 timeframes all fail, so the 9th price pattern is unlikely to be the one. Order flow, funding, or on-chain data would be a different edge — not another moving-average variant.</li>
    <li><strong>No grid-searching this window.</strong> Hunting parameters until one passes would be overfitting, and the lab already showed tuned sets fail out of sample (−7.7R, −0.3R). Nothing here was tuned to pass.</li>
  </ul>

  <h2>The caveats (read these before trusting it)</h2>
  <ul>
    <li><strong>Thin edge:</strong> +0.13R per trade in the lab window. Fees or slippage could eat much of it. The backtest modelled 0.05% fees but no slippage and no funding rates.</li>
    <li><strong>Selloff-regime edge:</strong> walk-forward out-of-sample was +33.2R over 293 trades (+0.11R, profit factor 1.19) — but <em>all</em> of it came from the selloff fold (+37.5R). In the rally fold it lost −9.0R; in the grind it made +4.6R. Expect it to earn in volatile/down markets and bleed slowly in calm/up markets.</li>
    <li><strong>Narrow pocket:</strong> the edge lives at Bollinger 20 and a 1.5x ATR stop. Changing the period to 15 or 25, or the stop to 2.0x ATR, flips the backtest negative.</li>
    <li><strong>One window:</strong> a single 180-day window, dominated by the Oct–Nov 2026 selloff. A second, calmer window would be needed to confirm the regime read.</li>
    <li><strong>Different timeframe live:</strong> the backtest used 1-hour candles; this app scans 4-hour CoinGecko candles (free /ohlc gives 180 of them over 30 days). Same formula, different clock — the live numbers are not the backtest numbers.</li>
    <li><strong>Leverage multiplies the pain too:</strong> at 3x the same strategy made +171R but with a 33.5% max fall; at 5x, +285R with a 50.1% fall. This app stays at 1x.</li>
  </ul>
  <p class="muted">Sources in the repo: strategy_lab/results.md and walkforward.md (lab), results_high_winrate.md (the 60%+ run) and results_short_tf.md (short intervals). The live app's own paper-trade record is on the My paper trades page — that is the forward test.</p>
  <h2>AI Mode — what it tests</h2>
  <p>AI Mode does not claim to know the winner. It runs the same live coins through every switched-on strategy and interval, each with its own $1,000 paper pot and the same $10 risk / 1.5x stop / 2x target sizing, and keeps score on the Arena page. In the backtest only Bollinger at 1H won (+57.0R); RSI (−108.4R) and MACD (−136.6R) lost badly. The Arena exists to find out whether that holds up on live prices — with play money, at 1x, and with no path to a real trade anywhere in the app.</p>`;
}

function walletHtml() {
  if (!state.wallet) {
    return `<button class="btn btn-ghost" id="connect-btn">Connect Phantom</button>
      <button class="btn btn-ghost" id="demo-btn">Try demo mode</button>`;
  }
  const label = state.wallet.source === 'demo'
    ? 'Demo wallet ' + truncAddr(state.wallet.address)
    : 'Phantom ' + truncAddr(state.wallet.address);
  return `<span class="wallet-chip">${esc(label)}</span>
    <button class="btn btn-ghost" id="disconnect-btn">Disconnect</button>`;
}

/* ------------------------------------------------------------------ */
/* chart (plain canvas, no library)                                    */
/* ------------------------------------------------------------------ */
function drawChart() {
  const canvas = $('#chart');
  if (!canvas) return;
  const m = location.hash.match(/^#\/coin\/(.+)$/);
  if (!m) return;
  const c = state.coins.get(decodeURIComponent(m[1]));
  if (!c || !c.analysis) return;
  const bands = c.analysis.bands;
  const ctx = canvas.getContext('2d');
  const W = canvas.width, H = canvas.height, pad = 36;
  ctx.clearRect(0, 0, W, H);
  let lo = Infinity, hi = -Infinity;
  for (const b of bands) { lo = Math.min(lo, b.lower); hi = Math.max(hi, b.upper); }
  const x = (i) => pad + (i * (W - 2 * pad)) / Math.max(1, bands.length - 1);
  const y = (v) => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
  ctx.strokeStyle = '#A8A29E'; ctx.lineWidth = 1;
  for (const key of ['upper', 'lower']) {
    ctx.beginPath();
    bands.forEach((b, i) => { i ? ctx.lineTo(x(i), y(b[key])) : ctx.moveTo(x(i), y(b[key])); });
    ctx.stroke();
  }
  ctx.strokeStyle = '#2DD4BF'; ctx.lineWidth = 2;
  ctx.beginPath();
  bands.forEach((b, i) => { i ? ctx.lineTo(x(i), y(b.close)) : ctx.moveTo(x(i), y(b.close)); });
  ctx.stroke();
  ctx.fillStyle = '#A8A29E'; ctx.font = '12px system-ui';
  ctx.fillText(E.fmtPrice(hi), 4, 14);
  ctx.fillText(E.fmtPrice(lo), 4, H - 6);
}

/* ------------------------------------------------------------------ */
/* modal (paper-trade confirm + settings)                              */
/* ------------------------------------------------------------------ */
function showTradeModal(coinId, direction) {
  const c = state.coins.get(coinId);
  if (!c) return;
  const a = c.analysis;
  const side = direction === 'down' ? a.plan.short : a.plan.long;
  const word = direction === 'down' ? 'down' : 'up';
  $('#modal-title').textContent = `Paper trade ${c.meta.name} ${word}`;
  $('#modal-body').innerHTML = `
    <p>You are betting <strong>${word}</strong> with play money. This is not a real trade.</p>
    <dl>
      <dt>Entry price</dt><dd>${E.fmtPrice(side.entry)}</dd>
      <dt>If wrong, you get out at</dt><dd>${E.fmtPrice(side.stop)} — you lose about <strong>$1.00</strong></dd>
      <dt>If right, you take profit at</dt><dd>${E.fmtPrice(side.target)} — you make about <strong>$2.00</strong></dd>
      <dt>Size</dt><dd>${side.sizeCoins.toFixed(6)} ${esc(c.meta.symbol)} (about ${E.fmtUsd(side.positionUsd)} of coin)</dd>
    </dl>
    <p class="muted">Your play pot: $${state.paper.pot.toFixed(2)}. The trade closes itself when the live price hits your stop or target.</p>`;
  $('#modal-confirm').onclick = () => {
    const res = openPaperTrade(coinId, direction);
    closeModal();
    if (!res.ok) alert(res.error);
    else location.hash = '#/trades';
  };
  $('#modal').classList.add('open');
}

function showSettings() {
  $('#modal-title').textContent = 'Settings';
  $('#modal-body').innerHTML = `
    <p>CoinGecko works without a key (free tier, ~10–30 calls/min). If you have a free
    CoinGecko <em>Analyst</em> key from the hackathon, paste it here for faster scans.
    It is stored in <strong>this browser only</strong> and sent only to CoinGecko.
    Analyst/Pro keys are sent to pro-api.coingecko.com; demo keys to api.coingecko.com.</p>
    <label>CoinGecko API key <input id="apikey" type="password" value="${esc(state.settings.apiKey)}" placeholder="CG-... (optional)" autocomplete="off"></label>
    <label>Key type
      <select id="keykind">
        <option value="demo" ${state.settings.keyKind === 'demo' ? 'selected' : ''}>Demo / free key</option>
        <option value="pro" ${state.settings.keyKind === 'pro' ? 'selected' : ''}>Pro key</option>
      </select></label>
    <p><button class="btn btn-ghost" id="clear-cache">Clear cached CoinGecko data</button></p>`;
  $('#modal-confirm').textContent = 'Save';
  $('#modal-confirm').onclick = () => {
    state.settings.apiKey = ($('#apikey') || {}).value || '';
    state.settings.keyKind = ($('#keykind') || {}).value || 'demo';
    storeSet('ts_settings', state.settings);
    closeModal();
    $('#modal-confirm').textContent = 'Confirm paper trade';
    render();
  };
  $('#modal').classList.add('open');
}

function closeModal() {
  $('#modal').classList.remove('open');
  $('#modal-confirm').textContent = 'Confirm paper trade';
}

/* ------------------------------------------------------------------ */
/* router + events                                                     */
/* ------------------------------------------------------------------ */
function render() {
  const app = $('#app');
  const hash = location.hash || '#/';
  $('#wallet-area').innerHTML = walletHtml();
  const themeBtn = $('#theme-btn');
  if (themeBtn) themeBtn.textContent = (document.documentElement.dataset.theme === 'dark' ? '☀ Light' : '◐ Dark') + ' theme';
  app.classList.toggle('dash', hash === '#/' || hash === '');
  if (hash.startsWith('#/coin/')) {
    app.innerHTML = renderCoin(decodeURIComponent(hash.slice(7)));
    drawChart();
    const id = decodeURIComponent(hash.slice(7));
    // loadJupiterFor() marks the entry synchronously, so a re-render
    // never re-triggers the load (avoids a render -> load -> render loop).
    if (!state.jupiter[id]) loadJupiterFor(id).then(() => { if (location.hash === '#/coin/' + encodeURIComponent(id)) render(); });
  } else if (hash === '#/stocks') {
    state.lastTab = 'stocks';
    app.innerHTML = renderHome('stocks');
    if (!state.stocksScan.started) runStockScan();
  } else if (hash === '#/fresh') {
    state.lastTab = 'fresh';
    app.innerHTML = renderFresh();
    ensureFreshLive();
  } else if (hash === '#/trades') app.innerHTML = renderTrades();
  else if (hash === '#/arena') app.innerHTML = renderArena();
  else if (hash === '#/strategies') app.innerHTML = renderStrategies();
  else if (hash === '#/how') app.innerHTML = renderHow();
  else if (hash === '#/proof') app.innerHTML = renderProof();
  else { state.lastTab = 'squeezes'; app.innerHTML = renderHome('squeezes'); drawDashboardChart(); }
  const search = $('#search');
  if (search) {
    search.addEventListener('input', (e) => { state.query = e.target.value; render(); const s = $('#search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); });
  }
}

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-filter],[data-trade],[data-watch],[data-close-trade],[data-recheck-pool],[data-recheck-coin],#scan-btn,#scan-stocks-btn,#connect-btn,#demo-btn,#disconnect-btn,#reset-pot,#reset-arena,#ai-toggle-btn,#ai-run-btn,#settings-btn,#modal-close,#theme-btn');
  if (!t) return;
  if (t.id === 'theme-btn') {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    try { localStorage.setItem('ts_theme', next); } catch (_) { /* private mode */ }
    render();
    return;
  }
  if (t.dataset.filter) { state.filter = t.dataset.filter; render(); }
  else if (t.dataset.recheckPool) {
    const pool = state.fresh.pools.find((p) => p.mint === t.dataset.recheckPool);
    if (pool) recheckFreshPool(pool);
  } else if (t.dataset.recheckCoin) {
    const coin = state.fresh.coins.find((c) => c.id === t.dataset.recheckCoin);
    if (coin) recheckFreshCoin(coin);
  }
  else if (t.dataset.trade) showTradeModal(t.dataset.trade, t.dataset.dir || 'up');
  else if (t.dataset.watch) {
    const id = t.dataset.watch;
    if (state.watchlist.has(id)) state.watchlist.delete(id); else state.watchlist.add(id);
    savePaper(); render();
  } else if (t.dataset.closeTrade) {
    const trade = state.paper.open.find((x) => x.id === t.dataset.closeTrade);
    if (trade) {
      const c = state.coins.get(trade.coinId);
      const price = c && c.meta.current_price != null ? c.meta.current_price : trade.entry;
      closePaperTrade(trade, price, 'manual');
      render();
    }
  } else if (t.id === 'scan-btn') runLiveScan();
  else if (t.id === 'scan-stocks-btn') runStockScan();
  else if (t.id === 'connect-btn') {
    t.textContent = 'Connecting…';
    const res = await connectWallet();
    if (!res.ok) alert(res.error + '\n\nTip: use "Try demo mode" to explore paper trading without a wallet.');
    render();
  } else if (t.id === 'demo-btn') { connectDemo(); render(); }
  else if (t.id === 'disconnect-btn') disconnectWallet();
  else if (t.id === 'reset-pot') { if (confirm('Reset your play pot to $100 and clear all paper-trade history?')) resetPaperPot(); }
  else if (t.id === 'reset-arena') { if (confirm('Reset the Arena? All strategy x interval pots go back to $1,000 and their history is cleared.')) resetArena(); }
  else if (t.id === 'ai-toggle-btn') {
    state.ai.enabled = !state.ai.enabled;
    storeSet('ts_ai_mode', state.ai.enabled);
    if (state.ai.enabled) arenaSignalCheck();
    render();
  } else if (t.id === 'ai-run-btn') showAiConfirm();
  else if (t.id === 'settings-btn') showSettings();
  else if (t.id === 'modal-close') closeModal();
});
document.addEventListener('change', (e) => {
  const t = e.target.closest('[data-menu-toggle]');
  if (!t) return;
  state.menu[t.dataset.menuToggle] = t.checked;
  saveMenu();
});
document.addEventListener('click', (e) => {
  if (e.target.id === 'clear-cache') {
    Object.keys(localStorage).filter((k) => k.startsWith('ts_ohlc_') || k.startsWith('ts_cache_') || k.startsWith('ts_detail_')).forEach((k) => localStorage.removeItem(k));
    alert('Cached CoinGecko data cleared. Next scan fetches fresh data.');
  }
});
window.addEventListener('hashchange', render);

async function init() {
  if (window.TAILSQUEEZE_API_KEY) {
    state.settings.apiKey = window.TAILSQUEEZE_API_KEY;
    state.settings.keyKind = 'demo';
  }
  render();
  await loadSampleSnapshot(); // instant, real CoinGecko data from Dec 2
  render();
  // Build order: squeezes first, then stocks in the background.
  // Fresh is snapshot-first; its live flag re-checks run on tab open.
  await runLiveScan();
  if (state.ai.enabled) arenaSignalCheck();
  runStockScan();
  setInterval(refreshPrices, CFG.scan.priceRefreshMs);
  // v3 dashboard: whale tape (Binance + GeckoTerminal, real trades only)
  // and a 1-second session clock that updates in place, no re-render.
  pollWhaleTape();
  setInterval(pollWhaleTape, CFG.whaleTape.pollMs);
  setInterval(() => {
    const el = $('#dash-clock');
    if (el) el.textContent = fmtClock(nowMs() - state.dash.sessionStart);
  }, 1000);
}
document.addEventListener('DOMContentLoaded', init);
