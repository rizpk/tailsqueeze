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

  return {
    BB_PERIOD, BB_MULT, SQUEEZE_WINDOW, SQUEEZE_PCT, ATR_PERIOD,
    SL_ATR, TP_MULT, RISK_PER_TRADE_USD, MIN_CANDLES,
    sma, stddev, atrSeries, atrFromCloses, percentileRank,
    analyse, stateLabel, stateBlurb, fmtPrice, fmtUsd, fmtCompact, freshFlags,
  };
});
