/**
 * TailSqueeze — squeeze engine (pure functions, no DOM, no network).
 * Runs in the browser (window.TailSqueezeEngine) and in Node (module.exports).
 *
 * Method (matches the backtested strategy-lab baseline exactly):
 *   Bollinger (20, 2.0) on closes; bandwidth = (upper - lower) / middle.
 *   Squeeze = current bandwidth in the lowest 20% of the last 50 bandwidths.
 *   Stop = 1.5x ATR(14) (true range from OHLC); target = 2x the stop distance.
 *   1% risk per trade at 1x. On a $100 paper pot that is $1 risked per trade:
 *   wrong = about -$1 (-1R), right = about +$2 (+2R).
 *
 * Live scanner uses CoinGecko /coins/{id}/ohlc days=30 -> 180 candles at 4h.
 * The strategy lab backtest used 1h Binance candles. Same formula, different
 * timeframe — the Proof page says this plainly.
 */

(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TailSqueezeEngine = api;
  if (typeof globalThis !== 'undefined') globalThis.TailSqueezeEngine = api;
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const BB_PERIOD = 20;
  const BB_MULT = 2.0;
  const SQUEEZE_WINDOW = 50; // bandwidth history length for the percentile
  const SQUEEZE_PCT = 0.20; // lowest 20%
  const ATR_PERIOD = 14;
  const SL_ATR = 1.5;
  const TP_MULT = 2.0; // target = 2x stop distance
  const RISK_PER_TRADE_USD = 1.0; // 1% of the $100 paper pot
  const MIN_CANDLES = BB_PERIOD + SQUEEZE_WINDOW; // 70

  function isNum(x) { return typeof x === 'number' && isFinite(x); }

  function sma(values, period) {
    const out = new Array(values.length).fill(null);
    let sum = 0;
    for (let i = 0; i < values.length; i++) {
      sum += values[i];
      if (i >= period) sum -= values[i - period];
      if (i >= period - 1) out[i] = sum / period;
    }
    return out;
  }

  function stddev(values, means, period) {
    const out = new Array(values.length).fill(null);
    for (let i = period - 1; i < values.length; i++) {
      const m = means[i];
      let s = 0;
      for (let j = i - period + 1; j <= i; j++) {
        const d = values[j] - m;
        s += d * d;
      }
      out[i] = Math.sqrt(s / period);
    }
    return out;
  }

  /** True range per candle; ATR via Wilder's smoothing. Returns array aligned with candles. */
  function atrSeries(candles, period) {
    const out = new Array(candles.length).fill(null);
    if (candles.length < 2) return out;
    const trs = [null];
    for (let i = 1; i < candles.length; i++) {
      const h = candles[i][2], l = candles[i][3], pc = candles[i - 1][4];
      trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
    }
    // First ATR = simple mean of first `period` TRs; then Wilder smoothing.
    let sum = 0, n = 0;
    for (let i = 1; i < trs.length && n < period; i++) { sum += trs[i]; n++; }
    if (n < period) return out;
    let atr = sum / period;
    out[period] = atr;
    for (let i = period + 1; i < trs.length; i++) {
      atr = (atr * (period - 1) + trs[i]) / period;
      out[i] = atr;
    }
    return out;
  }

  /** Fallback ATR when only closes exist: mean |close - prev close| over 14. */
  function atrFromCloses(closes, period) {
    if (closes.length < period + 1) return null;
    let sum = 0;
    for (let i = closes.length - period; i < closes.length; i++) {
      sum += Math.abs(closes[i] - closes[i - 1]);
    }
    return sum / period;
  }

  /** Fraction of `history` values strictly below value (0..1).
   *  Strictly-below (not <=) so a flat series — every bandwidth equal —
   *  correctly reads as the tightest possible coil (0), not the loosest (1). */
  function percentileRank(history, value) {
    if (!history.length) return null;
    let lt = 0;
    for (const h of history) if (h < value) lt++;
    return lt / history.length;
  }

  /**
   * candles: [[ts, open, high, low, close], ...] oldest first.
   * Returns null when there is not enough usable history.
   */
  function analyse(candles) {
    if (!Array.isArray(candles) || candles.length < MIN_CANDLES) {
      return { ok: false, reason: 'not-enough-history', candles: candles ? candles.length : 0, need: MIN_CANDLES };
    }
    const clean = candles.filter(c => Array.isArray(c) && c.length >= 5 && isNum(c[4]) && c[4] > 0);
    if (clean.length < MIN_CANDLES) {
      return { ok: false, reason: 'not-enough-history', candles: clean.length, need: MIN_CANDLES };
    }
    const closes = clean.map(c => c[4]);
    const means = sma(closes, BB_PERIOD);
    const sds = stddev(closes, means, BB_PERIOD);
    const atrs = atrSeries(clean, ATR_PERIOD);

    // Bandwidth series, one value per completed Bollinger window.
    const bands = [];
    for (let i = BB_PERIOD - 1; i < closes.length; i++) {
      const mid = means[i], sd = sds[i];
      if (mid == null || sd == null || mid <= 0) continue;
      bands.push({
        i,
        time: clean[i][0],
        close: closes[i],
        mid,
        upper: mid + BB_MULT * sd,
        lower: mid - BB_MULT * sd,
        bandwidth: (2 * BB_MULT * sd) / mid,
      });
    }
    if (bands.length < SQUEEZE_WINDOW + 1) {
      return { ok: false, reason: 'not-enough-history', candles: clean.length, need: MIN_CANDLES };
    }
    const last = bands[bands.length - 1];
    const hist = bands.slice(-SQUEEZE_WINDOW - 1, -1).map(b => b.bandwidth);
    const bwPct = percentileRank(hist, last.bandwidth);
    const atr = atrs[atrs.length - 1] != null
      ? atrs[atrs.length - 1]
      : atrFromCloses(closes, ATR_PERIOD);
    if (atr == null || atr <= 0) return { ok: false, reason: 'no-atr', candles: clean.length };
    // Stablecoins barely move: a $1 risk would imply an absurd position
    // size. Exclude anything whose daily-scale move is under 0.05% of price.
    if (atr / last.close < 0.0005) {
      return { ok: false, reason: 'too-stable', candles: clean.length };
    }

    // Was it squeezed recently? (any of the last 5 bandwidths in the bottom 20%)
    let squeezedRecently = false;
    for (let k = 1; k <= 5 && bands.length - 1 - k >= 0; k++) {
      const b = bands[bands.length - 1 - k];
      const h = bands.slice(Math.max(0, bands.length - 1 - k - SQUEEZE_WINDOW), bands.length - 1 - k)
        .map(x => x.bandwidth);
      if (h.length >= 20 && percentileRank(h, b.bandwidth) <= SQUEEZE_PCT) { squeezedRecently = true; break; }
    }
    const brokeUp = last.close > last.upper;
    const brokeDown = last.close < last.lower;

    let state, direction = null;
    if (bwPct <= SQUEEZE_PCT) {
      state = 'coiling';
      direction = brokeUp ? 'up' : brokeDown ? 'down' : null;
    } else if (squeezedRecently || brokeUp || brokeDown) {
      state = 'ready';
      direction = brokeUp ? 'up' : brokeDown ? 'down' : null;
    } else {
      state = 'cooling';
    }

    const stopDist = SL_ATR * atr;
    const plan = {
      long: {
        entry: last.upper,
        stop: last.upper - stopDist,
        target: last.upper + TP_MULT * stopDist,
      },
      short: {
        entry: last.lower,
        stop: last.lower + stopDist,
        target: last.lower - TP_MULT * stopDist,
      },
    };
    // Position size for $1 risk: coins = $1 / stop distance per coin.
    for (const side of ['long', 'short']) {
      const p = plan[side];
      p.sizeCoins = RISK_PER_TRADE_USD / stopDist;
      p.positionUsd = p.sizeCoins * p.entry;
      p.loseUsd = RISK_PER_TRADE_USD;
      p.winUsd = TP_MULT * RISK_PER_TRADE_USD;
    }

    return {
      ok: true,
      price: last.close,
      time: last.time,
      candles: clean.length,
      mid: last.mid,
      upper: last.upper,
      lower: last.lower,
      bandwidth: last.bandwidth,
      bandwidthPct: bwPct,
      squeezeStrength: 1 - bwPct, // 0..1, higher = tighter coil
      atr,
      state,
      direction,
      brokeUp,
      brokeDown,
      squeezedRecently,
      plan,
      bands: bands.slice(-120), // last 120 windows for the detail chart
      params: {
        bbPeriod: BB_PERIOD, bbMult: BB_MULT, squeezeWindow: SQUEEZE_WINDOW,
        squeezePct: SQUEEZE_PCT, atrPeriod: ATR_PERIOD, slAtr: SL_ATR,
        tpMult: TP_MULT, riskUsd: RISK_PER_TRADE_USD,
      },
    };
  }

  function stateLabel(state) {
    return state === 'coiling' ? 'Coiling'
      : state === 'ready' ? 'Ready to move'
      : 'Cooling off';
  }

  function stateBlurb(a) {
    if (a.state === 'coiling') {
      return 'This coin has gone quiet. Its price range has shrunk to one of the tightest in the last month — quiet spells like this are usually followed by a big move, up or down.';
    }
    if (a.state === 'ready') {
      return a.direction === 'up'
        ? 'The quiet spell just broke upwards. The price pushed above its recent range — if the move holds, it can run further.'
        : a.direction === 'down'
          ? 'The quiet spell just broke downwards. The price dropped below its recent range — if the move holds, it can fall further.'
          : 'The quiet spell just ended and the price is starting to move. The direction is not settled yet — watch the next few hours.';
    }
    return 'Nothing is coiling here right now. The price is moving in a wide range, so there is no quiet-before-the-move setup to trade.';
  }

  function fmtPrice(p) {
    if (!isNum(p)) return '—';
    if (p >= 1000) return '$' + p.toLocaleString('en-US', { maximumFractionDigits: 2 });
    if (p >= 1) return '$' + p.toFixed(2);
    if (p >= 0.01) return '$' + p.toFixed(4);
    return '$' + p.toPrecision(3);
  }

  function fmtUsd(x) {
    if (!isNum(x)) return '—';
    const sign = x < 0 ? '−$' : '$';
    return sign + Math.abs(x).toFixed(2);
  }

  function fmtCompact(x) {
    if (!isNum(x)) return '—';
    if (x >= 1e9) return '$' + (x / 1e9).toFixed(1) + 'B';
    if (x >= 1e6) return '$' + (x / 1e6).toFixed(1) + 'M';
    if (x >= 1e3) return '$' + (x / 1e3).toFixed(1) + 'K';
    return '$' + x.toFixed(0);
  }

  /* ------------------------------------------------------------------ */
  /* Fresh-tab safety flags (pure function — same rules the seed script  */
  /* uses for its snapshot, and the app uses for live re-checks).        */
  /* Levels: pass | caution | risky | unknown. Thresholds are heuristics, */
  /* stated on the Fresh page — they are a smell test, not a verdict.    */
  /* ------------------------------------------------------------------ */
  function freshFlags(input) {
    const volume24h = input.volume24h;
    const marketCap = input.marketCap;
    const reserveUsd = input.reserveUsd;
    const top10Pct = input.top10Pct;

    let liquidity;
    if (reserveUsd == null) {
      liquidity = { level: 'unknown', text: 'No pool data — could not check liquidity.' };
    } else if (reserveUsd >= 100000) {
      liquidity = { level: 'pass', text: fmtCompact(reserveUsd) + ' pooled — people can buy and sell.' };
    } else if (reserveUsd >= 10000) {
      liquidity = { level: 'caution', text: 'Only ' + fmtCompact(reserveUsd) + ' pooled — thin, big orders move the price.' };
    } else {
      liquidity = { level: 'risky', text: 'Almost no pooled money (' + fmtCompact(reserveUsd) + ') — you may not be able to sell.' };
    }

    let holders;
    if (top10Pct == null) {
      holders = { level: 'unknown', text: 'Top-holder check did not run — look before you buy.' };
    } else if (top10Pct < 30) {
      holders = { level: 'pass', text: 'Top 10 holders own ' + top10Pct.toFixed(0) + '% — spread out.' };
    } else if (top10Pct <= 60) {
      holders = { level: 'caution', text: 'Top 10 holders own ' + top10Pct.toFixed(0) + '% — a few wallets can move it.' };
    } else {
      holders = { level: 'risky', text: 'Top 10 holders own ' + top10Pct.toFixed(0) + '% — a few wallets control it.' };
    }

    let volume;
    if (volume24h == null) {
      volume = { level: 'unknown', text: 'No trading data — could not check volume.' };
    } else if (volume24h < 10000) {
      volume = { level: 'risky', text: 'Almost nobody is trading it (' + fmtCompact(volume24h) + ' in 24h).' };
    } else if (volume24h < 100000) {
      volume = { level: 'caution', text: 'Quiet trading (' + fmtCompact(volume24h) + ' in 24h).' };
    } else if (marketCap && volume24h / marketCap > 2) {
      volume = { level: 'caution', text: fmtCompact(volume24h) + ' traded — ' + (volume24h / marketCap).toFixed(1) + '× the whole market value. Unusually high; possible wash trading.' };
    } else if (marketCap && volume24h / marketCap < 0.02) {
      volume = { level: 'caution', text: fmtCompact(volume24h) + ' traded — only ' + (100 * volume24h / marketCap).toFixed(1) + '% of market value. Barely trading.' };
    } else {
      volume = { level: 'pass', text: fmtCompact(volume24h) + ' traded in 24h — real activity.' };
    }

    const levels = [liquidity.level, holders.level, volume.level];
    let verdict;
    if (levels.includes('risky')) {
      verdict = { level: 'risky', text: 'Be careful — at least one red flag. Watch it, do not buy it yet.' };
    } else if (levels.includes('caution') || levels.includes('unknown')) {
      verdict = { level: 'caution', text: 'Worth watching, but read the flags above first.' };
    } else {
      verdict = { level: 'pass', text: 'Looks okay to watch — no red flags found.' };
    }
    return { liquidity, holders, volume, verdict };
  }

  /* ------------------------------------------------------------------ */
  /* AI Mode — pure functions (no DOM, no network).                      */
  /*                                                                     */
  /* Two jobs:                                                           */
  /*  1. pickTopReady: the one-tap "Run all best trades" picker. Only    */
  /*     Ready squeezes, tightest coil first. Never Cooling, never       */
  /*     too-stable (stablecoins), never a trade without a real stop     */
  /*     and target. Direction follows the card convention: a Ready coin */
  /*     whose breakout has not settled yet is traded as an upward       */
  /*     breakout (entry = upper band); the stop still protects it.      */
  /*  2. Strategy Arena: the same live candles run through all six      */
  /*     strategy-lab strategies in parallel. Every strategy uses the    */
  /*     SAME arena sizing — $1 risked, 1.5x ATR stop, target 2x the     */
  /*     stop — so the live arena is a fair race, NOT a replay of the    */
  /*     backtest (which used each strategy's own exits). The backtest   */
  /*     baselines are shown next to the live numbers for comparison.    */
  /* ------------------------------------------------------------------ */

  // Backtest baselines (strategy lab, 1x, 1h Binance candles,
  // 27 May – 23 Nov 2026, 6 coins). Shown honestly next to live arena
  // numbers. Only Bollinger won: +57.0R, PF 1.20. RSI -108.4R and
  // MACD -136.6R were the worst losers.
  const STRATEGIES = [
    { id: 'bollinger-squeeze', name: 'Bollinger squeeze', plain: 'Quiet coins, then the breakout',
      backtest: { trades: 452, winRate: 40.5, totalR: 57.0, expR: 0.13, pf: 1.20 } },
    { id: 'donchian', name: 'Donchian breakout', plain: 'Buy new 20-period highs',
      backtest: { trades: 779, winRate: 35.7, totalR: -0.6, expR: 0.00, pf: 0.99 } },
    { id: 'ema-trend', name: 'EMA trend', plain: 'Follow the trend',
      backtest: { trades: 1341, winRate: 34.9, totalR: -21.3, expR: -0.02, pf: 0.97 } },
    { id: 'rsi-reversion', name: 'RSI mean reversion', plain: 'Buy oversold, sell overbought',
      backtest: { trades: 1462, winRate: 50.9, totalR: -108.4, expR: -0.07, pf: 0.84 } },
    { id: 'macd', name: 'MACD momentum', plain: 'Momentum crossovers',
      backtest: { trades: 1098, winRate: 29.5, totalR: -136.6, expR: -0.12, pf: 0.76 } },
    { id: 'range-bounce', name: 'Range bounce', plain: 'Bounce off the range edges',
      backtest: { trades: 32, winRate: 25.0, totalR: -7.3, expR: -0.23, pf: 0.65 } },
  ];

  function emaSeries(values, period) {
    const out = new Array(values.length).fill(null);
    if (values.length < period) return out;
    const k = 2 / (period + 1);
    let sum = 0;
    for (let i = 0; i < period; i++) sum += values[i];
    out[period - 1] = sum / period;
    for (let i = period; i < values.length; i++) out[i] = values[i] * k + out[i - 1] * (1 - k);
    return out;
  }

  function rsiSeries(closes, period) {
    const out = new Array(closes.length).fill(null);
    if (closes.length < period + 1) return out;
    let gain = 0, loss = 0;
    for (let i = 1; i <= period; i++) {
      const d = closes[i] - closes[i - 1];
      if (d > 0) gain += d; else loss -= d;
    }
    let avgGain = gain / period, avgLoss = loss / period;
    const rsiOf = (g, l) => (g === 0 && l === 0 ? 50 : l === 0 ? 100 : 100 - 100 / (1 + g / l));
    out[period] = rsiOf(avgGain, avgLoss);
    for (let i = period + 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      avgGain = (avgGain * (period - 1) + Math.max(d, 0)) / period;
      avgLoss = (avgLoss * (period - 1) + Math.max(-d, 0)) / period;
      out[i] = rsiOf(avgGain, avgLoss);
    }
    return out;
  }

  /** ADX(14) via Wilder smoothing. Returns array aligned with candles. */
  function adxSeries(candles, period) {
    const out = new Array(candles.length).fill(null);
    if (candles.length < period * 2 + 1) return out;
    const trs = [null], plusDm = [null], minusDm = [null];
    for (let i = 1; i < candles.length; i++) {
      const h = candles[i][2], l = candles[i][3], ph = candles[i - 1][2], pl = candles[i - 1][3], pc = candles[i - 1][4];
      trs.push(Math.max(h - l, Math.abs(h - pc), Math.abs(l - pc)));
      const upMove = h - ph, downMove = pl - l;
      plusDm.push(upMove > downMove && upMove > 0 ? upMove : 0);
      minusDm.push(downMove > upMove && downMove > 0 ? downMove : 0);
    }
    let tr = 0, pdm = 0, mdm = 0;
    for (let i = 1; i <= period; i++) { tr += trs[i]; pdm += plusDm[i]; mdm += minusDm[i]; }
    const dxs = [];
    for (let i = period + 1; i < candles.length; i++) {
      tr = tr - tr / period + trs[i];
      pdm = pdm - pdm / period + plusDm[i];
      mdm = mdm - mdm / period + minusDm[i];
      const pdi = tr === 0 ? 0 : 100 * pdm / tr;
      const mdi = tr === 0 ? 0 : 100 * mdm / tr;
      const sum = pdi + mdi;
      dxs.push(sum === 0 ? 0 : 100 * Math.abs(pdi - mdi) / sum);
      if (dxs.length === period) {
        out[i] = dxs.reduce((s, v) => s + v, 0) / period;
      } else if (dxs.length > period) {
        out[i] = (out[i - 1] * (period - 1) + dxs[dxs.length - 1]) / period;
      }
    }
    return out;
  }

  /** Arena plan for non-Bollinger strategies: entry = last close,
   *  stop 1.5x ATR away, target 2x the stop distance. Same $1 risk. */
  function arenaPlan(price, atr, direction) {
    const stopDist = SL_ATR * atr;
    if (direction === 'up') {
      return { entry: price, stop: price - stopDist, target: price + TP_MULT * stopDist,
        sizeCoins: RISK_PER_TRADE_USD / stopDist, positionUsd: (RISK_PER_TRADE_USD / stopDist) * price,
        loseUsd: RISK_PER_TRADE_USD, winUsd: TP_MULT * RISK_PER_TRADE_USD };
    }
    return { entry: price, stop: price + stopDist, target: price - TP_MULT * stopDist,
      sizeCoins: RISK_PER_TRADE_USD / stopDist, positionUsd: (RISK_PER_TRADE_USD / stopDist) * price,
      loseUsd: RISK_PER_TRADE_USD, winUsd: TP_MULT * RISK_PER_TRADE_USD };
  }

  function planIsValid(plan, direction) {
    if (!plan) return false;
    const p = plan;
    if (!isNum(p.entry) || !isNum(p.stop) || !isNum(p.target)) return false;
    if (p.entry <= 0 || p.stop <= 0 || p.target <= 0) return false;
    if (direction === 'up') return p.stop < p.entry && p.target > p.entry;
    return p.stop > p.entry && p.target < p.entry;
  }

  /**
   * One strategy's signal on one coin's candles. Returns null when the
   * strategy has no signal right now. Bollinger reuses analyse(); the
   * other five use closes/highs/lows directly.
   */
  function strategySignal(strategyId, candles) {
    if (!Array.isArray(candles) || candles.length < MIN_CANDLES) return null;
    const clean = candles.filter(c => Array.isArray(c) && c.length >= 5 && isNum(c[4]) && c[4] > 0);
    if (clean.length < MIN_CANDLES) return null;
    const closes = clean.map(c => c[4]);
    const atrs = atrSeries(clean, ATR_PERIOD);
    const atr = atrs[atrs.length - 1] != null ? atrs[atrs.length - 1] : atrFromCloses(closes, ATR_PERIOD);
    if (atr == null || atr <= 0) return null;
    const lastClose = closes[closes.length - 1];
    if (atr / lastClose < 0.0005) return null; // too-stable: never trade

    if (strategyId === 'bollinger-squeeze') {
      const a = analyse(clean);
      if (!a.ok || a.state !== 'ready') return null;
      const direction = a.direction || 'up';
      const plan = direction === 'down' ? a.plan.short : a.plan.long;
      if (!planIsValid(plan, direction)) return null;
      return { strategyId, fired: true, direction, plan, reason: 'Ready to move after a squeeze' };
    }

    if (strategyId === 'donchian') {
      const highs = clean.map(c => c[2]), lows = clean.map(c => c[3]);
      const priorHigh = Math.max(...highs.slice(-21, -1));
      const priorLow = Math.min(...lows.slice(-21, -1));
      if (lastClose > priorHigh) return { strategyId, fired: true, direction: 'up', plan: arenaPlan(lastClose, atr, 'up'), reason: 'Price made a new 20-period high' };
      if (lastClose < priorLow) return { strategyId, fired: true, direction: 'down', plan: arenaPlan(lastClose, atr, 'down'), reason: 'Price made a new 20-period low' };
      return null;
    }

    if (strategyId === 'ema-trend') {
      const e20 = emaSeries(closes, 20), e50 = emaSeries(closes, 50);
      const a = e20[e20.length - 1], b = e50[e50.length - 1];
      if (a == null || b == null) return null;
      if (a > b && lastClose > a) return { strategyId, fired: true, direction: 'up', plan: arenaPlan(lastClose, atr, 'up'), reason: 'Short average above the long average, price above both' };
      if (a < b && lastClose < a) return { strategyId, fired: true, direction: 'down', plan: arenaPlan(lastClose, atr, 'down'), reason: 'Short average below the long average, price below both' };
      return null;
    }

    if (strategyId === 'rsi-reversion') {
      const rsi = rsiSeries(closes, 14);
      const last = rsi[rsi.length - 1];
      if (last == null) return null;
      if (last < 30) return { strategyId, fired: true, direction: 'up', plan: arenaPlan(lastClose, atr, 'up'), reason: 'Oversold (RSI ' + last.toFixed(0) + ') — due a bounce up' };
      if (last > 70) return { strategyId, fired: true, direction: 'down', plan: arenaPlan(lastClose, atr, 'down'), reason: 'Overbought (RSI ' + last.toFixed(0) + ') — due a pullback' };
      return null;
    }

    if (strategyId === 'macd') {
      const e12 = emaSeries(closes, 12), e26 = emaSeries(closes, 26);
      const macd = closes.map((_, i) => (e12[i] == null || e26[i] == null) ? null : e12[i] - e26[i]);
      const signal = emaSeries(macd.map(v => v == null ? 0 : v), 9);
      const n = macd.length;
      const h = (i) => (macd[i] == null || signal[i] == null) ? null : macd[i] - signal[i];
      const prev = h(n - 2), last = h(n - 1);
      if (prev == null || last == null) return null;
      if (prev <= 0 && last > 0) return { strategyId, fired: true, direction: 'up', plan: arenaPlan(lastClose, atr, 'up'), reason: 'Momentum just turned up' };
      if (prev >= 0 && last < 0) return { strategyId, fired: true, direction: 'down', plan: arenaPlan(lastClose, atr, 'down'), reason: 'Momentum just turned down' };
      return null;
    }

    if (strategyId === 'range-bounce') {
      const a = analyse(clean);
      if (!a.ok) return null;
      const adx = adxSeries(clean, 14);
      const lastAdx = adx[adx.length - 1];
      if (lastAdx == null || lastAdx >= 20) return null; // only in a flat range
      if (lastClose <= a.lower) return { strategyId, fired: true, direction: 'up', plan: arenaPlan(lastClose, atr, 'up'), reason: 'Flat range (ADX ' + lastAdx.toFixed(0) + '), price at the bottom edge' };
      if (lastClose >= a.upper) return { strategyId, fired: true, direction: 'down', plan: arenaPlan(lastClose, atr, 'down'), reason: 'Flat range (ADX ' + lastAdx.toFixed(0) + '), price at the top edge' };
      return null;
    }

    return null;
  }

  /**
   * One-tap picker. items: [{id, analysis}] — analysis must be the result
   * of analyse(). Returns at most n picks, tightest coil first.
   * Guarantees: only state 'ready', only a valid stop/target plan, never
   * a too-stable coin. Anything else is silently left out (the app
   * reports the count and the reasons separately).
   */
  function pickTopReady(items, n) {
    const limit = n || 5;
    const picks = [];
    for (const item of items || []) {
      const a = item && item.analysis;
      if (!a || !a.ok || a.state !== 'ready') continue;
      if (!isNum(a.atr) || !isNum(a.price) || a.atr / a.price < 0.0005) continue;
      const direction = a.direction || 'up';
      const plan = direction === 'down' ? a.plan.short : a.plan.long;
      if (!planIsValid(plan, direction)) continue;
      picks.push({ id: item.id, analysis: a, direction, plan,
        squeezeStrength: a.squeezeStrength, bandwidthPct: a.bandwidthPct });
    }
    picks.sort((x, y) => (x.bandwidthPct - y.bandwidthPct) || (y.squeezeStrength - x.squeezeStrength));
    return picks.slice(0, limit);
  }

  /** Leaderboard maths over closed arena/paper trades ({r} in R units). */
  function arenaStats(closed) {
    const list = (closed || []).filter(t => typeof t.r === 'number');
    const wins = list.filter(t => t.r > 0);
    const losses = list.filter(t => t.r < 0);
    const totalR = list.reduce((s, t) => s + t.r, 0);
    const grossWin = wins.reduce((s, t) => s + t.r, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.r, 0));
    return {
      trades: list.length,
      wins: wins.length,
      losses: losses.length,
      winRate: list.length ? (100 * wins.length) / list.length : null,
      totalR,
      expectancy: list.length ? totalR / list.length : null,
      // Profit factor: no losing trades yet means "no losses to compare
      // against" — null, shown as —, never Infinity.
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    };
  }

  /** Clear leader = at least 5 closed trades AND at least 2R ahead of
   *  second place. Anything less is "no clear leader yet". */
  function arenaLeader(statsById, minTrades, marginR) {
    const rows = Object.entries(statsById || {})
      .map(([id, s]) => ({ id, ...s }))
      .sort((a, b) => b.totalR - a.totalR);
    if (rows.length < 2) return null;
    const top = rows[0], second = rows[1];
    if (top.trades < (minTrades || 5)) return null;
    if (top.totalR - second.totalR < (marginR || 2)) return null;
    return top.id;
  }

  /* ------------------------------------------------------------------ */
  /* v3 dashboard — pure functions (no DOM, no network).                */
  /*                                                                     */
  /* largeTrades: the whale-tape filter. It can only REMOVE rows — it   */
  /* never invents one. Empty feed in => empty list out. A row is kept  */
  /* only if it has a real numeric USD size at/above the threshold, a  */
  /* known side (buy/sell), and a source label. Duplicates (same        */
  /* source + trade id) collapse to one. Rows are newest first.         */
  /* ------------------------------------------------------------------ */
  function largeTrades(rows, minUsd) {
    const seen = new Set();
    const out = [];
    for (const r of rows || []) {
      if (!r || typeof r.usd !== 'number' || !isFinite(r.usd)) continue;
      if (r.usd < minUsd) continue;
      if (r.side !== 'buy' && r.side !== 'sell') continue;
      if (!r.source || !r.id) continue;
      const key = r.source + '|' + r.id;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ id: r.id, source: r.source, symbol: r.symbol || '', side: r.side,
        usd: r.usd, price: typeof r.price === 'number' ? r.price : null,
        wallet: r.wallet || null, at: typeof r.at === 'number' ? r.at : null });
    }
    out.sort((a, b) => (b.at || 0) - (a.at || 0));
    return out;
  }

  /** Scan funnel from analysed coins: scanned -> filtered (coiling or
   *  ready) -> picked (ready) -> blocked (cooling off). Counts only. */
  function dashboardFunnel(analyses) {
    const f = { scanned: 0, filtered: 0, picked: 0, blocked: 0 };
    for (const a of analyses || []) {
      if (!a || !a.ok) continue;
      f.scanned++;
      if (a.state === 'ready') { f.filtered++; f.picked++; }
      else if (a.state === 'coiling') { f.filtered++; }
      else if (a.state === 'cooling') { f.blocked++; }
    }
    return f;
  }

  /** Whale-tape summary over already-filtered large trades. */
  function whaleTapeStats(trades) {
    const list = trades || [];
    let buyUsd = 0, sellUsd = 0, buys = 0, sells = 0, largest = null;
    for (const t of list) {
      if (t.side === 'buy') { buys++; buyUsd += t.usd; }
      else if (t.side === 'sell') { sells++; sellUsd += t.usd; }
      if (!largest || t.usd > largest.usd) largest = t;
    }
    return { rows: list.length, buys, sells, buyUsd, sellUsd, largest };
  }

  return {
    BB_PERIOD, BB_MULT, SQUEEZE_WINDOW, SQUEEZE_PCT, ATR_PERIOD,
    SL_ATR, TP_MULT, RISK_PER_TRADE_USD, MIN_CANDLES,
    sma, stddev, atrSeries, atrFromCloses, percentileRank,
    analyse, stateLabel, stateBlurb, fmtPrice, fmtUsd, fmtCompact, freshFlags,
    STRATEGIES, emaSeries, rsiSeries, adxSeries, arenaPlan, planIsValid,
    strategySignal, pickTopReady, arenaStats, arenaLeader,
    largeTrades, dashboardFunnel, whaleTapeStats,
  };
});
