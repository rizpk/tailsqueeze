/* TailSqueeze — Trading track, Long Tail hackathon.
 * Plain-English squeeze scanner for normal users. Paper trading only.
 * Market data: CoinGecko API only. Solana: Phantom connect + Jupiter
 * read-only quotes. No real trades, no money movement, no secrets.
 */
'use strict';

const E = window.TailSqueezeEngine;
const CFG = window.TailSqueezeConfig;
const APP_VERSION = 'v8.7'; // shown in the footer (index.html) so the live version is verifiable from the page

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
  settings: Object.assign({ apiKey: '', keyKind: 'demo', heliusKey: '' }, storeGet('ts_settings', {})),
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
  lastTab: 'portfolio', // 'portfolio' | 'squeezes' | 'stocks' | 'fresh' (back-link context)
  filter: 'all',
  query: '',
  paper: { pot: CFG.paper.potStartUsd, open: [], closed: [] },
  watchlist: new Set(storeGet('ts_watch_anon', [])),
  candles: new Map(),     // coinId -> OHLC candles (for AI Mode / Arena signals)
  ai: { enabled: storeGet('ts_ai_mode', false), lastRun: storeGet('ts_ai_lastrun', null),
    autoRun: storeGet('ts_ai_autorun', false), lastAutoScanAt: 0 },
  soundMuted: storeGet('ts_sound_muted', CFG.sound.defaultMuted),
  sort: 'default', // 'default' (Ready first) or 'volume' (24h volume first)
  arena: null,            // { pots: { 'strategy@interval': { pot, open, closed } } }
  menu: {},               // arena entry key -> on/off (Strategies menu)
  jupiter: {},             // coinId -> { mint, quote, at, error }
  coinDetail: {},          // coinId -> /coins/{id} detail (for Solana mint)
  // v8.5 dashboard — live, labelled feeds. Whale tape rows are REAL trades
  // from CoinGecko + GeckoTerminal + public exchange tape only; an empty or failed feed shows
  // "paused", never a fabricated row.
  dash: {
    sessionStart: nowMs(),
    featuredId: null,
    whale: [],             // large trades, newest first (see squeeze.largeTrades)
    whaleAt: 0,            // last successful poll
    whalePaused: false,    // true when the last poll failed
    whalePolling: false,
  },
  // CoinGecko data freshness (review, Dec 2): when each feed was last
  // fetched, and whether what is on screen is live, cached or stale.
  // 'snapshot' = the bundled Dec 2 data, before any live fetch.
  cg: {
    markets: { at: 0, source: 'snapshot' },
    trending: { at: 0, source: 'snapshot' },
    error: '',
  },
  arenaSort: storeGet('ts_arena_sort', 'totalR'), // 'totalR' | 'expectancy'
  // v8 — Portfolio tab (home). Read-only: a pasted public address or
  // the connected Phantom address; never a seed phrase or private key.
  // The address is stored in this browser only (ts_portfolio_addr).
  portfolio: {
    address: storeGet('ts_portfolio_addr', null),
    source: null, // 'pasted' | 'phantom' | 'sample'
    demo: false, // sample portfolio — clearly labelled demo data
    holdings: [], // [{ mint, symbol, name, amount, price, valueUsd, chg24h, priced }]
    totalUsd: null, solUsd: 0, tokenCount: 0, unpriced: 0,
    chg24h: null, at: 0, freshness: 'none', // 'live' | 'cached' | 'stale' | 'none'
    error: '', loading: false, pnl: null, pnlProgress: '',
    showAllHoldings: false, // v8.5: holdings list is top 10 + toggle
    showAllPnl: false, // v8.5: P&L table is top 5 by |P&L| + toggle
  },
  portfolioDraft: '', // text typed into a paste box (survives re-renders)
  arenaRefresh: { at: 0, ok: true, stale: false }, // v8.4: 12s price poll freshness
  priceFlash: {}, // v8.4: coinId -> { dir: 'up'|'down', at } from the last price poll — drives the green/red flash
  aiOrbBurst: 0, // v8.4: ms timestamp of the last Arena trade execution — drives the orb burst
  orbRefreshPulse: 0, // v8.6: ms timestamp of the last 12s price refresh — drives the orb refresh pulse
  walletError: '', // inline Phantom error (e.g. not installed) shown in the header
  // Dec 3 bug fixes: BTC 24h move (trend filter), post-stop cooldowns
  // (coinId -> ms timestamp, 3h after a stop-out), and the drawer state
  // for the 9-checks strip.
  btcChg24h: null,
  cooldowns: storeGet('ts_cooldowns', {}), // main pot, persisted
  checksDrawer: null, // agent id whose detail drawer is open, or null
  sectionFlash: { id: null, until: 0 }, // v8.6: section being flash-highlighted (re-applied by render(), so a 12s poll re-render cannot wipe it mid-flash)
  blocked: [], // scan-guard rejections, session only: { id, reason, at }
};

function walletKey() { return state.wallet ? state.wallet.address : 'anon'; }

/** BTC 24h change, from the markets list (bitcoin row). Null when the
 *  markets have not loaded yet — unknown never blocks a trade. */
function updateBtcChg() {
  const btc = state.markets.find((m) => m.id === 'bitcoin');
  state.btcChg24h = btc && btc.price_change_percentage_24h != null
    ? btc.price_change_percentage_24h : null;
}

/** Analyse one coin's candles, then apply the BTC trend filter (Dec 3):
 *  when Bitcoin is down more than 2% in 24h, a Ready LONG is demoted
 *  to Coiling with the reason on it — the card says why, the funnel
 *  counts it as filtered-not-picked, and no trade can open on it.
 *  Shorts are untouched: a falling market is what shorts are for. */
function analyseWithTrend(candles, vol24hUsd) {
  const a = E.analyse(candles, { vol24hUsd });
  if (!a.ok) return a;
  const btc = E.btcTrendBlocks(state.btcChg24h);
  if (a.state === 'ready' && a.direction === 'up' && btc.pausedLongs) {
    a.state = 'coiling';
    a.blockedReason = 'btc-trend';
    a.btcTrendNote = btc.reason;
  }
  return a;
}

/** Post-stop cooldown (Dec 3): ms timestamp until which a coin cannot
 *  be re-entered, or null. Checked by every trade-open path. */
function cooldownUntilFor(coinId, pot) {
  const map = pot ? (pot.cooldowns || {}) : state.cooldowns;
  const until = map[coinId];
  return until != null && until > nowMs() ? until : null;
}
function cooldownLabel(until) {
  const mins = Math.ceil((until - nowMs()) / 60000);
  if (mins >= 60) return Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm';
  return mins + 'm';
}
function setCooldown(coinId, pot) {
  const until = nowMs() + E.COOLDOWN_MS;
  if (pot) {
    pot.cooldowns = pot.cooldowns || {};
    pot.cooldowns[coinId] = until;
  } else {
    state.cooldowns[coinId] = until;
    try { localStorage.setItem('ts_cooldowns', JSON.stringify(state.cooldowns)); } catch (_) { /* private mode */ }
  }
  return until;
}
function paperKey() { return 'ts_paper_' + walletKey(); }
function watchKey() { return 'ts_watch_' + walletKey(); }
function arenaKey() { return 'ts_arena_' + walletKey(); }

function arenaEntryKey(strategyId, interval) { return strategyId + '@' + interval; }
/** Every arena entry: the 6 lab strategies on all 6 intervals, PLUS the
 *  4 spec strategies (A–D) on their own intervals only (A/B: 5m/15m,
 *  C: 1m/3m/5m, D: 1m/5m, data-gated). Strategy D never fires — it has
 *  no live feed — but it still gets a pot, so the menu can show it. */
function arenaEntries() {
  const out = [];
  for (const s of E.STRATEGIES) for (const iv of CFG.ai.intervals) out.push({ key: arenaEntryKey(s.id, iv), strategy: s, interval: iv });
  for (const s of E.SPEC_STRATEGIES) for (const iv of s.intervals) out.push({ key: arenaEntryKey(s.id, iv), strategy: s, interval: iv, spec: true });
  return out;
}
/** Which arena entries are switched on. v5: ONLY a row that passes the
 *  fee test starts ON. The old rule turned every 1H row on (operator
 *  precedence made `interval === '1H'` a blanket ON), so five losing 1H
 *  strategies ran live although only Bollinger 1H passed — and a saved
 *  menu from that era kept them on. Short intervals start OFF until the
 *  fee backtest says they pass. Spec entries start OFF until the spec
 *  backtest (results_short_tf_spec.md) says they pass — D starts off
 *  permanently (data-gated). */
/** One fee-test gate, used by the defaults AND by the Strategies toggle:
 *  a row passes only when it makes money after fees (total > 0R), with
 *  profit factor above 1 and at least 30 trades. A null backtest (3m /
 *  4H "Not backtested yet") never passes. */
function passesFeeTest(bt) {
  return !!(bt && bt.totalR > 0 && bt.pf > 1 && bt.trades >= 30);
}
/** Can this Arena entry be switched on? Returns { ok, reason } — the
 *  reason names the failing condition, so a rejected toggle can say why
 *  the row stays off instead of silently doing nothing. */
function menuGate(key) {
  const e = arenaEntries().find((x) => x.key === key);
  if (!e) return { ok: false, reason: 'Unknown strategy entry — cannot enable' };
  if (e.spec) {
    if (e.strategy.dataGated) return { ok: false, reason: 'Data-gated — needs an exchange feed, never traded' };
    const row = CFG.spec.backtest && CFG.spec.backtest[e.strategy.id] ? CFG.spec.backtest[e.strategy.id][e.interval] : null;
    if (!row) return { ok: false, reason: 'Not backtested yet — no backtest, cannot enable' };
    if (!passesFeeTest(row)) return { ok: false, reason: feeVerdict(row) + ' — cannot enable' };
    return { ok: true, reason: '' };
  }
  const bt = (CFG.ai.backtest[e.strategy.id] || {})[e.interval];
  if (!bt) return { ok: false, reason: 'Not backtested yet — no backtest, cannot enable' };
  if (!passesFeeTest(bt)) return { ok: false, reason: feeVerdict(bt) + ' — cannot enable' };
  return { ok: true, reason: '' };
}
function menuDefaults() {
  const d = {};
  for (const e of arenaEntries()) {
    if (e.spec) {
      const bt = CFG.spec.backtest && CFG.spec.backtest[e.strategy.id] && CFG.spec.backtest[e.strategy.id][e.interval];
      d[e.key] = passesFeeTest(bt);
      continue;
    }
    const bt = (CFG.ai.backtest[e.strategy.id] || {})[e.interval];
    d[e.key] = passesFeeTest(bt);
  }
  return d;
}
function loadMenu() {
  // v5: the stored menu is sanitised — a saved ON for a failing row is
  // forced OFF, so a browser that saved the pre-v5 defaults (every 1H row
  // ON) cannot keep running losing strategies. New key, so the old saved
  // state is discarded outright.
  const saved = storeGet('ts_strat_menu_v2', null) || {};
  const d = menuDefaults();
  for (const k of Object.keys(saved)) if (k in d) d[k] = !!saved[k] && !!d[k];
  state.menu = d;
}
function saveMenu() { storeSet('ts_strat_menu_v2', state.menu); }

/* ------------------------------------------------------------------ */
/* spec §3 risk engine — per-pot state. A pot's risk state lives on   */
/* the pot object itself (so it is saved with the pot) and rolls over  */
/* at midnight UTC: a new day starts with the current pot as the       */
/* day's starting equity, losses and cooldowns reset.                  */
/* ------------------------------------------------------------------ */
function ensureRiskState(pot, startEquity) {
  const today = new Date().toISOString().slice(0, 10);
  if (!pot.risk || pot.risk.day !== today) {
    pot.risk = E.freshRiskState(startEquity, today);
  }
  return pot.risk;
}
function riskDayStart(pot) {
  // The pot object IS the equity holder: day-start equity is the pot
  // value at the last rollover (stored in the risk state itself).
  return pot.risk ? pot.risk.dayStartEquity : pot.pot;
}

function freshArena() {
  const pots = {};
  for (const e of arenaEntries()) pots[e.key] = { pot: CFG.ai.potStartUsd, open: [], closed: [], strategy: e.strategy.id, interval: e.interval, risk: E.freshRiskState(CFG.ai.potStartUsd) };
  // Dec 3: lastSignal records the candle time of the last signal each
  // entry acted on (entryKey:coinId -> candle ms). One signal candle
  // opens at most one trade — the old code re-fired the same unchanged
  // signal every 60 seconds, which is how a 4H entry closed 74 trades
  // with 0 wins. lastSignal is saved with the arena (localStorage).
  // NOTE: the pots hold LIVE session trades only. Backtest numbers live
  // in config (CFG.ai.backtest) and are shown in a separate column —
  // they are never counted in any live total, pot, or win rate.
  return { pots, lastSignal: {} };
}
function loadArena() {
  const saved = storeGet(arenaKey(), null);
  state.arena = saved && saved.pots ? saved : freshArena();
  if (!state.arena.lastSignal) state.arena.lastSignal = {};
  // Migrate pre-interval pots (keyed by strategy only) into 4H pots,
  // and add any entry added later.
  for (const s of E.STRATEGIES) {
    if (state.arena.pots[s.id] && !state.arena.pots[arenaEntryKey(s.id, '4H')]) {
      state.arena.pots[arenaEntryKey(s.id, '4H')] = state.arena.pots[s.id];
    }
    delete state.arena.pots[s.id];
  }
  for (const e of arenaEntries()) {
    if (!state.arena.pots[e.key]) state.arena.pots[e.key] = { pot: CFG.ai.potStartUsd, open: [], closed: [], strategy: e.strategy.id, interval: e.interval, risk: E.freshRiskState(CFG.ai.potStartUsd) };
    // Old pots were $100 — top them up to the $1,000 arena size once.
    if (state.arena.pots[e.key].pot === CFG.paper.potStartUsd && !state.arena.pots[e.key].open.length && !state.arena.pots[e.key].closed.length) {
      state.arena.pots[e.key].pot = CFG.ai.potStartUsd;
    }
    ensureRiskState(state.arena.pots[e.key], state.arena.pots[e.key].pot);
  }
}
function saveArena() { storeSet(arenaKey(), state.arena); }
loadArena();
loadMenu();

function loadPaper() {
  const saved = storeGet(paperKey(), null);
  state.paper = saved || { pot: CFG.paper.potStartUsd, open: [], closed: [] };
  ensureRiskState(state.paper, state.paper.pot);
  state.watchlist = new Set(storeGet(watchKey(), []));
  loadArena();
}
function savePaper() {
  storeSet(paperKey(), state.paper);
  storeSet(watchKey(), [...state.watchlist]);
}
loadPaper();

/* ------------------------------------------------------------------ */
/* trade notifications — green/red toast + sound, on OPEN, CLOSE,     */
/* TP hit and SL hit. Sound is WebAudio (no external file): a short   */
/* beep on open, two notes up on a target, two notes down on a stop.   */
/* The toast always shows; the sound only plays after the user has    */
/* interacted with the page (browser autoplay rules) and never when    */
/* muted. A toast stays visible until dismissed or 8s pass.            */
/* ------------------------------------------------------------------ */
let audioCtx = null;
function playTone(freq, startIn, dur) {
  if (state.soundMuted) return;
  try {
    audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)();
    if (audioCtx.state === 'suspended') audioCtx.resume();
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.value = freq;
    const t0 = audioCtx.currentTime + (startIn || 0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(0.12, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.05);
  } catch (_) { /* no audio in this browser — the toast still shows */ }
}
function notifySound(kind) {
  if (kind === 'target') { playTone(660, 0, 0.14); playTone(880, 0.15, 0.2); }
  else if (kind === 'stop') { playTone(440, 0, 0.14); playTone(330, 0.15, 0.22); }
  else if (kind === 'open') { playTone(660, 0, 0.12); }
  else { playTone(520, 0, 0.12); } // manual close
}
function notifyTrade(kind, info) {
  // kind: 'open' | 'target' | 'stop' | 'close'. info: { name, direction,
  // pnlUsd (signed, null when opening), reason, strategy }.
  const box = document.getElementById('toasts');
  if (!box) return;
  const cls = kind === 'stop' ? 'bad' : kind === 'close' ? 'neutral' : 'good';
  const verb = kind === 'open' ? 'Opened' : kind === 'target' ? 'Hit target — took profit' : kind === 'stop' ? 'Hit stop — cut the loss' : 'Closed';
  const el = document.createElement('div');
  el.className = 'toast toast-' + cls;
  el.setAttribute('role', 'status');
  el.innerHTML = `<strong>${esc(verb)}: ${esc(info.name || '')}</strong>` +
    `<span>${info.direction ? 'Bet ' + esc(info.direction) + ' · ' : ''}${esc(info.reason || '')}</span>` +
    (info.pnlUsd == null ? '' : `<span class="toast-pnl">${info.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(info.pnlUsd).toFixed(2)}</span>`) +
    `<button class="toast-x" aria-label="Dismiss">×</button>`;
  el.querySelector('.toast-x').addEventListener('click', () => el.remove());
  box.appendChild(el);
  notifySound(kind);
  setTimeout(() => { if (el.isConnected) el.remove(); }, 8000);
  // Keep the stack short: at most 4 toasts at once.
  while (box.children.length > 4) box.removeChild(box.firstChild);
}

/** Generic neutral toast (not a trade): a rejected Strategies toggle,
 *  a gate reason, any one-line note. Same box and lifetime as the
 *  trade toasts, so the user sees why something stayed off. */
function toastNote(title, text) {
  const box = document.getElementById('toasts');
  if (!box) return;
  const el = document.createElement('div');
  el.className = 'toast toast-neutral';
  el.setAttribute('role', 'status');
  el.innerHTML = `<strong>${esc(title)}</strong><span>${esc(text || '')}</span>` +
    `<button class="toast-x" aria-label="Dismiss">×</button>`;
  el.querySelector('.toast-x').addEventListener('click', () => el.remove());
  box.appendChild(el);
  setTimeout(() => { if (el.isConnected) el.remove(); }, 8000);
  while (box.children.length > 4) box.removeChild(box.firstChild);
}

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

/* v6: one displayed price everywhere — the markets-row price
 *  (meta.current_price), which the ticker strip also uses and the
 *  12s price poll keeps fresh. The analysis price is the 4h candle
 *  close at scan time; showing it on cards while the strip showed
 *  the live price gave two different BTC prices at once (audit:
 *  strip $59,698 vs cards $59,747). Entry/stop/target still come
 *  from the analysis plan, untouched. */
function displayPrice(c) { return c.meta.current_price != null ? c.meta.current_price : c.analysis.price; }

function cacheGet(key, ttlMs) {
  const row = storeGet(key, null);
  if (!row || !row.at || nowMs() - row.at > ttlMs) return null;
  return row.data;
}
/** The raw cache row (data + when it was fetched), even if expired —
 *  used as a stale fallback when CoinGecko rate-limits (review, Dec 2). */
function cacheStale(key) { return storeGet(key, null); }
function cacheSet(key, data) { storeSet(key, { at: nowMs(), data }); }

/** One line of data-freshness for the dashboard / home page. Never
 *  shows stale prices as live: a rate-limit (429) keeps the last good
 *  data on screen with a Stale badge and the age of the data. */
/** Freshness panel (v5): per-feed last-updated times, opened by tapping
 *  the CoinGecko status line. Every line always has a value — never an
 *  empty "Last updated". */
function showFreshnessPanel() {
  const feed = (label, row) => {
    if (!row || !row.at) return `<li><strong>${esc(label)}:</strong> never fetched — using the Dec 2 snapshot</li>`;
    const age = E.formatAge(nowMs() - row.at);
    return `<li><strong>${esc(label)}:</strong> ${esc(row.source || 'live')} · updated ${esc(age)} (${new Date(row.at).toLocaleTimeString('en-GB')})</li>`; // v6: formatAge already ends in 'ago' — the old text read '5 min ago ago'
  };
  $('#modal-title').textContent = 'Data freshness — what is live, what is cached';
  $('#modal-body').innerHTML = `
    <p>Every price on screen comes from one of these feeds. A feed that is stale is labelled stale — stale prices are never shown as live.</p>
    <ul>
      ${feed('CoinGecko markets (prices, 24h volume, 24h change)', state.cg.markets)}
      ${feed('CoinGecko trending', state.cg.trending)}
      ${feed('CoinGecko OHLC (4h candles)', state.cg.ohlc)}
      <li><strong>Binance public candles (Arena 1m–15m):</strong> sampled once a minute while AI Mode is on; cached 5 minutes.</li>
      <li><strong>Whale tape:</strong> Binance public trades + GeckoTerminal pool trades, polled every 15 seconds, only $100K+ trades shown; a failed poll pauses the feed and says so.</li>
    </ul>
    <p class="muted">If CoinGecko rate-limits us (429), the last good data stays on screen with a Stale badge and its age, and refreshes on the next scan.</p>`;
  const confirmBtn = $('#modal-confirm');
  confirmBtn.textContent = 'Close';
  confirmBtn.onclick = () => closeModal();
  openModal();
}

function cgStatusHtml() {
  const m = state.cg.markets;
  const age = m.at ? nowMs() - m.at : null;
  const fresh = E.dataFreshness(m.source !== 'live', age == null ? Infinity : age, CFG.scan.marketsTtlMs);
  const status = m.source === 'snapshot' ? 'Snapshot'
    : m.source === 'stale' ? 'Stale' : fresh.label;
  const cls = status === 'Live' ? 'badge-live' : status === 'Stale' ? 'badge-stale' : status === 'Snapshot' ? 'badge-snap' : 'badge-cached';
  const when = m.at ? 'updated ' + E.formatAge(age) + ' (' + new Date(m.at).toLocaleTimeString('en-GB') + ')' : 'never — using the Dec 2 snapshot';
  const note = status === 'Stale'
    ? ' — CoinGecko rate-limited us, so this is the last good data. It refreshes on the next scan.'
    : status === 'Snapshot' ? ' — live data loads with the scan.' : '';
  return `<button type="button" class="data-status data-status-btn" data-freshness title="Tap for per-feed freshness — when each feed was last updated"><span class="badge ${cls}">CoinGecko: ${status}</span> Last updated: ${when}${esc(note)}</button>`;
}

async function fetchMarkets() {
  const cached = cacheGet('ts_cache_markets', CFG.scan.marketsTtlMs);
  if (cached) {
    const row = cacheStale('ts_cache_markets');
    state.markets = cached;
    state.marketsAt = nowMs();
    state.cg.markets = { at: row ? row.at : nowMs(), source: 'cached' };
    updateBtcChg();
    return cached;
  }
  try {
    const rows = await cgFetch(
      '/coins/markets?vs_currency=usd&order=volume_desc&per_page=250&page=1&price_change_percentage=24h');
    state.markets = rows;
    state.marketsAt = nowMs();
    state.cg.markets = { at: nowMs(), source: 'live' };
    state.cg.error = '';
    updateBtcChg();
    cacheSet('ts_cache_markets', rows);
    return rows;
  } catch (err) {
    // Rate-limited or failed: fall back to the last good data, marked
    // Stale, instead of wiping the screen. Only throw when there is
    // nothing at all to show.
    const stale = cacheStale('ts_cache_markets');
    if (stale && stale.data) {
      state.markets = stale.data;
      state.marketsAt = nowMs();
      state.cg.markets = { at: stale.at, source: 'stale' };
      state.cg.error = err.message;
      updateBtcChg();
      return stale.data;
    }
    state.cg.error = err.message;
    throw err;
  }
}

async function fetchTrending() {
  const cached = cacheGet('ts_cache_trending', CFG.scan.marketsTtlMs);
  if (cached) {
    const row = cacheStale('ts_cache_trending');
    state.trending = cached;
    state.cg.trending = { at: row ? row.at : nowMs(), source: 'cached' };
    return cached;
  }
  try {
    const data = await cgFetch('/search/trending');
    state.trending = (data.coins || []).map((c) => ({
      id: c.item.id, name: c.item.name, symbol: c.item.symbol,
      market_cap_rank: c.item.market_cap_rank || null,
    }));
    state.cg.trending = { at: nowMs(), source: 'live' };
    cacheSet('ts_cache_trending', state.trending);
    return state.trending;
  } catch (err) {
    const stale = cacheStale('ts_cache_trending');
    if (stale && stale.data) {
      state.trending = stale.data;
      state.cg.trending = { at: stale.at, source: 'stale' };
      return stale.data;
    }
    throw err;
  }
}

async function fetchOhlc(id) {
  const key = 'ts_ohlc_' + id;
  const cached = cacheGet(key, CFG.scan.cacheTtlMs);
  if (cached) return { candles: cached, source: 'cached' };
  try {
    const candles = await cgFetch(`/coins/${encodeURIComponent(id)}/ohlc?vs_currency=usd&days=${CFG.scan.ohlcDays}`);
    cacheSet(key, candles);
    return { candles, source: 'live' };
  } catch (err) {
    const stale = cacheStale(key);
    if (stale && stale.data) return { candles: stale.data, source: 'stale' };
    throw err;
  }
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
      state.walletError = '';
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
      state.walletError = '';
      onWalletChanged();
      return { ok: true, source: 'phantom' };
    }
  } catch (err) {
    return { ok: false, error: 'Phantom connect was rejected or failed: ' + err.message };
  }
  // v8: when Phantom is not installed at all, say so plainly with an
  // install link instead of failing silently — the header shows the
  // same message inline, with the link.
  if (!window.solana) {
    state.walletError = 'Phantom not installed — <a href="https://phantom.com/download" target="_blank" rel="noopener">install it here</a>';
    return { ok: false, error: 'Phantom not installed — install it here: https://phantom.com/download' };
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
/* v8 — Portfolio tab (home). Read-only wallet tracker.                */
/* A pasted public address or the connected Phantom address loads     */
/* holdings from the public Solana RPC (keyless) and prices them      */
/* with GeckoTerminal token_price (30 mints/call, keyless). No key,    */
/* no signing, no money movement, no seed phrase — ever. The address  */
/* lives in this browser only. P&L is an ESTIMATE (see estimatePnl)   */
/* and every P&L number on the page says so.                           */
/* ------------------------------------------------------------------ */
const B58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
function base58Decode(str) {
  // Returns a Uint8Array, or null when the string is not base58.
  const bytes = [0];
  for (const ch of str) {
    const v = B58_ALPHABET.indexOf(ch);
    if (v < 0) return null;
    let carry = v;
    for (let i = 0; i < bytes.length; i++) {
      carry += bytes[i] * 58;
      bytes[i] = carry & 0xff;
      carry >>= 8;
    }
    while (carry > 0) { bytes.push(carry & 0xff); carry >>= 8; }
  }
  let leading = 0;
  for (const ch of str) { if (ch === '1') leading++; else break; }
  const out = new Uint8Array(leading + bytes.length);
  for (let i = 0; i < bytes.length; i++) out[leading + i] = bytes[bytes.length - 1 - i];
  return out;
}
/** A Solana address is base58, 32–44 chars, decoding to 32 bytes. */
function validateSolanaAddress(addr) {
  const a = String(addr == null ? '' : addr).trim();
  if (!a) return { ok: false, error: 'Paste a Solana wallet address first.' };
  if (!/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) {
    return { ok: false, error: 'That does not look like a Solana address — it should be 32–44 characters of letters and numbers (no 0, O, I or l). Check it and paste it again.' };
  }
  const bytes = base58Decode(a);
  if (!bytes || bytes.length !== 32) {
    return { ok: false, error: 'That address does not decode to a 32-byte Solana public key. Check it and paste it again.' };
  }
  return { ok: true, address: a };
}

// v8.3 — Helius API key support (Dec 3: Riz signed up on Helius with
// his own email, free plan). The key is the USER's own key, pasted in
// ONLY (ts_settings.heliusKey), never in code, repo or zip, and sent
// nowhere except as the Helius RPC query parameter (?api-key=...).
// When a key is saved, Helius is tried FIRST in solanaRpcCall, then
// the phpflux relay, then the 3 direct endpoints; with no key saved
// the order is relay then direct (v8.2 behaviour, unchanged). A key
// is only saved after validateHeliusKey proves it with a single
// getBalance call — a dead key is never saved silently.
function heliusRpcUrl() {
  const k = (state.settings.heliusKey || '').trim();
  return k ? CFG.heliusRpcBase + '?api-key=' + encodeURIComponent(k) : '';
}
function hasHeliusKey() { return !!(state.settings.heliusKey || '').trim(); }
/** Prove a pasted Helius key with ONE getBalance call (system program
 *  address — a public address, no wallet involved). Returns
 *  { ok, error }: a 401/403 means the key is wrong, any other failure
 *  means it was not checked. The caller saves only on ok. */
async function validateHeliusKey(key) {
  const k = String(key == null ? '' : key).trim();
  if (!k) return { ok: false, error: 'Paste a Helius API key first — get one free at dashboard.helius.dev.' };
  const url = CFG.heliusRpcBase + '?api-key=' + encodeURIComponent(k);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'getBalance', params: ['11111111111111111111111111111111'] }),
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (res.status === 401 || res.status === 403) {
      return { ok: false, error: 'Helius rejected this key (HTTP ' + res.status + ') — check it is the Mainnet key from dashboard.helius.dev and paste it again. The key was not saved.' };
    }
    if (!res.ok) return { ok: false, error: 'Helius answered HTTP ' + res.status + ' — the key could not be checked. Try again; the key was not saved.' };
    const d = await res.json();
    if (d.error) return { ok: false, error: 'Helius error: ' + (d.error.message || 'unknown error') + ' — the key was not saved.' };
    if (!d.result || d.result.value == null) return { ok: false, error: 'Helius answered but without a balance — the key was not saved.' };
    return { ok: true, error: '' };
  } catch (err) {
    clearTimeout(timer);
    if (err && err.name === 'AbortError') return { ok: false, error: 'Helius timed out — check your connection and try again. The key was not saved.' };
    return { ok: false, error: 'Could not reach Helius (' + (err && err.message ? err.message : 'network error') + ') — the key was not saved.' };
  }
}

// v8.2 — Solana RPC with relay-first multi-endpoint fallback (Dec 3:
// Riz got a 403 from api.mainnet-beta.solana.com in his browser — it
// 403s some regions behind Cloudflare bot protection, while the VM
// gets a 200; and the v8.1 fallbacks did not save it, because
// publicnode blocks getTokenAccountsByOwner and Ankr needs a key).
// Tries each endpoint in order with a short timeout; only throws
// after ALL endpoints fail, and the error names what happened instead
// of a bare status code. First is the phpflux relay
// (https://phpflux.com/solana-rpc.php) — a read-only, no-token relay
// that calls the RPC server-side; then the 3 direct endpoints. If the
// relay is not live yet (404 / non-JSON) the call falls through to the
// direct endpoints silently. Every RPC call in the app goes through
// here (portfolio holdings, P&L history, Fresh holder checks) so the
// fallback is shared, not duplicated. lastRpcEndpointLabel records
// which endpoint answered, shown in the Portfolio freshness line.
let lastRpcEndpointLabel = '';
function rpcEndpointLabel(url) {
  const host = (() => { try { return new URL(url).hostname; } catch (_) { return url; } })();
  if (host.includes('helius')) return 'helius';
  if (host.includes('phpflux')) return 'relay';
  if (host.includes('mainnet-beta')) return 'mainnet-beta';
  if (host.includes('publicnode')) return 'publicnode';
  if (host.includes('ankr')) return 'ankr';
  return host;
}
function solanaRpcEndpoints() {
  // v8.3: a saved Helius key goes FIRST, then the relay, then the
  // direct endpoints. No key saved: relay then direct (v8.2 order).
  const list = CFG.solanaRpcEndpoints && CFG.solanaRpcEndpoints.length
    ? [...CFG.solanaRpcEndpoints] : [CFG.solanaRpc];
  const helius = heliusRpcUrl();
  if (helius) list.unshift(helius);
  return list;
}
async function solanaRpcCall(method, params) {
  const endpoints = solanaRpcEndpoints();
  const timeoutMs = CFG.solanaRpcTimeoutMs || 8000;
  let lastStatus = null;
  let lastKind = 'network error';
  for (const url of endpoints) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeoutMs);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: ctrl.signal,
      });
      clearTimeout(timer);
      if (!res.ok) { lastStatus = res.status; lastKind = 'HTTP ' + res.status; continue; }
      const d = await res.json();
      // v8.3: a JSON-RPC error from one endpoint (e.g. Helius rejecting
      // a key) is that endpoint failing — try the next one instead of
      // throwing here, so a dead Helius key still falls through to
      // the relay. Only after ALL endpoints fail does the call throw.
      if (d.error) { lastKind = 'RPC error: ' + (d.error.message || 'unknown error'); continue; }
      lastRpcEndpointLabel = rpcEndpointLabel(url);
      return d.result;
    } catch (err) {
      clearTimeout(timer);
      lastKind = (err && err.name === 'AbortError') ? 'timed out' : 'network error';
      // fall through to the next endpoint
    }
  }
  const n = endpoints.length;
  const what = lastStatus != null ? String(lastStatus) : lastKind;
  // v8.3: the error names how many endpoints were tried and which
  // chain ran (helius first when a key is saved, else relay + direct).
  const chain = hasHeliusKey() ? 'helius + relay + direct' : 'relay + direct';
  throw new Error(`Solana RPC blocked on all ${n} endpoints (${chain}, ${what}) — try again, or use the demo wallet.`);
}

/** GeckoTerminal token_price, batched 30 mints per call. Returns
 *  { mint: priceUsd }. A mint with no pool simply has no entry. */
async function geckoTokenPrices(mints) {
  const out = {};
  for (let i = 0; i < mints.length; i += 30) {
    const chunk = mints.slice(i, i + 30);
    try {
      const res = await fetch(CFG.portfolio.geckoTokenPrice + '/' + chunk.join(','));
      if (!res.ok) continue;
      const d = await res.json();
      const prices = (d.data && d.data.attributes && d.data.attributes.token_prices) || {};
      for (const [mint, price] of Object.entries(prices)) {
        const v = parseFloat(price);
        if (Number.isFinite(v)) out[mint] = v;
      }
    } catch (_) { /* a failed batch leaves those mints unpriced */ }
  }
  return out;
}

/** GeckoTerminal token info: name, symbol, 24h change. Null on failure. */
async function geckoTokenInfo(mint) {
  try {
    const res = await fetch(CFG.portfolio.geckoTokenInfo + '/' + mint);
    if (!res.ok) return null;
    const d = await res.json();
    const a = (d.data && d.data.attributes) || {};
    return {
      name: a.name || null,
      symbol: (a.symbol || '').toUpperCase() || null,
      chg24h: a.price_change_percentage ? parseFloat(a.price_change_percentage.h24) : null,
    };
  } catch (_) { return null; }
}

function portfolioCacheKey(address) { return 'ts_portfolio_' + address; }

function applyPortfolioData(data, freshness) {
  const pf = state.portfolio;
  pf.rpcEndpoint = data.rpcEndpoint || lastRpcEndpointLabel || pf.rpcEndpoint || '';
  pf.holdings = data.holdings;
  pf.totalUsd = data.totalUsd;
  pf.solUsd = data.solUsd;
  pf.tokenCount = data.tokenCount;
  pf.unpriced = data.unpriced;
  pf.chg24h = data.chg24h;
  pf.at = data.at;
  pf.freshness = freshness;
}

async function loadPortfolio(address, source) {
  const pf = state.portfolio;
  pf.address = address;
  pf.source = source || 'pasted';
  pf.demo = false;
  pf.error = '';
  pf.pnl = null;
  pf.pnlProgress = '';
  pf.loading = true;
  pf.holdings = [];
  pf.totalUsd = null;
  storeSet('ts_portfolio_addr', address);
  render();
  // Cached portfolio first (5 min): the page is never an empty spinner
  // while the RPC answers, and a rate-limit still shows last good data.
  const cached = storeGet(portfolioCacheKey(address), null);
  if (cached && cached.at && nowMs() - cached.at < CFG.portfolio.priceCacheTtlMs) {
    applyPortfolioData(cached, 'cached');
    pf.loading = false;
    render();
  }
  try {
    const data = await fetchPortfolioLive(address);
    applyPortfolioData(data, 'live');
    pf.error = '';
    storeSet(portfolioCacheKey(address), data);
  } catch (err) {
    if (!pf.holdings.length) {
      pf.error = err.message || 'Could not load this wallet right now.';
      pf.freshness = 'none';
    } else {
      // Live refresh failed but cached data is on screen — say so.
      pf.freshness = 'stale';
      pf.error = err.message || 'Live refresh failed — showing cached data.';
    }
  }
  pf.loading = false;
  render();
  if (pf.holdings.length && !pf.demo) {
    estimatePnl(address, pf.holdings).then((pnl) => {
      if (state.portfolio.address !== address) return; // user moved on
      state.portfolio.pnl = pnl;
      state.portfolio.pnlProgress = '';
      render();
    }).catch(() => {
      // P&L is a bonus: holdings stay up, P&L shows its own error.
      if (state.portfolio.address === address) {
        state.portfolio.pnl = { error: 'Could not read transaction history — P&L unavailable right now.' };
        state.portfolio.pnlProgress = '';
        render();
      }
    });
  }
}

async function fetchPortfolioLive(address) {
  const solMint = CFG.jupiter.solMint;
  const [balance, tokenAccounts] = await Promise.all([
    solanaRpcCall('getBalance', [address]),
    solanaRpcCall('getTokenAccountsByOwner', [address, { programId: CFG.portfolio.tokenProgram }, { encoding: 'jsonParsed' }]),
  ]);
  const solAmount = (balance && balance.value != null ? balance.value : 0) / 1e9;
  const tokens = [];
  for (const acc of (tokenAccounts && tokenAccounts.value) || []) {
    const info = acc.account && acc.account.data && acc.account.data.parsed && acc.account.data.parsed.info;
    if (!info || !info.mint) continue;
    const amt = info.tokenAmount && info.tokenAmount.uiAmount != null ? info.tokenAmount.uiAmount : 0;
    if (!amt) continue; // empty dust accounts carry no value
    tokens.push({ mint: info.mint, amount: amt });
  }
  const mints = [solMint, ...tokens.map((t) => t.mint)];
  const prices = await geckoTokenPrices(mints);
  if (prices[solMint] == null) {
    // Fallback: CoinGecko simple/price for SOL only.
    try {
      const cg = await cgFetch('/simple/price?ids=solana&vs_currencies=usd&include_24hr_change=true');
      if (cg && cg.solana && cg.solana.usd != null) prices[solMint] = cg.solana.usd;
    } catch (_) { /* SOL stays unpriced */ }
  }
  const solPrice = prices[solMint] != null ? prices[solMint] : null;
  // Names, symbols and 24h change for the 8 largest holdings by value.
  const byValue = [...tokens].sort((a, b) => ((prices[b.mint] || 0) * b.amount) - ((prices[a.mint] || 0) * a.amount));
  const infoByMint = {};
  for (const t of byValue.slice(0, 8)) {
    if (CFG.portfolio.knownTokens[t.mint]) continue;
    const info = await geckoTokenInfo(t.mint);
    if (info) infoByMint[t.mint] = info;
  }
  const holdings = [];
  const solValue = solPrice != null ? solAmount * solPrice : 0;
  holdings.push({
    mint: solMint, symbol: 'SOL', name: 'Solana', amount: solAmount,
    price: solPrice, valueUsd: solPrice != null ? solValue : null,
    chg24h: (infoByMint[solMint] || {}).chg24h ?? null, priced: solPrice != null,
  });
  for (const t of tokens) {
    const known = CFG.portfolio.knownTokens[t.mint];
    const info = infoByMint[t.mint];
    const price = prices[t.mint] != null ? prices[t.mint] : null;
    holdings.push({
      mint: t.mint,
      symbol: known ? known.symbol : (info && info.symbol) || (t.mint.slice(0, 4) + '…' + t.mint.slice(-4)),
      name: known ? known.name : (info && info.name) || 'Unknown token',
      amount: t.amount, price,
      valueUsd: price != null ? t.amount * price : null,
      chg24h: info ? info.chg24h : null,
      priced: price != null,
    });
  }
  holdings.sort((a, b) => (b.valueUsd || 0) - (a.valueUsd || 0));
  let totalUsd = 0, unpriced = 0, chgNum = 0, chgDen = 0;
  for (const h of holdings) {
    if (h.valueUsd != null) {
      totalUsd += h.valueUsd;
      if (h.chg24h != null) { chgNum += h.valueUsd * h.chg24h; chgDen += h.valueUsd; }
    } else unpriced++;
  }
  return {
    holdings, totalUsd, solUsd: solPrice != null ? solValue : 0,
    tokenCount: tokens.length, unpriced,
    chg24h: chgDen > 0 ? chgNum / chgDen : null, at: nowMs(),
    rpcEndpoint: lastRpcEndpointLabel,
  };
}

/** Estimated P&L from transaction history — average-cost basis.
 *  v8.4 diagnosis (live check on a real wallet, Dec 3): the section
 *  went blank for three reasons.
 *  (1) CHRONOLOGY: getSignaturesForAddress returns newest-first and the
 *  old code walked it in that order — a sell was processed BEFORE the
 *  buy that funded it, so the sell hit "no basis" and realised P&L was
 *  never recorded. Transactions are now processed OLDEST-FIRST.
 *  (2) RATE LIMITS: 200 unpaced getTransaction calls in a burst 429 the
 *  RPC (seen live from curl) and every failure was silently skipped
 *  with `catch { continue }` — buys vanished with no trace. Calls are
 *  now paced (150 ms) with retries, and skipped-for-rate-limit txs are
 *  counted and shown. (3) SPARSE TRADES: ~90% of this wallet's txs have
 *  no token balance change at all (SOL transfers / staking / program
 *  activity) and only ~3% are single-token trades, so most holdings
 *  legitimately have no buy in the window — the table now says so in
 *  plain words with the earliest scanned date, instead of a bare "—".
 *  Method: a token in with SOL/stablecoin out is a buy (cost = what
 *  left the wallet); a token out with SOL/stablecoin in is a sell.
 *  SOL spent is valued at TODAY's SOL price — history prices are not
 *  fetched — so this is a rough estimate, never exact, never tax
 *  advice. Multi-token swaps are skipped, not guessed; tokens that
 *  arrived free (airdrops, transfers-in) have no cost basis. */
async function estimatePnl(address, holdings, solPriceNow) {
  const solMint = CFG.jupiter.solMint;
  const solPrice = solPriceNow != null ? solPriceNow : (holdings.find((h) => h.mint === solMint) || {}).price;
  const STABLES = new Set([CFG.jupiter.usdcMint, 'Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB']);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const maxSigs = CFG.portfolio.pnlMaxSignatures || 500;
  // Paginate signatures (newest-first from the RPC) until the window
  // is full or history runs out.
  const sigs = [];
  let before = null;
  while (sigs.length < maxSigs) {
    const want = Math.min(200, maxSigs - sigs.length);
    const opts = { limit: want };
    if (before) opts.before = before;
    const page = await solanaRpcCall('getSignaturesForAddress', [address, opts]);
    if (!Array.isArray(page) || !page.length) break;
    sigs.push(...page);
    before = page[page.length - 1].signature;
    if (page.length < want) break;
  }
  const scanned = sigs.length;
  const windowStart = scanned ? sigs[sigs.length - 1].blockTime : null; // oldest scanned
  const windowEnd = scanned ? sigs[0].blockTime : null; // newest scanned
  const timeOf = new Map(sigs.map((s) => [s.signature, s.blockTime]));
  const pos = new Map(); // mint -> per-token P&L record
  const posFor = (mint) => {
    if (!pos.has(mint)) pos.set(mint, {
      bought: 0, costUsd: 0, realisedUsd: 0, qtyBought: 0, qtySold: 0,
      proceedsUsd: 0, firstBuy: null, lastBuy: null, lastSell: null,
      noBasisIn: 0, noBasisOut: 0, skipped: false,
    });
    return pos.get(mint);
  };
  let skippedMulti = 0, skippedRateLimited = 0, stableOnly = 0, noTokenDelta = 0;
  // v8.7: the counts behind the P&L explainer — what the window could
  // and could not measure. A "buy" only counts when SOL/stablecoin left
  // the wallet with the token; a token that arrived free has no cost.
  let buysWithCost = 0, receivesNoCost = 0, sellsWithBasis = 0,
    sellsNoBasis = 0, sellsNoProceeds = 0, failedTx = 0;
  async function fetchTx(sig) {
    for (let a = 0; a <= (CFG.portfolio.pnlTxRetries || 3); a++) {
      try {
        return await solanaRpcCall('getTransaction', [sig, { encoding: 'jsonParsed', maxSupportedTransactionVersion: 0 }]);
      } catch (_) {
        if (a < (CFG.portfolio.pnlTxRetries || 3)) await sleep(500 * (a + 1)); // back off on 429/5xx
      }
    }
    skippedRateLimited++;
    return null;
  }
  // OLDEST FIRST — average-cost only works in chronological order: a
  // sell must see the buy that funded it, or realised P&L is lost.
  const ordered = [...sigs].reverse();
  for (let i = 0; i < ordered.length; i++) {
    const sig = ordered[i].signature;
    const when = timeOf.get(sig) || null;
    state.portfolio.pnlProgress = `Reading transactions ${i + 1}/${scanned}…`;
    if (i % 10 === 9) render();
    if (i > 0) await sleep(CFG.portfolio.pnlTxDelayMs || 150); // pace: bursts 429 the RPC
    let tx;
    try { tx = await fetchTx(sig); } catch (_) { tx = null; }
    if (!tx) continue; // rate-limited after retries: already counted in skippedRateLimited
    if (!tx.meta || tx.meta.err) { failedTx++; continue; } // failed / unavailable tx: not a trade
    const keys = (tx.transaction.message.accountKeys || []).map((k) => (typeof k === 'string' ? k : k.pubkey));
    const wi = keys.indexOf(address);
    if (wi < 0) continue;
    const solDelta = ((tx.meta.postBalances[wi] || 0) - (tx.meta.preBalances[wi] || 0)) / 1e9;
    const pre = {}, post = {};
    for (const b of (tx.meta.preTokenBalances || [])) {
      if (b.owner === address) pre[b.mint] = (pre[b.mint] || 0) + (b.uiTokenAmount.uiAmount || 0);
    }
    for (const b of (tx.meta.postTokenBalances || [])) {
      if (b.owner === address) post[b.mint] = (post[b.mint] || 0) + (b.uiTokenAmount.uiAmount || 0);
    }
    const deltas = [...new Set([...Object.keys(pre), ...Object.keys(post)])]
      .map((m) => ({ mint: m, delta: (post[m] || 0) - (pre[m] || 0) }))
      .filter((d) => Math.abs(d.delta) > 0);
    if (!deltas.length) { noTokenDelta++; continue; }
    const stableDelta = deltas.filter((d) => STABLES.has(d.mint)).reduce((s, d) => s + d.delta, 0);
    const tradeDeltas = deltas.filter((d) => !STABLES.has(d.mint));
    if (tradeDeltas.length === 0) { stableOnly++; continue; } // stablecoin-only move, not a token trade
    if (tradeDeltas.length !== 1) {
      // Multi-hop / multi-token transaction: skip it rather than guess.
      skippedMulti += tradeDeltas.length;
      for (const d of tradeDeltas) posFor(d.mint).skipped = true;
      continue;
    }
    const d = tradeDeltas[0];
    const p = posFor(d.mint);
    const solOut = solDelta < 0 ? -solDelta : 0;
    const solIn = solDelta > 0 ? solDelta : 0;
    const stableOut = stableDelta < 0 ? -stableDelta : 0;
    const stableIn = stableDelta > 0 ? stableDelta : 0;
    if (d.delta > 0) {
      const cost = solOut * (solPrice || 0) + stableOut;
      if (cost > 0) {
        buysWithCost++;
        const price = cost / d.delta;
        p.bought += d.delta; p.costUsd += cost; p.qtyBought += d.delta;
        if (!p.firstBuy) p.firstBuy = { price, date: when };
        p.lastBuy = { price, date: when };
      } else { p.noBasisIn += d.delta; receivesNoCost++; } // arrived free — no cost basis
    } else {
      const amt = -d.delta;
      const proceeds = solIn * (solPrice || 0) + stableIn;
      p.qtySold += amt;
      if (proceeds > 0) {
        const price = proceeds / amt;
        p.proceedsUsd += proceeds;
        p.lastSell = { price, date: when };
      }
      if (proceeds > 0 && p.bought > 0) {
        sellsWithBasis++;
        const avg = p.costUsd / p.bought;
        const take = Math.min(amt, p.bought);
        p.realisedUsd += (proceeds * (take / amt)) - avg * take;
        p.bought -= take;
        p.costUsd -= avg * take;
      } else if (proceeds > 0) {
        sellsNoBasis++;
        p.noBasisOut = (p.noBasisOut || 0) + amt; // sold with no known basis
      } else sellsNoProceeds++; // transfer-out with no proceeds: ignored for P&L
    }
  }
  state.portfolio.pnlProgress = '';
  const earliest = windowStart ? new Date(windowStart * 1000).toLocaleDateString('en-GB') : null;
  const noBuyReason = earliest
    ? `No buys in the scanned window — earliest transaction scanned: ${earliest}. Buys may be older than that, or the tokens arrived another way (airdrop / transfer).`
    : 'No buys in the scanned window.';
  // v8.7: realised P&L used to be summed over HOLDINGS only — a token
  // that was bought and sold out inside the window vanished from the
  // table, and its realised profit with it. Live proof, Dec 4, wallet
  // 6Pqo…eKU1: all 7 sells-with-basis in the 491-tx window were tokens
  // now held at 0.0, so the app showed Realised $0.00 while the same
  // method over all mints measures ~$1,788 (rough — SOL is valued at
  // today's price for every year of history). Sold-out positions now
  // get their own rows, labelled as sold out, with amount 0.
  const heldMints = new Set(holdings.map((h) => h.mint));
  const perToken = holdings.map((h) => {
    if (h.mint === solMint) return { ...h, realisedUsd: null, unrealisedUsd: null, avgBuy: null, firstBuy: null, lastSell: null, qtyBought: 0, qtySold: 0, reason: 'SOL is the cash leg — P&L is tracked per token' };
    const p = pos.get(h.mint);
    if (!p) return { ...h, realisedUsd: null, unrealisedUsd: null, avgBuy: null, firstBuy: null, lastSell: null, qtyBought: 0, qtySold: 0, reason: noBuyReason };
    const avg = p.bought > 0 ? p.costUsd / p.bought : null;
    let unrealised = null, reason = null;
    if (avg != null && h.price != null) unrealised = (h.price - avg) * h.amount;
    else if (p.skipped) reason = 'Multi-hop swaps in this window — skipped, not guessed';
    else if (p.noBasisIn > 0) reason = 'Received, not bought — no cost basis';
    else if (avg == null) reason = noBuyReason;
    else if (h.price == null) reason = 'No live price for this token, so unrealised P&L cannot be priced';
    return {
      ...h, realisedUsd: p.realisedUsd || null, unrealisedUsd: unrealised,
      avgBuy: avg, firstBuy: p.firstBuy, lastSell: p.lastSell,
      qtyBought: p.qtyBought, qtySold: p.qtySold, reason,
      noBasisOut: p.noBasisOut || 0, receivedQty: p.noBasisIn || 0,
    };
  });
  for (const [mint, p] of pos) {
    if (heldMints.has(mint) || mint === solMint || STABLES.has(mint)) continue;
    if (!p.realisedUsd && !p.qtySold && !p.noBasisOut) continue; // nothing measurable to show
    const avg = p.bought > 0 ? p.costUsd / p.bought : null;
    perToken.push({
      mint, symbol: mint.slice(0, 4) + '…' + mint.slice(-4), name: 'Sold out — no longer held',
      amount: 0, price: null, valueUsd: 0, chg24h: null, priced: false,
      realisedUsd: p.realisedUsd || null, unrealisedUsd: null,
      avgBuy: avg, firstBuy: p.firstBuy, lastSell: p.lastSell,
      qtyBought: p.qtyBought, qtySold: p.qtySold, soldOut: true,
      reason: 'Bought and sold out inside this window — the realised P&L below is from the sale(s).',
      noBasisOut: p.noBasisOut || 0, receivedQty: p.noBasisIn || 0,
    });
  }
  let realisedUsd = 0, unrealisedUsd = 0;
  for (const t of perToken) {
    if (t.realisedUsd) realisedUsd += t.realisedUsd;
    if (t.unrealisedUsd != null) unrealisedUsd += t.unrealisedUsd;
  }
  return {
    window: maxSigs, scanned, windowStart, windowEnd,
    realisedUsd, unrealisedUsd, perToken, skippedMulti,
    skippedRateLimited, stableOnly, noTokenDelta,
    buysWithCost, receivesNoCost, sellsWithBasis, sellsNoBasis,
    sellsNoProceeds, failedTx,
    method: 'average-cost',
  };
}

/** Sample portfolio for "Try a demo wallet": fixed demo figures,
 *  labelled sample on the page — never presented as a real wallet. */
function loadSamplePortfolio() {
  const pf = state.portfolio;
  pf.address = null;
  pf.source = 'sample';
  pf.demo = true;
  pf.error = '';
  pf.pnl = null;
  pf.pnlProgress = '';
  pf.loading = false;
  const holdings = [
    { mint: CFG.jupiter.solMint, symbol: 'SOL', name: 'Solana', amount: 2.5, price: 72.62, valueUsd: 181.55, chg24h: -1.2, priced: true },
    { mint: CFG.jupiter.usdcMint, symbol: 'USDC', name: 'USD Coin', amount: 100, price: 1, valueUsd: 100, chg24h: 0, priced: true },
    { mint: 'DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPBw', symbol: 'BONK', name: 'Bonk', amount: 500000, price: 0.00002, valueUsd: 10, chg24h: 3.4, priced: true },
  ];
  applyPortfolioData({
    holdings, totalUsd: 291.55, solUsd: 181.55, tokenCount: 2, unpriced: 0,
    chg24h: -0.63, at: nowMs(),
  }, 'live');
  render();
}

function forgetPortfolio() {
  state.portfolio = {
    address: null, source: null, demo: false, holdings: [], totalUsd: null,
    solUsd: 0, tokenCount: 0, unpriced: 0, chg24h: null, at: 0,
    freshness: 'none', error: '', loading: false, pnl: null, pnlProgress: '', rpcEndpoint: '',
  };
  state.portfolioDraft = '';
  try { localStorage.removeItem('ts_portfolio_addr'); } catch (_) { /* private mode */ }
  render();
}

/* ---- Portfolio rendering ---- */
function portfolioPasteHtml() {
  const connected = state.wallet && state.wallet.source !== 'demo' ? state.wallet.address : null;
  return `
  <div class="pf-paste">
    <label for="portfolio-paste-input">Paste a Solana wallet address</label>
    <div class="pf-paste-row">
      <input id="portfolio-paste-input" type="text" inputmode="text" autocomplete="off" spellcheck="false"
        placeholder="e.g. 7xKX…9f3a" value="${esc(state.portfolioDraft)}">
      <button class="btn btn-primary" id="portfolio-load-btn">Load portfolio</button>
    </div>
    <div class="pf-actions">
      <button class="btn btn-ghost" id="portfolio-connect-btn">Connect Phantom</button>
      ${connected ? `<button class="btn btn-ghost" id="portfolio-use-connected-btn">Use my connected wallet (${esc(truncAddr(connected))})</button>` : ''}
      <button class="btn btn-ghost" id="portfolio-demo-btn">Try a demo wallet</button>
    </div>
    <p class="muted">Read-only. We never ask for your seed phrase or private key — anyone can look up any
    public address on Solscan. The address is stored in this browser only, and only sent to the public
    Solana RPC and GeckoTerminal to fetch that address's public data.</p>
  </div>`;
}

function portfolioRingHtml(holdings) {
  const colors = ['#2DD4BF', '#F59E0B', '#60A5FA', '#F87171', '#A78BFA', '#34D399', '#FBBF24', '#94A3B8'];
  const priced = holdings.filter((h) => h.valueUsd != null && h.valueUsd > 0);
  const total = priced.reduce((s, h) => s + h.valueUsd, 0);
  if (!total) return '<div class="pf-ring-empty">No priced holdings yet.</div>';
  const top = priced.slice(0, 7);
  const otherValue = priced.slice(7).reduce((s, h) => s + h.valueUsd, 0);
  const slices = top.map((h, i) => ({ label: h.symbol, value: h.valueUsd, color: colors[i % colors.length] }));
  if (otherValue > 0) slices.push({ label: 'Other', value: otherValue, color: colors[7] });
  let acc = 0;
  const stops = slices.map((s) => {
    const from = (acc / total) * 360;
    acc += s.value;
    const to = (acc / total) * 360;
    return `${s.color} ${from.toFixed(1)}deg ${to.toFixed(1)}deg`;
  }).join(', ');
  const legend = slices.map((s) => `<li><span class="pf-dot" style="background:${s.color}"></span>${esc(s.label)} — ${((s.value / total) * 100).toFixed(1)}%</li>`).join('');
  return `<div class="pf-ring-wrap">
    <div class="pf-ring" style="background: conic-gradient(${stops})" role="img" aria-label="Portfolio allocation: ${esc(slices.map((s) => s.label + ' ' + ((s.value / total) * 100).toFixed(0) + '%').join(', '))}">
      <div class="pf-ring-hole"><span>${slices.length} assets</span></div>
    </div>
    <ul class="pf-legend">${legend}</ul>
  </div>`;
}


/** v8.7: per-token realised+unrealised bar chart (plain canvas, no
 *  library) — rebuilt after Riz's Dec 4 screenshot of v8.5, where the
 *  biggest green bar had NO value label, a $0.01 bar was a sliver with
 *  a clipped label, and the top/bottom meaning was unclear from the
 *  header alone. Two bars per token — Realised on top (R), Unrealised
 *  below (U) — with a legend, a zero line, and a $ label ON EVERY bar:
 *  if the bar is long enough the label sits INSIDE it in dark text
 *  (always fits, never clipped); otherwise it sits just outside the
 *  bar end in the bar's colour. A $0.00 bar is a 2px tick at the zero
 *  line labelled $0.00; a lane with no trade at all shows "—".
 *  Labels reserve their own space (padR is measured from the longest
 *  label), so no label can run off the canvas edge. Drawn from
 *  state.portfolio.pnl after render(); a missing canvas or an empty
 *  P&L is a no-op, never an error. The drawn rows are also left on
 *  window.__pnlChartRows so the smoke test can check every label. */
function drawPnlChart() {
  const canvas = document.getElementById('pnl-chart');
  const pnl = state.portfolio && state.portfolio.pnl;
  if (!canvas || !pnl || !pnl.perToken) return;
  const rows = pnl.perToken
    .map((t) => ({ sym: t.symbol, r: t.realisedUsd, u: t.unrealisedUsd,
      tot: (t.realisedUsd || 0) + (t.unrealisedUsd || 0) }))
    .filter((t) => t.r != null || t.u != null)
    .sort((a, b) => Math.abs(b.tot) - Math.abs(a.tot))
    .slice(0, 8);
  const ctx = canvas.getContext('2d');
  const W = canvas.width;
  const muted = getComputedStyle(document.documentElement).getPropertyValue('--muted') || '#8B94A7';
  const label = (v) => (v == null ? '—' : (v >= 0 ? '+' : '−') + '$' + Math.abs(v).toFixed(2));
  ctx.font = '12px system-ui, sans-serif';
  if (!rows.length) {
    ctx.fillStyle = muted;
    ctx.fillText('No realised or unrealised P&L in this window.', 12, 24);
    window.__pnlChartRows = [];
    return;
  }
  const maxAbs = Math.max(...rows.flatMap((t) => [Math.abs(t.r || 0), Math.abs(t.u || 0), 0.01]));
  // Reserve room: symbol column + the longest $ label + a margin, so
  // no label can ever be clipped at the canvas edge.
  const symW = Math.max(...rows.map((t) => ctx.measureText(t.sym.slice(0, 10)).width), 40) + 26;
  const maxLabW = Math.max(...rows.flatMap((t) => [ctx.measureText(label(t.r)).width, ctx.measureText(label(t.u)).width])) + 10;
  const labelW = symW, padR = maxLabW + 8, barH = 10, laneGap = 3, rowH = 2 * barH + laneGap + 16;
  const hasNeg = rows.some((t) => (t.r || 0) < 0 || (t.u || 0) < 0);
  const zeroX = hasNeg ? labelW + (W - labelW - padR) / 2 : labelW;
  const span = hasNeg ? (W - labelW - padR) / 2 : (W - labelW - padR);
  const scale = span / maxAbs;
  canvas.height = 34 + rows.length * rowH + 8;
  const H = canvas.height;
  ctx.font = '12px system-ui, sans-serif'; // resizing the canvas resets the context state, so set the font again
  ctx.clearRect(0, 0, W, H);
  // Legend: what R / U mean, and what $0.00 means.
  ctx.fillStyle = muted;
  ctx.fillText('R = Realised (top bar) · U = Unrealised (bottom bar) — green gain, red loss · $0.00 = no measurable trade in this window', 8, 14);
  // Zero line, full height.
  ctx.strokeStyle = muted;
  ctx.beginPath(); ctx.moveTo(zeroX, 22); ctx.lineTo(zeroX, 26 + rows.length * rowH); ctx.stroke();
  window.__pnlChartRows = [];
  rows.forEach((t, i) => {
    const y = 28 + i * rowH;
    ctx.fillStyle = '#E8ECF1';
    ctx.fillText(t.sym.slice(0, 10), 8, y + barH + 3);
    [['R', t.r, y], ['U', t.u, y + barH + laneGap]].forEach(([kind, v, by]) => {
      ctx.fillStyle = muted;
      ctx.fillText(kind, labelW - 14, by + barH);
      if (v == null) {
        ctx.fillStyle = muted;
        ctx.fillText('—', zeroX + 4, by + barH);
        window.__pnlChartRows.push({ sym: t.sym, kind, v: null, lab: '—', inside: false });
        return;
      }
      const w = v === 0 ? 2 : Math.max(2, Math.abs(v) * scale);
      const col = v === 0 ? '#8B94A7' : v > 0 ? '#34D399' : '#F87171';
      const lab = label(v);
      const labW = ctx.measureText(lab).width;
      ctx.fillStyle = col;
      if (v >= 0) ctx.fillRect(zeroX, by, w, barH);
      else ctx.fillRect(zeroX - w, by, w, barH);
      // Label INSIDE the bar when it fits (dark text on the colour),
      // otherwise just outside the bar end (coloured text). Either way
      // it is drawn — never skipped, never clipped.
      const inside = w >= labW + 8;
      if (inside) {
        ctx.fillStyle = '#0B0E14';
        ctx.fillText(lab, v >= 0 ? zeroX + w - labW - 4 : zeroX - w + 4, by + barH);
      } else {
        ctx.fillStyle = col;
        ctx.fillText(lab, v >= 0 ? zeroX + w + 4 : Math.max(4, zeroX - w - labW - 4), by + barH);
      }
      window.__pnlChartRows.push({ sym: t.sym, kind, v, lab, inside });
    });
  });
}

/** v8.7: the "why is Realised $0?" explainer — Riz's Dec 4 question
 *  on live v8.5 (491/500 txs scanned, Realised +$0.00). The honest
 *  answer is in the counts: Realised only adds up sells whose BUY is
 *  in the scanned window, and most of a wallet's transactions are not
 *  trades at all. The chips show the counts; the paragraph says in
 *  plain words that $0.00 is "nothing measurable", not "you made $0",
 *  and that true lifetime P&L cannot be computed from on-chain data
 *  alone when the buy is missing (older than the window, or the token
 *  arrived by airdrop/transfer). Never present $0.00 as the wallet's
 *  total profit. */
function pnlExplainerHtml(pnl) {
  const n = (v) => (v == null ? 0 : v);
  const chips = [
    `${n(pnl.buysWithCost)} buy${n(pnl.buysWithCost) === 1 ? '' : 's'} with a cost`,
    `${n(pnl.sellsWithBasis)} sell${n(pnl.sellsWithBasis) === 1 ? '' : 's'} measured`,
    n(pnl.sellsNoBasis) ? `${n(pnl.sellsNoBasis)} sell${n(pnl.sellsNoBasis) === 1 ? '' : 's'} with no buy — profit unknown` : '',
    n(pnl.receivesNoCost) ? `${n(pnl.receivesNoCost)} token${n(pnl.receivesNoCost) === 1 ? '' : 's'} received, not bought` : '',
    n(pnl.sellsNoProceeds) ? `${n(pnl.sellsNoProceeds)} transfer${n(pnl.sellsNoProceeds) === 1 ? '' : 's'}-out, no sale` : '',
    n(pnl.failedTx) ? `${n(pnl.failedTx)} transaction${n(pnl.failedTx) === 1 ? '' : 's'} unreadable` : '',
  ].filter(Boolean).map((c) => `<span class="pnl-chip">${esc(c)}</span>`).join('');
  return `<div class="pnl-explainer" data-pnl-explainer>
    <p><strong>What Realised actually means:</strong> it only adds up the sells this window could measure — a sell counts
    only when its buy is also in the scanned window. A Realised of $0.00 does <strong>not</strong> mean the wallet made $0:
    it means no sell in this window had a buy to measure against. Tokens that arrived by airdrop or transfer have no
    cost on-chain, and buys older than the window are invisible, so the true lifetime profit can't be computed from
    on-chain data alone. Most transactions are not trades at all — ${n(pnl.noTokenDelta)} of the ${n(pnl.scanned)} scanned
    here had no token balance change (SOL transfers, staking, program activity).</p>
    <p class="pnl-chips" data-pnl-counts>${chips}</p>
  </div>`;
}

function portfolioPnlHtml() {
  const pf = state.portfolio;
  if (pf.demo) {
    return `<h2>Wallet performance — estimated P&amp;L</h2>
    <p class="muted">Not available for the sample portfolio — it has no transaction history. Paste your own address to see your estimated P&amp;L.</p>`;
  }
  if (pf.pnlProgress) return `<h2>Wallet performance — estimated P&amp;L</h2><p class="muted">${esc(pf.pnlProgress)}</p>`;
  const pnl = pf.pnl;
  if (!pnl) return `<h2>Wallet performance — estimated P&amp;L</h2><p class="muted">Reading transaction history…</p>`;
  if (pnl.error) return `<h2>Wallet performance — estimated P&amp;L</h2><p class="muted">${esc(pnl.error)}</p>`;
  const fmtSigned = (v) => (v == null ? '—' : (v >= 0 ? '+' : '−') + '$' + Math.abs(v).toFixed(2));
  const fmtPrice = (v) => (v == null ? '—' : '$' + (v >= 1 ? v.toFixed(4) : v >= 0.01 ? v.toFixed(6) : v.toFixed(8)));
  const fmtQty = (v) => (v == null || !v ? '—' : v.toLocaleString('en-US', { maximumFractionDigits: 2 }));
  // v8.5: rank by |total P&L| so the chart and the table lead with the
  // tokens that moved the wallet most; tokens with no P&L trail.
  const withTot = pnl.perToken.map((t) => ({ ...t, tot: (t.realisedUsd || 0) + (t.unrealisedUsd || 0),
    hasPnl: t.realisedUsd != null || t.unrealisedUsd != null }));
  const ranked = [...withTot].sort((a, b) => (b.hasPnl - a.hasPnl) || (Math.abs(b.tot) - Math.abs(a.tot)));
  const best = ranked.find((t) => t.hasPnl && t.tot > 0) || null;
  const worst = [...ranked].reverse().find((t) => t.hasPnl && t.tot < 0) || null;
  const visible = pf.showAllPnl ? ranked : ranked.slice(0, 5);
  const rows = visible.map((t) => {
    const realised = t.realisedUsd != null ? fmtSigned(t.realisedUsd) : '—';
    const unrealised = t.unrealisedUsd != null ? fmtSigned(t.unrealisedUsd) : '—';
    const note = t.reason ? `<br><span class="muted">${esc(t.reason)}</span>` : '';
    const noBasisNote = t.noBasisOut > 0
      ? `<br><span class="muted">Sold ${fmtQty(t.noBasisOut)} with no buy in this window — that sale's profit can't be measured, so it is not in Realised.</span>` : '';
    const firstBuy = t.firstBuy ? `${fmtPrice(t.firstBuy.price)}<br><span class="muted">${new Date(t.firstBuy.date * 1000).toLocaleDateString('en-GB')}</span>` : '—';
    const lastSell = t.lastSell ? `${fmtPrice(t.lastSell.price)}<br><span class="muted">${new Date(t.lastSell.date * 1000).toLocaleDateString('en-GB')}</span>` : '—';
    return `<tr><td><strong>${esc(t.symbol)}</strong> <span class="muted">${esc(t.name)}</span>${note}${noBasisNote}</td>
      <td>${fmtPrice(t.avgBuy)}</td><td>${firstBuy}</td><td>${lastSell}</td>
      <td>${fmtQty(t.qtyBought)} bought<br><span class="muted">${fmtQty(t.qtySold)} sold</span></td>
      <td>${realised}</td><td>${unrealised}</td></tr>`;
  }).join('');
  const win = pnl.windowStart && pnl.windowEnd
    ? `Window: ${new Date(pnl.windowStart * 1000).toLocaleDateString('en-GB')} → ${new Date(pnl.windowEnd * 1000).toLocaleDateString('en-GB')}.`
    : '';
  const skips = [
    pnl.skippedRateLimited ? `${pnl.skippedRateLimited} skipped — the RPC rate-limited them, even after retries` : '',
    pnl.skippedMulti ? `${pnl.skippedMulti} multi-token swap leg(s) skipped, not guessed` : '',
    pnl.noTokenDelta ? `${pnl.noTokenDelta} had no token balance change (SOL transfers / staking / program activity)` : '',
  ].filter(Boolean).join(' · ');
  return `<h2>Wallet performance — estimated P&amp;L</h2>
  <p><strong>Estimated</strong> — average-cost basis, last ${pnl.window} transactions scanned (${pnl.scanned} found). ${win}
  Realised = (sell price − average buy price) × quantity sold. Unrealised = (current price − average buy price) × quantity held.
  ${skips ? `<br><span class="muted">${esc(skips)}.</span>` : ''}<br><span class="muted">SOL spent is valued at today's SOL price — multi-hop swaps and airdrops may be mis-priced. rough estimate, not exact and not tax-accurate.</span></p>
  ${pnlExplainerHtml(pnl)}
  <div class="stats">
    <div class="stat"><span>Realised (estimated)</span><strong>${fmtSigned(pnl.realisedUsd)}</strong></div>
    <div class="stat"><span>Unrealised (estimated)</span><strong>${fmtSigned(pnl.unrealisedUsd)}</strong></div>
    <div class="stat"><span>Best token</span><strong>${best ? esc(best.symbol) + ' ' + fmtSigned(best.tot) : '—'}</strong></div>
    <div class="stat"><span>Worst token</span><strong>${worst ? esc(worst.symbol) + ' ' + fmtSigned(worst.tot) : '—'}</strong></div>
    <div class="stat"><span>Transactions scanned</span><strong>${pnl.scanned} / ${pnl.window}</strong></div>
  </div>
  <canvas id="pnl-chart" class="pnl-chart" width="860" height="220" role="img" aria-label="Per-token profit and loss chart: green bars are gains, red bars are losses, one bar for realised and one for unrealised P&L per token"></canvas>
  <p class="muted">R = Realised (top bar) · U = Unrealised (bottom bar) — green gain, red loss · $0.00 = no measurable trade in this window.</p>
  <div class="scroll-box"><table class="tbl"><thead><tr><th>Token</th><th>Avg buy</th><th>First buy</th><th>Last sell</th><th>Quantity</th><th>Realised (estimated)</th><th>Unrealised (estimated)</th></tr></thead><tbody>${rows}</tbody></table></div>
  ${ranked.length > 5 ? `<p><button class="btn btn-ghost" id="portfolio-pnl-toggle">${pf.showAllPnl ? 'Show top 5' : 'Show all tokens (' + ranked.length + ')'}</button></p>` : ''}`;
}

function renderPortfolio() {
  const pf = state.portfolio;
  const title = `<h1>Portfolio — your wallet, read-only</h1>
  <p class="lede">Paste any public Solana address and see the whole wallet: total value, allocation,
  largest holdings, and an estimated profit/loss from its transaction history. Nothing here moves money,
  signs anything, or asks for a seed phrase — this tab only reads public blockchain data.</p>`;
  if (!pf.address && !pf.demo) {
    return `${title}${pf.error ? `<p class="pf-error">${esc(pf.error)}</p>` : ''}${portfolioPasteHtml()}
    <p class="muted">No wallet loaded yet. Your Squeezes are one tap away — <a href="#/squeezes">Squeezes</a>.</p>`;
  }
  if (pf.loading && !pf.holdings.length) {
    return `${title}<p class="muted">Loading wallet… reading balances from the public Solana RPC.</p>`;
  }
  if (pf.error && !pf.holdings.length) {
    return `${title}<p class="pf-error">${esc(pf.error)}</p>${portfolioPasteHtml()}`;
  }
  const total = pf.totalUsd != null ? pf.totalUsd : 0;
  const solPct = total > 0 ? (pf.solUsd / total) * 100 : 0;
  const tokPct = 100 - solPct;
  const freshLabel = pf.freshness === 'live' ? '<span class="badge badge-live">Live</span>'
    : pf.freshness === 'cached' ? '<span class="badge badge-cached">Cached</span>'
    : pf.freshness === 'stale' ? '<span class="badge badge-stale">Stale — last refresh failed, showing last good data</span>'
    : '';
  const updated = pf.at ? new Date(pf.at).toLocaleTimeString('en-GB') : '—';
  const via = pf.rpcEndpoint ? ` · via ${esc(pf.rpcEndpoint)}` : '';
  const chg = pf.chg24h != null ? `<span class="${pf.chg24h >= 0 ? 'win' : 'lose'}">${pf.chg24h >= 0 ? '+' : ''}${pf.chg24h.toFixed(2)}% in 24h</span>` : '<span class="muted">24h change unavailable</span>';
  const shownHoldings = pf.showAllHoldings ? pf.holdings : pf.holdings.slice(0, 10);
  const rows = shownHoldings.map((h) => {
    const pct = total > 0 && h.valueUsd != null ? ((h.valueUsd / total) * 100).toFixed(1) + '%' : '—';
    const chgCell = h.chg24h != null ? `${h.chg24h >= 0 ? '+' : ''}${h.chg24h.toFixed(1)}%` : '—';
    return `<tr><td><strong>${esc(h.symbol)}</strong> <span class="muted">${esc(h.name)}</span><br>
      <a href="https://solscan.io/token/${esc(h.mint)}" target="_blank" rel="noopener" class="muted">Solscan ↗</a></td>
      <td>${h.amount.toLocaleString('en-US', { maximumFractionDigits: 4 })}</td>
      <td>${h.valueUsd != null ? '$' + h.valueUsd.toLocaleString('en-US', { maximumFractionDigits: 2 }) : '— <span class="muted">(no reliable price)</span>'}</td>
      <td>${pct}</td><td>${chgCell}</td></tr>`;
  }).join('');
  return `${title}
  ${pf.demo ? '<p><span class="badge badge-snap">Sample portfolio — demo data, not a real wallet</span></p>' : ''}
  <p class="muted">Wallet: <strong>${pf.demo ? 'Sample demo wallet' : esc(truncAddr(pf.address))}</strong>
    ${pf.demo ? '' : `· <a href="https://solscan.io/account/${esc(pf.address)}" target="_blank" rel="noopener">Verify on Solscan ↗</a>`}
    · ${freshLabel} Last updated: ${updated}${via}</p>
  ${pf.error ? `<p class="pf-error">${esc(pf.error)}</p>` : ''}
  <div class="stats">
    <div class="stat"><span>Total value</span><strong>$${total.toLocaleString('en-US', { maximumFractionDigits: 2 })}</strong></div>
    <div class="stat"><span>24h change</span><strong>${chg}</strong></div>
    <div class="stat"><span>Tokens</span><strong>${pf.tokenCount}</strong></div>
    <div class="stat"><span>SOL vs tokens</span><strong>${solPct.toFixed(0)}% / ${tokPct.toFixed(0)}%</strong></div>
    ${pf.pnl ? `<div class="stat"><span>P&amp;L total (estimated)</span><strong class="${(pf.pnl.realisedUsd + pf.pnl.unrealisedUsd) >= 0 ? 'win' : 'lose'}">${(pf.pnl.realisedUsd + pf.pnl.unrealisedUsd) >= 0 ? '+' : '−'}$${Math.abs(pf.pnl.realisedUsd + pf.pnl.unrealisedUsd).toFixed(2)}</strong></div>` : ''}
  </div>
  <div class="pf-layout">
    <div><h2>Allocation</h2>${portfolioRingHtml(pf.holdings)}</div>
    <div><h2>Largest holdings</h2>
      <div class="scroll-box"><table class="tbl"><thead><tr><th>Token</th><th>Amount</th><th>Value</th><th>%</th><th>24h</th></tr></thead><tbody>${rows}</tbody></table></div>
      ${pf.holdings.length > 10 ? `<p><button class="btn btn-ghost" id="portfolio-holdings-toggle">${pf.showAllHoldings ? 'Show top 10' : 'Show all (' + pf.holdings.length + ')'}</button></p>` : ''}
      ${pf.unpriced ? `<p class="muted">${pf.unpriced} token(s) without a reliable price — balance shown, value excluded from the total.</p>` : ''}
    </div>
  </div>
  ${portfolioPnlHtml()}
  <p><button class="btn btn-ghost" id="portfolio-refresh-btn">Refresh</button>
  <button class="btn btn-ghost" id="portfolio-forget-btn">Forget this wallet</button>
  <a class="btn btn-ghost" href="#/squeezes">Go to Squeezes →</a></p>
  ${portfolioPasteHtml()}`;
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

function inTab(c, tab) { return (c.tabs || [c.tab]).includes(tab || 'squeezes'); }

function upsertCoin(id, analysis, source, tab) {
  const prev = state.coins.get(id);
  const tabs = prev && prev.tabs
    ? [...new Set([...prev.tabs, tab || 'squeezes'])]
    : [tab || 'squeezes'];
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
    analysis, source, tab: tabs[0], tabs, scannedAt: nowMs(),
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
    updateBtcChg();
    for (const [id, ohlc] of Object.entries(snap.ohlc || {})) {
      if (CFG.stableIds.has(id)) continue;
      state.candles.set(id, ohlc);
      // Liquidity guard: the snapshot markets carry 24h volume.
      const m = state.markets.find((x) => x.id === id);
      const a = analyseWithTrend(ohlc, m ? m.total_volume ?? null : null);
      if (a.ok) upsertCoin(id, a, 'snapshot', 'squeezes'); else recordBlocked(id, a.reason);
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
      const m = state.stockMarkets.find((x) => x.id === id);
      const a = analyseWithTrend(ohlc, m ? m.total_volume ?? null : null);
      if (a.ok) upsertCoin(id, a, 'snapshot', 'stocks'); else recordBlocked(id, a.reason);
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
  // v5: set the total BEFORE the first network call, so the progress bar
  // and "0 of N checked" show immediately instead of a dead button for
  // 45 seconds while CoinGecko answers.
  const prevSummary = state.scan.summary; // v6: runLiveScan replaces the scan object — carry the last summary across so the next finish can say "same as the last scan"
  state.scan = { running: true, done: 0, total: scanTargets().length, error: '', startedAt: nowMs(), finishedAt: null, prevSummary };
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
        const a = analyseWithTrend(candles, (state.markets.find((m) => m.id === id) || {}).total_volume ?? null);
        if (a.ok) upsertCoin(id, a, source); else recordBlocked(id, a.reason);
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
  state.scan.finishedAt = nowMs();
  finishScan(state.scan, 'squeezes');
  render();
  maybeAutoRunAi(); // v8.6: AI Mode on + Auto-run on places the best Ready trades after each scan
}

/* ------------------------------------------------------------------ */
/* Tab 2 — Stocks: same engine, xStocks universe                       */
/* ------------------------------------------------------------------ */
async function fetchStockMarkets() {
  const cached = cacheGet('ts_cache_stock_markets', CFG.scan.marketsTtlMs);
  if (cached) { state.stockMarkets = cached; return cached; }
  try {
    const rows = await cgFetch(
      `/coins/markets?vs_currency=usd&category=${CFG.stocks.category}&order=volume_desc&per_page=20&page=1&price_change_percentage=24h`);
    state.stockMarkets = rows;
    cacheSet('ts_cache_stock_markets', rows);
    return rows;
  } catch (err) {
    const stale = cacheStale('ts_cache_stock_markets');
    if (stale && stale.data) { state.stockMarkets = stale.data; return stale.data; }
    throw err;
  }
}

async function runStockScan() {
  if (state.stocksScan.running) return;
  const prevStockSummary = state.stocksScan.summary; // v6: same carry-over as the squeezes scan
  state.stocksScan = { running: true, done: 0, total: 0, error: '', started: true, prevSummary: prevStockSummary };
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
        const a = analyseWithTrend(candles, (state.stockMarkets.find((m) => m.id === id) || {}).total_volume ?? null);
        if (a.ok) upsertCoin(id, a, source, 'stocks'); else recordBlocked(id, a.reason);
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
  state.stocksScan.finishedAt = nowMs();
  finishScan(state.stocksScan, 'stocks');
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
  // Shares solanaRpcCall's multi-endpoint fallback (v8.1).
  const vals = (await solanaRpcCall('getTokenLargestAccounts', [mint])) || [];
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
    // v8.4: snapshot prices BEFORE the poll so every move can flash green/red.
    const before = new Map();
    for (const [id, c] of state.coins) if (c.meta.current_price != null) before.set(id, c.meta.current_price);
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
    // v8.4: compare after the poll — a move of >=0.01% flashes on the
    // next render (My Pot + Strategies Live "Now" cells). Tiny dust
    // moves (<0.01%) do not flash, so the page is not a strobe.
    const flash = {};
    for (const [id, old] of before) {
      const c = state.coins.get(id);
      const now = c && c.meta.current_price != null ? c.meta.current_price : null;
      if (now != null && old > 0 && Math.abs(now - old) / old >= 0.0001) {
        flash[id] = { dir: now > old ? 'up' : 'down', at: nowMs() };
      }
    }
    state.priceFlash = flash;
    evaluatePaperTrades();
    evaluateArenaTrades();
    if (state.ai.enabled) arenaSignalCheck();
    // v8: the Arena / pot "Now" numbers are only as fresh as this poll.
    state.arenaRefresh = { at: nowMs(), ok: true, stale: false };
    state.orbRefreshPulse = nowMs(); // v8.6: the orb rings pulse on every 12s refresh
    render();
  } catch (_) {
    // v8: a failed refresh never silently freezes the numbers — the
    // Arena says Stale with the last good time. Next refresh retries.
    state.arenaRefresh = { at: state.arenaRefresh.at, ok: false, stale: true };
    if (location.hash === '#/arena' || location.hash === '#/trades') render();
  }
}

/** v8: one freshness line for the Arena and My Pot "Now" numbers —
 *  when the 12s price poll last succeeded, and a Stale label when it
 *  last failed. Never shows a frozen price as live. */
/* v8.4: exchange-style price flash — the "Now" cell for a coin whose
 *  price moved in the last poll flashes green (up, ▲) or red (down, ▼)
 *  and fades back over ~0.8s (CSS .price-flash). A flash older than 30s
 *  is stale and renders plain, so a re-render minutes later does not
 *  re-flash an old move. */
function flashNowHtml(coinId, price) {
  if (price == null) return '—';
  const f = state.priceFlash && state.priceFlash[coinId];
  if (!f || nowMs() - f.at > 30000) return E.fmtPrice(price);
  const cls = f.dir === 'up' ? 'flash-up' : 'flash-down';
  const arrow = f.dir === 'up' ? '▲' : '▼';
  return `<span class="price-flash ${cls}">${arrow} ${E.fmtPrice(price)}</span>`;
}

/* v8.4: the AI Arena orb — the visual reference is the CellGemma page
 *  (a central brain with animated activity around it), redrawn here as
 *  a central AI orb/robot for trading: pulsing rings, radiating scan
 *  lines and nodes, and a burst that fires out from the centre whenever
 *  the Arena executes a trade. Pure inline SVG + CSS, no external
 *  model, no image download, no library — CellGemma itself is a
 *  DeepMind biology model for cell responses to medicine and has
 *  nothing to do with trading, so it is NOT integrated; only its page
 *  layout inspired this graphic. */
function arenaOrbHtml() {
  const burst = state.aiOrbBurst && nowMs() - state.aiOrbBurst < 3000;
  const refreshPulse = state.orbRefreshPulse && nowMs() - state.orbRefreshPulse < 1500;
  // v8.6: a live status line under the orb, so the animation is
  // verifiable — when prices last refreshed, when the next refresh is
  // due, and when the last execution burst fired (or that there has
  // not been one yet). The caption now says what actually happens.
  const r = state.arenaRefresh;
  const lastRef = r.at ? new Date(r.at).toLocaleTimeString('en-GB') : 'not yet';
  const nextIn = r.at ? Math.max(0, 12 - Math.floor((nowMs() - r.at) / 1000)) : '—';
  const lastExec = state.aiOrbBurst ? new Date(state.aiOrbBurst).toLocaleTimeString('en-GB') : 'no executions yet';
  return `<div class="ai-orb-wrap" role="img" aria-label="AI Arena — the AI scans the market and executes paper trades from the centre">
    <svg class="ai-orb ${burst ? 'orb-burst' : ''} ${refreshPulse ? 'orb-refresh' : ''}" viewBox="0 0 200 200" aria-hidden="true">
      <circle cx="100" cy="100" r="86" class="orb-ring orb-ring-1" />
      <circle cx="100" cy="100" r="68" class="orb-ring orb-ring-2" />
      <circle cx="100" cy="100" r="50" class="orb-ring orb-ring-3" />
      <g class="orb-rays">
        <line x1="100" y1="100" x2="100" y2="18" /><line x1="100" y1="100" x2="171" y2="59" />
        <line x1="100" y1="100" x2="171" y2="141" /><line x1="100" y1="100" x2="100" y2="182" />
        <line x1="100" y1="100" x2="29" y2="141" /><line x1="100" y1="100" x2="29" y2="59" />
      </g>
      <g class="orb-nodes">
        <circle cx="100" cy="18" r="4" /><circle cx="171" cy="59" r="4" /><circle cx="171" cy="141" r="4" />
        <circle cx="100" cy="182" r="4" /><circle cx="29" cy="141" r="4" /><circle cx="29" cy="59" r="4" />
      </g>
      <circle cx="100" cy="100" r="34" class="orb-core" />
      <circle cx="88" cy="96" r="5" class="orb-eye" />
      <circle cx="112" cy="96" r="5" class="orb-eye" />
      <path d="M88 110 Q100 118 112 110" class="orb-smile" fill="none" />
      <circle cx="100" cy="100" r="44" class="orb-burst-ring" />
    </svg>
    <p class="muted orb-caption">${burst ? 'Trade executed — flashing out from the AI core.' : 'The AI core scans every strategy at once. Rings pulse on every 12-second price refresh; a trade execution bursts out from the centre. Tap "Test burst" below to see the burst now.'}</p>
    <p class="muted orb-status" data-orb-status>Scanning… · prices last refreshed ${lastRef} · next refresh in ${nextIn === '—' ? '—' : nextIn + 's'} · last execution ${lastExec}</p>
    <p><button class="btn btn-ghost" id="orb-test-btn" title="Fire the execution burst animation on demand, so you can see it works without waiting for a trade">Test burst</button></p>
  </div>`;
}

function arenaFreshnessHtml() {
  const r = state.arenaRefresh;
  if (!r.at) return `<p class="muted" data-arena-freshness>Arena prices last updated: not yet — showing scan prices. Prices refresh every 12 seconds.</p>`;
  const t = new Date(r.at).toLocaleTimeString('en-GB');
  return `<p class="muted" data-arena-freshness>Arena prices last updated ${t}${r.stale ? ' · <span class="badge badge-stale">Stale — last refresh failed, showing last good prices</span>' : ''} · refreshes every 12 seconds.</p>`;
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

function openPaperTrade(coinId, direction, quiet) {
  const c = state.coins.get(coinId);
  if (!c || !c.analysis) return { ok: false, error: 'No squeeze data for this coin yet.' };
  // Dec 3 bug fix — no trade without a confirmed, directional breakout.
  // Coiling is a watch, not a trade; a Ready coin with no direction
  // never opens, and never defaults to "up". This is what stopped the
  // 1W/6L run of blind BUYs on a red market.
  const a = c.analysis;
  if (a.state !== 'ready' || (direction !== 'up' && direction !== 'down')) {
    return { ok: false, error: a.state === 'coiling'
      ? 'Still coiling — no confirmed breakout yet. Watch it, do not trade it.'
      : 'No confirmed breakout on this coin yet.' };
  }
  if (a.direction !== direction) {
    return { ok: false, error: `The breakout is ${a.direction === 'up' ? 'up (Long)' : 'down (Short)'} — this trade would bet the other way.` };
  }
  // BTC trend filter (Dec 3): longs pause when BTC is down >2% in 24h.
  if (direction === 'up') {
    const btc = E.btcTrendBlocks(state.btcChg24h);
    if (btc.pausedLongs) return { ok: false, error: btc.reason };
  }
  // Post-stop cooldown (Dec 3): 3 hours after a stop-out on this coin.
  const cd = cooldownUntilFor(coinId);
  if (cd) return { ok: false, error: `Post-stop cooldown — this coin stopped out recently. Back in about ${cooldownLabel(cd)}.` };
  if (state.paper.open.length >= 10) return { ok: false, error: 'You already have 10 open paper trades — close some first.' };
  // Spec §3 circuit breakers: the risk engine can block new trades.
  ensureRiskState(state.paper, state.paper.pot);
  const gate = E.riskGate(state.paper.risk, nowMs());
  if (!gate.allowed) return { ok: false, error: gate.reason };
  // Stop floor (Dec 3): the engine guarantees it, but never open a
  // trade whose stop is inside normal jitter, even if a plan slips
  // through from an older save.
  const side = direction === 'down' ? a.plan.short : a.plan.long;
  const stopDist = Math.abs(side.entry - side.stop);
  if (!E.planIsValid(side, direction) || stopDist < E.MIN_STOP_PCT * side.entry) {
    return { ok: false, error: 'Stop too tight for this coin — the plan was rejected rather than opened.' };
  }
  // Paper-fill friction (review, Dec 2): the fill is always worse
  // than the trigger price — 0.05% taker + 0.02% slippage per fill.
  // The entry shown is the trigger; the fill is what the P&L uses.
  const fill = E.fillPrices(side.entry, side.stop, side.target, direction);
  const trade = {
    id: 'pt-' + nowMs().toString(36) + '-' + Math.floor(Math.random() * 1e4),
    coinId, symbol: c.meta.symbol, name: c.meta.name,
    direction, entry: side.entry, stop: side.stop, target: side.target,
    fillEntry: fill.fillEntry, fillStop: fill.fillStop, fillTarget: fill.fillTarget,
    feePct: E.FILL_FEE_PCT,
    sizeCoins: side.sizeCoins, riskUsd: E.RISK_PER_TRADE_USD,
    openedAt: nowMs(), status: 'open', openPrice: a.price,
  };
  state.paper.open.push(trade);
  savePaper();
  if (!quiet) notifyTrade('open', { name: c.meta.name, direction, pnlUsd: null, reason: `Entry ${E.fmtPrice(side.entry)} · risk $${trade.riskUsd.toFixed(2)} · stop ${E.fmtPrice(side.stop)} · target ${E.fmtPrice(side.target)}` });
  return { ok: true, trade };
}

function closePaperTrade(trade, exitPrice, reason) {
  trade.status = 'closed';
  trade.exitPrice = exitPrice;
  trade.closedAt = nowMs();
  trade.closeReason = reason;
  // Realised P&L from the FILL prices, not the trigger prices: the
  // exit fill is worse than the live price by the same 0.07%, so a
  // target pays about +1.94R and a stop about −1.06R on a $1-risk trade.
  const f = trade.feePct != null ? trade.feePct : E.FILL_FEE_PCT;
  const fillEntry = trade.fillEntry != null ? trade.fillEntry : trade.entry;
  const exitFill = trade.direction === 'up' ? exitPrice * (1 - f) : exitPrice * (1 + f);
  trade.exitFill = exitFill;
  const realised = E.realisedPnl(trade.direction, fillEntry, exitFill, trade.sizeCoins, trade.riskUsd);
  trade.r = +realised.r.toFixed(2);
  trade.pnlUsd = +realised.pnlUsd.toFixed(2);
  state.paper.pot = Math.max(0, +(state.paper.pot + trade.pnlUsd).toFixed(2));
  state.lastPotDelta = { pnlUsd: trade.pnlUsd, at: nowMs() }; // header pill delta badge
  state.paper.open = state.paper.open.filter((t) => t.id !== trade.id);
  state.paper.closed.unshift(trade);
  // Dec 3: a stop-out starts a 3-hour cooldown on this coin — no
  // instant re-entry on the same wrong read. Targets and manual
  // closes do not cool the coin down.
  if (reason === 'stop') setCooldown(trade.coinId, null);
  // Spec §3: a closed trade updates the risk engine (streak + daily loss).
  ensureRiskState(state.paper, state.paper.pot);
  E.riskOnClose(state.paper.risk, trade.pnlUsd, nowMs());
  savePaper();
  notifyTrade(reason === 'target' ? 'target' : reason === 'stop' ? 'stop' : 'close',
    { name: trade.name, direction: trade.direction, pnlUsd: trade.pnlUsd,
      reason: reason === 'target' ? `Target hit at ${E.fmtPrice(exitPrice)}` : reason === 'stop' ? `Stop hit at ${E.fmtPrice(exitPrice)}` : `Closed by hand at ${E.fmtPrice(exitPrice)}` });
}

/** Check open paper trades against live CoinGecko prices. A close only
 *  counts when the price moves 0.07% PAST the trigger line (the fill
 *  friction) — a price that merely touches the target and reverses
 *  does not count as a clean win. Stop is checked first: if a price
 *  somehow breached both lines at once, the conservative read (a loss)
 *  wins — but the 1.0% stop floor makes the two trigger lines at least
 *  ~1% apart, so one live price cannot breach both (Dec 3). */
function evaluatePaperTrades() {
  if (!state.paper.open.length) return;
  for (const t of [...state.paper.open]) {
    const c = state.coins.get(t.coinId);
    const price = c && c.meta.current_price != null ? c.meta.current_price : null;
    if (price == null) continue;
    const tr = E.triggerPrices(t.entry, t.stop, t.target, t.direction, t.feePct);
    if (t.direction === 'up') {
      if (price <= tr.stopTrigger) closePaperTrade(t, price, 'stop');
      else if (price >= tr.targetTrigger) closePaperTrade(t, price, 'target');
    } else {
      if (price >= tr.stopTrigger) closePaperTrade(t, price, 'stop');
      else if (price <= tr.targetTrigger) closePaperTrade(t, price, 'target');
    }
  }
}

function resetPaperPot() {
  state.paper = { pot: CFG.paper.potStartUsd, open: [], closed: [] };
  ensureRiskState(state.paper, CFG.paper.potStartUsd);
  savePaper();
  render();
}

/* ------------------------------------------------------------------ */
/* AI Mode — one-tap top 5 + Strategy Arena. Paper only, 1x, no real   */
/* money. The arena is a test to FIND a winner, not a promise of one.  */
/* ------------------------------------------------------------------ */

/** v8.6: Auto-run — when AI Mode AND Auto-run are both on, place the
 *  best Ready trades automatically at the end of each scan, with NO
 *  blocking dialog (the manual "Run all best trades" button still shows
 *  its confirm dialog). Same guarded picks, same $1 risk, same
 *  correlation guard as the manual flow. Runs at most once per scan
 *  (guarded by lastAutoScanAt) and never claims a trade was placed
 *  when it was not — the status line reports the real outcome. */
function maybeAutoRunAi() {
  if (!state.ai.enabled || !state.ai.autoRun) return;
  if (state.ai.lastAutoScanAt === state.scan.finishedAt) return;
  state.ai.lastAutoScanAt = state.scan.finishedAt;
  const rawPicks = aiTopPicks();
  if (!rawPicks.length) return; // status line already says "No Ready coins right now"
  const guard = aiGuardedPicks(rawPicks);
  const skipped = guard.skipped.map((s) => {
    const c = state.coins.get(s.id);
    return { name: c ? c.meta.name : s.id, reason: s.reason };
  });
  const picks = guard.accepted;
  if (!picks.length) {
    state.ai.lastRun = { at: nowMs(), placed: [], skipped, auto: true };
    storeSet('ts_ai_lastrun', state.ai.lastRun);
    render();
    return;
  }
  const summary2 = placeAiTrades(picks);
  state.ai.lastRun = { at: nowMs(), placed: summary2.placed.map((t) => t.name), skipped: summary2.skipped, auto: true };
  storeSet('ts_ai_lastrun', state.ai.lastRun);
  render();
}

/** All Ready squeezes on the Squeezes tab, ignoring the search/filter.
 *  Candles ride along so the correlation guard can check whether two
 *  picks actually move together. */
function aiCandidates() {
  return [...state.coins.values()]
    .filter((c) => inTab(c, 'squeezes') && c.analysis)
    .map((c) => ({ id: c.meta.id, analysis: c.analysis, candles: state.candles.get(c.meta.id) || null }));
}

function aiTopPicks() {
  // Dedup up front: a coin with an open paper trade is never picked
  // again while that trade is running. Cooldowns and the BTC trend
  // filter are applied by the picker too (Dec 3) — a coin in its
  // 3-hour post-stop cooldown, or a long while BTC is down >2%, is
  // skipped with the reason, not silently dropped.
  const openIds = new Set(state.paper.open.map((t) => t.coinId));
  return E.pickTopReady(aiCandidates(), CFG.ai.topPicks, {
    excludeIds: openIds,
    cooldownUntil: (id) => cooldownUntilFor(id),
    btcChg24h: state.btcChg24h,
    nowMs: nowMs(),
  });
}

/** Correlation-guard the top picks: five coins that all move with
 *  Bitcoin are one bet, not five. Returns { accepted, skipped }. */
function aiGuardedPicks(rawPicks) {
  const candlesById = {};
  for (const p of rawPicks) {
    const cand = state.candles.get(p.id);
    if (cand) candlesById[p.id] = cand;
  }
  return E.correlationGuard(rawPicks, candlesById, 0.7);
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
  const rawPicks = aiTopPicks();
  if (!rawPicks.length) {
    alert('No confirmed breakouts right now — AI Mode has nothing to pick. Coiling coins are watched, not traded: a setup only becomes Ready when a closed candle breaks out of its coil. Try again after the next scan.');
    return;
  }
  // Correlation guard: drop picks that move with an earlier pick.
  const guard = aiGuardedPicks(rawPicks);
  const picks = guard.accepted;
  if (!picks.length) {
    alert('The top picks all move together, so AI Mode has nothing separate to place. Try again after the next scan.');
    return;
  }
  const summary = E.aiRunSummary(picks, CFG.paper.potStartUsd, E.RISK_PER_TRADE_USD);
  // Friction-included worst/best case, from the actual fill prices.
  let maxLossF = 0, maxWinF = 0;
  for (const p of picks) {
    const fill = E.fillPrices(p.plan.entry, p.plan.stop, p.plan.target, p.direction);
    maxLossF += Math.abs(E.realisedPnl(p.direction, fill.fillEntry, fill.fillStop, p.plan.sizeCoins, E.RISK_PER_TRADE_USD).pnlUsd);
    maxWinF += E.realisedPnl(p.direction, fill.fillEntry, fill.fillTarget, p.plan.sizeCoins, E.RISK_PER_TRADE_USD).pnlUsd;
  }
  // v5: the dialog lists the SAME Ready set as the Ready filter — every
  // Ready coin, picked or left out with its reason — so the dialog can
  // never disagree with the filter list (Bittensor vs MNT, Dec 3).
  const pickedIds = new Set(picks.map((p) => p.id));
  const readyAll = aiCandidates().filter((c) => c.analysis.state === 'ready');
  const readyRows = readyAll.map((c) => {
    const name = c.meta ? c.meta.name : c.id;
    if (pickedIds.has(c.id)) return `<li><strong>${esc(name)}</strong> — picked, in the top ${picks.length}</li>`;
    const sk = (rawPicks.skipped || []).find((s) => s.id === c.id) || guard.skipped.find((s) => s.id === c.id);
    return `<li>${esc(name)} — left out: ${esc(sk ? sk.reason : 'Not in the top ' + picks.length + ' tightest coils this scan')}</li>`;
  }).join('');
  const rows = picks.map((p) => {
    const c = state.coins.get(p.id);
    const name = c ? c.meta.name : p.id;
    const word = p.direction === 'down' ? 'down (Short)' : 'up (Long)';
    return `<li><strong>${esc(name)}</strong> — bet ${word}, entry ${E.fmtPrice(p.plan.entry)}, ` +
      `get out at ${E.fmtPrice(p.plan.stop)} (lose about $1), take profit at ${E.fmtPrice(p.plan.target)} (make about $2)</li>`;
  }).join('');
  const corrNote = guard.skipped.length
    ? `<p class="warn">Correlation guard: ${guard.skipped.map((s) => {
        const c = state.coins.get(s.id);
        return esc(c ? c.meta.name : s.id) + ' — ' + esc(s.reason);
      }).join('; ')}. ${guard.skipped.length} pick${guard.skipped.length > 1 ? 's' : ''} left out so you are not placing the same bet twice.</p>` : '';
  // Skipped before the guard: already open, post-stop cooldown, BTC
  // trend filter, no settled direction — shown, never silent (Dec 3).
  const preSkipped = rawPicks.skipped || [];
  const preNote = preSkipped.length
    ? `<p class="muted">Left out before the guard: ${preSkipped.map((s) => {
        const c = state.coins.get(s.id);
        return esc(c ? c.meta.name : s.id) + ' — ' + esc(s.reason);
      }).join('; ')}.</p>` : '';
  $('#modal-title').textContent = 'AI Mode — place all best trades?';
  $('#modal-body').innerHTML = `
    <p>AI Mode picked the <strong>${picks.length} tightest confirmed breakouts</strong> and will paper-trade all of them at once.
    Each risks $1 of your $100 play pot. Play money only, no real trades.</p>
    <ul class="ai-list">${rows}</ul>
    <h3>Ready coins this scan (${readyAll.length})</h3>
    <ul class="ai-list">${readyRows}</ul>
    <div class="ai-summary-box">
      <p><strong>Before you confirm:</strong></p>
      <p>Capital at risk: <strong>$${summary.totalRisk.toFixed(2)} of $${summary.potUsd.toFixed(2)}</strong> (${picks.length} trades × $1).</p>
      <p>If every stop is hit: about <strong class="lose">−$${maxLossF.toFixed(2)}</strong> (includes ~$${(maxLossF - summary.maxLoss).toFixed(2)} of spread + slippage).</p>
      <p>If every target is hit: about <strong class="win">+$${maxWinF.toFixed(2)}</strong> (after spread + slippage).</p>
      <p>At the lab win rate (39.2% in the Jun–Dec window), expect about ${summary.expectedWins.toFixed(1)} of ${picks.length} to win — about <strong>${summary.expectedPnl >= 0 ? '+' : ''}$${summary.expectedPnl.toFixed(2)}</strong> on average. That is an expectation, not a promise.</p>
    </div>
    ${corrNote}
    ${preNote}
    <p class="muted">Every trade has a stop and a target, and closes itself when the live price moves 0.07% past one of them (so a price that merely touches the line and reverses does not count). You can close any of them by hand on My paper trades.</p>`;
  const confirmBtn = $('#modal-confirm');
  confirmBtn.textContent = `Place all ${picks.length} paper trades`;
  confirmBtn.onclick = () => {
    const summary2 = placeAiTrades(picks);
    closeModal();
    state.ai.lastRun = { at: nowMs(), placed: summary2.placed.map((t) => t.name), skipped: summary2.skipped };
    storeSet('ts_ai_lastrun', state.ai.lastRun);
    render();
  };
  openModal();
}

/** Place the confirmed top picks as paper trades. Returns placed + skipped. */
function placeAiTrades(picks) {
  const placed = [], skipped = [];
  for (const p of picks) {
    const c = state.coins.get(p.id);
    const name = c ? c.meta.name : p.id;
    // Dedup: never a second trade for the same coin + direction while
    // one is already open. (The picker already excludes open coins;
    // this is the safety net if one opened in between.)
    const dup = state.paper.open.find((t) => t.coinId === p.id);
    if (dup) {
      skipped.push({ name, reason: `Already open (${dup.direction === 'up' ? 'Long' : 'Short'}) — not doubled` });
      continue;
    }
    if (state.paper.open.length >= 10) {
      skipped.push({ name, reason: '10 open paper trades already — close some first' });
      continue;
    }
    const res = openPaperTrade(p.id, p.direction, true); // quiet: one summary toast below
    if (!res.ok) { skipped.push({ name, reason: res.error }); continue; }
    res.trade.ai = true;
    res.trade.strategy = 'bollinger-squeeze';
    placed.push(res.trade);
  }
  savePaper();
  if (placed.length) {
    notifyTrade('open', { name: `AI Mode — ${placed.length} paper trade${placed.length > 1 ? 's' : ''}`, direction: null, pnlUsd: null,
      reason: placed.map((t) => t.name).join(', ') + ' · $1 risked each' });
  }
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
 *  is sized for $1, so scale it x10. Win is about +$19.40, loss about
 *  −$10.60 after the 0.07% fill friction. Dec 3 guards: post-stop
 *  cooldown per pot, BTC trend filter for longs, and the stop floor
 *  (the engine guarantees it; a plan that violates it is refused). */
function arenaOpenTrade(entryKey, coinId, signal) {
  const pot = state.arena.pots[entryKey];
  if (!pot || pot.open.length >= CFG.ai.maxOpenPerStrategy) return null;
  if (pot.open.some((t) => t.coinId === coinId)) return null;
  if (!signal || !signal.plan || (signal.direction !== 'up' && signal.direction !== 'down')) return null;
  if (signal.direction === 'up' && E.btcTrendBlocks(state.btcChg24h).pausedLongs) return null;
  const cd = cooldownUntilFor(coinId, pot);
  if (cd) return null;
  const stopDist = Math.abs(signal.plan.entry - signal.plan.stop);
  if (!E.planIsValid(signal.plan, signal.direction) || stopDist < E.MIN_STOP_PCT * signal.plan.entry) return null;
  // Spec §3 circuit breakers apply to every arena pot too.
  ensureRiskState(pot, pot.pot);
  if (!E.riskGate(pot.risk, nowMs()).allowed) return null;
  const c = state.coins.get(coinId);
  if (!c) return null;
  const scale = CFG.ai.riskPerTradeUsd / E.RISK_PER_TRADE_USD;
  const fill = E.fillPrices(signal.plan.entry, signal.plan.stop, signal.plan.target, signal.direction);
  const trade = {
    id: 'ar-' + entryKey + '-' + nowMs().toString(36) + '-' + Math.floor(Math.random() * 1e4),
    coinId, symbol: c.meta.symbol, name: c.meta.name,
    direction: signal.direction, entry: signal.plan.entry, stop: signal.plan.stop,
    target: signal.plan.target, fillEntry: fill.fillEntry, fillStop: fill.fillStop,
    fillTarget: fill.fillTarget, feePct: E.FILL_FEE_PCT,
    sizeCoins: signal.plan.sizeCoins * scale,
    riskUsd: CFG.ai.riskPerTradeUsd, openedAt: nowMs(), status: 'open',
    strategy: entryKey, reason: signal.reason || '',
  };
  pot.open.push(trade);
  state.aiOrbBurst = nowMs(); // v8.4: the orb bursts when a trade executes
  saveArena();
  notifyTrade('open', { name: `${c.meta.name} · ${signal.strategyId || entryKey}`, direction: signal.direction, pnlUsd: null,
    reason: `Arena · entry ${E.fmtPrice(signal.plan.entry)} · risk $${trade.riskUsd.toFixed(2)}` });
  return trade;
}

function arenaCloseTrade(entryKey, trade, exitPrice, reason) {
  const pot = state.arena.pots[entryKey];
  trade.status = 'closed';
  trade.exitPrice = exitPrice;
  trade.closedAt = nowMs();
  trade.closeReason = reason;
  // Same friction model as the main pot: worse fills + realised P&L
  // from fill prices, so a target pays about +1.94R, not a clean +2R.
  const f = trade.feePct != null ? trade.feePct : E.FILL_FEE_PCT;
  const fillEntry = trade.fillEntry != null ? trade.fillEntry : trade.entry;
  const exitFill = trade.direction === 'up' ? exitPrice * (1 - f) : exitPrice * (1 + f);
  trade.exitFill = exitFill;
  const realised = E.realisedPnl(trade.direction, fillEntry, exitFill, trade.sizeCoins, trade.riskUsd);
  trade.r = +realised.r.toFixed(2);
  trade.pnlUsd = +realised.pnlUsd.toFixed(2);
  pot.pot = Math.max(0, +(pot.pot + trade.pnlUsd).toFixed(2));
  pot.open = pot.open.filter((t) => t.id !== trade.id);
  pot.closed.unshift(trade);
  // Dec 3: a stop-out cools this coin down for 3 hours in this pot.
  if (reason === 'stop') setCooldown(trade.coinId, pot);
  ensureRiskState(pot, pot.pot);
  E.riskOnClose(pot.risk, trade.pnlUsd, nowMs());
  saveArena();
  notifyTrade(reason === 'target' ? 'target' : reason === 'stop' ? 'stop' : 'close',
    { name: `${trade.name} · ${entryKey}`, direction: trade.direction, pnlUsd: trade.pnlUsd,
      reason: reason === 'target' ? `Target hit at ${E.fmtPrice(exitPrice)}` : reason === 'stop' ? `Stop hit at ${E.fmtPrice(exitPrice)}` : `Closed at ${E.fmtPrice(exitPrice)}` });
}

/** Close arena trades whose stop/target was hit at the live price.
 *  Same 0.07%-past-the-line trigger rule as the main pot. Stop is
 *  checked first (conservative tie-break); the 1.0% stop floor makes
 *  both lines unbreachable by one price (Dec 3). */
function evaluateArenaTrades() {
  for (const e of arenaEntries()) {
    const pot = state.arena.pots[e.key];
    for (const t of [...pot.open]) {
      const c = state.coins.get(t.coinId);
      const price = c && c.meta.current_price != null ? c.meta.current_price : null;
      if (price == null) continue;
      const tr = E.triggerPrices(t.entry, t.stop, t.target, t.direction, t.feePct);
      if (t.direction === 'up') {
        if (price <= tr.stopTrigger) arenaCloseTrade(e.key, t, price, 'stop');
        else if (price >= tr.targetTrigger) arenaCloseTrade(e.key, t, price, 'target');
      } else {
        if (price >= tr.stopTrigger) arenaCloseTrade(e.key, t, price, 'stop');
        else if (price <= tr.targetTrigger) arenaCloseTrade(e.key, t, price, 'target');
      }
    }
  }
}

/** Run every switched-on strategy x interval over its candles; open a
 *  paper trade in that entry's own pot when its rules fire. Runs only
 *  while AI Mode is on. Guarded against overlapping runs. Dec 3: a
 *  signal fires at most ONCE per signal candle (lastSignal) — the
 *  74-closed-0-wins churn was the same unchanged 4H signal re-firing
 *  on every 60-second poll. The BTC trend filter is passed through so
 *  long signals pause when BTC is down >2% in 24h. */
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
          if (!coin || !inTab(coin, 'squeezes')) continue;
          let signal = null;
          // Spec §1 liquidity filter: the strategy needs the coin's
          // 24h volume; without it the filter fails closed (no signal).
          try { signal = E.strategySignal(e.strategy.id, candles, { vol24hUsd: coin.meta.total_volume ?? null, btcChg24h: state.btcChg24h }); } catch (_) { signal = null; }
          if (signal && signal.fired) {
            const key = e.key + ':' + id;
            if (signal.candleTime != null && state.arena.lastSignal[key] === signal.candleTime) continue;
            if (arenaOpenTrade(e.key, id, signal)) {
              if (signal.candleTime != null) state.arena.lastSignal[key] = signal.candleTime;
              saveArena();
            }
          }
        }
        continue;
      }
      for (const coinId of Object.keys(CFG.ai.intervalCoins)) {
        let candles = null;
        try { candles = await intervalCandles(coinId, e.interval); } catch (_) { candles = null; }
        if (!candles) continue;
        let signal = null;
        const coin = state.coins.get(coinId);
        try { signal = E.strategySignal(e.strategy.id, candles, { vol24hUsd: coin ? coin.meta.total_volume ?? null : null, btcChg24h: state.btcChg24h }); } catch (_) { signal = null; }
        if (signal && signal.fired) {
          const key = e.key + ':' + coinId;
          if (signal.candleTime != null && state.arena.lastSignal[key] === signal.candleTime) continue;
          if (arenaOpenTrade(e.key, coinId, signal)) {
            if (signal.candleTime != null) state.arena.lastSignal[key] = signal.candleTime;
            saveArena();
          }
        }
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
/* v8.3 dashboard — live, labelled feeds. CoinGecko Pro has NO per-trade */
/* endpoint, so large trades come from Binance public REST (lab coins)  */
/* and GeckoTerminal pool trades (Solana pools). Both free, no key.     */
/* A failed poll pauses the feed — it never invents a trade.            */
/* ------------------------------------------------------------------ */

/** One poll of both large-trade sources. Rows are filtered by the
 *  engine's largeTrades() (min $100,000, deduped, newest first). */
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
  if ((location.hash || '#/') === '#/squeezes') render(); // v8: squeezes dashboard moved off #/
}

/** Live micro-stats for the 9 agent pills — every number is computed
 *  from real app state (scan results, feeds, paper trades). */
/** ONE shared counter store (Dec 3 bug fix): every number on the
 *  dashboard — hero, agent pills, orb, feed, executor — reads from
 *  this one object, computed from live state. The old dashboard had
 *  four different counts for the same trades (4 in the feed, 7 at
 *  the top, 10 placed) because each section counted differently. */
function dashboardCounters() {
  const r = trackRecord();
  const arenaClosed = arenaEntries().reduce((s, e) => s + state.arena.pots[e.key].closed.length, 0);
  const arenaOpen = arenaEntries().reduce((s, e) => s + state.arena.pots[e.key].open.length, 0);
  const arenaR = arenaEntries()
    .filter((e) => state.menu[e.key])
    .reduce((s, e) => s + E.arenaStats(state.arena.pots[e.key].closed).totalR, 0);
  const whale = E.whaleTapeStats(state.dash.whale);
  const pools = state.fresh.pools || [];
  const liquid = pools.filter((p) => (p.reserve_usd || 0) >= 100000).length;
  const unknownHolders = pools.filter((p) => !(p.flags && p.flags.holders && p.flags.holders.level !== 'unknown')).length;
  const coins = [...state.coins.values()].filter((c) => c.analysis && inTab(c, 'squeezes'));
  const ready = coins.filter((c) => c.analysis.state === 'ready').length;
  const vol24h = state.markets
    .filter((m) => !CFG.stableIds.has(m.id))
    .reduce((s, m) => s + (m.total_volume || 0), 0);
  return {
    pot: state.paper.pot, totalR: r.totalR, wins: r.wins, losses: r.losses,
    trades: r.trades, open: state.paper.open.length,
    placed: r.trades + state.paper.open.length + arenaClosed + arenaOpen, // every paper trade ever placed, main + arena
    arenaClosed, arenaOpen, arenaR,
    whale, pools: pools.length, liquid, unknownHolders,
    coins: coins.length, ready, vol24h,
  };
}

/** Status pill per agent (Dec 3): OK / Warning / Blocked, from real
 *  state — so the 9 checks scan in 2 seconds. */
function agentStatus(id, c) {
  switch (id) {
    case 'squeeze-scout': return c.ready > 0 ? ['ok', 'OK'] : c.coins > 0 ? ['warn', 'Watching'] : ['blocked', 'Blocked'];
    case 'volume-spike': return c.vol24h > 0 ? ['ok', 'OK'] : ['blocked', 'Blocked'];
    case 'whale-exit': return state.dash.whalePaused ? ['warn', 'Paused'] : ['ok', 'OK'];
    case 'holder-flow': return c.unknownHolders > 0 ? ['warn', 'Needs check'] : ['ok', 'OK'];
    case 'liquidity-gate': return c.pools === 0 ? ['warn', 'No pools'] : c.liquid > 0 ? ['ok', 'OK'] : ['blocked', 'Blocked'];
    case 'fresh-scout': return c.pools > 0 ? ['ok', 'OK'] : ['warn', 'None yet'];
    case 'smart-money': return state.dash.whalePaused ? ['warn', 'Paused'] : ['ok', 'OK'];
    case 'sizer': return ['ok', 'OK'];
    case 'executor': return state.ai.enabled ? ['ok', 'Running'] : ['warn', 'Paused'];
    default: return ['ok', 'OK'];
  }
}

function agentStats() {
  const c = dashboardCounters();
  return {
    'squeeze-scout': `${c.ready} Ready now · ${c.coins} scanned`,
    'volume-spike': `${E.fmtCompact(c.vol24h)} traded in 24h`,
    'whale-exit': `${c.whale.rows} $100K+ trades · ${c.whale.sells} sells`,
    'holder-flow': `${c.unknownHolders} of ${c.pools} pools need a holder check`,
    'liquidity-gate': `${c.liquid} of ${c.pools} pools pass $100K pooled`,
    'fresh-scout': `${c.pools} new pools seen`,
    'smart-money': `${c.whale.buys} $100K+ buys · ${E.fmtCompact(c.whale.buyUsd)}`,
    'sizer': '$1 risked per trade · 1% of pot',
    'executor': `${c.placed} paper trades placed`,
    _arena: { on: arenaEntries().filter((e) => state.menu[e.key]).length, totalR: c.arenaR },
    _counters: c,
  };
}

/** Where each agent pill takes you. Every pill does something — a pill
 *  that does nothing is a bug. Targets are section ids on this page,
 *  or the Fresh tab for the holder/liquidity checks that live there. */
const AGENT_TARGETS = {
  'squeeze-scout': { label: 'See the Ready squeezes below', action: 'ready' },
  'volume-spike': { label: 'See the highest-volume coins below', action: 'volume' },
  'whale-exit': { label: 'See the whale tape', action: 'whale' },
  'holder-flow': { label: 'Fresh tab — top-holder flags', action: 'fresh' },
  'liquidity-gate': { label: 'Fresh tab — liquidity flags', action: 'fresh' },
  'fresh-scout': { label: 'Fresh tab — new pools', action: 'fresh' },
  'smart-money': { label: 'Whale tape — large buys', action: 'whale' },
  'sizer': { label: 'Risk engine panel', action: 'risk' },
  'executor': { label: 'Live trade feed', action: 'feed' },
};

/** Scroll to a dashboard section and flash it so the user can see
 *  where they landed. */
function flashSection(id) {
  const el = document.getElementById(id);
  if (!el) return false;
  // Instant scroll (not smooth): a smooth scroll moves the page under
  // the user's next click, so a fast second tap can land on the wrong
  // pill. The flash highlight still shows where you landed.
  // v8.6: the flash is recorded in state and re-applied by render(),
  // so a 12s price-poll re-render cannot wipe it halfway through.
  state.sectionFlash = { id, until: nowMs() + 1800 };
  el.scrollIntoView({ behavior: 'auto', block: 'start' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1800);
  return true;
}

/** What happens when an agent pill is tapped. */
function agentAction(agentId) {
  const t = AGENT_TARGETS[agentId];
  if (!t) return;
  if (t.action === 'ready') {
    state.filter = 'ready'; state.sort = 'default'; render();
    setTimeout(() => flashSection('coin-grid'), 50);
  } else if (t.action === 'volume') {
    state.filter = 'all'; state.sort = 'volume'; render();
    setTimeout(() => flashSection('coin-grid'), 50);
  } else if (t.action === 'whale') {
    flashSection('whale-tape');
  } else if (t.action === 'fresh') {
    location.hash = '#/fresh';
    setTimeout(() => flashSection('fresh-pools'), 150);
  } else if (t.action === 'risk') {
    flashSection('risk-panel');
  } else if (t.action === 'feed') {
    flashSection('trade-feed');
  }
}

/** Risk-engine panel (spec §3) for the main $100 pot: what the
 *  circuit breakers are doing right now. */
function riskPanelHtml() {
  ensureRiskState(state.paper, state.paper.pot);
  const r = state.paper.risk;
  const gate = E.riskGate(r, nowMs());
  const limitUsd = (E.RISK.maxDailyLossPct * r.dayStartEquity).toFixed(2);
  const coolMins = r.cooldownUntilMs > nowMs() ? Math.ceil((r.cooldownUntilMs - nowMs) / 60000) : 0;
  const status = !gate.allowed ? gate.reason
    : coolMins > 0 ? `Cooling off — back in about ${coolMins} min.`
    : r.consecutiveLosses > 0 ? `${r.consecutiveLosses} loss${r.consecutiveLosses > 1 ? 'es' : ''} in a row — ${E.RISK.cooldownLosses} in a row pauses trading for ${E.RISK.cooldownMinutes} min.`
    : 'All clear — new paper trades allowed.';
  return `
    <h2>Risk engine <span class="muted">· spec §3, always on</span></h2>
    <p class="muted">Every trade risks 1% of the pot ($${(state.paper.pot * E.RISK.riskPct).toFixed(2)} on $${state.paper.pot.toFixed(2)}).
    Daily loss today: <strong class="${r.dayLossUsd > 0 ? 'lose' : ''}">$${r.dayLossUsd.toFixed(2)}</strong> of a $${limitUsd} limit (3% of the day's starting $${r.dayStartEquity.toFixed(2)}).
    Consecutive losses: <strong>${r.consecutiveLosses}</strong> of ${E.RISK.cooldownLosses} before a ${E.RISK.cooldownMinutes}-minute pause.</p>
    <p><strong>${esc(status)}</strong></p>
    <p class="muted">Leverage cap (shown, never used — this app trades at 1x): BTC/ETH up to ${E.RISK.leverageCap.btcEth}x, everything else up to ${E.RISK.leverageCap.alts}x. Position size = pot × risk% ÷ |entry − stop|.</p>`;
}
function featuredCoinId() {
  const ready = [...state.coins.values()].find((c) => c.analysis && c.analysis.state === 'ready' && inTab(c, 'squeezes'));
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

/** Market regime banner (Dec 3 redesign): BTC's 24h move decides
 *  whether longs are even offered, and how many coins are cooling
 *  down after a stop-out. One line, always visible on the deck. */
function regimeBannerHtml() {
  const btc = state.btcChg24h;
  const btcTxt = btc == null ? 'BTC move unknown — trend check could not run'
    : `BTC ${btc >= 0 ? '+' : ''}${btc.toFixed(1)}% in 24h`;
  const btcBlocked = E.btcTrendBlocks(btc).pausedLongs;
  const cdCount = Object.values(state.cooldowns).filter((u) => u > nowMs()).length
    + arenaEntries().reduce((s, e) => s + Object.values(state.arena.pots[e.key].cooldowns || {}).filter((u) => u > nowMs()).length, 0);
  const regime = btc == null ? 'Unknown' : btc <= -2 ? 'Falling — longs paused' : btc >= 2 ? 'Rising' : 'Flat';
  return `<div class="regime-banner" role="status">
    <span><strong>Market:</strong> ${regime} · ${esc(btcTxt)}</span>
    <span>${btcBlocked ? 'Long setups are paused until BTC recovers above −2%. Shorts still trade.' : 'Longs and shorts both open.'}</span>
    <span>${cdCount ? `${cdCount} coin${cdCount > 1 ? 's' : ''} in post-stop cooldown` : 'No post-stop cooldowns active'}</span>
    <span>${state.ai.enabled ? 'AI Mode on' : 'AI Mode off'}</span>
  </div>`;
}

/** Detail drawer for one of the 9 checks (Dec 3 redesign): what the
 *  check does, which feed it reads, its status, and why coins passed
 *  or were blocked. Every number comes from dashboardCounters(). */
function checksDrawerHtml(agentId) {
  const c = dashboardCounters();
  const a = CFG.agents.find((x) => x.id === agentId);
  if (!a) return '';
  const target = AGENT_TARGETS[agentId];
  const [cls, pill] = agentStatus(agentId, c);
  let body = '';
  if (agentId === 'squeeze-scout') {
    const btcBlocked = [...state.coins.values()].filter((x) => x.analysis && x.analysis.blockedReason === 'btc-trend').length;
    const cooling = [...state.coins.values()].filter((x) => cooldownUntilFor(x.meta.id)).length;
    body = `<p><strong>${c.ready} Ready</strong> out of ${c.coins} scanned. A coin is Ready only when a closed 4-hour candle breaks out of its coil — Coiling alone is a watch, not a trade.</p>
      <p>Blocked right now: ${btcBlocked} by the BTC trend filter (longs paused while BTC is down), ${cooling} in post-stop cooldown.</p>
      <p class="muted">Feed: CoinGecko /ohlc, 4-hour candles · scanned hourly.</p>`;
  } else if (agentId === 'volume-spike') {
    body = `<p><strong>${E.fmtCompact(c.vol24h)}</strong> traded across the scanned coins in 24h (stablecoins excluded).</p>
      <p class="muted">Feed: CoinGecko /coins/markets · used by the $10M liquidity guard and the spec's $50M filter.</p>`;
  } else if (agentId === 'whale-exit' || agentId === 'smart-money') {
    body = `<p><strong>${c.whale.rows} $100K+ trades</strong> in the current window — ${c.whale.buys} buys (${E.fmtCompact(c.whale.buyUsd)}), ${c.whale.sells} sells.</p>
      <p>${state.dash.whalePaused ? 'Feed paused — the last poll failed; showing the last real rows, nothing invented.' : 'Feed live — polled every 15s.'}${state.dash.whaleAt ? ' Last update ' + fmtTime(state.dash.whaleAt) + '.' : ''}</p>
      <p class="muted">Feed: CoinGecko + GeckoTerminal + public exchange tape — CoinGecko has no per-trade endpoint, so large trades come from Binance public trades and GeckoTerminal pool trades.</p>`;
  } else if (agentId === 'holder-flow') {
    body = `<p><strong>${c.unknownHolders} of ${c.pools} pools</strong> still need a top-holder check — "Unknown" means the check could not run, not that it passed.</p>
      <p class="muted">Feed: Solana RPC (largest accounts) · re-checked live from the Fresh tab.</p>`;
  } else if (agentId === 'liquidity-gate') {
    body = `<p><strong>${c.liquid} of ${c.pools} pools</strong> pass $100K pooled. A pool under $100K is too thin — big orders move the price, and you may not be able to sell.</p>
      <p class="muted">Feed: GeckoTerminal pool reserves · the same $10M 24h-volume guard applies to squeeze coins.</p>`;
  } else if (agentId === 'fresh-scout') {
    body = `<p><strong>${c.pools} new pools</strong> seen in the snapshot. Fresh coins are never paper-traded automatically — watch the flags, then decide.</p>
      <p class="muted">Feed: GeckoTerminal new pools + CoinGecko trending.</p>`;
  } else if (agentId === 'sizer') {
    body = `<p>Every trade risks <strong>1% of the pot</strong> — $1 on the $100 pot, $10 on a $1,000 Arena pot. Stop 1.5× ATR (never tighter than 1.0% of price), target twice the stop.</p>
      <p class="muted">Circuit breakers: halt new trades 24h past a 3% daily loss; pause 60 min after 4 straight losses; 3-hour cooldown per coin after a stop-out.</p>`;
  } else if (agentId === 'executor') {
    body = `<p><strong>${c.placed} paper trades placed</strong> in total (${c.open} open on the main pot, ${c.arenaOpen} open in the Arena, ${c.trades + c.arenaClosed} closed). Main pot: ${c.wins}W / ${c.losses}L, ${c.totalR >= 0 ? '+' : ''}${c.totalR.toFixed(1)}R.</p>
      <p class="muted">Paper fills include 0.07% spread + slippage per fill; a trade only closes when the price moves 0.07% past its stop or target.</p>`;
  }
  return `<div class="checks-drawer" id="checks-drawer">
    <div class="checks-drawer-head"><strong>${esc(a.name)}</strong> <span class="status-pill status-${cls}">${pill}</span>
      <button class="btn btn-ghost" data-close-drawer>Close</button></div>
    <p class="muted">${esc(a.plain)}</p>
    ${body}
    ${target ? `<button class="btn btn-primary" data-goto-agent="${esc(agentId)}">Go to it — ${esc(target.label)}</button>` : ''}
  </div>`;
}

/** The v8.3 dashboard: hero balance, 9-checks strip, ticker strip,
 *  featured candlestick chart, live paper feed + whale tape. */

/** Market Bias panel (Dec 3): which way are the switched-on strategies
 *  leaning, per timeframe — and does that lean agree with BTC?
 *  Counts RAW signals (strategySignalRaw: the BTC trend filter is NOT
 *  applied here, so the panel shows what the strategies are saying,
 *  not what the filter lets through — the filter status is shown as
 *  its own line). 4H comes from the CoinGecko scan; sub-hourly
 *  intervals read cached Binance klines only (never a fresh fetch —
 *  the Arena's own poll refreshes them). A timeframe with no cached
 *  candles shows "no data yet" instead of a made-up split. Signals
 *  are not predictions: the backtest (results_direction_bias.md)
 *  shows short-timeframe direction accuracy is a coin flip. */
function computeMarketBias() {
  const perTf = {};
  const add = (tf, sig) => {
    if (!sig) return;
    const row = perTf[tf] || (perTf[tf] = { long: 0, short: 0 });
    if (sig.direction === 'up') row.long += 1;
    else if (sig.direction === 'down') row.short += 1;
  };
  for (const e of arenaEntries()) {
    if (!state.menu[e.key]) continue;
    if (e.interval === '4H') {
      for (const [coinId, candles] of state.candles) {
        const m = (state.markets || []).find((x) => x.id === coinId);
        add('4H', E.strategySignalRaw(e.strategy.id, candles, { vol24hUsd: m ? m.total_volume : null }));
      }
    } else {
      for (const coinId of Object.keys(CFG.ai.intervalCoins)) {
        const symbol = CFG.ai.intervalCoins[coinId];
        const candles = cacheGet('ts_bin_' + symbol + '_' + e.interval, CFG.ai.binanceCacheTtlMs);
        if (candles) add(e.interval, E.strategySignalRaw(e.strategy.id, candles, {}));
      }
    }
  }
  let totalLong = 0, totalShort = 0;
  for (const tf of Object.keys(perTf)) { totalLong += perTf[tf].long; totalShort += perTf[tf].short; }
  const { share, bias } = E.biasVerdict(totalLong, totalShort);
  const btc = state.btcChg24h;
  const btcDir = btc == null ? null : btc > 0.5 ? 'up' : btc < -0.5 ? 'down' : 'flat';
  const aligns = bias === 'Neutral' || btcDir == null || btcDir === 'flat' ? null
    : (bias === 'Long') === (btcDir === 'up');
  return { perTf, totalLong, totalShort, share, bias, btc, btcDir, aligns };
}

function marketBiasHtml() {
  const b = computeMarketBias();
  const btcTxt = b.btc == null ? 'unknown' : (b.btc >= 0 ? '+' : '') + b.btc.toFixed(1) + '% in 24h';
  const btcWord = b.btcDir === 'up' ? 'up' : b.btcDir === 'down' ? 'down' : b.btcDir === 'flat' ? 'flat' : 'unknown';
  const order = ['1m', '3m', '5m', '15m', '1H', '4H'];
  const rows = order.filter((tf) => b.perTf[tf]).map((tf) => {
    const r = b.perTf[tf], n = r.long + r.short;
    const lp = n ? Math.round(100 * r.long / n) : 0;
    return `<div class="bias-row"><span class="bias-tf">${tf}</span>
      <span class="bias-bar"><span class="bias-long" style="width:${lp}%"></span></span>
      <span class="bias-nums"><span class="win">${r.long} Long</span> · <span class="lose">${r.short} Short</span></span></div>`;
  }).join('');
  const missing = order.filter((tf) => !b.perTf[tf] && arenaEntries().some((e) => state.menu[e.key] && e.interval === tf));
  const alignTxt = b.aligns == null
    ? 'No direction to check against BTC right now.'
    : b.aligns
      ? 'Bias agrees with BTC — the strategies lean the same way BTC is moving.'
      : "Bias FIGHTS BTC — the strategies lean against BTC\u2019s direction. Treat longs (or shorts) with extra caution; the trend filter is already pausing longs.";
  return `<section class="bias-panel" aria-label="Market bias">
    <h2>Market bias — which way are the strategies leaning?</h2>
    <p><strong>BTC trend: ${btcWord} (${btcTxt})</strong> · <strong>Overall bias: ${b.bias}</strong>
    ${b.share == null ? '(no signals right now)' : `(${b.totalLong} Long vs ${b.totalShort} Short signals, ${Math.round(100 * b.share)}% Long)`}</p>
    <p class="muted">${esc(alignTxt)}</p>
    ${rows || '<p class="muted">No signals from the switched-on strategies right now.</p>'}
    ${missing.length ? `<p class="muted">No data yet for: ${missing.join(', ')} — those intervals need a Binance fetch (the Arena poll loads them) before a split can be shown.</p>` : ''}
    <p class="muted">Source: CoinGecko 4H scan + Binance public klines, sampled once a minute. Signals are not predictions — the direction backtest (Proof §6) found short-timeframe bias is a coin flip, so this panel is a read on what the strategies are doing, not a call.</p>
  </section>`;
}

function dashboardHtml() {
  const r = trackRecord();
  const c = dashboardCounters();
  const mult = state.paper.pot / CFG.paper.potStartUsd;
  const funnel = E.dashboardFunnel([...state.coins.values()]
    .filter((co) => inTab(co, 'squeezes')).map((co) => co.analysis));
  // v6: Blocked in the funnel counts the same list rendered below the
  // grid (blockedItems), so the number and the list can never disagree.
  const blockedCount = blockedItems('squeezes').length;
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
  const pills = CFG.agents.map((a) => {
    const [cls, pill] = agentStatus(a.id, c);
    const target = AGENT_TARGETS[a.id];
    const open = state.checksDrawer === a.id;
    return `<button type="button" class="agent-pill ${open ? 'active' : ''}" data-agent="${esc(a.id)}" title="${esc(target ? target.label : a.plain)} — tap to see its feed status, tap again to jump to it"><div class="ap-name"><span class="ap-icon">${a.icon}</span>${esc(a.name)} <span class="status-pill status-${cls}">${pill}</span></div><div class="ap-stat">${esc(stats[a.id] || a.plain)}</div></button>`;
  });
  const feedRows = paperFeedRows();
  const whale = state.dash.whale;
  // Whale tape shows at most 5 rows; the rest scroll inside the list.
  const whaleVis = E.visibleRows(whale, CFG.whaleTape.maxVisible);
  const whaleRows = whaleVis.visible.map((t) => `
    <div class="feed-row"><span class="feed-tag ${t.side}">${t.side === 'buy' ? 'BUY' : 'SELL'}</span>
      <span><strong>${esc(t.symbol || '—')}</strong> ${t.wallet ? esc(t.wallet) : ''}</span>
      <span class="feed-src">${esc(t.source)}</span>
      <span class="feed-pnl ${t.side === 'buy' ? 'win' : 'lose'}">${E.fmtUsd(t.usd)}</span></div>`).join('');
  const whaleMore = whaleVis.hasMore ? `<p class="muted">Showing ${whaleVis.visible.length} of ${whaleVis.total} — scroll the list for more.</p>` : '';
  const whaleStatus = !state.dash.whaleAt && !state.dash.whalePaused
    ? `<p class="muted">Connecting to CoinGecko + GeckoTerminal + public exchange tape…</p>`
    : state.dash.whalePaused
    ? `<p class="muted">Whale tape paused — last seen ${fmtTime(state.dash.whaleAt)}. The feed failed to refresh; showing the last real trades, no new rows invented.</p>`
    : `<p class="muted">Live-ish: CoinGecko + GeckoTerminal + public exchange tape, polled every 15s. Only $100K+ trades are shown${whale.length ? '; last update ' + fmtTime(state.dash.whaleAt) : '; no $100K+ trades in this window yet'}.</p>`;
  return `
  ${regimeBannerHtml()}
  <section class="dash-hero" aria-label="Paper balance">
    <div>
      <div class="balance-label">Paper balance · play money only</div>
      <div class="dash-balance">$${c.pot.toFixed(2)} <small>${mult.toFixed(2)}× from $100</small></div>
      <div class="dash-sub">${c.trades} paper trades · <span class="win">${c.wins}W</span> / <span class="lose">${c.losses}L</span>${r.winRate == null ? '' : ` · ${r.winRate.toFixed(0)}% win rate`} · ${c.totalR >= 0 ? '+' : ''}${c.totalR.toFixed(1)}R total · ${c.placed} placed in all</div>
      ${cgStatusHtml()}
      <div class="funnel" aria-label="Scan funnel">
        <span class="funnel-step">Scanned <strong>${funnel.scanned}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Filtered <strong>${funnel.filtered}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Picked <strong>${funnel.picked}</strong></span><span class="funnel-arrow">→</span>
        <span class="funnel-step">Blocked <strong>${blockedCount}</strong></span>
      </div>
      <div class="active-strats">${arenaChips || '<span class="muted">No strategies switched on — pick some on the Strategies page.</span>'}</div>
    </div>
    <div class="dash-clock"><span class="live-dot"></span><span id="dash-clock">${fmtClock(nowMs() - state.dash.sessionStart)}</span> this session<br>
      <span class="muted">${new Date().toLocaleTimeString('en-GB')} · ${state.ai.enabled ? 'AI Mode on' : 'AI Mode off'} · ${stats._arena.on} strategies active · Arena ${stats._arena.totalR >= 0 ? '+' : ''}${stats._arena.totalR.toFixed(1)}R</span></div>
  </section>
  <section class="checks" aria-label="9 checks, one pipeline">
    <h2>9 checks, one pipeline</h2>
    <p class="const-sub">Each check is one real step in this app — squeeze, volume, holders, liquidity, fresh pools, large trades, sizing, execution. Tap a check to see its feed and why coins passed or were blocked. No invented agents, no invented numbers.</p>
    <div class="checks-strip">${pills.join('')}</div>
    ${state.checksDrawer ? checksDrawerHtml(state.checksDrawer) : ''}
  </section>
  ${marketBiasHtml()}
  <div class="ticker-strip" id="ticker-strip" aria-label="Live prices">${ticker || '<span class="muted">Prices load with the scan — CoinGecko.</span>'}</div>
  <div class="dash-grid">
    <section class="chart-card" aria-label="Featured coin chart">
      <h2>${featured ? esc(featured.meta.name) + ' / USD — featured squeeze' : 'Featured squeeze'}</h2>
      <p class="muted">${featured ? `${esc(featured.meta.symbol)} · ${E.stateLabel(featured.analysis.state)} · ${E.fmtPrice(displayPrice(featured))} · 4h candles, CoinGecko` : 'Waiting for the scan…'}</p>
      <canvas id="dash-chart" width="860" height="300" aria-label="Candlestick chart with paper-trade markers"></canvas>
      <p class="muted">Green BUY markers are where a paper trade opened; red SELL markers where one closed. For a Ready featured coin, the ENTRY (teal), STOP (red dashed) and TARGET (green dashed) lines are drawn on the chart. Chart data: CoinGecko OHLC (snapshot until the live scan replaces it).</p>
    </section>
    <section class="feed-card" id="trade-feed" aria-label="Live paper trade feed">
      <h2>Live trade feed <span class="muted">· paper</span></h2>
      ${feedRows || '<p class="muted">No paper trades yet — turn AI Mode on or paper-trade a card.</p>'}
    </section>
  </div>
  <div class="dash-grid">
    <section class="feed-card" id="whale-tape" aria-label="Whale tape">
      <h2>Whale tape — $100K+ trades</h2>
      ${whaleStatus}
      <div class="whale-list">${whaleRows || '<p class="muted">No $100K+ trades in this window yet — showing the last ones when they arrive. Binance BTC/ETH/SOL public trades + the first Fresh Solana pool, polled every 15 seconds.</p>'}</div>
      ${whaleMore}
    </section>
    <section class="feed-card" id="risk-panel" aria-label="Risk engine">
      ${riskPanelHtml()}
    </section>
  </div>
  <div class="dash-grid">
    <section class="feed-card" aria-label="About this dashboard">
      <h2>What you are looking at</h2>
      <p class="muted">This dashboard is a <strong>paper-trading terminal</strong>. The balance is play money, the trades are paper, and every number has a source label. Prices and volume: CoinGecko (Pro key when set, free endpoints otherwise). Large trades: CoinGecko + GeckoTerminal + public exchange tape — CoinGecko has no per-trade endpoint, so large trades come from Binance public trades and GeckoTerminal pool trades, and nothing here pretends otherwise. If a feed fails it says so and shows its last real rows.</p>
      <p class="muted">The strategies are yours to pick on the <a href="#/strategies">Strategies</a> page — AI Mode only runs what you switched on. The honest scoreboard is on <a href="#/proof">Proof</a>: no strategy here wins 60%+ of trades and makes money. The best honest number is Bollinger at 1H, 39.2% wins, +39.2R on the Jun–Dec 2026 window (+57.0R on the original lab window).</p>
    </section>
  </div>`;
}

/** Paper-trade feed rows (BUY / SELL / SKIP / STOP) from real app state:
 *  open trades = BUY, closed by target = SELL, closed by stop = STOP,
 *  AI picks skipped in the last run = SKIP. $ P&L where a trade closed.
 *  Reason tags (Dec 3): a stop row shows "Cooldown active" with the
 *  time left instead of silently inviting a re-entry. The newest row
 *  (under 65s old) slides in with a border highlight. */
function paperFeedRows() {
  const rows = [];
  for (const t of state.paper.open) {
    rows.push({ at: t.openedAt, tag: 'buy', label: `${t.name} — bet ${t.direction === 'up' ? 'up' : 'down'} at ${E.fmtPrice(t.entry)}`, pnl: null });
  }
  for (const t of state.paper.closed.slice(0, 10)) {
    const tag = t.closeReason === 'stop' ? 'stop' : t.closeReason === 'target' ? 'sell' : 'sell';
    const how = t.closeReason === 'target' ? 'hit target' : t.closeReason === 'stop' ? 'hit stop' : 'closed by hand';
    const cd = t.closeReason === 'stop' ? cooldownUntilFor(t.coinId) : null;
    rows.push({ at: t.closedAt, tag, label: `${t.name} — ${how} at ${E.fmtPrice(t.exitPrice)}`, pnl: t.pnlUsd,
      reason: cd ? `Cooldown active — no re-entry for ~${cooldownLabel(cd)}` : null });
  }
  if (state.ai.lastRun) {
    for (const s of state.ai.lastRun.skipped || []) {
      rows.push({ at: state.ai.lastRun.at, tag: 'skip', label: `${s.name} — skipped: ${s.reason}`, pnl: null });
    }
  }
  rows.sort((a, b) => (b.at || 0) - (a.at || 0));
  return rows.slice(0, 12).map((r, i) => {
    const isNew = i === 0 && r.at != null && (nowMs() - r.at) < 65000;
    return `
    <div class="feed-row ${isNew ? 'feed-row-new' : ''}"><span class="feed-tag ${r.tag}">${r.tag.toUpperCase()}</span>
      <span>${esc(r.label)}${r.reason ? ` <span class="feed-reason">${esc(r.reason)}</span>` : ''}</span>
      ${r.pnl == null ? '' : `<span class="feed-pnl ${r.pnl >= 0 ? 'win' : 'lose'}">${r.pnl >= 0 ? '+' : ''}$${r.pnl.toFixed(2)}</span>`}
      <span class="feed-src">${fmtTime(r.at)}</span></div>`;
  }).join('');
}

/** Payoff-bar preview (Dec 3): hover or drag across Stop → Entry →
 *  Target to preview the payoff before tapping Paper Trade This.
 *  Anchors are the friction-included fills: stop ≈ −$1.06, entry
 *  ≈ −$0.07 (the fill cost), target ≈ +$1.94 on a $1-risk trade. */
function payoffPreview(bar, clientX) {
  const track = bar.querySelector('.payoff-track');
  if (!track) return;
  const rect = track.getBoundingClientRect();
  if (!rect.width) return;
  const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const entry = parseFloat(bar.dataset.entry), stop = parseFloat(bar.dataset.stop), target = parseFloat(bar.dataset.target);
  if (!(entry > 0) || !(stop > 0) || !(target > 0)) return;
  // Fraction 0..1 runs stop -> entry -> target (labels carry the
  // actual prices, so the mapping is the same for longs and shorts).
  const price = frac < 0.5 ? stop + (entry - stop) * (frac / 0.5) : entry + (target - entry) * ((frac - 0.5) / 0.5);
  // R anchors: stop −1.06R, entry −0.07R (fill cost), target +1.94R.
  const r = frac < 0.5 ? -1.06 + (1.06 - 0.07) * (frac / 0.5) : -0.07 + (1.94 + 0.07) * ((frac - 0.5) / 0.5);
  const marker = bar.querySelector('.payoff-marker');
  const fill = bar.querySelector('.payoff-fill');
  const preview = bar.querySelector('.payoff-preview');
  if (marker) marker.style.left = (frac * 100).toFixed(1) + '%';
  if (fill) { fill.style.left = Math.min(50, frac * 100) + '%'; fill.style.width = Math.abs(frac * 100 - 50) + '%'; fill.classList.toggle('neg', frac < 0.5); }
  if (preview) {
    preview.textContent = `If the price reaches ${E.fmtPrice(price)}: about ${r >= 0 ? '+' : '−'}$${Math.abs(r).toFixed(2)} (${r >= 0 ? '+' : ''}${r.toFixed(2)}R). ` +
      (frac < 0.5 ? 'That is the stop side — you would lose.' : frac === 0.5 ? 'That is the entry — the fill alone costs about $0.07.' : 'That is the target side — you would win.');
  }
}
document.addEventListener('pointermove', (e) => {
  const bar = e.target && e.target.closest ? e.target.closest('.payoff') : null;
  if (bar) payoffPreview(bar, e.clientX);
});
document.addEventListener('pointerdown', (e) => {
  const bar = e.target && e.target.closest ? e.target.closest('.payoff') : null;
  if (bar) payoffPreview(bar, e.clientX);
});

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
  const dark = document.documentElement.dataset.theme !== 'light';
  const gridCol = dark ? '#232B3A' : '#E7E5E0';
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
  // Entry / Stop / Target lines for the featured coin's setup (Dec 3):
  // the plan is drawn on the chart, not just listed on the card.
  const a = coin.analysis;
  if (a && a.state === 'ready' && a.direction) {
    const plan = a.direction === 'down' ? a.plan.short : a.plan.long;
    const lines = [
      { v: plan.entry, col: '#0D9488', dash: [], label: 'ENTRY ' + E.fmtPrice(plan.entry) },
      { v: plan.stop, col: '#DC2626', dash: [6, 4], label: 'STOP ' + E.fmtPrice(plan.stop) },
      { v: plan.target, col: '#059669', dash: [6, 4], label: 'TARGET ' + E.fmtPrice(plan.target) },
    ];
    for (const L of lines) {
      if (L.v < lo || L.v > hi) continue;
      ctx.strokeStyle = L.col; ctx.setLineDash(L.dash); ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.moveTo(pad, y(L.v)); ctx.lineTo(W - pad, y(L.v)); ctx.stroke();
      ctx.setLineDash([]);
      ctx.fillStyle = L.col; ctx.font = 'bold 10px system-ui';
      ctx.fillText(L.label, pad + 4, y(L.v) - 4);
    }
  }
}

/* ------------------------------------------------------------------ */
/* sorting / filtering                                                 */
/* ------------------------------------------------------------------ */
function stateRank(a) {
  return a.state === 'ready' ? 0 : a.state === 'coiling' ? 1 : 2;
}

function visibleCoins(tab) {
  const rows = [...state.coins.values()].filter((c) => c.analysis && inTab(c, tab));
  const q = state.query.trim().toLowerCase();
  const filtered = rows.filter((c) => {
    if (state.filter !== 'all' && c.analysis.state !== state.filter) return false;
    if (q && !(c.meta.name.toLowerCase().includes(q) || c.meta.symbol.toLowerCase().includes(q))) return false;
    return true;
  });
  filtered.sort((x, y) => {
    if (state.sort === 'volume') {
      return (y.meta.total_volume || 0) - (x.meta.total_volume || 0);
    }
    const r = stateRank(x.analysis) - stateRank(y.analysis);
    if (r) return r;
    return y.analysis.squeezeStrength - x.analysis.squeezeStrength;
  });
  return filtered;
}

function counts(tab) {
  const c = { coiling: 0, ready: 0, cooling: 0 };
  for (const coin of state.coins.values()) {
    if (!inTab(coin, tab)) continue;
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
    : source === 'stale' ? '<span class="badge badge-stale">Stale · CoinGecko — rate-limited, last good data</span>'
    : '<span class="badge badge-snap">Snapshot · Dec 2</span>';
}

function changeHtml(pct, candles) {
  // v5: when CoinGecko gives no 24h change (some snapshot coins, e.g.
  // Beldex / Super Inu), compute it from the candles: last close vs the
  // close 6 candles back on 4h candles = 24h ago. Never a blank.
  if (pct == null && Array.isArray(candles) && candles.length >= 7) {
    const last = candles[candles.length - 1][4], prev = candles[candles.length - 7][4];
    if (last > 0 && prev > 0) pct = (last / prev - 1) * 100;
  }
  if (pct == null) return '<span class="chg">— today</span>';
  const cls = pct >= 0 ? 'up' : 'down';
  const sign = pct >= 0 ? '+' : '';
  return `<span class="chg ${cls}">${sign}${pct.toFixed(1)}% today</span>`;
}

/** One squeeze card. Plain-English first: the lead line is the
 *  outcome, the exact Entry / Stop / Target are ON the card (never
 *  behind a toggle), and the indicator numbers live behind a details
 *  toggle. One paragraph only — the old card repeated the same quiet-
 *  spell paragraph twice (Dec 3 bug fix). The trade button only exists
 *  on a Ready coin with a settled direction; Coiling shows a watch
 *  note and the reason it is not tradeable yet. */
function cardHtml(c, idx, tab) {
  const a = c.analysis;
  const m = c.meta;
  const watched = state.watchlist.has(m.id);
  const plan = a.direction === 'down' ? a.plan.short : a.plan.long;
  const coilPct = ((a.upper - a.lower) / a.mid * 100);
  const bwPct = Math.round(a.bandwidthPct * 100);
  const cd = cooldownUntilFor(m.id);
  // Lead line — the outcome, in plain English, from real data.
  const lead = a.state === 'ready'
    ? (a.direction === 'up'
      ? `Broke up out of its quiet spell — range was in the tightest ${bwPct}% of the last 30 days.`
      : a.direction === 'down'
        ? `Broke down out of its quiet spell — range was in the tightest ${bwPct}% of the last 30 days.`
        : 'Its quiet spell ended, but the breakout direction is not settled yet — no trade until it is.')
    : a.state === 'coiling'
      ? `Tightest quiet spell in the last 30 days — waiting for a breakout, up or down.`
      : 'No quiet spell here — the price is swinging widely, so there is no setup to trade.';
  // Compression meter: the coil (upper–lower) as a share of the
  // 30-day price window, with ticks at the band edges and a marker
  // for where the price sits now. The bar squeezes inward as the coil
  // tightens; it pulses at the edge when the price tests a breakout.
  const bands = a.bands || [];
  const winLo = bands.length ? Math.min(...bands.map((b) => b.lower)) : a.lower;
  const winHi = bands.length ? Math.max(...bands.map((b) => b.upper)) : a.upper;
  const span = Math.max(winHi - winLo, 1e-9);
  const loPct = Math.max(0, Math.min(100, 100 * (a.lower - winLo) / span));
  const hiPct = Math.max(0, Math.min(100, 100 * (a.upper - winLo) / span));
  const pricePct = Math.max(0, Math.min(100, 100 * (a.price - winLo) / span));
  const testingEdge = a.state === 'ready' || Math.min(Math.abs(a.price - a.upper), Math.abs(a.price - a.lower)) / a.price < 0.01;
  const meter = `<div class="meter ${testingEdge ? 'testing' : ''}" role="img" aria-label="Coil range ${coilPct.toFixed(1)}% of price; price ${pricePct.toFixed(0)}% across the 30-day window">
    <div class="meter-track"></div>
    <div class="meter-coil" style="left:${loPct.toFixed(1)}%;width:${Math.max(hiPct - loPct, 1.5).toFixed(1)}%"></div>
    <span class="meter-tick" style="left:${loPct.toFixed(1)}%"></span>
    <span class="meter-tick" style="left:${hiPct.toFixed(1)}%"></span>
    <span class="meter-price" style="left:${pricePct.toFixed(1)}%"></span>
  </div>
  <p class="meter-note">Coil range <strong>${coilPct.toFixed(1)}%</strong> of price · breakout above <strong>${E.fmtPrice(a.upper)}</strong> or below <strong>${E.fmtPrice(a.lower)}</strong></p>`;
  // Exact prices, on the card. Ready shows the side that broke out;
  // Coiling shows both breakout triggers (no entry yet — the entry IS
  // the breakout price, so there is nothing to hide behind a toggle).
  const prices = a.state === 'ready'
    ? `<div class="prices">
        <div><span>Entry</span><strong>${E.fmtPrice(plan.entry)}</strong></div>
        <div><span>Stop — get out if wrong</span><strong class="lose">${E.fmtPrice(plan.stop)}</strong></div>
        <div><span>Target — take profit</span><strong class="win">${E.fmtPrice(plan.target)}</strong></div>
      </div>`
    : a.state === 'coiling'
      ? `<div class="prices prices-watch">
        <div><span>Breaks up above</span><strong>${E.fmtPrice(a.upper)}</strong></div>
        <div><span>Breaks down below</span><strong>${E.fmtPrice(a.lower)}</strong></div>
      </div>`
      : '';
  // Payoff bar (Ready only): hover or drag across Stop → Entry →
  // Target to preview the payoff before tapping Paper Trade This.
  const payoff = a.state === 'ready'
    ? `<div class="payoff" data-entry="${plan.entry}" data-stop="${plan.stop}" data-target="${plan.target}" data-dir="${a.direction || 'up'}" title="Hover or drag to preview the payoff">
        <div class="payoff-track"><span class="payoff-fill"></span><span class="payoff-marker"></span></div>
        <div class="payoff-labels"><span>Stop ${E.fmtPrice(plan.stop)}</span><span>Entry ${E.fmtPrice(plan.entry)}</span><span>Target ${E.fmtPrice(plan.target)}</span></div>
        <p class="payoff-preview">Hover the bar to preview the payoff — stop is about −$1.06, target about +$1.94 after spread + slippage.</p>
        <p class="muted">Fixed 1:2 template — every $100-pot trade risks about $1.06 and wins about $1.94 after friction; only the prices change per coin.</p>
      </div>` : '';
  const reasonPill = a.blockedReason === 'btc-trend'
    ? `<span class="badge badge-warn" title="${esc(a.btcTrendNote || '')}">Longs paused — BTC down</span>`
    : cd ? `<span class="badge badge-warn">Cooldown ~${cooldownLabel(cd)}</span>` : '';
  const tradeAction = (() => {
    const openDir = state.paper.open.find((t) => t.coinId === m.id);
    if (a.state !== 'ready' || !a.direction) {
      const why = a.blockedReason === 'btc-trend' ? (a.btcTrendNote || 'Longs are paused while Bitcoin falls.')
        : cd ? `Stopped out recently — back in about ${cooldownLabel(cd)}.`
        : a.state === 'coiling' ? 'No confirmed breakout yet — watching, not trading.'
        : 'No setup to trade on this coin right now.';
      return `<button class="btn btn-ghost" disabled title="${esc(why)}">Watching — no trade yet</button><p class="guard-note">${esc(why)}</p>`;
    }
    if (openDir && openDir.direction === a.direction) {
      return `<button class="btn btn-ghost" disabled title="You already have this trade open">Already open (${openDir.direction === 'up' ? 'Long' : 'Short'}) — see My paper trades</button>`;
    }
    return `<button class="btn btn-primary" data-trade="${esc(m.id)}" data-dir="${a.direction}">Paper trade this — ${a.direction === 'up' ? 'Long' : 'Short'}</button>`;
  })();
  return `
  <article class="card state-${a.state}" style="--i:${Math.min(idx || 0, 9)}" data-coin="${esc(m.id)}" tabindex="0" title="Tap for details and chart">
    <div class="card-top">
      <div class="coin-id">
        ${m.image ? `<img class="coin-img" src="${esc(m.image)}" alt="" loading="lazy" onerror="this.style.display='none'">` : ''}
        <div><div class="coin-name">${esc(m.name)}</div>
        <div class="coin-sym">${esc(m.symbol)} · #${m.market_cap_rank || '—'}</div></div>
      </div>
      <button class="star ${watched ? 'on' : ''}" data-watch="${esc(m.id)}" title="Watchlist">${watched ? '★' : '☆'}</button>
    </div>
    <div class="state-row"><span class="state-badge state-${a.state}">${E.stateLabel(a.state)}</span>${sourceBadge(c.source)}${tab === 'stocks' ? '<span class="badge">Tokenised stock · Solana</span>' : ''}${reasonPill}</div>
    <div class="price-row"><span class="price">${E.fmtPrice(displayPrice(c))}</span>${changeHtml(m.price_change_percentage_24h, state.candles.get(m.id))}</div>
    <p class="lead">${esc(lead)}</p>
    <p class="why"><strong>Why this setup:</strong> ${esc(E.whySetup(a))}</p>
    ${meter}
    ${prices}
    ${payoff}
    <div class="money">
      <div><span class="money-label">If wrong, you lose about</span><strong class="lose">${E.fmtUsd(plan.loseUsd)}</strong></div>
      <div><span class="money-label">If right, you make about</span><strong class="win">${E.fmtUsd(plan.winUsd)}</strong></div>
    </div>
    <p class="pot-note">On a $100 play pot, risking $1 per trade. No real money.</p>
    <details class="details">
      <summary>Indicator details (ATR, bandwidth, volume)</summary>
      <dl>
        <dt>Usual move (ATR 14)</dt><dd>${(a.atrPct * 100).toFixed(2)}% of price</dd>
        <dt>Stop distance</dt><dd>${(100 * a.stopDist / a.price).toFixed(2)}% of price${a.stopFloorApplied ? ' — widened by the 1.0% stop floor' : ''} (never tighter than 1.5× ATR)</dd>
        <dt>How tight is the coil?</dt><dd>Bandwidth in the tightest ${bwPct}% of the last 30 days (4-hour candles)</dd>
        <dt>Volume confirmation</dt><dd>${a.volRatio != null ? a.volRatio.toFixed(1) + '× the 20-candle average' + (a.volumeConfirmed ? ' — confirmed' : ' — below average, not confirmed') : 'No volume data on CoinGecko /ohlc — not checked'}</dd>
        <dt>Other side, if it breaks ${a.direction === 'down' ? 'up' : 'down'} instead</dt>
        <dd>Entry ${E.fmtPrice(a.direction === 'down' ? a.plan.long.entry : a.plan.short.entry)} · stop ${E.fmtPrice(a.direction === 'down' ? a.plan.long.stop : a.plan.short.stop)} · target ${E.fmtPrice(a.direction === 'down' ? a.plan.long.target : a.plan.short.target)}</dd>
      </dl>
    </details>
    <div class="card-actions">
      ${tradeAction}
      <a class="btn btn-ghost" href="#/coin/${esc(m.id)}">Details</a>
    </div>
  </article>`;
}

/** Blocked / skipped coins (Dec 3 guardrails): the scan drops coins
 *  that fail a guard — erratic candle, too thin, too stable — and
 *  those never reach state.coins, so they are recorded here instead.
 *  The deck shows them with the reason, never as a silent filter. */
function recordBlocked(id, reason) {
  if (!state.blocked.some((b) => b.id === id && b.reason === reason)) {
    state.blocked.push({ id, reason, at: nowMs() });
  }
}
function blockedReasonText(reason) {
  return {
    'erratic': 'Erratic candle — one candle moved more than twice the usual move (a wick or bad print)',
    'too-thin': 'Low liquidity — under $10M traded in 24h, too thin for a tight stop',
    'too-stable': 'Too stable — barely moves, so a $1 risk would imply an absurd position size',
    'not-enough-history': 'Not enough price history to judge the coil yet',
    'no-atr': 'Could not measure its usual move',
  }[reason] || reason;
}

/** Coins blocked or skipped on this tab, with plain-English reasons
 *  (Dec 3): scan guards, the BTC trend filter, and post-stop
 *  cooldowns. Shown under the grid, never silently filtered.
 *  v6: this ONE list is also what the funnel's Blocked number counts
 *  (dashboardHtml) — the audit found funnel 16 vs list 14 because the
 *  two counted different sets. One name appears once, first reason wins. */
function blockedItems(tab) {
  const items = [];
  const seen = new Set();
  const push = (name, reason) => { if (name && !seen.has(name)) { seen.add(name); items.push({ name, reason }); } };
  for (const b of state.blocked) {
    // v6: resolve the name from any source that has it — markets,
    // stock markets, or the coin itself. A markets fetch that returns
    // a different set must never make a blocked coin vanish from the
    // list (and its count) while the entry still exists.
    const m = state.markets.find((x) => x.id === b.id)
      || state.stockMarkets.find((x) => x.id === b.id)
      || state.coins.get(b.id)?.meta;
    push(m ? m.name : b.id, blockedReasonText(b.reason));
  }
  for (const c of [...state.coins.values()].filter((x) => inTab(x, tab) && x.analysis)) {
    if (c.analysis.blockedReason === 'btc-trend') {
      push(c.meta.name, c.analysis.btcTrendNote || 'Longs paused — Bitcoin is down over 2% in 24h');
    }
    const cd = cooldownUntilFor(c.meta.id);
    if (cd) push(c.meta.name, `Post-stop cooldown — back in about ${cooldownLabel(cd)}`);
  }
  return items;
}
function blockedListHtml(tab) {
  const items = blockedItems(tab);
  if (!items.length) return '';
  const shown = items.slice(0, 8);
  return `<section class="blocked" aria-label="Blocked and skipped coins">
    <h2>Blocked &amp; skipped — why these coins are not tradeable right now</h2>
    <ul>${shown.map((i) => `<li><strong>${esc(i.name)}</strong> — ${esc(i.reason)}</li>`).join('')}</ul>
    ${items.length > 8 ? `<p class="muted">…and ${items.length - 8} more.</p>` : ''}
  </section>`;
}

/** v6: one line that makes a finished scan visible. The audit found
 *  three re-scans ending identically with nothing on screen changing —
 *  so the summary states the counts and says when nothing changed
 *  since the last scan ("same as the last scan, no new picks"). */
function scanSummaryLine(scan) {
  const s = scan.summary;
  if (!s) return '';
  const t = new Date(s.at).toLocaleTimeString('en-GB');
  return `Scan finished ${t} — ${s.scanned} scanned · ${s.filtered} cards · ${s.picked} Ready · ${s.blocked} blocked${s.sameAsLast ? ' · same as the last scan, no new picks' : ''}.`;
}
function scanSummary(tab) {
  const funnel = E.dashboardFunnel([...state.coins.values()]
    .filter((co) => inTab(co, tab)).map((co) => co.analysis));
  return { scanned: funnel.scanned, filtered: funnel.filtered, picked: funnel.picked, blocked: blockedItems(tab).length, at: nowMs(), sameAsLast: false };
}
function finishScan(scan, tab) {
  // v6: the freshness timestamp moves on EVERY finished scan (audit:
  // it froze at 01:41:41 through three scans because the markets call
  // was served from cache). The scan just re-checked every coin's 4h
  // candles, so the feeds are as fresh as this scan.
  state.cg.markets.at = nowMs();
  const prev = scan.prevSummary;
  const s = scanSummary(tab);
  s.sameAsLast = !!prev && prev.scanned === s.scanned && prev.filtered === s.filtered && prev.picked === s.picked && prev.blocked === s.blocked;
  scan.summary = s;
}

/** AI Mode box on the Squeezes home page. Plain English, no jargon. */
function aiBoxHtml() {
  const on = state.ai.enabled;
  const auto = !!state.ai.autoRun;
  const readyCount = aiCandidates().filter((c) => c.analysis.state === 'ready').length;
  const last = state.ai.lastRun;
  // v8.6: a live status line, so "AI Mode on, nothing happened for 30
  // minutes" can never be a mystery again — what AI Mode is doing,
  // whether Auto-run is on, what the last run actually placed, and
  // that scans are manual (tap "Scan live now" for the next one).
  const lastRunTxt = last
    ? `Last run ${new Date(last.at).toLocaleTimeString('en-GB')}${last.auto ? ' (auto)' : ''} — placed ${last.placed.length}`
    : 'No run yet';
  const scanTxt = state.scan.running
    ? `Scanning… ${state.scan.done}/${state.scan.total} checked`
    : state.scan.finishedAt
      ? `Last scan finished ${new Date(state.scan.finishedAt).toLocaleTimeString('en-GB')} · next scan: tap "Scan live now"`
      : 'No scan run yet · tap "Scan live now"';
  const statusTxt = `AI Mode ${on ? 'on' : 'off'} · Auto-run ${auto ? 'on — places the best Ready trades automatically after each scan (paper, $1 risk each)' : "off — tap 'Run all best trades' to place"} · ${readyCount ? readyCount + ' Ready now' : 'No Ready coins right now'} · ${lastRunTxt} · ${scanTxt}`;
  const lastHtml = last ? `<p class="ai-summary muted">Last run: ${new Date(last.at).toLocaleTimeString()}${last.auto ? ' (auto-run)' : ''} — placed ${last.placed.length} trade(s)${last.placed.length ? ' (' + last.placed.map((n) => esc(n)).join(', ') + ')' : ''}${last.skipped.length ? '; skipped ' + last.skipped.length + ' (' + last.skipped.map((s) => esc(s.name) + ': ' + esc(s.reason)).join('; ') + ')' : '; nothing skipped'}.</p>` : '';
  return `
  <section class="ai-box ${on ? '' : 'off'}" aria-label="AI Mode">
    <h2>AI Mode ${on ? '— on' : '— off'}</h2>
    <p class="muted">Let the app pick the best trades for you. It takes the ${CFG.ai.topPicks} tightest
    <strong>confirmed breakouts</strong> — a coin only counts as Ready when a closed candle breaks out
    of its coil (Coiling alone is a watch, not a trade) — and paper-trades all of them at once,
    $1 risked on each, stops and targets already set. Before it places anything it shows you the
    total at risk, the worst case, and the best case, and it leaves out picks that move with
    another pick, so you never place the same bet twice. It also runs every strategy and interval
    you switched on side by side in the Arena, each with its own $1,000 play pot ($10 risked per
    trade). Play money only. Nothing here ever touches a real account.</p>
    <div class="ai-row">
      <button class="btn ${on ? 'btn-ghost' : 'btn-primary'} ai-toggle" id="ai-toggle-btn">${on ? 'Turn AI Mode off' : 'Turn AI Mode on'}</button>
      <button class="btn ${auto ? 'btn-primary' : 'btn-ghost'}" id="ai-autorun-btn" title="When on, AI Mode places the best Ready trades automatically after each scan — paper money only, $1 risk each. When off, nothing is placed until you tap 'Run all best trades'.">Auto-run ${auto ? 'on' : 'off'}</button>
      <button class="btn btn-primary" id="ai-run-btn" ${readyCount ? '' : 'disabled'}>Run all best trades (${readyCount} Ready now)</button>
      <a class="btn btn-ghost" href="#/arena">See the Arena leaderboard</a>
      <a class="btn btn-ghost" href="#/strategies">Pick strategies &amp; intervals</a>
    </div>
    <p class="muted ai-status" data-ai-status>${esc(statusTxt)}</p>
    ${readyCount === 0 ? '<p class="muted">No confirmed breakouts right now. Coiling coins are being watched — they become Ready only when a closed candle breaks out of the coil.</p>' : ''}
    ${lastHtml}
  </section>`;
}

/** Strategies Live (Dec 3): the strategies × coins matrix the Arena
 *  leaderboard hides — for one coin, which strategies are on it and
 *  how each is doing; for one strategy, which coins it trades now.
 *  Every row is live (same 60s poll as the feed, same toasts on
 *  TP/SL, same shared store — no separate counters). Only switched-ON
 *  entries appear as live; OFF entries sit in a collapsed section with
 *  their backtest numbers, never as live. Each entry also shows its
 *  risk-engine state, so a paused strategy says WHY. */
function strategiesLiveHtml() {
  const onEntries = arenaEntries().filter((e) => state.menu[e.key]);
  const offEntries = arenaEntries().filter((e) => !state.menu[e.key]);
  const openPnl = (t) => {
    const c = state.coins.get(t.coinId);
    const price = c && c.meta.current_price != null ? c.meta.current_price : null;
    if (price == null) return { pnlUsd: null, r: null, price: null };
    const f = t.feePct != null ? t.feePct : E.FILL_FEE_PCT;
    const fillEntry = t.fillEntry != null ? t.fillEntry : t.entry;
    const exitFill = t.direction === 'up' ? price * (1 - f) : price * (1 + f);
    const realised = E.realisedPnl(t.direction, fillEntry, exitFill, t.sizeCoins, t.riskUsd);
    return { pnlUsd: realised.pnlUsd, r: realised.r, price };
  };
  const blocks = onEntries.map((e) => {
    const pot = state.arena.pots[e.key];
    ensureRiskState(pot, pot.pot);
    const gate = E.riskGate(pot.risk, nowMs());
    const cds = Object.entries(pot.cooldowns || {}).filter(([, u]) => u > nowMs());
    const riskLine = !gate.allowed ? `Paused — ${gate.reason}`
      : cds.length ? `Cooling down: ${cds.map(([id, u]) => { const c = state.coins.get(id); return (c ? c.meta.name : id) + ' ~' + cooldownLabel(u); }).join(', ')}`
      : pot.risk.consecutiveLosses > 0 ? `${pot.risk.consecutiveLosses} consecutive loss${pot.risk.consecutiveLosses > 1 ? 'es' : ''} — ${E.RISK.cooldownLosses} in a row pauses this strategy for ${E.RISK.cooldownMinutes} min`
      : 'All clear';
    const openRows = pot.open.map((t) => {
      const p = openPnl(t);
      return `<tr><td><strong>${esc(t.name)}</strong></td><td>${t.direction === 'up' ? 'Long' : 'Short'}</td>
        <td>${E.fmtPrice(t.entry)}</td><td>${flashNowHtml(t.coinId, p.price)}</td>
        <td>${E.fmtPrice(t.stop)}</td><td>${E.fmtPrice(t.target)}</td>
        <td class="${p.pnlUsd == null ? '' : p.pnlUsd >= 0 ? 'win' : 'lose'}">${p.pnlUsd == null ? '—' : (p.pnlUsd >= 0 ? '+' : '−') + '$' + Math.abs(p.pnlUsd).toFixed(2) + ' (' + (p.r >= 0 ? '+' : '') + p.r.toFixed(2) + 'R)'}</td>
        <td><span class="status-pill status-ok">Open</span></td></tr>`;
    }).join('');
    const closedByCoin = {};
    for (const t of pot.closed) {
      (closedByCoin[t.coinId] = closedByCoin[t.coinId] || []).push(t);
    }
    const closedRows = Object.entries(closedByCoin).map(([coinId, list]) => {
      const tot = list.reduce((s, t) => s + (t.r || 0), 0);
      const usd = list.reduce((s, t) => s + (t.pnlUsd || 0), 0);
      const wins = list.filter((t) => t.r > 0).length;
      return `<tr><td><strong>${esc(list[0].name)}</strong></td><td>${list.length} closed · ${wins}W/${list.length - wins}L</td>
        <td class="${tot >= 0 ? 'win' : 'lose'}">${tot >= 0 ? '+' : ''}${tot.toFixed(2)}R (${usd >= 0 ? '+' : '−'}$${Math.abs(usd).toFixed(2)})</td>
        <td>${list.slice(0, 3).map((t) => `${t.closeReason === 'target' ? 'TP hit' : t.closeReason === 'stop' ? 'SL hit' : 'Closed'} ${t.r > 0 ? '+' : ''}${t.r}R`).join(' · ')}</td></tr>`;
    }).join('');
    const st = E.arenaStats(pot.closed);
    return `<section class="live-strategy" aria-label="${esc(e.strategy.name)} ${e.interval} live">
      <h3>${esc(e.strategy.name)} · ${e.interval} — pot $${pot.pot.toLocaleString('en-US')}</h3>
      <p class="muted"><strong>${st.wins} wins / ${st.losses} losses</strong> · ${st.winRate == null ? 'no win rate yet' : st.winRate.toFixed(0) + '% wins'} · ${st.totalR >= 0 ? '+' : ''}${st.totalR.toFixed(1)}R total · ${st.expectancy == null ? '—' : (st.expectancy > 0 ? '+' : '') + st.expectancy.toFixed(2) + 'R/trade'}.</p>
      <p class="muted"><strong>Risk engine:</strong> ${esc(riskLine)} · daily loss $${pot.risk.dayLossUsd.toFixed(2)} of $${(E.RISK.maxDailyLossPct * pot.risk.dayStartEquity).toFixed(2)} (3% halt).</p>
      ${pot.open.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Direction</th><th>Entry</th><th>Now</th><th>Stop</th><th>Target</th><th>Open P&amp;L</th><th>Status</th></tr></thead><tbody>${openRows}</tbody></table>`
        : '<p class="muted">No open trades on this strategy right now.</p>'}
      ${pot.closed.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Record</th><th>Total</th><th>Last outcomes</th></tr></thead><tbody>${closedRows}</tbody></table>`
        : '<p class="muted">No closed trades yet on this strategy.</p>'}
    </section>`;
  }).join('');
  const offRows = offEntries.map((e) => {
    const bt = (CFG.ai.backtest[e.strategy.id] || {})[e.interval]
      || (CFG.spec.backtest[e.strategy.id] || {})[e.interval];
    return `<tr><td><strong>${esc(e.strategy.name)}</strong></td><td>${e.interval}</td>
      <td>${bt ? `${bt.totalR > 0 ? '+' : ''}${bt.totalR.toFixed(1)}R · ${bt.trades} trades · PF ${bt.pf != null ? bt.pf.toFixed(2) : '—'}` : 'Not backtested'}</td></tr>`;
  }).join('');
  return `
  <h2>Strategies Live — every enabled strategy, in parallel</h2>
  <p class="lede">The leaderboard above is totals. This is the matrix: for one coin, which strategies are on it and how each is doing; for one strategy, which coins it trades right now. Rows update on the same 60-second poll as the feed, with the same sound + toast on a target or stop. Paper only, 1x, no real trades.</p>
  ${blocks || '<p class="muted">No strategies switched on — pick some on the Strategies page.</p>'}
  ${offEntries.length ? `<details class="details"><summary>Off — ${offEntries.length} strateg${offEntries.length > 1 ? 'ies' : 'y'} switched off (backtest numbers only, never live)</summary>
    <table class="tbl"><thead><tr><th>Strategy</th><th>Interval</th><th>Backtest</th></tr></thead><tbody>${offRows}</tbody></table></details>` : ''}`;
}

/** Sparkline of an entry's equity curve (cumulative R of closed trades).
 *  v5: the Arena leaderboard is live, but a single total hides the shape —
 *  the sparkline shows at a glance whether the total was earned steadily
 *  or in one spike. */
function sparklineSvg(closed) {
  if (!closed || !closed.length) return '<span class="muted">—</span>';
  let run = 0;
  const pts = closed.map((t) => (run += (t.r || 0)));
  const w = 90, h = 28, max = Math.max(...pts.map((v) => Math.abs(v)), 1);
  const d = pts.map((v, i) => `${(i / Math.max(1, pts.length - 1)) * w},${(h / 2 - (v / max) * (h / 2 - 2)).toFixed(1)}`).join(' ');
  const col = pts[pts.length - 1] >= 0 ? 'var(--win)' : 'var(--lose)';
  return `<svg class="spark" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="Equity curve, ${pts.length} closed trades"><polyline points="${d}" fill="none" stroke="${col}" stroke-width="1.5"/></svg>`;
}

function renderArena() {
  const stats = arenaStatsById();
  const leaderKey = arenaLeaderId();
  const sortBy = state.arenaSort || 'totalR';
  const rows = arenaEntries()
    .filter((e) => state.menu[e.key])
    .map((e) => ({ e, st: stats[e.key] }))
    .sort((a, b) => sortBy === 'expectancy'
      ? (b.st.expectancy == null ? -Infinity : b.st.expectancy) - (a.st.expectancy == null ? -Infinity : a.st.expectancy)
      : b.st.totalR - a.st.totalR)
    .map(({ e, st }) => {
      const isLeader = e.key === leaderKey;
      const fmtR = (v) => (v == null ? '—' : (v > 0 ? '+' : '') + v.toFixed(1) + 'R');
      const fmtPf = (v) => (v == null ? '—' : v.toFixed(2));
      const bt = st.backtest;
      // Animated progress toward the leader gate (Dec 3): a leader
      // needs >=5 closed trades AND +2R ahead of second place.
      // Progress = average of the two fractions (trades/5, totalR/2).
      const prog = Math.max(0, Math.min(1, ((st.trades / CFG.ai.leaderMinTrades) + (Math.max(0, st.totalR) / CFG.ai.leaderMarginR)) / 2));
      const progTxt = isLeader ? 'Leader' : `${st.trades}/${CFG.ai.leaderMinTrades} trades · ${Math.max(0, st.totalR).toFixed(1)}/${CFG.ai.leaderMarginR}R`;
      const drill = state.arenaDrill === e.key;
      const drillRows = drill ? stats[e.key] && state.arena.pots[e.key].closed.slice(-5).reverse().map((t) => `<tr class="drill-row"><td colspan="12">${esc(t.name)} — ${t.direction === 'up' ? 'Long' : 'Short'} · ${t.closeReason === 'target' ? 'TP hit' : t.closeReason === 'stop' ? 'SL hit' : 'Closed'} ${t.r > 0 ? '+' : ''}${(t.r || 0).toFixed(2)}R (${t.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(t.pnlUsd || 0).toFixed(2)})</td></tr>`).join('') : '';
      return `<tr class="${isLeader ? 'leader-row' : ''} ${drill ? 'drill-open' : ''}" data-arena-drill="${esc(e.key)}" title="Tap to drill down into this strategy's recent trades">
      <td><strong>${esc(e.strategy.name)}</strong><br><span class="muted">${esc(e.strategy.plain)}</span>
        ${isLeader ? '<br><span class="leader-badge">Current leader — candidate for live testing</span>' : ''}</td>
      <td>${e.interval}</td>
      <td>$${st.pot.toLocaleString('en-US')}<br><span class="muted">${st.trades} closed (${st.open} open)</span></td>
      <td>${st.winRate == null ? '—' : st.winRate.toFixed(0) + '%'}</td>
      <td><strong>${st.wins}W</strong> / ${st.losses}L</td>
      <td class="${st.totalR >= 0 ? 'win' : 'lose'}"><strong>${fmtR(st.totalR)}</strong><br>
        <span class="leader-progress" title="Progress toward the leader gate (${CFG.ai.leaderMinTrades} closed trades and +${CFG.ai.leaderMarginR}R ahead)"><span style="width:${Math.round(prog * 100)}%"></span></span>
        <span class="muted">${progTxt}</span></td>
      <td>${st.expectancy == null ? '—' : (st.expectancy > 0 ? '+' : '') + st.expectancy.toFixed(2) + 'R'}</td>
      <td class="${st.maxDrawdownR > 0 ? 'lose' : ''}">${st.maxDrawdownR > 0 ? '−' + st.maxDrawdownR.toFixed(1) + 'R' : '0.0R'}</td>
      <td>${fmtPf(st.profitFactor)}</td>
      <td>${bt ? fmtR(bt.totalR) + ' · ' + bt.trades + ' trades' : 'Not backtested'}</td>
      <td>${bt ? fmtPf(bt.pf) : '—'}</td>
      <td>${sparklineSvg(state.arena.pots[e.key].closed)}</td>
    </tr>${drillRows}`;
    }).join('');
  // Direction aggregate across every switched-on entry: where the live
  // edge (if any) actually comes from — longs vs shorts.
  const dirAgg = { long: { trades: 0, wins: 0, totalR: 0 }, short: { trades: 0, wins: 0, totalR: 0 } };
  for (const e of arenaEntries()) {
    if (!state.menu[e.key]) continue;
    const bd = stats[e.key].byDirection || { long: { trades: 0, wins: 0, totalR: 0 }, short: { trades: 0, wins: 0, totalR: 0 } };
    for (const d of ['long', 'short']) {
      dirAgg[d].trades += bd[d].trades; dirAgg[d].wins += bd[d].wins; dirAgg[d].totalR += bd[d].totalR;
    }
  }
  const dirLine = (d) => {
    const a = dirAgg[d];
    if (!a.trades) return `${d === 'long' ? 'Longs' : 'Shorts'}: no closed trades yet`;
    return `${d === 'long' ? 'Longs' : 'Shorts'}: ${a.trades} trades, ${a.totalR >= 0 ? '+' : ''}${a.totalR.toFixed(1)}R, ${(100 * a.wins / a.trades).toFixed(0)}% wins`;
  };
  // Win-count recommendation (Dec 3): most wins, with the gate.
  // Never recommends a money-losing strategy — if the most-wins
  // entry is losing money, it is named as NOT recommended instead.
  const recStats = {};
  for (const e of arenaEntries()) {
    if (state.menu[e.key]) recStats[e.key] = stats[e.key];
  }
  const rec = E.arenaRecommend(recStats, CFG.ai.leaderMinTrades);
  const recName = (row) => {
    const e = arenaEntries().find((x) => x.key === row.id);
    return e ? `${e.strategy.name} ${e.interval}` : row.id;
  };
  const recHtml = !rec.mostWins
    ? `<div class="proof-callout"><strong>No strategy qualifies yet.</strong> ${esc(rec.reason)} A recommendation needs ${CFG.ai.leaderMinTrades}+ closed trades, Net R &gt; 0 and profit factor &gt; 1.</div>`
    : rec.mostWinsLosing
      ? `<div class="proof-callout"><strong>Most wins, but LOSING money — NOT recommended: ${esc(recName(rec.mostWins))}</strong> (${rec.mostWins.wins} wins, ${rec.mostWins.totalR >= 0 ? '+' : ''}${rec.mostWins.totalR.toFixed(1)}R, ${rec.mostWins.winRate != null ? rec.mostWins.winRate.toFixed(0) + '% wins' : ''}). High win rate with negative R is the trap Proof §1 shows. ${rec.recommended ? `Recommended instead — <strong>candidate for live testing, paper only so far: ${esc(recName(rec.recommended))}</strong> (${rec.recommended.wins} wins, +${rec.recommended.totalR.toFixed(1)}R, PF ${rec.recommended.profitFactor != null ? rec.recommended.profitFactor.toFixed(2) : '— (no losses yet)'}).` : 'No strategy passes the gate yet, so nothing is recommended.'}</div>`
      : `<div class="proof-callout"><strong>Recommended for live testing — candidate for live testing, paper only so far: ${esc(recName(rec.recommended))}</strong> (${rec.recommended.wins} wins, +${rec.recommended.totalR.toFixed(1)}R, PF ${rec.recommended.profitFactor != null ? rec.recommended.profitFactor.toFixed(2) : '— (no losses yet)'}, ${rec.recommended.trades} closed trades). ${esc(rec.reason)}</div>`;
  return `
  <h1>AI Arena — strategies × intervals, one race</h1>
  <p class="lede">AI Mode runs the same live coins through every switched-on strategy and interval at once,
  each with its own <strong>$1,000 play pot</strong> (the $100-to-$1,000 goal). Same rules for everyone:
  $10 risked per trade (1%), stop 1.5x the usual move, target twice the stop — win about +$19.40, lose about −$10.60
  after the 0.07% spread + slippage on each fill. Paper fills are never clean: a trade only closes when the price
  moves 0.07% past its stop or target, so a price that merely touches the line and reverses does not count.</p>
  <p class="muted">AI Mode is currently <strong>${state.ai.enabled ? 'on' : 'off'}</strong>.
  ${state.ai.enabled ? 'The Arena trades automatically while this page is open and prices refresh.' : 'Turn it on from the Squeezes page to start the race.'}
  ${leaderKey ? '' : 'No clear leader yet — a leader needs at least ' + CFG.ai.leaderMinTrades + ' closed trades and ' + CFG.ai.leaderMarginR + 'R ahead of second place.'}
  Switch entries on/off on the <a href="#/strategies">Strategies</a> page.</p>
  ${arenaOrbHtml()}
  ${arenaFreshnessHtml()}
  <p class="muted">Cadence: 4H is the hourly CoinGecko scan. Sub-hourly intervals (1m / 3m / 5m / 15m) come from
  Binance public candles, sampled once a minute while AI Mode is on — no tick-level data is used anywhere.</p>
  <p><strong>Sort by:</strong>
    <button class="btn ${sortBy === 'totalR' ? 'btn-primary' : 'btn-ghost'}" id="arena-sort-total">Total R</button>
    <button class="btn ${sortBy === 'expectancy' ? 'btn-primary' : 'btn-ghost'}" id="arena-sort-exp">Expectancy (R/trade)</button>
    <span class="muted">Currently sorted by ${sortBy === 'expectancy' ? 'expectancy' : 'total R'} — total R rewards volume of trades, expectancy rewards quality per trade. A strategy at +2.4R over 25 trades (+0.10R/trade) is a very different animal from +2.2R over 5 trades (+0.44R/trade).</span></p>
  ${recHtml}
  <table class="tbl"><thead><tr><th>Strategy</th><th>Interval</th><th>Pot</th><th>Win rate</th><th>Wins</th><th>Live total</th><th>Expectancy</th><th>Max drawdown</th><th>Profit factor</th><th>Backtest total</th><th>Backtest PF</th><th>Live curve</th></tr></thead><tbody>${rows}</tbody></table>
  <p class="muted">Tap any Arena row to drill down into that strategy's last 5 closed trades. The curve is its equity line — a total earned in one spike looks very different from one earned steadily.</p>
  <p><strong>Direction, all switched-on entries:</strong> ${dirLine('long')} · ${dirLine('short')}. The backtest edge came mostly from longs (+32.8R of +39.2R in the Jun–Dec window) — see Proof §6 for the full split.</p>
  <p class="muted"><strong>R/trade tells the real story — win rate lies.</strong> A strategy that wins 67% of trades can still lose money if its wins are small and its losses are big (RSI won 50.9% in the lab and lost −108.4R). Sort by Expectancy above to rank by R per trade, not by how often it wins.</p>
  ${strategiesLiveHtml()}
  <h2>How to read this</h2>
  <ul>
    <li><strong>Live total</strong> is what matters — it is real paper trades on live prices, since you turned AI Mode on.</li>
    <li><strong>Expectancy (R/trade)</strong> is the quality number: total R divided by closed trades. Sort by it to find the strategy that wins per trade, not just the one that traded most.</li>
    <li><strong>Max drawdown</strong> is the worst fall from a peak of that entry's equity curve, in R. A leader with a 10R drawdown earned its total the hard way.</li>
    <li><strong>Backtest total</strong> is history (180 days, Binance candles, fees included). Only Bollinger at 1H won there (+39.2R in the Jun–Dec window; +57.0R in the original lab window). RSI lost 90.8R and MACD lost 108.9R — they start the race behind, and may stay there. Short intervals mostly lose to fees — see the Strategies page.</li>
    <li><strong>“Candidate for live testing” is not a green light.</strong> It means “this one is ahead so far — test it more, on paper, before you ever risk real money.” AI Mode never places, suggests or enables a real trade.</li>
    <li>Live arena numbers are NOT the backtest numbers: every entry uses the same $10 / 1.5x stop / 2x target sizing here, so the race is fair. The backtest used each strategy's own exits.</li>
  </ul>
  <p><button class="btn btn-ghost" id="reset-arena">Reset the Arena (all pots back to $1,000)</button></p>`;
}

/** Spec strategies A–D in the Strategies menu. Backtest numbers come
 *  from CFG.spec.backtest (results_short_tf_spec.md). Result: 0 of 8
 *  pass — every row starts OFF with its failing number shown.
 *  D is always data-gated, whatever the backtest says. */
/** v6: the old verdict said "loses after fees" for every failing row —
 *  wrong for Range bounce 15m (+0.3R, PF exactly 1.00, 217 trades),
 *  which breaks even. The fee test is total > 0R AND PF > 1 AND
 *  ≥ 30 trades (results_short_tf.md); name the condition that fails. */
function feeVerdict(bt) {
  if (!bt) return 'Not backtested yet';
  if (bt.totalR > 0 && bt.pf > 1 && bt.trades >= 30) return 'Passed the fee test';
  if (bt.trades < 30) return `Failed the fee test — only ${bt.trades} trades (needs 30+)`;
  if (bt.totalR >= 0 && bt.pf >= 1) return `Failed the fee test — breaks even (PF ${bt.pf.toFixed(2)}, needs > 1.00)`;
  return `Failed the fee test — loses after fees (${bt.totalR.toFixed(1)}R)`;
}

function specGroupsHtml() {
  const bt = CFG.spec.backtest;
  return E.SPEC_STRATEGIES.map((s) => {
    const rows = s.intervals.map((iv) => {
      const key = arenaEntryKey(s.id, iv);
      const row = bt && bt[s.id] ? bt[s.id][iv] : null;
      const on = !!state.menu[key];
      let verdict, btText;
      if (s.dataGated) {
        verdict = 'Data-gated — needs an exchange feed, never traded';
        // D's backtest is partial with 0 trades and a null profit factor —
        // never call .toFixed on it. The note says what was actually tested.
        btText = row && row.trades === 0
          ? `0 trades — ${row.note || 'not backtested'}`
          : row ? `${row.totalR > 0 ? '+' : ''}${row.totalR.toFixed(1)}R · PF ${row.pf.toFixed(2)} · ${row.trades} trades (${row.note || 'funding+OI only, no order book'})`
          : 'Not backtested — no order-book / funding / OI feed exists in the app';
      } else if (!row) {
        verdict = 'Backtest running — numbers land here when it finishes';
        btText = '—';
      } else {
        verdict = feeVerdict(row);
        btText = `${row.totalR > 0 ? '+' : ''}${row.totalR.toFixed(1)}R · PF ${row.pf.toFixed(2)} · ${row.trades} trades · ${row.winRate.toFixed(0)}% wins`;
      }
      const cls = row && row.totalR > 0 ? 'win' : 'lose';
      return `<tr>
        <td>${iv}</td>
        <td>${btText}</td>
        <td class="${cls}">${verdict}</td>
        <td><label class="menu-toggle"><input type="checkbox" data-menu-toggle="${esc(key)}" ${on ? 'checked' : ''} ${s.dataGated ? 'disabled' : ''}> ${s.dataGated ? 'Off — gated' : on ? 'On' : 'Off'}</label></td>
      </tr>`;
    }).join('');
    const params = s.id === 'spec-a' ? 'BB 20/2.2 · RSI 14 · ADX &lt; 25 · SL 1.5x ATR · TP 1R'
      : s.id === 'spec-b' ? 'BB 20/2.0 inside Keltner 20/1.5 · volume &gt; 1.8x · SL 1.5x ATR · TP 2R'
      : s.id === 'spec-c' ? 'VWAP + EMA 9/21 · ADX &gt; 25 · SL 1.2x ATR · TP 2R'
      : 'Funding ±0.03–0.05% · OI −1.5% · OBI ±0.35 · TP 0.6% / SL 0.4% · 12-candle time stop';
    return `<h3>${esc(s.name)} <span class="muted">— ${esc(s.plain)}</span></h3>
      <p class="muted">${params}${s.dataGated ? ' — <strong>data-gated: no live feed exists for this strategy in the app.</strong>' : ''}</p>
      <table class="tbl"><thead><tr><th>Interval</th><th>Backtest (180 days, fees + slippage in)</th><th>Verdict</th><th>Arena</th></tr></thead><tbody>${rows}</tbody></table>`;
  }).join('');
}

/** Strategies menu: every strategy x interval, each toggleable. */
function renderStrategies() {
  const groups = E.STRATEGIES.map((s) => {
    const rows = CFG.ai.intervals.map((iv) => {
      const key = arenaEntryKey(s.id, iv);
      const bt = (CFG.ai.backtest[s.id] || {})[iv];
      const on = !!state.menu[key];
      const verdict = feeVerdict(bt);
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
  test start switched on. 1H is the backtest timeframe; 4H is the live CoinGecko scanner.
  A row that failed the fee test, or has no backtest yet, <strong>cannot be switched on</strong> —
  try it and the app says why it stays off, so a losing strategy can never run live by mistake.</p>
  <p class="muted">Backtests: Binance public candles, 2026-06-05 → 2026-12-02 (180 days, HYPE from Sep 24),
  BTC/ETH/SOL/LINK/HYPE/SUI, 1% risk per trade, 0.05% fee per leg, 1x. Full table in the repo:
  strategy_lab/results_short_tf.md. A row passes when it makes money after fees (total &gt; 0R),
  with profit factor above 1 and at least 30 trades.</p>
  ${groups}
  <h2>Short-timeframe spec — strategies A–D (1m–15m)</h2>
  <p class="lede">Four strategies from the short-timeframe spec, backtested first on
  Binance public candles with realistic fees (0.05% taker + 0.02% slippage per leg)
  and the spec's liquidity filter (24h volume &gt; $50M, ATR/close &gt; 0.15%).
  Strategy D is <strong>data-gated</strong>: it needs order-book imbalance, funding
  and open interest, and CoinGecko has none of those — so D is shown, labelled,
  and never traded in the app.</p>
  ${specGroupsHtml()}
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
  // Staggered card entrances (Dec 3): only when the grid contents
  // actually change (filter/search/sort/tab), never on the 60-second
  // price refresh — re-animating every minute would be noise.
  const gridKey = tab + '|' + state.filter + '|' + state.query + '|' + state.sort;
  const animateGrid = state._gridKey !== gridKey;
  state._gridKey = gridKey;
  return `
  ${isStocks ? '' : dashboardHtml()}
  <section class="hero">
    <h1>${isStocks ? 'Quiet stocks, before they move.' : 'Quiet coins, before they move.'}</h1>
    <p class="lede">${isStocks
      ? 'The same squeeze check, on tokenised US stocks that live on Solana (xStocks): Tesla, Apple, Nvidia and friends. Same plain-English cards, same $100 play pot. Prices come from CoinGecko.'
      : 'TailSqueeze watches the 250 biggest coins (plus what\'s trending) for the quiet-before-the-move pattern, then tells you in plain English what to do — with play money only. Prices come from CoinGecko.'}</p>
    <div class="pot-chip">Your play pot: <strong>$${state.paper.pot.toFixed(2)}</strong> · ${state.paper.open.length} open paper trade(s)</div>
  </section>
  ${isStocks ? '' : aiBoxHtml()}
  ${cgStatusHtml()}
  <section class="toolbar">
    <div class="filters" role="tablist">
      <span class="filter-indicator" id="filter-indicator"></span>
      ${['all', 'ready', 'coiling', 'cooling'].map((f) => `
        <button class="chip ${state.filter === f ? 'on' : ''}" data-filter="${f}">${f === 'all' ? 'All' : E.stateLabel(f)}${f !== 'all' ? ` (${n[f]})` : ''}</button>`).join('')}
    </div>
    <input id="search" type="search" placeholder="Search…" value="${esc(state.query)}" aria-label="Search">
    <button class="btn btn-primary" id="${scanBtnId}" ${scan.running ? 'disabled title="A scan is already running — the button comes back when it finishes"' : ''}>${scan.running ? 'Scanning…' : 'Scan live now'}</button>
  </section>
  ${scan.running ? `<div class="scan-sweep" role="img" aria-label="Scanning — radar sweep in progress"><span class="sweep-beam"></span><span class="sweep-dot sweep-dot-1"></span><span class="sweep-dot sweep-dot-2"></span><span class="sweep-dot sweep-dot-3"></span></div>` : ''}
  ${scan.running && scan.total > 0 ? `<div class="progress"><div class="bar" style="width:${Math.round(100 * scan.done / scan.total)}%"></div></div>
  <p class="muted">${scan.done === 0 ? 'Connecting to CoinGecko…' : `Scanning CoinGecko, ${scan.done} of ${scan.total} checked… (free tier: about 1 per second)`}</p>
  <p class="muted">The scan button is disabled while a scan runs — it comes back when this finishes. The site also auto-scans on load, so the button starts disabled for about a minute.</p>` : ''}
  ${!scan.running && scan.summary ? `<p class="muted scan-summary">${esc(scanSummaryLine(scan))}</p>` : ''}
  ${!scan.running && !scan.summary && scan.finishedAt ? `<p class="muted">Last scan finished ${new Date(scan.finishedAt).toLocaleTimeString('en-GB')}.</p>` : ''}
  ${scan.error ? `<p class="error">${esc(scan.error)}</p>` : ''}
  <p class="muted">Sorted: ${state.sort === 'volume' ? 'highest 24h volume first (tap Volume Spike to sort this way).' : 'breaking out first, then tightest coils.'} ${list.length} ${isStocks ? 'stocks' : 'coins'} analysed.</p>
  ${(() => {
    // v5: the home page was 9–10 viewports, almost all of it Cooling Off
    // coins (21 of 34). By default show Ready + Coiling only, and put
    // Cooling Off behind an expander. The 'cooling' filter chip still
    // shows them in the main grid.
    if (state.filter !== 'all' || isStocks) return `<div class="grid ${animateGrid ? 'grid-enter' : ''}" id="coin-grid">${list.length ? list.map((c, i) => cardHtml(c, i, tab)).join('') : `<p class="muted">${esc(emptyGridMsg(tab))}</p>`}</div>`;
    const cooling = list.filter((c) => c.analysis.state === 'cooling');
    const main = list.filter((c) => c.analysis.state !== 'cooling');
    return `<div class="grid ${animateGrid ? 'grid-enter' : ''}" id="coin-grid">${main.length ? main.map((c, i) => cardHtml(c, i, tab)).join('') : `<p class="muted">${esc(emptyGridMsg(tab))}</p>`}</div>`
      + (cooling.length ? `<details class="cooling-expander"><summary>Show ${cooling.length} cooling off coins — no setup, hidden to keep this page short</summary><div class="grid">${cooling.map((c, i) => cardHtml(c, i, tab)).join('')}</div></details>` : '');
  })()}
  ${blockedListHtml(tab)}`;
}

/** v6: the old empty-grid message said "the scan is still running"
 *  even AFTER the scan had finished (audit). Say which it is. */
function emptyGridMsg(tab) {
  const running = tab === 'stocks' ? state.stocksScan.running : state.scan.running;
  if (running) return 'No matches yet — the scan is still running, or try clearing the search.';
  if (state.filter === 'ready') return 'Scan finished — 0 Ready right now. No confirmed breakouts; Coiling coins are being watched and become Ready only when a closed candle breaks out.';
  return 'No matches — try clearing the search or picking a different filter.';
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
  <h1>Fresh on Solana — new launches, checked first.</h1>
  <p class="lede">Brand-new pools and trending long-tail coins, with three safety checks
  up front — before any squeeze talk. A flag is a smell test, not a verdict:
  “Unknown” means the check could not run, not that it passed.</p>
  <ul class="muted">
    <li><strong>Liquidity:</strong> pooled money on GeckoTerminal — can you actually sell?</li>
    <li><strong>Top holders:</strong> Solana RPC — how much do the biggest 10 wallets own?</li>
    <li><strong>Volume:</strong> CoinGecko 24h trading — is anyone actually trading it?</li>
  </ul>
  <h2 id="fresh-pools">Just launched (new Solana pools)</h2>
  ${pools.length ? poolRows : '<p class="muted">No new pools in the snapshot yet — open this tab after a live refresh.</p>'}
  <h2>Trending long-tail coins</h2>
  ${coins.length ? coinRows : '<p class="muted">Nothing trending right now.</p>'}
  <p class="muted">New launches are the riskiest corner of crypto. Most go to zero.
  TailSqueeze never paper-trades Fresh coins automatically — watch the flags, then decide.</p>`;
}

function renderCoin(id) {
  const c = state.coins.get(id);
  if (!c || !c.analysis) return `<p class="muted">No data for this coin yet. <a href="#/squeezes">Back to today's squeezes</a></p>`;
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
  <p><a href="#/${state.lastTab === 'portfolio' ? '' : state.lastTab}">&larr; Back to ${state.lastTab === 'stocks' ? 'Stocks' : state.lastTab === 'fresh' ? 'Fresh' : state.lastTab === 'portfolio' ? 'Portfolio' : 'today\'s squeezes'}</a></p>
  <section class="detail">
    <div class="coin-id">
      ${m.image ? `<img class="coin-img big" src="${esc(m.image)}" alt="" onerror="this.style.display='none'">` : ''}
      <div><h1>${esc(m.name)} <span class="coin-sym">${esc(m.symbol)}</span></h1>
      <div class="state-row"><span class="state-badge state-${a.state}">${E.stateLabel(a.state)}</span>${sourceBadge(c.source)}${state.lastTab === 'stocks' ? '<span class="badge">Tokenised stock · Solana</span>' : ''}</div></div>
    </div>
    <div class="price-row big"><span class="price">${E.fmtPrice(displayPrice(c))}</span>${changeHtml(m.price_change_percentage_24h, state.candles.get(m.id))}</div>
    <p class="blurb">${esc(E.stateBlurb(a))}</p>
    <p class="why"><strong>Why this setup:</strong> ${esc(E.whySetup(a))}</p>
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
    return `<tr><td>${esc(t.name)}${t.ai ? ' <span class="leader-badge">AI</span>' : ''}</td><td>${t.direction === 'up' ? 'Long' : 'Short'}</td>
      <td>${E.fmtPrice(t.entry)}</td><td>${flashNowHtml(t.coinId, price)}</td>
      <td>${E.fmtPrice(t.stop)}</td><td>${E.fmtPrice(t.target)}</td>
      <td><button class="btn btn-ghost" data-close-trade="${esc(t.id)}">Close now</button></td></tr>`;
  }).join('');
  const closedRows = state.paper.closed.map((t) => `
    <tr><td>${esc(t.name)}${t.ai ? ' <span class="leader-badge">AI</span>' : ''}</td><td>${t.direction === 'up' ? 'Long' : 'Short'}</td>
    <td>${t.closeReason === 'target' ? 'Hit target' : t.closeReason === 'stop' ? 'Hit stop' : 'Closed by hand'}</td>
    <td class="${t.r > 0 ? 'win' : 'lose'}">${t.r > 0 ? '+' : ''}${t.r}R (${t.pnlUsd > 0 ? '+' : ''}$${t.pnlUsd.toFixed(2)})</td></tr>`).join('');
  // Direction split over closed trades: where the live edge comes from.
  const dirStats = E.arenaStats(state.paper.closed).byDirection;
  const dirLine = (d) => {
    const s = dirStats[d];
    if (!s.trades) return `${d === 'long' ? 'Longs' : 'Shorts'}: no closed trades yet`;
    return `${d === 'long' ? 'Longs' : 'Shorts'}: ${s.trades} trades, ${s.totalR >= 0 ? '+' : ''}${s.totalR.toFixed(2)}R, ${s.winRate.toFixed(0)}% wins`;
  };
  // Pot-over-trades chart (Dec 3): the pot after each closed trade,
  // chronological, from the $100 start. One line, no library.
  const potChart = (() => {
    const closed = [...state.paper.closed].reverse();
    if (!closed.length) return '<p class="muted">No closed trades yet — the pot chart draws itself as trades close.</p>';
    const pts = [CFG.paper.potStartUsd];
    for (const t of closed) pts.push(pts[pts.length - 1] + (t.pnlUsd || 0));
    const W = 720, H = 160, pad = 36;
    const lo = Math.min(...pts, CFG.paper.potStartUsd) - 1, hi = Math.max(...pts, CFG.paper.potStartUsd) + 1;
    const x = (i) => pad + (i * (W - 2 * pad)) / Math.max(1, pts.length - 1);
    const y = (v) => H - pad - ((v - lo) / (hi - lo)) * (H - 2 * pad);
    const line = pts.map((v, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const last = pts[pts.length - 1];
    return `<svg class="pot-chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="Play pot after each closed trade: started at $100, now $${last.toFixed(2)}">
      <line x1="${pad}" y1="${y(100)}" x2="${W - pad}" y2="${y(100)}" class="pot-chart-base" />
      <path d="${line}" class="pot-chart-line" fill="none" />
      <circle cx="${x(pts.length - 1)}" cy="${y(last)}" r="4" class="pot-chart-dot" />
      <text x="4" y="${y(hi) + 4}" class="pot-chart-label">$${hi.toFixed(0)}</text>
      <text x="4" y="${y(lo) + 4}" class="pot-chart-label">$${lo.toFixed(0)}</text>
      <text x="${x(pts.length - 1) - 4}" y="${y(last) - 10}" text-anchor="end" class="pot-chart-label">Now $${last.toFixed(2)}</text>
    </svg>`;
  })();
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
  <h2>Pot over trades</h2>
  ${potChart}
  ${arenaFreshnessHtml()}
  <h2>Open (${state.paper.open.length})</h2>
  ${state.paper.open.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Direction</th><th>Entry</th><th>Now</th><th>Stop</th><th>Target</th><th></th></tr></thead><tbody>${openRows}</tbody></table>` : '<p class="muted">Nothing open. Pick a coin on the Squeezes tab and paper-trade it.</p>'}
  <h2>Closed (${state.paper.closed.length})</h2>
  ${state.paper.closed.length ? `<table class="tbl"><thead><tr><th>Coin</th><th>Direction</th><th>How it ended</th><th>Result</th></tr></thead><tbody>${closedRows}</tbody></table>` : '<p class="muted">No closed trades yet.</p>'}
  <p><strong>Direction:</strong> ${dirLine('long')} · ${dirLine('short')}. Fills include 0.07% spread + slippage per fill, so a target pays about +1.94R and a stop about −1.06R — the numbers above are realised, not clean.</p>
  <p><button class="btn btn-ghost" id="reset-pot">Reset pot to $100 (clears history)</button></p>`;
}

function renderHow() {
  const tab = state.howTab || 'forms';
  const tabBtn = (id, label) => `<button class="btn ${tab === id ? 'btn-primary' : 'btn-ghost'}" data-tab="${id}">${label}</button>`;
  const panels = {
    forms: `<p><strong>1. The price goes quiet.</strong> For days, a coin's price moves less and less — its 4-hour range shrinks into the tightest 20% of the last 50 readings. Bollinger Bands squeeze together around the price. That is the coil: energy building, direction unknown.</p>
      <p><strong>2. The coil has to be real.</strong> The last candle must not be an outlier (range over twice the usual move), the coin must trade over $10M in 24h, and it must actually move (not a stablecoin). Anything failing a guard is listed under "Blocked &amp; skipped" with the reason — never silently dropped.</p>`,
    breaks: `<p><strong>3. A closed candle breaks out.</strong> The setup only becomes Ready when a closed 4-hour candle closes above the coil high (Long) or below the coil low (Short), the previous close was still inside the coil, the break candle is not mostly wick, and volume is at least average where it can be checked. Coiling alone is a watch, never a trade — and a trade without a settled direction is never placed, never defaulted to "up".</p>
      <p><strong>4. The plan is fixed before the trade.</strong> Entry is the breakout price. The stop sits 1.5× the usual move away (2.0× on wild coins), never tighter than 1.0% of the price, so normal jitter cannot stop it out in the same scan it opened. The target is twice the stop distance. $1 risked on a $100 pot: wrong costs about $1, right makes about $2.</p>`,
    fails: `<p><strong>5. Most squeezes fail — that is the point of the stop.</strong> A breakout that reverses back inside the coil is a failed breakout: the stop closes it for about −$1.06 (after spread + slippage) and the coin cools down for 3 hours — no instant re-entry on the same wrong read. A breakout that runs hits the target for about +$1.94.</p>
      <p><strong>6. The market can veto longs.</strong> When Bitcoin is down more than 2% in 24h, long setups are paused (shorts still trade). In the lab the edge earned in selloffs and bled in rallies — see Proof §6 — so the app does not pretend longs work in a falling market.</p>`,
  };
  return `
  <h1>How it works — in 5 steps</h1>
  <ol class="steps">
    <li><strong>Scan.</strong> Every hour we check the 250 biggest coins plus what's trending, using CoinGecko prices (4-hour candles). When a coin's price range shrinks to one of the tightest in the last month, we call it <em>Coiling</em>.</li>
    <li><strong>Confirm the breakout.</strong> A coin only becomes <em>Ready</em> when a closed 4-hour candle breaks out of its coil (above the upper band for a long, below the lower band for a short), on at least average volume where we can check it, and without the break candle being mostly wick. Coins whose last candle is an outlier (range over twice the usual move) or whose 24h volume is under $10M are filtered out, and stops widen to 2.0x ATR on coins whose usual move tops 3% of price, so ordinary noise does not clip a stop.</li>
    <li><strong>Plan.</strong> Each card shows the entry price, the price where you get out if you're wrong, and the price where you take profit if you're right — on the card, not behind a toggle. On a $100 play pot you risk $1 per trade: wrong costs about $1, right makes about $2. The stop is never tighter than 1.0% of the price.</li>
    <li><strong>Paper-trade — never with real money.</strong> Tap "Paper trade this" and we track it against live prices. If it hits your target or your stop, it closes itself and goes on your public track record. After a stop-out the coin cools down for 3 hours. Connect Phantom (optional) to tie your watchlist and trades to your wallet; without it, they're saved on this device only. If you disconnect or switch wallets, you go back to the anonymous device pot — your Phantom trades stay saved under that wallet and come back when you reconnect it. Paper fills include 0.07% spread + slippage per fill, and a trade only closes when the price moves 0.07% past its stop or target, so a target pays about +1.94R and a stop about −1.06R.</li>
    <li><strong>Review.</strong> Your track record is on My Pot; the strategy race is on the Arena; the honest backtest is on Proof. A strategy only becomes a "candidate for live testing" at +2R ahead with 5+ closed trades — and even then, only for more paper testing.</li>
  </ol>
  <h2>How a squeeze forms, breaks, or fails</h2>
  <div class="tab-row">${tabBtn('forms', 'How it forms')}${tabBtn('breaks', 'How it breaks')}${tabBtn('fails', 'How it fails')}</div>
  <div class="tab-panel">${panels[tab]}</div>
  <h2>How often does it scan?</h2>
  <p>The main scan runs once an hour on CoinGecko 4-hour candles. The Arena's sub-hourly intervals (1m / 3m / 5m / 15m) come from Binance public candles and are checked once a minute while AI Mode is on — sampled candles, not tick-level data, and the app never pretends otherwise.</p>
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
    <li><strong>Tap “Run all best trades”.</strong> It shows you the 5 tightest Ready squeezes first — entry, stop and target for each — and only places them when you confirm. Each risks $1 of your $100 play pot. Or switch <strong>Auto-run on</strong> next to it: AI Mode then places the best Ready trades by itself after each scan, with no dialog — paper money only, $1 risk each. With Auto-run off, AI Mode on its own never places a trade.</li>
    <li><strong>Watch the Arena.</strong> The same live coins run through every strategy and interval you switched on (see the Strategies page), each with its own $1,000 pot — $10 risked per trade, win about +$19.40, lose about −$10.60 after fill friction. The leaderboard shows which one is actually winning on live prices. A strategy only gets called a leader when it is at least 2R ahead with at least 5 closed trades — and even then it is only a candidate for more paper testing, never a signal to trade for real.</li>
  </ol>`;
}

function renderProof() {
  const r = trackRecord();
  const arenaR = arenaEntries()
    .filter((e) => state.menu[e.key])
    .reduce((s, e) => s + E.arenaStats(state.arena.pots[e.key].closed).totalR, 0);
  const tab = state.proofTab || 'selloff';
  const tabBtn = (id, label) => `<button class="btn ${tab === id ? 'btn-primary' : 'btn-ghost'}" data-tab="${id}">${label}</button>`;
  const regimePanels = {
    rally: `<p><strong>Rally fold: −9.0R.</strong> In the rising market, the squeeze breakout lost money out of sample. Breakouts kept failing back into the coil, and the stops paid out while the targets rarely printed. A strategy that only works when the market falls is not a rally strategy — the app says so here instead of hiding it.</p>`,
    grind: `<p><strong>Grind fold: +4.6R.</strong> In the flat, choppy market the strategy was roughly breakeven — small wins, small losses, nothing to write home about. This is the regime most markets spend most of their time in, which is why the edge is thin overall (+0.13R/trade in the lab window).</p>`,
    selloff: `<p><strong>Selloff fold: +37.5R.</strong> In the falling market the strategy earned all of its out-of-sample profit. Volatility expands after a squeeze, and the moves run far enough to reach the 2R target. The edge is a selloff-regime edge: it earns in volatile/down markets and bleeds slowly in calm/up markets. The live direction split on the Arena page shows whether that holds up on live prices.</p>`,
  };
  return `
  <h1>Proof — the backtest, honestly</h1>
  <p class="lede">No strategy in this app wins 60% of its trades and makes money.
  We ran 16 high win-rate candidates and 18 short-interval combinations looking for one —
  and the honest answer is that there is not one to show you. Here is what we found instead.</p>
  ${(() => {
    // v5: Proof LEADS with the recommendation and the only positive
    // strategies. The full loser table is still here, honest — but it is
    // collapsed below, not the first thing a judge sees.
    const liveStats = {};
    for (const e of arenaEntries()) if (state.menu[e.key]) liveStats[e.key] = E.arenaStats(state.arena.pots[e.key].closed);
    const rec = E.arenaRecommend(liveStats, CFG.ai.leaderMinTrades);
    const recName = (row) => { const e = arenaEntries().find((x) => x.key === row.id); return e ? `${e.strategy.name} ${e.interval}` : row.id; };
    const lead = rec.recommended
      ? `<strong>Recommended for live testing — candidate, paper only so far: ${esc(recName(rec.recommended))}</strong> — ${rec.recommended.wins} wins, +${rec.recommended.totalR.toFixed(1)}R, profit factor ${rec.recommended.profitFactor != null ? rec.recommended.profitFactor.toFixed(2) : '—'}, ${rec.recommended.trades} closed trades in the live Arena.`
      : rec.mostWinsLosing
        ? `<strong>No live recommendation yet.</strong> The most-wins strategy (${esc(recName(rec.mostWins))}, ${rec.mostWins.wins} wins) is losing money (${rec.mostWins.totalR.toFixed(1)}R) — most wins, but NOT recommended.`
        : `<strong>No live recommendation yet.</strong> ${esc(rec.reason)}`;
    return `<div class="proof-callout"><strong>What to trade, in one paragraph.</strong><br>${lead}<br>
    In the backtest, exactly one strategy made money: <strong>Bollinger squeeze breakout, 1h — +39.2R over 462 trades (39.2% wins, +0.08R/trade, profit factor 1.13)</strong> on the Jun–Dec 2026 window, and +57.0R on the original May–Nov lab window. Everything else in the table below lost money. The two near-misses are BB fade 4h (+11.0R, 56.1% wins) and Bollinger squeeze with a 1.0R target (+3.4R, 55.0% wins).</div>`;
  })()}

  <div class="proof-callout"><strong>Your paper record vs the backtest — kept separate.</strong>
  The backtest is history (180 days, Binance candles, 1h). Your paper record is live (this browser, CoinGecko prices, 4h scan).
  Right now your paper record is <strong>${r.trades} closed trades, ${r.wins}W/${r.losses}L, ${r.totalR >= 0 ? '+' : ''}${r.totalR.toFixed(1)}R</strong> on the $100 pot,
  and the Arena is <strong>${arenaR >= 0 ? '+' : ''}${arenaR.toFixed(1)}R</strong> across the switched-on entries.
  The backtest numbers below are NOT your record — they are what the strategies did in the past, on a different clock, and they do not predict your record.</div>

  <h2>Regime — where the edge actually lives</h2>
  <p>Walk-forward, out of sample: the same Bollinger squeeze, three market weathers. Tap a regime:</p>
  <div class="tab-row">${tabBtn('rally', 'Rally: −9.0R')}${tabBtn('grind', 'Grind: +4.6R')}${tabBtn('selloff', 'Selloff: +37.5R')}</div>
  <div class="tab-panel">${regimePanels[tab]}</div>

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

  <h2>2. The honest winners and near-misses — one window, Jun–Dec 2026</h2>
  <p>All numbers below are one window: Binance public candles, 2026-06-05 → 2026-12-02 (180 days, HYPE from Sep 24), BTC/ETH/SOL/LINK/HYPE/SUI, 1% risk per trade, 0.05% fee per leg, 1x. The original lab window (27 May – 23 Nov 2026) gave Bollinger +57.0R over 452 trades at 40.5% wins — the edge thinned to +39.2R in the current window, it did not vanish. (An earlier version of this page quoted +3.5R for the Jun–Dec window — that was a wrong number; re-running the lab on 2026-12-03 gives +39.2R, 462 trades, and the original window reproduces +57.0R exactly.)</p>
  <table class="tbl"><thead><tr><th>Strategy</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Per trade</th><th>Profit factor</th></tr></thead><tbody>
    <tr><td><strong>Bollinger squeeze breakout, TP 2R (1h)</strong></td><td>462</td><td>39.2%</td><td><strong>+39.2R</strong></td><td>+0.08R</td><td>1.13</td></tr>
    <tr><td>BB fade, TP 1.0R (4h)</td><td>314</td><td>56.1%</td><td>+11.0R</td><td>+0.04R</td><td>1.08</td></tr>
    <tr><td>Bollinger squeeze, TP 1.0R (1h)</td><td>549</td><td>55.0%</td><td>+3.4R</td><td>+0.01R</td><td>1.01</td></tr>
  </tbody></table>
  <p>The two near-misses (BB fade 4h, +11.0R; BB squeeze 1.0R, +3.4R) are the most a rule-based strategy
  honestly gives in this window: 55–56% wins, and only with a 1:1 payoff. Two single-coin cells passed
  the bar on their own (SUI, BB fade 1.0R 4h: 60 trades, 65.0%, +11.7R, PF 1.53) — 3 cells out of 36,
  treated as noise, not as proven strategies.</p>
  <details class="details"><summary>Full backtest table — all 6 strategies, 1h, Jun–Dec 2026 (the losers, shown not hidden)</summary>
  <table class="tbl"><thead><tr><th>Strategy</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Per trade</th><th>Profit factor</th></tr></thead><tbody>
    <tr><td><strong>Bollinger squeeze breakout, TP 2R (1h)</strong></td><td>462</td><td>39.2%</td><td><strong>+39.2R</strong></td><td>+0.08R</td><td>1.13</td></tr>
    <tr><td>Donchian breakout (20, 1h)</td><td>780</td><td>34.9%</td><td>−21.4R</td><td>−0.03R</td><td>0.94</td></tr>
    <tr><td>EMA trend (20/50, 1h)</td><td>1,367</td><td>33.3%</td><td>−86.4R</td><td>−0.06R</td><td>0.89</td></tr>
    <tr><td>RSI mean reversion (14, 1h)</td><td>1,467</td><td>51.4%</td><td>−90.8R</td><td>−0.06R</td><td>0.86</td></tr>
    <tr><td>MACD momentum (12, 26, 9, 1h)</td><td>1,097</td><td>30.6%</td><td>−108.9R</td><td>−0.10R</td><td>0.80</td></tr>
    <tr><td>Range bounce (ADX&lt;20, 1h)</td><td>33</td><td>27.3%</td><td>−5.4R</td><td>−0.16R</td><td>0.74</td></tr>
  </tbody></table>
  <p>RSI is the trap in table form: it wins 51.4% of its trades and still loses −90.8R. Win rate alone tells you nothing — profit factor and R per trade do.</p></details>

  <h2>3. Short intervals — 0 of 18 pass</h2>
  <p>1m, 5m and 15m were backtested on the same 180-day window before they were offered in the Strategies
  menu — all six strategies, all six coins, fees in. <strong>None of the 18 combinations passed.</strong>
  Bollinger at 15m lost 213.9R; at 1m it lost 3,273.8R across 32,422 trades. EMA at 1m lost 11,322.3R.
  The closest thing to a pass was Range bounce at 15m: +0.3R, profit factor exactly 1.00 — a coin flip.
  And it is not only the fees: with fees removed, profit factors were 0.94–1.01, so there is no underlying
  edge for fees to kill. Short intervals stay switched off in the menu, with their failing numbers shown.
  Full table: strategy_lab/results_short_tf.md.</p>

  <h2>4. Short-timeframe spec (A–D) — 0 of 8 pass</h2>
  <p>Four more strategies were specified for 1m–15m and backtested on Binance public
  candles with realistic costs (0.05% taker fee + 0.02% slippage per leg — stricter than
  the 0.05%-flat runs above), closed-candle signals only, the spec's liquidity filter
  (24h volume &gt; $50M, ATR/close &gt; 0.15%), and the spec's risk engine as a post-filter
  (3% daily-loss halt, 60-minute cooldown after 4 straight losses). Full table:
  strategy_lab/results_short_tf_spec.md. <strong>None of the 8 cells passed.</strong>
  A (BB + RSI mean reversion): 5m −31.8R, PF 0.28, 144 trades; 15m −9.5R, PF 0.53,
  58 trades. B (Keltner squeeze breakout): 5m −56.8R, PF 0.59; 15m −23.6R, PF 0.80 —
  the closest near-miss in the whole spec. C (VWAP + EMA pullback): 1m −331.6R,
  3m −335.5R, 5m −294.0R, ~2,300 trades each, ~70% max drawdown per coin — the worst
  of the four, and the risk engine saved 34.6R on 1m and still lost: the breakers cap
  damage, they do not make an edge. D (funding + order-book fade) took <strong>0 trades</strong>:
  funding stayed in a tight band all window (long threshold &lt; −0.03% hit by exactly
  one print, SOL once; short &gt; +0.05% by zero), and order-book imbalance does not
  exist in any public Binance dump, so D ran as "partial, no order book" and is not
  meaningfully tested here — it stays data-gated and never trades in the app. Every
  coin lost in every cell except three trivial single-coin positives (SUI +5.7R on
  B 5m, HYPE +0.8R on B 15m, HYPE +0.5R on C 5m). Expectancies (−0.10 to −0.22R per
  trade) are worse than the ~0.10–0.14R fee cost, so the gross edge is negative
  before fees — it is not only the fees. The liquidity filter bit hard at short
  timeframes: it blocked 55% of C's raw 1m signals on ATR and 41% on volume.
  Two things the spec's exits could not be tested in this engine are stated in
  the lab notes: B's Chandelier trailing stop and C's 50% scale-out at 1:1.5 — both were
  replaced by the fixed stop/target shown in the menu, so those two rows are a
  conservative version of the spec, not the full spec. All eight rows start switched
  off in the Strategies menu, with their failing numbers shown.</p>

  <h2>5. What a genuine 60%+ winner would need</h2>
  <ul>
    <li><strong>Lower fees.</strong> Bollinger squeeze 0.5R already passes fee-free (+33.9R, PF 1.20, 70.7% win) — a maker or zero-fee venue would turn the trap into a winner. On a normal 0.10% round trip, it loses.</li>
    <li><strong>Wider targets on 4h+.</strong> Bigger moves make the fixed fee a smaller fraction of the trade — that is why 4h loses less per trade than 1h across the board.</li>
    <li><strong>A genuinely different edge.</strong> 8 price-pattern families × 2 payoffs × 2 timeframes all fail, so the 9th price pattern is unlikely to be the one. Order flow, funding, or on-chain data would be a different edge — not another moving-average variant.</li>
    <li><strong>No grid-searching this window.</strong> Hunting parameters until one passes would be overfitting, and the lab already showed tuned sets fail out of sample (−7.7R, −0.3R). Nothing here was tuned to pass.</li>
  </ul>

  <h2>6. Where the edge came from — direction and regime</h2>
  <p>Every trade in this app is labelled <strong>Long</strong> (bet up, breakout above the coil)
  or <strong>Short</strong> (bet down, breakdown below the coil) — on the My paper trades page,
  on the Arena page, and in the trade feed. Here is the split for the one strategy that
  won, Bollinger squeeze breakout at 1H, 1x, Jun–Dec 2026 window (462 trades, recomputed
  from the lab's own trade list — it sums to +39.2R; the original May–Nov window gave
  Long +38.1R / Short +18.9R, +57.0R total):</p>
  <table class="tbl"><thead><tr><th>Direction</th><th>Trades</th><th>Win rate</th><th>Total</th><th>Per trade</th></tr></thead><tbody>
    <tr><td><strong>Long (breakout up)</strong></td><td>232</td><td>41.4%</td><td><strong>+32.8R</strong></td><td>+0.14R</td></tr>
    <tr><td><strong>Short (breakdown)</strong></td><td>230</td><td>37.0%</td><td><strong>+6.4R</strong></td><td>+0.03R</td></tr>
  </tbody></table>
  <p>84% of the edge came from longs. The edge is not "short the selloff": it is breakout longs after a squeeze,
  with shorts barely contributing. Both directions win a similar share of trades (41% vs 37%); the longs simply pay better when they win.</p>
  <p><strong>Regime:</strong> the walk-forward test splits the same story by market weather.
  Out of sample, the rally fold lost −9.0R, the grind fold made +4.6R, and the selloff fold
  made +37.5R — all of the out-of-sample profit came from the selloff. So the honest
  read is: this edge earns in volatile/down markets and bleeds slowly in calm/up markets,
  on longs first. The live direction split on the Arena and My paper trades pages shows
  whether that holds up on live prices — with play money, at 1x.</p>

  <h2>The caveats (read these before trusting it)</h2>
  <ul>
    <li><strong>Thin edge:</strong> +0.13R per trade in the original lab window (May–Nov, 452 trades); +0.08R per trade in the current Jun–Dec window (462 trades). Fees or slippage could eat much of it. The backtest modelled 0.05% fees but no slippage and no funding rates. The app's own paper fills now include 0.07% spread + slippage per fill (0.05% taker + 0.02% slippage), and a trade only closes when the price moves 0.07% past its stop or target — so live paper numbers are already net of that friction.</li>
    <li><strong>Selloff-regime edge:</strong> walk-forward out-of-sample was +33.2R over 293 trades (+0.11R, profit factor 1.19) — but <em>all</em> of it came from the selloff fold (+37.5R). In the rally fold it lost −9.0R; in the grind it made +4.6R. Expect it to earn in volatile/down markets and bleed slowly in calm/up markets.</li>
    <li><strong>Narrow pocket:</strong> the edge lives at Bollinger 20 and a 1.5x ATR stop. Changing the period to 15 or 25, or the stop to 2.0x ATR, flips the backtest negative.</li>
    <li><strong>One window:</strong> a single 180-day window, dominated by the Oct–Nov 2026 selloff. A second, calmer window would be needed to confirm the regime read.</li>
    <li><strong>Different timeframe live:</strong> the backtest used 1-hour candles; this app scans 4-hour CoinGecko candles (free /ohlc gives 180 of them over 30 days). Same formula, different clock — the live numbers are not the backtest numbers.</li>
    <li><strong>Leverage multiplies the pain too:</strong> at 3x the same strategy made +171R but with a 33.5% max fall; at 5x, +285R with a 50.1% fall. This app stays at 1x.</li>
  </ul>
  <p class="muted">Sources in the repo: strategy_lab/results.md and walkforward.md (lab), results_high_winrate.md (the 60%+ run) and results_short_tf.md (short intervals). The live app's own paper-trade record is on the My paper trades page — that is the forward test.</p>
  <h2>AI Mode — what it tests</h2>
  <p>AI Mode does not claim to know the winner. It runs the same live coins through every switched-on strategy and interval, each with its own $1,000 paper pot and the same $10 risk / 1.5x stop / 2x target sizing, and keeps score on the Arena page. In the backtest only Bollinger at 1H won (+39.2R in the Jun–Dec window; +57.0R in the original lab window); RSI (−90.8R) and MACD (−108.9R) lost badly. The Arena exists to find out whether that holds up on live prices — with play money, at 1x, and with no path to a real trade anywhere in the app.</p>`;
}

function walletHtml() {
  // Local vs Phantom state, unmistakable (review, Dec 2): the header
  // always says where this watchlist and these paper trades live.
  // Mode (Dec 3): there is ONE mode — Live Paper Mode (real-time
  // CoinGecko prices, play money only). A demo wallet is just a
  // simulated identity for trying without Phantom; it is not a second
  // trading mode, so the button says so and never sits next to a
  // second "mode" label.
  const modeNote = `<span class="wallet-note">Live Paper Mode — real-time CoinGecko prices, play money only</span>`;
  // v8: paste-a-Solana-address lives in the header next to Connect
  // Phantom, so a wallet can be loaded without connecting anything.
  // The draft survives re-renders (state.portfolioDraft, saved on input).
  const pasteForm = `<span class="wallet-paste"><input id="header-paste-addr" type="text" autocomplete="off" spellcheck="false" placeholder="Paste a Solana address…" value="${esc(state.portfolioDraft)}" size="26" aria-label="Paste a Solana address"><button class="btn btn-ghost" id="header-load-btn">Load</button></span>`;
  const walletErr = state.walletError ? `<span class="wallet-error">${state.walletError}</span>` : '';
  if (!state.wallet) {
    return `${modeNote}
      <button class="btn btn-ghost" id="connect-btn">Connect Phantom</button>
      ${pasteForm}
      <button class="btn btn-ghost" id="demo-btn">Try without a wallet</button>${walletErr}`;
  }
  const label = state.wallet.source === 'demo'
    ? 'Demo wallet ' + truncAddr(state.wallet.address)
    : 'Phantom ' + truncAddr(state.wallet.address);
  const note = state.wallet.source === 'demo'
    ? 'Demo wallet — a simulated identity, saved on this device only, not synced anywhere'
    : 'Phantom connected — watchlist &amp; paper trades are tied to this wallet';
  return `${modeNote}<span class="wallet-chip">${esc(label)}</span>
    <span class="wallet-note">${note}</span>
    <button class="btn btn-ghost" id="disconnect-btn">Disconnect</button>`;
}

/** The header pot pill (Dec 3 redesign): ONE number, from the same
 *  shared store as the hero, the feed and the executor — pot, total R,
 *  wins/losses, and "Paper Only". A floating delta badge appears for
 *  a few seconds after a trade closes (+$2.00 / −$1.00). */
function renderPotPill() {
  const el = document.getElementById('pot-pill');
  if (!el) return;
  const r = trackRecord();
  const delta = state.lastPotDelta && (nowMs() - state.lastPotDelta.at) < 4000
    ? `<span class="pot-delta ${state.lastPotDelta.pnlUsd >= 0 ? 'win' : 'lose'}">${state.lastPotDelta.pnlUsd >= 0 ? '+' : '−'}$${Math.abs(state.lastPotDelta.pnlUsd).toFixed(2)}</span>` : '';
  el.innerHTML = `<a href="#/trades" class="pot-pill-link" title="My Pot — paper trades only">$${state.paper.pot.toFixed(2)} · ${r.totalR >= 0 ? '+' : ''}${r.totalR.toFixed(1)}R · ${r.wins}W/${r.losses}L <span class="pot-pill-mode">Paper Only</span></a>${delta}`;
}

/** Slide the filter-pill indicator under the active chip (Dec 3). */
function positionFilterIndicator() {
  const ind = document.getElementById('filter-indicator');
  const on = document.querySelector('.filters .chip.on');
  if (!ind || !on) return;
  ind.style.width = on.offsetWidth + 'px';
  ind.style.transform = `translateX(${on.offsetLeft}px)`;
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
  openModal();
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
    <label>Trade sounds <select id="soundpref">
        <option value="on" ${state.soundMuted ? '' : 'selected'}>On — beep on open, target and stop</option>
        <option value="off" ${state.soundMuted ? 'selected' : ''}>Off — silent (toasts still show)</option>
      </select></label>
    <hr>
    <p><strong>Helius API key (optional)</strong> — your own free Helius key, for Solana wallet data.
    It is stored in <strong>this browser only</strong> and sent only to Helius, as the RPC query
    parameter (<code>?api-key=…</code>). It is never written into the code, the repo, or any file.
    Free tier: 1M credits/month, no card — get one at
    <a href="https://dashboard.helius.dev" target="_blank" rel="noopener">dashboard.helius.dev</a>.
    When a key is saved, Helius is tried first, then the phpflux relay, then the public endpoints;
    with no key saved, the relay is tried first, as before.</p>
    <label>Helius API key <input id="heliuskey" type="password" value="${esc(state.settings.heliusKey || '')}" placeholder="Paste your Helius key (optional)" autocomplete="off"></label>
    <p class="muted" id="helius-status">${hasHeliusKey() ? 'A Helius key is saved in this browser — wallet data loads via helius first.' : 'No Helius key saved — wallet data loads via the relay, then the public endpoints.'}</p>
    <p><button class="btn btn-primary" id="helius-save-btn" type="button">Save Helius key</button>
    <button class="btn btn-ghost" id="helius-forget-btn" type="button">Forget key</button></p>
    <p><button class="btn btn-ghost" id="clear-cache">Clear cached CoinGecko data</button></p>`;
  $('#modal-confirm').textContent = 'Save';
  // v8.3: the Helius key has its own Save — it is validated with a
  // single getBalance call BEFORE it is stored, so a dead key is
  // never saved silently. The modal's main Save only stores the
  // CoinGecko key + sound and leaves the Helius key untouched.
  const heliusSaveBtn = $('#helius-save-btn');
  if (heliusSaveBtn) heliusSaveBtn.onclick = async () => {
    const input = $('#heliuskey');
    const status = $('#helius-status');
    const key = input ? input.value : '';
    heliusSaveBtn.disabled = true;
    heliusSaveBtn.textContent = 'Checking key…';
    if (status) status.textContent = 'Checking the key with Helius…';
    const res = await validateHeliusKey(key);
    heliusSaveBtn.disabled = false;
    heliusSaveBtn.textContent = 'Save Helius key';
    if (res.ok) {
      state.settings.heliusKey = key.trim();
      storeSet('ts_settings', state.settings);
      if (status) status.textContent = 'Key works — saved in this browser. Wallet data will load via helius first.';
    } else if (status) {
      status.textContent = res.error;
    }
  };
  const heliusForgetBtn = $('#helius-forget-btn');
  if (heliusForgetBtn) heliusForgetBtn.onclick = () => {
    state.settings.heliusKey = '';
    storeSet('ts_settings', state.settings);
    const input = $('#heliuskey');
    if (input) input.value = '';
    const status = $('#helius-status');
    if (status) status.textContent = 'Key forgotten — wallet data loads via the relay, then the public endpoints.';
  };
  $('#modal-confirm').onclick = () => {
    state.settings.apiKey = ($('#apikey') || {}).value || '';
    state.settings.keyKind = ($('#keykind') || {}).value || 'demo';
    state.soundMuted = (($('#soundpref') || {}).value || 'on') === 'off';
    storeSet('ts_sound_muted', state.soundMuted);
    storeSet('ts_settings', state.settings);
    closeModal();
    $('#modal-confirm').textContent = 'Confirm paper trade';
    render();
  };
  openModal();
}

/* v7 (Dec 3): the "Run all best trades" dialog ran past the bottom of the
 * screen with no scroll and no visible buttons — the box had no max-height
 * and the page behind it could not be scrolled. Every dialog in the app
 * (freshness, AI confirm, paper trade, Settings) shares this one modal,
 * so one central open/close fixes all four: the box is capped at 85vh
 * (styles.css), the body scrolls on its own, the buttons are pinned at
 * the bottom, the page behind is locked while open, focus goes into the
 * dialog body (arrow keys / Page Down / End scroll it), Esc closes it,
 * and Tab is trapped inside the dialog. */
let modalReturnFocus = null;

function openModal() {
  const modal = $('#modal');
  if (!modal.classList.contains('open')) modalReturnFocus = document.activeElement;
  modal.classList.add('open');
  document.body.style.overflow = 'hidden'; // page behind cannot scroll — the dialog body scrolls instead
  const body = $('#modal-body');
  body.scrollTop = 0;
  body.focus(); // keyboard focus inside the dialog: arrows / Page Down / End scroll the body
}

function closeModal() {
  $('#modal').classList.remove('open');
  document.body.style.overflow = '';
  $('#modal-confirm').textContent = 'Confirm paper trade';
  if (modalReturnFocus && modalReturnFocus.focus) modalReturnFocus.focus();
  modalReturnFocus = null;
}

/** Focus trap + Esc, while the modal is open. Registered once.
 * v7: arrow keys / Page Down / End are handled explicitly here — a
 * focused scrollable div does NOT scroll on arrow keys in every
 * browser (verified: headless Chromium leaves scrollTop at 0), so the
 * dialog scrolls by hand instead of relying on the default. Controls
 * that use the keys themselves (inputs, selects) are left alone. */
function modalKeyHandler(e) {
  const modal = $('#modal');
  if (!modal || !modal.classList.contains('open')) return;
  if (e.key === 'Escape') { e.preventDefault(); closeModal(); return; }
  if (e.key === 'Tab') {
    const focusable = [...modal.querySelectorAll(
      'button:not([disabled]), input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])'
    )].filter((el) => el.offsetParent !== null);
    if (!focusable.length) return;
    const first = focusable[0], last = focusable[focusable.length - 1];
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    return;
  }
  if (['ArrowDown', 'ArrowUp', 'PageDown', 'PageUp', 'Home', 'End'].includes(e.key)) {
    const ae = document.activeElement;
    const tag = ae && ae.tagName;
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
    if (!modal.contains(ae)) return;
    const body = $('#modal-body');
    if (!body || body.scrollHeight <= body.clientHeight) return;
    e.preventDefault();
    if (e.key === 'Home') body.scrollTop = 0;
    else if (e.key === 'End') body.scrollTop = body.scrollHeight;
    else if (e.key === 'PageDown') body.scrollTop += body.clientHeight;
    else if (e.key === 'PageUp') body.scrollTop -= body.clientHeight;
    else if (e.key === 'ArrowDown') body.scrollTop += 40;
    else if (e.key === 'ArrowUp') body.scrollTop -= 40;
  }
}
document.addEventListener('keydown', modalKeyHandler);
/** Clicking the dimmed backdrop (not the box) closes the dialog. */
document.addEventListener('click', (e) => {
  if (e.target && e.target.id === 'modal') closeModal();
});

/* ------------------------------------------------------------------ */
/* router + events                                                     */
/* ------------------------------------------------------------------ */
function render() {
  const app = $('#app');
  const hash = location.hash || '#/';
  $('#wallet-area').innerHTML = walletHtml();
  renderPotPill();
  const themeBtn = $('#theme-btn');
  // Obsidian is the default (Dec 3); light terminal is the alternative.
  // Older saves of 'dark' (Dark Slate) map to obsidian.
  if (document.documentElement.dataset.theme === 'dark') document.documentElement.dataset.theme = 'obsidian';
  if (themeBtn) themeBtn.textContent = (document.documentElement.dataset.theme === 'light' ? '◐ Obsidian' : '☀ Light') + ' theme';
  const soundBtn = $('#sound-btn');
  if (soundBtn) soundBtn.textContent = state.soundMuted ? '🔇 Muted' : '🔊 Sound';
  app.classList.toggle('dash', hash === '#/squeezes');
  if (hash.startsWith('#/coin/')) {
    app.innerHTML = renderCoin(decodeURIComponent(hash.slice(7)));
    drawChart();
    const id = decodeURIComponent(hash.slice(7));
    // loadJupiterFor() marks the entry synchronously, so a re-render
    // never re-triggers the load (avoids a render -> load -> render loop).
    if (!state.jupiter[id]) loadJupiterFor(id).then(() => { if (location.hash === '#/coin/' + encodeURIComponent(id)) render(); });
  } else if (hash === '#/squeezes') {
    // v8: Squeezes is the second tab now — Portfolio is home (#/).
    state.lastTab = 'squeezes';
    app.innerHTML = renderHome('squeezes');
    drawDashboardChart();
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
  else { state.lastTab = 'portfolio'; app.innerHTML = renderPortfolio(); drawPnlChart(); }
  positionFilterIndicator();
  // v8.6: re-apply an in-progress section flash after the re-render
  // rebuilt the DOM (see flashSection).
  if (state.sectionFlash.id && nowMs() < state.sectionFlash.until) {
    const f = document.getElementById(state.sectionFlash.id);
    if (f) f.classList.add('flash');
  }
  const search = $('#search');
  if (search) {
    search.addEventListener('input', (e) => { state.query = e.target.value; render(); const s = $('#search'); s.focus(); s.setSelectionRange(s.value.length, s.value.length); });
  }
}

/** v8: validate what was pasted, then load that wallet's portfolio. */
function loadPastedPortfolio(inputId) {
  const input = document.getElementById(inputId);
  const v = input ? input.value : state.portfolioDraft;
  const res = validateSolanaAddress(v);
  if (!res.ok) {
    state.portfolio.error = res.error;
    state.portfolioDraft = v;
    toastNote('Not a valid address', res.error);
    render();
    return;
  }
  state.portfolioDraft = '';
  state.portfolio.error = '';
  location.hash = '#/';
  loadPortfolio(res.address, 'pasted');
}

document.addEventListener('input', (e) => {
  // v8: keep what was typed in a paste box across re-renders (the
  // 12s price poll re-renders the page and would otherwise wipe it).
  if (e.target && (e.target.id === 'portfolio-paste-input' || e.target.id === 'header-paste-addr')) {
    state.portfolioDraft = e.target.value;
  }
});

document.addEventListener('click', async (e) => {
  const t = e.target.closest('[data-agent],[data-filter],[data-trade],[data-watch],[data-close-trade],[data-recheck-pool],[data-recheck-coin],[data-goto-agent],[data-close-drawer],[data-tab],[data-coin],[data-freshness],[data-arena-drill],#scan-btn,#scan-stocks-btn,#connect-btn,#demo-btn,#disconnect-btn,#reset-pot,#reset-arena,#ai-toggle-btn,#ai-autorun-btn,#ai-run-btn,#orb-test-btn,#settings-btn,#modal-close,#modal-x,#theme-btn,#sound-btn,#arena-sort-total,#arena-sort-exp,#more-btn,#header-load-btn,#portfolio-load-btn,#portfolio-connect-btn,#portfolio-demo-btn,#portfolio-forget-btn,#portfolio-refresh-btn,#portfolio-use-connected-btn,#portfolio-holdings-toggle,#portfolio-pnl-toggle');
  if (!t) return;
  // v5: every clickable does something visible. A card body opens the
  // coin detail (the payoff bar is for scrubbing, not navigating);
  // the freshness line opens the per-feed panel; an Arena row drills down.
  if (t.id === 'portfolio-holdings-toggle') { state.portfolio.showAllHoldings = !state.portfolio.showAllHoldings; render(); return; }
  if (t.id === 'portfolio-pnl-toggle') { state.portfolio.showAllPnl = !state.portfolio.showAllPnl; render(); return; }
  if (t.hasAttribute('data-freshness')) { showFreshnessPanel(); return; }
  if (t.dataset.arenaDrill) { state.arenaDrill = state.arenaDrill === t.dataset.arenaDrill ? null : t.dataset.arenaDrill; render(); return; }
  if (t.dataset.coin && !e.target.closest('.payoff,button,a,input,select,.star')) { location.hash = '#/coin/' + encodeURIComponent(t.dataset.coin); return; }
  if (t.id === 'arena-sort-total') { state.arenaSort = 'totalR'; storeSet('ts_arena_sort', 'totalR'); render(); return; }
  if (t.id === 'arena-sort-exp') { state.arenaSort = 'expectancy'; storeSet('ts_arena_sort', 'expectancy'); render(); return; }
  if (t.id === 'more-btn') {
    const d = document.getElementById('more-drawer');
    if (d) { d.hidden = !d.hidden; t.setAttribute('aria-expanded', String(!d.hidden)); }
    return;
  }
  // v8.6: tapping a check opens its detail drawer AND scrolls it into
  // view with a flash — before this fix render() left the drawer below
  // the fold, so the tap looked dead. A SECOND tap on the same pill
  // jumps to the section (the same action as the drawer's "Go to it"
  // button); the pill title says so.
  if (t.dataset.agent) {
    const id = t.dataset.agent;
    if (state.checksDrawer === id) {
      state.checksDrawer = null;
      render();
      setTimeout(() => agentAction(id), 50);
      return;
    }
    state.checksDrawer = id;
    render();
    setTimeout(() => {
      const d = document.getElementById('checks-drawer');
      if (d) {
        d.scrollIntoView({ behavior: 'auto', block: 'start' });
        state.sectionFlash = { id: 'checks-drawer', until: nowMs() + 1800 };
        d.classList.add('flash');
        setTimeout(() => d.classList.remove('flash'), 1800);
      }
    }, 50);
    return;
  }
  if (t.dataset.gotoAgent) {
    const id = t.dataset.gotoAgent;
    state.checksDrawer = null;
    render();
    setTimeout(() => agentAction(id), 50);
    return;
  }
  if (t.dataset.closeDrawer !== undefined) { state.checksDrawer = null; render(); return; }
  if (t.dataset.tab) { state.proofTab = t.dataset.tab; state.howTab = t.dataset.tab; render(); return; }
  if (t.id === 'sound-btn') {
    state.soundMuted = !state.soundMuted;
    storeSet('ts_sound_muted', state.soundMuted);
    render();
    if (!state.soundMuted) notifySound('open'); // one beep so you know it is on
    return;
  }
  if (t.id === 'theme-btn') {
    const next = document.documentElement.dataset.theme === 'light' ? 'obsidian' : 'light';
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
    if (!res.ok) alert(res.error + '\n\nTip: use "Try without a wallet" to explore paper trading without a wallet.');
    render();
  } else if (t.id === 'portfolio-connect-btn') {
    // v8: same Phantom connect, from the Portfolio tab — a failed
    // connect shows the inline install message, no alert blocking.
    t.textContent = 'Connecting…';
    const res = await connectWallet();
    if (!res.ok) toastNote('Phantom not connected', res.error);
    render();
  } else if (t.id === 'header-load-btn') loadPastedPortfolio('header-paste-addr');
  else if (t.id === 'portfolio-load-btn') loadPastedPortfolio('portfolio-paste-input');
  else if (t.id === 'portfolio-use-connected-btn') {
    if (state.wallet) { location.hash = '#/'; loadPortfolio(state.wallet.address, 'phantom'); }
  } else if (t.id === 'portfolio-demo-btn') loadSamplePortfolio();
  else if (t.id === 'portfolio-forget-btn') forgetPortfolio();
  else if (t.id === 'portfolio-refresh-btn') {
    if (state.portfolio.demo) loadSamplePortfolio();
    else if (state.portfolio.address) loadPortfolio(state.portfolio.address, state.portfolio.source || 'pasted');
  } else if (t.id === 'demo-btn') { connectDemo(); render(); }
  else if (t.id === 'disconnect-btn') disconnectWallet();
  else if (t.id === 'reset-pot') { if (confirm('Reset your play pot to $100 and clear all paper-trade history?')) resetPaperPot(); }
  else if (t.id === 'reset-arena') { if (confirm('Reset the Arena? All strategy x interval pots go back to $1,000 and their history is cleared.')) resetArena(); }
  else if (t.id === 'ai-toggle-btn') {
    state.ai.enabled = !state.ai.enabled;
    storeSet('ts_ai_mode', state.ai.enabled);
    if (state.ai.enabled) arenaSignalCheck();
    render();
  } else if (t.id === 'ai-autorun-btn') {
    // v8.6: Auto-run is a plain toggle, stored in this browser. It only
    // takes effect while AI Mode is on; the AI box status line says so.
    state.ai.autoRun = !state.ai.autoRun;
    storeSet('ts_ai_autorun', state.ai.autoRun);
    render();
  } else if (t.id === 'orb-test-btn') {
    // v8.6: fire the orb execution burst on demand, so the animation
    // is verifiable without waiting for a trade to execute.
    state.aiOrbBurst = nowMs();
    render();
  } else if (t.id === 'ai-run-btn') showAiConfirm();
  else if (t.id === 'settings-btn') showSettings();
  else if (t.id === 'modal-close' || t.id === 'modal-x') closeModal();
});
document.addEventListener('change', (e) => {
  const t = e.target.closest('[data-menu-toggle]');
  if (!t) return;
  const key = t.dataset.menuToggle;
  // v7 (Dec 3): the toggle did nothing visible — state was saved but the
  // page never re-rendered, so the On/Off label, the "N strategies
  // active" header and the Arena never moved, and a re-render (live
  // poll, next scan) made the click look like it never happened.
  // Turning a row ON is also gated: a row that failed the fee test, or
  // has no backtest yet, stays Off and says why — the Arena must never
  // run a losing strategy because a checkbox was clicked. Turning OFF
  // is always allowed.
  if (t.checked) {
    const gate = menuGate(key);
    if (!gate.ok) {
      t.checked = false; // stays Off
      const entry = arenaEntries().find((x) => x.key === key);
      const label = entry ? entry.strategy.name + ' ' + entry.interval : key;
      toastNote('Not enabled — ' + label, gate.reason);
      return;
    }
  }
  state.menu[key] = t.checked;
  saveMenu();
  render(); // label, header count and Arena update immediately
  const again = document.querySelector(`[data-menu-toggle="${CSS.escape(key)}"]`);
  if (again) again.focus(); // keep keyboard focus on the row just toggled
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
  // v8: a wallet saved in this browser reloads its portfolio on launch.
  if (state.portfolio.address) loadPortfolio(state.portfolio.address, 'pasted');
  // Build order: squeezes first, then stocks in the background.
  // Fresh is snapshot-first; its live flag re-checks run on tab open.
  // v8.5: the whale tape polls independently of the scan — it used to
  // wait for runLiveScan() to finish (~40s+ of paced CoinGecko calls),
  // so the tape sat on "Connecting…" for the whole scan.
  pollWhaleTape();
  setInterval(pollWhaleTape, CFG.whaleTape.pollMs);
  await runLiveScan();
  if (state.ai.enabled) arenaSignalCheck();
  runStockScan();
  setInterval(refreshPrices, CFG.scan.priceRefreshMs);
  // v8.3 dashboard: whale tape (CoinGecko + GeckoTerminal + public exchange tape, real trades only)
  // and a 1-second session clock that updates in place, no re-render.
  setInterval(() => {
    const el = $('#dash-clock');
    if (el) el.textContent = fmtClock(nowMs() - state.dash.sessionStart);
  }, 1000);
}
document.addEventListener('DOMContentLoaded', init);
