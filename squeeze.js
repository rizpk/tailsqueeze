/**
 * TailSqueeze — squeeze engine (pure functions, no DOM, no network).
 * Runs in the browser (window.TailSqueezeEngine) and in Node (module.exports).
 *
 * Method (matches the backtested strategy-lab baseline exactly):
 *   Bollinger (20, 2.0) on closes; bandwidth = (upper - lower) / middle.
 *   Squeeze = current bandwidth in the lowest 20% of the last 50 bandwidths.
 *   Stop = 1.5x ATR(14) (true range from OHLC); target = 2x the stop distance.
 *   1% risk per trade at 1x in the lab. In the app, the risk per trade
 *   comes from Settings (default $10,000 pot, 10% risk = $1,000 risked):
 *   wrong = about -1R, right = about +2R.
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
  let RISK_PER_TRADE_USD = 1.0; // default 1% of the $100 paper pot — the app overrides it from Settings (v8.9: $10,000 pot, 10% risk = $1,000)
  function setRiskPerTradeUsd(v) { if (v > 0 && isFinite(v)) RISK_PER_TRADE_USD = v; }
  const MIN_CANDLES = BB_PERIOD + SQUEEZE_WINDOW; // 70
  // Bug fix (Dec 3 screenshot review): a stop must never sit inside
  // normal price jitter. The stop distance is at least 1.5x ATR AND
  // at least 1.0% of the entry price — whichever is wider — so a trade
  // cannot stop out in the same scan it opened, at the entry price.
  const MIN_STOP_PCT = 0.01;
  // Bug fix (Dec 3): after a stop-out, the same coin cannot be
  // re-entered for 3 hours. A stop-out means the read was wrong;
  // re-entering the same coin a minute later is the same wrong bet.
  const COOLDOWN_MS = 3 * 60 * 60 * 1000;
  // Bug fix (Dec 3): when Bitcoin is down more than 2% in 24h, longs
  // are paused — the market is falling, so "bet up" setups are not
  // offered. Shorts are still allowed (the market is moving down).
  const BTC_TREND_PAUSE_PCT = -2.0;

  /** Minimum legal stop distance for a price: the floor that keeps a
   *  stop out of normal jitter. Every plan in this file goes through it. */
  function minStopDistance(price, atr) {
    return Math.max(SL_ATR * atr, MIN_STOP_PCT * price);
  }

  /** BTC trend filter (Dec 3): longs pause when BTC is down more than
   *  2% in 24h. Returns { pausedLongs, reason } — reason is null when
   *  longs are allowed. btcChg24h may be null (unknown): unknown never
   *  blocks a trade, and the card says the check could not run. */
  function btcTrendBlocks(btcChg24h) {
    if (btcChg24h == null || !isNum(btcChg24h)) return { pausedLongs: false, reason: null };
    if (btcChg24h <= BTC_TREND_PAUSE_PCT) {
      return { pausedLongs: true,
        reason: 'Longs paused — Bitcoin is down ' + Math.abs(btcChg24h).toFixed(1) + '% in 24h (over the 2% pause line)' };
    }
    return { pausedLongs: false, reason: null };
  }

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
   * opts (optional): { vol24hUsd } — the coin's 24h volume from the
   * markets list, for the liquidity guard (review, Dec 2).
   * Returns null when there is not enough usable history.
   *
   * States (review, Dec 2 — Coiling is NOT Ready):
   *   coiling — bandwidth in the tightest 20% of the last 50, or a
   *     squeeze in the last 5 candles, but NO confirmed breakout yet.
   *   ready   — a CONFIRMED breakout: the last CLOSED candle closed
   *     outside the coil (above the upper band for a long, below the
   *     lower band for a short), the previous close was still inside
   *     (a fresh break, not a runaway), the break candle is not a wick
   *     spike (wick in the break direction <= 1x ATR), and volume —
   *     where the candles carry it — is at least its 20-candle average.
   *     CoinGecko /ohlc carries no volume column, so on the main
   *     scanner the volume check is skipped (stated on the card); on
   *     Binance candles it runs.
   *   cooling — neither squeezed nor broken out.
   *
   * Guards (review, Dec 2): a coin whose last candle's range is more
   * than 2x ATR is 'erratic' (a wick/outlier candle, not a market —
   * e.g. ritual's 99%-of-price candle on Dec 2) and is excluded;
   * a coin with known 24h volume under $10M is 'too-thin' and is
   * excluded (thin books clip tight stops). Unknown volume passes —
   * the guard can only filter what it knows.
   *
   * Stops are widened by local volatility (review, Dec 2): 1.5x ATR
   * normally, 2.0x ATR when ATR/price tops 3%, and never tighter than
   * the last candle's range — ordinary noise must not clip a stop.
   * The risk per trade never changes; the position size shrinks instead.
   */
  function analyse(candles, opts) {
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
    // Stablecoins barely move: the risk per trade would imply an absurd position
    // size. Exclude anything whose daily-scale move is under 0.05% of price.
    if (atr / last.close < 0.0005) {
      return { ok: false, reason: 'too-stable', candles: clean.length };
    }
    // Erratic / outlier guard: the last candle's range is more than
    // twice the usual move — a wick or a bad print, not a market.
    const lastCandle = clean[clean.length - 1];
    const lastRange = lastCandle[2] - lastCandle[3];
    if (lastRange > 2 * atr) {
      return { ok: false, reason: 'erratic', candles: clean.length };
    }
    // Liquidity guard: known 24h volume under $10M is too thin for a
    // tight stop. Unknown volume cannot be filtered — it passes, and
    // the card says the volume was not checked.
    const vol24h = opts && opts.vol24hUsd != null ? opts.vol24hUsd : null;
    if (vol24h != null && vol24h < 10000000) {
      return { ok: false, reason: 'too-thin', candles: clean.length };
    }

    // Was it squeezed recently? (any of the last 5 bandwidths in the bottom 20%)
    let squeezedRecently = false;
    for (let k = 1; k <= 5 && bands.length - 1 - k >= 0; k++) {
      const b = bands[bands.length - 1 - k];
      const h = bands.slice(Math.max(0, bands.length - 1 - k - SQUEEZE_WINDOW), bands.length - 1 - k)
        .map(x => x.bandwidth);
      if (h.length >= 20 && percentileRank(h, b.bandwidth) <= SQUEEZE_PCT) { squeezedRecently = true; break; }
    }
    // Volume confirmation, where the candles carry volume (Binance
    // klines do; CoinGecko /ohlc does not — then this is skipped and
    // the card says so). A breakout on below-average volume is not
    // confirmed: the volume must be at least its 20-candle average.
    const vols = clean.map(c => (typeof c[5] === 'number' && isFinite(c[5]) ? c[5] : 0));
    const volWindow = vols.slice(-20);
    const volSum = volWindow.reduce((s, v) => s + v, 0);
    const volAvg20 = volSum > 0 ? volSum / volWindow.length : null;
    const volRatio = volAvg20 != null && volAvg20 > 0 ? vols[vols.length - 1] / volAvg20 : null;
    const volumeConfirmed = volRatio == null || volRatio >= 1.0;
    // Confirmed breakout: the last CLOSED candle closed outside the
    // coil, the previous close was still inside it (a fresh break),
    // and the break candle is not mostly wick in the break direction.
    const prev = bands[bands.length - 2];
    const prevClose = clean[clean.length - 2][4];
    const upWick = lastCandle[2] - Math.max(lastCandle[1], lastCandle[4]);
    const downWick = Math.min(lastCandle[1], lastCandle[4]) - lastCandle[3];
    const brokeUp = last.close > last.upper;
    const brokeDown = last.close < last.lower;
    const freshBreakUp = brokeUp && prevClose <= prev.upper;
    const freshBreakDown = brokeDown && prevClose >= prev.lower;
    const confirmedBreakUp = freshBreakUp && upWick <= 1.0 * atr && volumeConfirmed;
    const confirmedBreakDown = freshBreakDown && downWick <= 1.0 * atr && volumeConfirmed;

    let state, direction = null;
    if (confirmedBreakUp) {
      state = 'ready';
      direction = 'up';
    } else if (confirmedBreakDown) {
      state = 'ready';
      direction = 'down';
    } else if (bwPct <= SQUEEZE_PCT || squeezedRecently) {
      // Coiling is a setup to WATCH, not a trade: the coil is tight
      // (or was, in the last 5 candles) but nothing has broken out yet.
      state = 'coiling';
      direction = brokeUp ? 'up' : brokeDown ? 'down' : null;
    } else {
      state = 'cooling';
    }

    // Stops widen with local volatility: 1.5x ATR normally, 2.0x ATR
    // when the coin's usual move tops 3% of price, and never tighter
    // than the last candle's range — and never tighter than the
    // 1.0%-of-price floor (Dec 3 bug fix): a stop inside normal
    // ±0.1–0.3% jitter stops a trade out in the same scan it opened.
    const atrPct = atr / last.close;
    const slAtr = atrPct > 0.03 ? 2.0 : SL_ATR;
    const stopDist = Math.max(slAtr * atr, lastRange, MIN_STOP_PCT * last.close);
    const stopFloorApplied = stopDist > Math.max(slAtr * atr, lastRange);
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
    // Position size for the current risk: coins = risk / stop distance per coin.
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
      atrPct,
      slAtr,
      stopDist,
      stopFloorApplied,
      minStopDist: MIN_STOP_PCT * last.close,
      volRatio,
      volumeConfirmed,
      confirmedBreakUp,
      confirmedBreakDown,
      breakReason: state === 'ready'
        ? (direction === 'up'
          ? 'Closed above the coil high' + (volRatio != null ? ' on ' + volRatio.toFixed(1) + 'x average volume' : ' (no volume data to check)')
          : 'Closed below the coil low' + (volRatio != null ? ' on ' + volRatio.toFixed(1) + 'x average volume' : ' (no volume data to check)'))
        : null,
      state,
      direction,
      brokeUp,
      brokeDown,
      squeezedRecently,
      plan,
      bands: bands.slice(-120), // last 120 windows for the detail chart
      params: {
        bbPeriod: BB_PERIOD, bbMult: BB_MULT, squeezeWindow: SQUEEZE_WINDOW,
        squeezePct: SQUEEZE_PCT, atrPeriod: ATR_PERIOD, slAtr, slAtrBase: SL_ATR,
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
      // Ready always carries a direction (a confirmed breakout is up
      // or down by definition). The fallback below is a guard only —
      // no trade is ever placed without a direction (Dec 3 bug fix).
      return a.direction === 'up'
        ? 'The quiet spell just broke upwards. The price pushed above its recent range — if the move holds, it can run further.'
        : a.direction === 'down'
          ? 'The quiet spell just broke downwards. The price dropped below its recent range — if the move holds, it can fall further.'
          : 'The quiet spell just ended, but the breakout direction is not settled yet — no trade until it is.';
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
  /*     and target, never a trade without a settled direction (a Ready  */
  /*     coin with no direction is skipped, never defaulted to "up").    */
  /*  2. Strategy Arena: the same live candles run through all six      */
  /*     strategy-lab strategies in parallel. Every strategy uses the    */
  /*     SAME arena sizing — the Settings risk, 1.5x ATR stop, target  */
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

  /* Spec strategies A–D (Riz's short-timeframe spec, 1m–15m, Dec 2).
   * Backtest numbers are filled in from strategy_lab/results_short_tf_spec.md
   * once the run lands; until then backtest is null and the menu shows
   * "Backtest running". Strategy D is data-gated: CoinGecko has no
   * order-book / funding / open-interest feed, so D can never fire in
   * the app — it is shown, labelled, and never traded. */
  const SPEC_STRATEGIES = [
    { id: 'spec-a', name: 'BB + RSI mean reversion', plain: 'Buy the oversold dip, sell the overbought top',
      intervals: ['5m', '15m'], backtest: null },
    { id: 'spec-b', name: 'Keltner squeeze breakout', plain: 'Quiet coil, then a volume-backed breakout',
      intervals: ['5m', '15m'], backtest: null },
    { id: 'spec-c', name: 'VWAP + EMA pullback', plain: 'Buy the dip inside a strong trend',
      intervals: ['1m', '3m', '5m'], backtest: null },
    { id: 'spec-d', name: 'Funding + order-book fade', plain: 'Fade the crowded side — needs an exchange feed',
      intervals: ['1m', '5m'], backtest: null, dataGated: true },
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
   *  stop 1.5x ATR away, target 2x the stop distance. Same Settings risk.
   *  The Dec 3 stop floor applies here too. */
  function arenaPlan(price, atr, direction) {
    return arenaPlanCustom(price, atr, direction, SL_ATR, TP_MULT);
  }

  /** Same as arenaPlan but with an explicit stop distance (in ATR) and
   *  payoff (target = tpMult x stop distance). The spec strategies use
   *  different exits: A/C use a 1.0–1.2x ATR stop, B a 1.5x stop, C a
   *  2R target, A a 1R target (= 1.5x ATR from entry). */
  function arenaPlanCustom(price, atr, direction, slAtr, tpMult) {
    // Dec 3 stop floor: never tighter than 1.0% of price, even when
    // the strategy asks for a 1.0–1.2x ATR stop on a quiet coin.
    const stopDist = Math.max(slAtr * atr, MIN_STOP_PCT * price);
    if (direction === 'up') {
      return { entry: price, stop: price - stopDist, target: price + tpMult * stopDist,
        sizeCoins: RISK_PER_TRADE_USD / stopDist, positionUsd: (RISK_PER_TRADE_USD / stopDist) * price,
        loseUsd: RISK_PER_TRADE_USD, winUsd: tpMult * RISK_PER_TRADE_USD };
    }
    return { entry: price, stop: price + stopDist, target: price - tpMult * stopDist,
      sizeCoins: RISK_PER_TRADE_USD / stopDist, positionUsd: (RISK_PER_TRADE_USD / stopDist) * price,
      loseUsd: RISK_PER_TRADE_USD, winUsd: tpMult * RISK_PER_TRADE_USD };
  }

  /** Keltner Channel: EMA(20) +/- 1.5 x ATR(14). Returns {mid, upper,
   *  lower} arrays aligned with candles. A Bollinger squeeze (spec B) is
   *  when the Bollinger Bands sit INSIDE the Keltner Channel. */
  function keltnerChannels(candles, period, mult) {
    const closes = candles.map(c => c[4]);
    const mid = emaSeries(closes, period);
    const atrs = atrSeries(candles, ATR_PERIOD);
    const upper = new Array(candles.length).fill(null);
    const lower = new Array(candles.length).fill(null);
    for (let i = 0; i < candles.length; i++) {
      if (mid[i] == null || atrs[i] == null) continue;
      upper[i] = mid[i] + mult * atrs[i];
      lower[i] = mid[i] - mult * atrs[i];
    }
    return { mid, upper, lower };
  }

  /** Intraday VWAP (spec C): cumulative (typical price x volume) /
   *  cumulative volume, reset at 00:00 UTC each day (candles carry ms
   *  timestamps). Returns an array aligned with candles; null before
   *  the first candle of a day has any volume. */
  function vwapSeries(candles) {
    const out = new Array(candles.length).fill(null);
    let dayKey = null, pv = 0, v = 0;
    for (let i = 0; i < candles.length; i++) {
      const d = new Date(candles[i][0]);
      const key = d.getUTCFullYear() + '-' + d.getUTCMonth() + '-' + d.getUTCDate();
      if (key !== dayKey) { dayKey = key; pv = 0; v = 0; }
      const typ = (candles[i][2] + candles[i][3] + candles[i][4]) / 3;
      const vol = candles[i][5] || 0;
      pv += typ * vol; v += vol;
      out[i] = v > 0 ? pv / v : null;
    }
    return out;
  }

  /** Spec §1 liquidity filter: only trade pairs with 24h volume above
   *  $50M and a normalised ATR (ATR/close) above 0.15%. Returns the
   *  reason it fails, or null when the pair passes. vol24hUsd may be
   *  null (unknown) — unknown volume never passes the filter, because
   *  the filter exists to keep the app out of dead markets. */
  function liquidityFilter(atr, price, vol24hUsd) {
    if (atr == null || price == null || price <= 0) return 'no-price-data';
    if (atr / price < 0.0015) return 'too-quiet (ATR under 0.15% of price)';
    if (vol24hUsd == null) return 'volume unknown';
    if (vol24hUsd < 50000000) return '24h volume under $50M';
    return null;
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
  function strategySignalRaw(strategyId, candles, opts) {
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
      const a = analyse(clean, { vol24hUsd: opts && opts.vol24hUsd != null ? opts.vol24hUsd : null });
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

    /* --- Spec strategies A–D (short timeframes, 1m–15m). ------------- */
    /* All of them run the spec §1 liquidity filter first (ATR/close
     * above 0.15% and, when the app knows it, 24h volume above $50M).
     * opts.vol24hUsd is passed by the app from the CoinGecko markets
     * list; when it is missing the filter fails closed (unknown volume
     * never passes). Indicators use closed candles only — no lookahead:
     * "next candle" confirmation in the spec is implemented as
     * exhaustion on candle i-1 and confirmation on candle i. */
    const specIds = SPEC_STRATEGIES.map(s => s.id);
    if (specIds.includes(strategyId)) {
      const opts = arguments.length > 2 ? arguments[2] : null;
      const liq = liquidityFilter(atr, lastClose, opts && opts.vol24hUsd != null ? opts.vol24hUsd : null);
      if (liq) return null; // dead market: the spec says do not trade it
      const n = clean.length;
      const last = clean[n - 1], prev = clean[n - 2];

      if (strategyId === 'spec-a') {
        // A: BB 20/2.2 + RSI 14 + ADX 14 < 25. Long: i-1 closed under the
        // lower band with RSI < 28; i confirms bullish (close > open) or
        // RSI hooks up. Short mirrors at RSI > 72. SL 1.5x ATR, TP 1R
        // (= 1.5x ATR from entry); the BB middle is the mean-reversion
        // target, so a close back through it is also an exit in the lab.
        const closes = clean.map(c => c[4]);
        const means = sma(closes, 20), sds = stddev(closes, means, 20);
        const rsi = rsiSeries(closes, 14), adx = adxSeries(clean, 14);
        const mid = means[n - 1], sd = sds[n - 1];
        const adxLast = adx[n - 1], rsiPrev = rsi[n - 2], rsiLast = rsi[n - 1];
        if (mid == null || sd == null || adxLast == null || adxLast >= 25) return null;
        if (rsiPrev == null || rsiLast == null) return null;
        const lowerPrev = means[n - 2] - 2.2 * sds[n - 2];
        const upperPrev = means[n - 2] + 2.2 * sds[n - 2];
        const confirmedUp = last[4] > last[1] || rsiLast > rsiPrev;
        const confirmedDown = last[4] < last[1] || rsiLast < rsiPrev;
        if (prev[4] < lowerPrev && rsiPrev < 28 && confirmedUp) {
          return { strategyId, fired: true, direction: 'up', plan: arenaPlanCustom(lastClose, atr, 'up', 1.5, 1.0), reason: 'Oversold dip (RSI ' + rsiPrev.toFixed(0) + ') under the lower band, now turning up' };
        }
        if (prev[4] > upperPrev && rsiPrev > 72 && confirmedDown) {
          return { strategyId, fired: true, direction: 'down', plan: arenaPlanCustom(lastClose, atr, 'down', 1.5, 1.0), reason: 'Overbought top (RSI ' + rsiPrev.toFixed(0) + ') over the upper band, now turning down' };
        }
        return null;
      }

      if (strategyId === 'spec-b') {
        // B: squeeze = BB 20/2.0 inside Keltner 20/1.5 for >= 3 candles,
        // then a breakout close beyond the band, volume > 1.8x its
        // 20-candle average, and price on the right side of EMA 200.
        // SL 1.5x ATR, TP 2R. (The spec's Chandelier trailing stop is
        // NOT modelled here — the lab notes that limitation too.)
        const closes = clean.map(c => c[4]);
        const means = sma(closes, 20), sds = stddev(closes, means, 20);
        const kc = keltnerChannels(clean, 20, 1.5);
        const e200 = emaSeries(closes, 200);
        const vols = clean.map(c => c[5] || 0);
        const volSma = sma(vols, 20);
        let squeezed = 0;
        for (let k = 0; k < 3; k++) {
          const i = n - 1 - k;
          if (i < 0) break;
          const up = means[i] + 2.0 * sds[i], lo = means[i] - 2.0 * sds[i];
          if (up != null && kc.upper[i] != null && up < kc.upper[i] && lo > kc.lower[i]) squeezed++;
        }
        if (squeezed < 3) return null;
        const upLast = means[n - 1] + 2.0 * sds[n - 1];
        const loLast = means[n - 1] - 2.0 * sds[n - 1];
        if (upLast == null || loLast == null) return null;
        if (volSma[n - 1] == null || vols[n - 1] <= 1.8 * volSma[n - 1]) return null;
        const e200Last = e200[n - 1];
        if (lastClose > upLast && (e200Last == null || lastClose > e200Last)) {
          return { strategyId, fired: true, direction: 'up', plan: arenaPlanCustom(lastClose, atr, 'up', 1.5, 2.0), reason: 'Squeeze broke up on ' + (vols[n - 1] / (volSma[n - 1] || 1)).toFixed(1) + 'x volume, above EMA 200' };
        }
        if (lastClose < loLast && (e200Last == null || lastClose < e200Last)) {
          return { strategyId, fired: true, direction: 'down', plan: arenaPlanCustom(lastClose, atr, 'down', 1.5, 2.0), reason: 'Squeeze broke down on ' + (vols[n - 1] / (volSma[n - 1] || 1)).toFixed(1) + 'x volume, below EMA 200' };
        }
        return null;
      }

      if (strategyId === 'spec-c') {
        // C: VWAP + dual EMA pullback. Long: close > VWAP, EMA9 > EMA21,
        // ADX > 25; a pullback candle in the last 10 touched EMA9 while
        // RSI sat 40–50 (never under 35); entry breaks above that
        // candle's high. Short mirrors (RSI 50–60, never over 65).
        // SL 1.2x ATR, TP 2R. (The spec's 50% scale-out at 1:1.5 is NOT
        // modelled — the lab notes that limitation too.)
        const closes = clean.map(c => c[4]);
        const vwap = vwapSeries(clean);
        const e9 = emaSeries(closes, 9), e21 = emaSeries(closes, 21);
        const rsi = rsiSeries(closes, 14), adx = adxSeries(clean, 14);
        const vw = vwap[n - 1], a9 = e9[n - 1], a21 = e21[n - 1], adxLast = adx[n - 1];
        if (vw == null || a9 == null || a21 == null || adxLast == null || adxLast <= 25) return null;
        const isUp = lastClose > vw && a9 > a21;
        const isDown = lastClose < vw && a9 < a21;
        if (!isUp && !isDown) return null;
        for (let k = 1; k <= 10 && n - 1 - k >= 0; k++) {
          const i = n - 1 - k;
          const pb = clean[i];
          const r = rsi[i];
          if (r == null) continue;
          if (isUp && pb[3] <= e9[i] && closes[i] > e21[i] && r >= 40 && r <= 50) {
            if (lastClose > pb[2]) {
              return { strategyId, fired: true, direction: 'up', plan: arenaPlanCustom(lastClose, atr, 'up', 1.2, 2.0), reason: 'Pulled back to EMA 9 (RSI ' + r.toFixed(0) + '), now breaking above the pullback high' };
            }
          }
          if (isDown && pb[2] >= e9[i] && closes[i] < e21[i] && r >= 50 && r <= 60) {
            if (lastClose < pb[3]) {
              return { strategyId, fired: true, direction: 'down', plan: arenaPlanCustom(lastClose, atr, 'down', 1.2, 2.0), reason: 'Bounced to EMA 9 (RSI ' + r.toFixed(0) + '), now breaking below the pullback low' };
            }
          }
        }
        return null;
      }

      if (strategyId === 'spec-d') {
        // D: order-book imbalance + funding + open interest. The app has
        // NO live feed for any of the three inputs (CoinGecko has no
        // order-book, funding or OI endpoint), so D never fires here.
        // It is shown in the menu as data-gated, never paper-traded,
        // and the lab backtests only the funding+OI part, labelled so.
        return null;
      }
      return null;
    }

    return null;
  }

  /** Public strategy signal (Dec 3 bug fix): the raw signal plus
   *  (a) its candle time, so the app opens at most ONE trade per
   *  signal candle — the old code re-fired the same unchanged signal
   *  on every 60-second poll, which is how one 4H entry closed 74
   *  trades with 0 wins; and (b) the BTC trend filter, which pauses
   *  long signals when Bitcoin is down more than 2% in 24h. */
  function strategySignal(strategyId, candles, opts) {
    const sig = strategySignalRaw(strategyId, candles, opts);
    if (!sig) return null;
    sig.candleTime = Array.isArray(candles) && candles.length ? candles[candles.length - 1][0] : null;
    if (sig.direction === 'up' && opts && btcTrendBlocks(opts.btcChg24h).pausedLongs) return null;
    return sig;
  }

  /**
   * One-tap picker. items: [{id, analysis}] — analysis must be the result
   * of analyse(). Returns at most n picks, tightest coil first.
   * Guarantees: only state 'ready' (a CONFIRMED breakout, not merely
   * coiling), only a valid stop/target plan, never a too-stable coin,
   * NEVER a trade without a settled direction (Dec 3 bug fix — a Ready
   * coin with no direction is not picked, and is never defaulted to
   * "up"). opts.excludeIds (a Set of coin ids) leaves out coins that
   * already have an open paper trade — never a duplicate card/trade
   * for the same coin while one is running. opts.cooldownUntil (a
   * function id -> ms timestamp) leaves out coins in their 3-hour
   * post-stop cooldown. opts.btcChg24h leaves out longs while the BTC
   * trend filter pauses them. Everything left out is reported on the
   * returned array's `.skipped` list — never silently dropped.
   */
  function pickTopReady(items, n, opts) {
    const limit = n || 5;
    const exclude = opts && opts.excludeIds ? opts.excludeIds : null;
    const cooldownUntil = opts && opts.cooldownUntil ? opts.cooldownUntil : null;
    const btc = opts ? btcTrendBlocks(opts.btcChg24h) : { pausedLongs: false };
    const picks = [];
    const skipped = [];
    const now = opts && opts.nowMs != null ? opts.nowMs : Date.now();
    for (const item of items || []) {
      if (exclude && exclude.has(item.id)) { skipped.push({ id: item.id, reason: 'Already open — not doubled' }); continue; }
      const a = item && item.analysis;
      if (!a || !a.ok || a.state !== 'ready') continue;
      if (!isNum(a.atr) || !isNum(a.price) || a.atr / a.price < 0.0005) continue;
      // No direction, no trade. Never default to "up" (Dec 3 bug fix).
      if (a.direction !== 'up' && a.direction !== 'down') { skipped.push({ id: item.id, reason: 'Breakout direction not settled — no trade until it is' }); continue; }
      if (a.direction === 'up' && btc.pausedLongs) { skipped.push({ id: item.id, reason: btc.reason }); continue; }
      if (cooldownUntil) {
        const until = cooldownUntil(item.id);
        if (until != null && until > now) {
          const mins = Math.ceil((until - now) / 60000);
          skipped.push({ id: item.id, reason: 'Post-stop cooldown — back in about ' + (mins >= 60 ? Math.floor(mins / 60) + 'h ' + (mins % 60) + 'm' : mins + 'm') });
          continue;
        }
      }
      const direction = a.direction;
      const plan = direction === 'down' ? a.plan.short : a.plan.long;
      if (!planIsValid(plan, direction)) continue;
      picks.push({ id: item.id, analysis: a, direction, plan,
        squeezeStrength: a.squeezeStrength, bandwidthPct: a.bandwidthPct });
    }
    picks.sort((x, y) => (x.bandwidthPct - y.bandwidthPct) || (y.squeezeStrength - x.squeezeStrength));
    const out = picks.slice(0, limit);
    out.skipped = skipped;
    return out;
  }

  /** Pearson correlation of the last `n` log returns between two
   *  candle series. Returns null when there is not enough usable
   *  history or either series barely moves. Used by the AI Mode
   *  correlation guard: five picks that all move with Bitcoin are
   *  one bet, not five. */
  function returnCorrelation(candlesA, candlesB, n) {
    const len = Math.min(candlesA ? candlesA.length : 0, candlesB ? candlesB.length : 0, n || 30);
    if (len < 10) return null;
    const ra = [], rb = [];
    for (let i = candlesA.length - len + 1; i < candlesA.length; i++) {
      const pa = candlesA[i - 1][4], ca = candlesA[i][4];
      const pb = candlesB[i - 1][4], cb = candlesB[i][4];
      if (!(pa > 0 && ca > 0 && pb > 0 && cb > 0)) return null;
      ra.push(Math.log(ca / pa));
      rb.push(Math.log(cb / pb));
    }
    if (ra.length < 10) return null;
    const mean = (xs) => xs.reduce((s, x) => s + x, 0) / xs.length;
    const ma = mean(ra), mb = mean(rb);
    let cov = 0, va = 0, vb = 0;
    for (let i = 0; i < ra.length; i++) {
      cov += (ra[i] - ma) * (rb[i] - mb);
      va += (ra[i] - ma) * (ra[i] - ma);
      vb += (rb[i] - mb) * (rb[i] - mb);
    }
    if (va <= 0 || vb <= 0) return null;
    return cov / Math.sqrt(va * vb);
  }

  /** Correlation guard for "Run all best trades" (review, Dec 2).
   *  Walks the picks tightest-first and accepts a pick only when it
   *  is not highly correlated (>= threshold, default 0.7) with any
   *  pick already accepted. A pick with no candles to check against
   *  is accepted — the guard can only judge what it can measure, and
   *  the modal says so. Returns { accepted, skipped } where each
   *  skipped entry carries the coin it moves with and the correlation. */
  function correlationGuard(picks, candlesById, threshold) {
    const th = threshold == null ? 0.7 : threshold;
    const accepted = [], skipped = [];
    for (const p of picks || []) {
      const candles = candlesById ? candlesById[p.id] : null;
      let worst = null;
      if (candles) {
        for (const a of accepted) {
          const other = candlesById ? candlesById[a.id] : null;
          if (!other) continue;
          const corr = returnCorrelation(candles, other, 30);
          if (corr != null && (worst == null || corr > worst.corr)) worst = { id: a.id, corr };
        }
      }
      if (worst && worst.corr >= th) {
        skipped.push({ id: p.id, reason: 'Moves with ' + worst.id + ' (correlation ' + worst.corr.toFixed(2) + ') — not a separate bet', corr: worst.corr, movesWith: worst.id });
      } else {
        accepted.push(p);
      }
    }
    return { accepted, skipped };
  }

  /** The "Run all best trades" confirmation summary, in plain numbers.
   *  winRate is the lab Bollinger rate (40.5%) unless the caller passes
   *  another. Expected P&L is the honest expectation at that win rate,
   *  not a promise: about 2 of 5 win at 40.5%, so +$4 − $3 = about +$1. */
  function aiRunSummary(picks, potUsd, riskUsd, winRate) {
    const n = (picks || []).length;
    const wr = winRate == null ? 0.405 : winRate;
    const expectedWins = n * wr;
    return {
      n, potUsd, riskUsd, winRate: wr,
      totalRisk: n * riskUsd,          // capital at risk
      maxLoss: n * riskUsd,            // if every stop is hit
      maxWin: n * 2 * riskUsd,         // if every target is hit
      expectedWins,
      expectedPnl: expectedWins * 2 * riskUsd - (n - expectedWins) * riskUsd,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Paper-fill friction (review, Dec 2). ONE model, used everywhere:  */
  /* 0.05% taker fee + 0.02% slippage = 0.07% per fill, on entry AND    */
  /* on exit. A fill is always worse than the trigger price, and a     */
  /* trade only closes when the price moves 0.07% PAST the trigger     */
  /* line — a price that merely touches the target and reverses does    */
  /* not count as a clean win. Realised P&L is computed from the fill  */
  /* prices, so a target hit pays about +1.94R and a stop about −1.06R */
  /* on a $1-risk trade, not a clean +2R / −1R.                        */
  /* ------------------------------------------------------------------ */
  const FILL_FEE_PCT = 0.0007; // 0.05% taker + 0.02% slippage, per fill

  /** Worse-than-trigger fill prices for a trade. */
  function fillPrices(entry, stop, target, direction, feePct) {
    const f = feePct == null ? FILL_FEE_PCT : feePct;
    if (direction === 'down') {
      return { fillEntry: entry * (1 - f), fillStop: stop * (1 + f), fillTarget: target * (1 + f) };
    }
    return { fillEntry: entry * (1 + f), fillStop: stop * (1 - f), fillTarget: target * (1 - f) };
  }

  /** Trigger lines: the price must move this far PAST the plan line
   *  before a close counts. */
  function triggerPrices(entry, stop, target, direction, feePct) {
    const f = feePct == null ? FILL_FEE_PCT : feePct;
    if (direction === 'down') {
      return { stopTrigger: stop * (1 + f), targetTrigger: target * (1 - f) };
    }
    return { stopTrigger: stop * (1 - f), targetTrigger: target * (1 + f) };
  }

  /** Realised P&L from fill prices. Returns { pnlUsd, r }. */
  function realisedPnl(direction, fillEntry, exitFill, sizeCoins, riskUsd) {
    const pnlUsd = direction === 'down'
      ? (fillEntry - exitFill) * sizeCoins
      : (exitFill - fillEntry) * sizeCoins;
    return { pnlUsd, r: riskUsd > 0 ? pnlUsd / riskUsd : 0 };
  }

  /** "Why this setup" — one line, computed from the coin's own data,
   *  never a canned line. Used on every card and the coin detail page. */
  function whySetup(a) {
    if (!a || !a.ok) return 'Not enough clean price history to explain this one yet.';
    const pct = Math.round(a.bandwidthPct * 100);
    const side = a.price >= a.mid ? 'upper' : 'lower';
    const edge = side === 'upper' ? a.upper : a.lower;
    if (a.state === 'ready') {
      const dir = a.direction === 'down' ? 'below the coil low' : 'above the coil high';
      const vol = a.volRatio != null ? ' on ' + a.volRatio.toFixed(1) + 'x average volume' : ' (no volume data to check)';
      return 'Closed ' + dir + ' after a coil in the tightest ' + pct + '% of the last 30 days' + vol + '.';
    }
    if (a.state === 'coiling') {
      return 'Range in the tightest ' + pct + '% of the last 30 days; price is testing the ' + side + ' coil boundary at ' + fmtPrice(edge) + ' — no breakout yet.';
    }
    return 'Range in the widest ' + (100 - pct) + '% of the last 30 days — no coil, no setup to trade.';
  }

  /** Data freshness (review, Dec 2): live = just fetched, cached =
   *  served from cache inside its TTL, stale = older than the TTL
   *  (rate-limited or failed, showing the last good data). */
  function dataFreshness(fromCache, ageMs, ttlMs) {
    if (!fromCache) return { status: 'live', label: 'Live' };
    if (ageMs <= ttlMs) return { status: 'cached', label: 'Cached' };
    return { status: 'stale', label: 'Stale' };
  }
  function formatAge(ms) {
    if (ms == null || ms < 0) return '—';
    if (ms < 60000) return 'just now';
    if (ms < 3600000) return Math.floor(ms / 60000) + ' min ago';
    if (ms < 86400000) return Math.floor(ms / 3600000) + ' h ago';
    return Math.floor(ms / 86400000) + ' d ago';
  }

  /** Leaderboard maths over closed arena/paper trades ({r} in R units).
   *  Closed trades are stored newest-first; the drawdown is computed
   *  in chronological order. byDirection splits longs (direction 'up')
   *  from shorts (direction 'down') — the Proof page shows where the
   *  edge actually came from. */
  function arenaStats(closed) {
    const list = (closed || []).filter(t => typeof t.r === 'number');
    const wins = list.filter(t => t.r > 0);
    const losses = list.filter(t => t.r < 0);
    const totalR = list.reduce((s, t) => s + t.r, 0);
    const grossWin = wins.reduce((s, t) => s + t.r, 0);
    const grossLoss = Math.abs(losses.reduce((s, t) => s + t.r, 0));
    // Max drawdown (R): worst fall from a peak of the equity curve.
    let eq = 0, peak = 0, maxDrawdownR = 0;
    for (const t of [...list].reverse()) {
      eq += t.r;
      if (eq > peak) peak = eq;
      if (peak - eq > maxDrawdownR) maxDrawdownR = peak - eq;
    }
    const byDir = (dir) => {
      const d = list.filter(t => (dir === 'long' ? t.direction === 'up' : t.direction === 'down'));
      const w = d.filter(t => t.r > 0).length;
      const tot = d.reduce((s, t) => s + t.r, 0);
      return { trades: d.length, wins: w, totalR: tot,
        winRate: d.length ? (100 * w) / d.length : null,
        expectancy: d.length ? tot / d.length : null };
    };
    return {
      trades: list.length,
      wins: wins.length,
      losses: losses.length,
      winRate: list.length ? (100 * wins.length) / list.length : null,
      totalR,
      expectancy: list.length ? totalR / list.length : null,
      maxDrawdownR,
      byDirection: { long: byDir('long'), short: byDir('short') },
      // Profit factor: no losing trades yet means "no losses to compare
      // against" — null, shown as —, never Infinity.
      profitFactor: grossLoss > 0 ? grossWin / grossLoss : null,
    };
  }

  /** Market-bias verdict (Dec 3): from a Long/Short signal count.
   *  >=60% Long -> Long, <=40% Long -> Short, else Neutral. No
   *  signals -> Neutral with a null share (never a made-up call). */
  function biasVerdict(longN, shortN) {
    const total = (longN || 0) + (shortN || 0);
    if (!total) return { share: null, bias: 'Neutral' };
    const share = longN / total;
    return { share, bias: share >= 0.6 ? 'Long' : share <= 0.4 ? 'Short' : 'Neutral' };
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

  /** Win-count recommendation (Dec 3): which strategy to test live,
   *  by wins — with the honest guard. A strategy is recommendable
   *  only when it passes the gate: >= minTrades closed AND Net R > 0
   *  AND profit factor > 1 (a strategy with wins and zero losses
   *  counts as passing PF — there is nothing to divide by — only
   *  with >= minTrades wins). The most-wins strategy is named even
   *  when it FAILS the gate, so the trap is visible: high win rate
   *  with negative R is "Most wins, but LOSING money — NOT
   *  recommended", and the recommendation goes to the best strategy
   *  that passes, or to none ("No strategy qualifies yet"). A
   *  money-losing strategy is NEVER recommended for live testing. */
  function arenaRecommend(statsById, minTrades) {
    const min = minTrades || 5;
    const rows = Object.entries(statsById || {}).map(([id, s]) => ({ id, ...s }));
    const gatePass = (s) => s.trades >= min && s.totalR > 0 &&
      ((s.profitFactor != null && s.profitFactor > 1) || (s.losses === 0 && s.wins >= min));
    const passing = rows.filter(gatePass);
    const withWins = rows.filter((s) => s.wins > 0);
    if (!withWins.length) {
      return { recommended: null, mostWins: null, mostWinsLosing: false,
        reason: 'No closed wins yet — no strategy qualifies.' };
    }
    const mostWins = withWins.reduce((a, b) =>
      (b.wins > a.wins || (b.wins === a.wins && b.totalR > a.totalR) ? b : a));
    if (gatePass(mostWins)) {
      return { recommended: mostWins, mostWins, mostWinsLosing: false,
        reason: 'Most wins, and it passes the gate (Net R > 0, PF > 1, 5+ closed trades).' };
    }
    const best = passing.length ? passing.sort((a, b) => b.totalR - a.totalR)[0] : null;
    return { recommended: best, mostWins, mostWinsLosing: true,
      reason: best
        ? 'The most-wins strategy is losing money — the recommendation goes to the best strategy that passes the gate instead.'
        : 'The most-wins strategy is losing money and nothing passes the gate yet.' };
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

  /* ------------------------------------------------------------------ */
  /* Spec §3 — risk engine (pure functions). Wraps every strategy:     */
  /* position sizing, circuit breakers, leverage caps. The app is 1x   */
  /* paper, so the caps are shown, never used to size a leveraged      */
  /* trade. A risk state is per pot: { day, dayStartEquity, dayLossUsd, */
  /* consecutiveLosses, cooldownUntilMs }. All times are ms timestamps. */
  /* ------------------------------------------------------------------ */
  const RISK = {
    riskPct: 0.01,            // default 1% per trade — the app overrides it from Settings (v8.9: 10%)
    maxDailyLossPct: 0.03,    // halt new entries for 24h past 3% daily loss
    cooldownLosses: 4,        // pause after 4 consecutive losses
    cooldownMinutes: 60,
    leverageCap: { btcEth: 10, alts: 5 }, // shown, never enabled (app is 1x)
  };

  /** Position size (spec §3.1): units = equity x risk% / |entry - stop|.
   *  Returns null when the stop is missing or equals the entry. */
  function positionSize(equityUsd, riskPct, entry, stop) {
    if (!(equityUsd > 0) || !(riskPct > 0) || !isNum(entry) || !isNum(stop)) return null;
    const dist = Math.abs(entry - stop);
    if (dist <= 0) return null;
    const riskUsd = equityUsd * riskPct;
    const units = riskUsd / dist;
    return { units, riskUsd, notionalUsd: units * entry, stopDist: dist };
  }

  /** Fresh risk state for a pot starting the day at `equityUsd`. */
  function freshRiskState(equityUsd, dayKey) {
    return { day: dayKey || new Date().toISOString().slice(0, 10),
      dayStartEquity: equityUsd, dayLossUsd: 0, consecutiveLosses: 0,
      cooldownUntilMs: 0, halted: false };
  }

  /** Can this pot open a new trade right now? Returns { allowed, reason }.
   *  reason is null when allowed, else a plain-English explanation. */
  function riskGate(risk, nowMs) {
    if (!risk) return { allowed: true, reason: null };
    if (risk.halted || risk.dayLossUsd > RISK.maxDailyLossPct * risk.dayStartEquity) {
      return { allowed: false, reason: 'Daily loss limit hit — no new trades until tomorrow (' + (RISK.maxDailyLossPct * 100).toFixed(0) + '% of the day\'s starting pot).' };
    }
    if (nowMs < (risk.cooldownUntilMs || 0)) {
      const mins = Math.ceil(((risk.cooldownUntilMs || 0) - nowMs) / 60000);
      return { allowed: false, reason: 'Cooling off after 4 losses in a row — back in about ' + mins + ' min.' };
    }
    return { allowed: true, reason: null };
  }

  /** Update a risk state after a trade closes. pnlUsd is signed (+ win,
   *  − loss). Returns the same (mutated) state object. */
  function riskOnClose(risk, pnlUsd, nowMs) {
    if (!risk) return risk;
    if (pnlUsd < 0) {
      risk.dayLossUsd += Math.abs(pnlUsd);
      risk.consecutiveLosses += 1;
      if (risk.consecutiveLosses >= RISK.cooldownLosses) {
        risk.cooldownUntilMs = nowMs + RISK.cooldownMinutes * 60000;
        risk.consecutiveLosses = 0; // the pause resets the streak
      }
    } else {
      risk.consecutiveLosses = 0;
    }
    if (risk.dayLossUsd > RISK.maxDailyLossPct * risk.dayStartEquity) risk.halted = true;
    return risk;
  }

  /** Leverage cap for a coin (spec §3.3): 10x BTC/ETH, 5x everything
   *  else. The app trades at 1x, so this is a display value only. */
  function leverageCap(coinId) {
    const id = String(coinId || '').toLowerCase();
    return (id === 'bitcoin' || id === 'ethereum') ? RISK.leverageCap.btcEth : RISK.leverageCap.alts;
  }

  /** Whale tape: at most `limit` rows are VISIBLE; the rest stay in the
   *  list for scrolling. Returns { visible, total, hasMore }. The app
   *  renders `visible` inside a fixed-height scrolling container. */
  function visibleRows(rows, limit) {
    const list = rows || [];
    const n = limit == null ? 5 : limit;
    return { visible: list.slice(0, n), total: list.length, hasMore: list.length > n };
  }

  return {
    BB_PERIOD, BB_MULT, SQUEEZE_WINDOW, SQUEEZE_PCT, ATR_PERIOD,
    SL_ATR, TP_MULT, MIN_CANDLES,
    MIN_STOP_PCT, COOLDOWN_MS, BTC_TREND_PAUSE_PCT,
    minStopDistance, btcTrendBlocks,
    sma, stddev, atrSeries, atrFromCloses, percentileRank,
    analyse, stateLabel, stateBlurb, fmtPrice, fmtUsd, fmtCompact, freshFlags,
    STRATEGIES, SPEC_STRATEGIES, emaSeries, rsiSeries, adxSeries, arenaPlan, arenaPlanCustom,
    planIsValid, keltnerChannels, vwapSeries, liquidityFilter,
    strategySignal, strategySignalRaw, pickTopReady, returnCorrelation, correlationGuard, aiRunSummary,
    FILL_FEE_PCT, fillPrices, triggerPrices, realisedPnl, whySetup,
    dataFreshness, formatAge,
    arenaStats, arenaLeader, arenaRecommend, biasVerdict,
    largeTrades, dashboardFunnel, whaleTapeStats,
    get RISK_PER_TRADE_USD() { return RISK_PER_TRADE_USD; }, setRiskPerTradeUsd,
    RISK, positionSize, freshRiskState, riskGate, riskOnClose, leverageCap, visibleRows,
  };
});
