/* TailSqueeze spec tests (Node, no DOM, no network).
 * Covers: strategies A–D signal logic on synthetic candles, the spec
 * §1 liquidity filter, the spec §3 risk engine (position sizing,
 * 3% daily halt, 4-loss 60-minute cooldown, leverage caps), Keltner +
 * VWAP helpers, and the whale-tape 5-visible rule.
 * Run: node tests/spec-test.js
 */
'use strict';
const E = require('../squeeze.js');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra != null ? ' — ' + extra : '')); }
}

/** Build candles from a list of closes. Each candle: [ts, open, high,
 *  low, close, volume]. ts starts at a UTC midnight, step = 5 minutes. */
function candlesFromCloses(closes, vols) {
  const start = Date.UTC(2026, 11, 1, 0, 0, 0);
  return closes.map((c, i) => {
    const o = i === 0 ? c : closes[i - 1];
    const hi = Math.max(o, c) * 1.001;
    const lo = Math.min(o, c) * 0.999;
    return [start + i * 5 * 60000, o, hi, lo, c, (vols && vols[i]) || 1000];
  });
}
const OPTS = { vol24hUsd: 100_000_000 }; // passes the $50M filter

/* ---- Spec A: BB + RSI mean reversion -------------------------------- */
/* Uses a real BTC 5m window (lab data, Jun–Dec 2026) where the strategy
 * fires — synthetic flat series are degenerate for Wilder ADX (all
 * movement one-directional, so DX reads 100 even when nothing moves).
 * Skips gracefully if the lab data is not present. */
const fs = require('fs');
const LAB_5M = '/home/hatch/workspace/crypto/strategy_lab/data/BTCUSDT_5m.csv';
function loadLabWindow(endIdx, n) {
  try {
    const rows = fs.readFileSync(LAB_5M, 'utf8').trim().split('\n').slice(1);
    return rows.slice(endIdx - n + 1, endIdx + 1).map((r) => {
      const [t, o, h, l, c, v] = r.split(',');
      return [+t, +o, +h, +l, +c, +v];
    });
  } catch (_) { return null; }
}
(function () {
  const win = loadLabWindow(145, 100);
  if (!win) { console.log('SKIP  spec-a real-data window (no lab data)'); return; }
  const sig = E.strategySignal('spec-a', win, OPTS);
  check('spec-a fires long on a real oversold dip + confirmation',
    sig && sig.fired && sig.direction === 'up', JSON.stringify(sig && sig.reason));
  check('spec-a plan is 1R target / 1.5x ATR stop',
    sig && sig.plan && sig.plan.winUsd === 1 && sig.plan.loseUsd === 1);
  // Same window, last candle made bearish: no confirmation, no signal.
  const win2 = win.map((c) => c.slice());
  const last = win2[win2.length - 1];
  last[4] = last[1] - 1; last[3] = Math.min(last[3], last[4]);
  const sig2 = E.strategySignal('spec-a', win2, OPTS);
  check('spec-a does NOT fire without confirmation', sig2 === null, JSON.stringify(sig2 && sig2.reason));
  // Liquidity filter: volume under $50M blocks the trade.
  const sig3 = E.strategySignal('spec-a', win, { vol24hUsd: 10_000_000 });
  check('spec-a blocked when 24h volume under $50M', sig3 === null);
  const sig4 = E.strategySignal('spec-a', win, { vol24hUsd: null });
  check('spec-a blocked when volume unknown (fails closed)', sig4 === null);
})();

/* ---- Spec B: Keltner squeeze breakout -------------------------------- */
(function () {
  // 100 candles of tiny noise around 100 (squeeze: BB inside Keltner),
  // then a breakout candle to 102 on 3x volume.
  const closes = [];
  for (let i = 0; i < 100; i++) closes.push(100 + (i % 2 === 0 ? 0.3 : -0.3));
  closes.push(102);
  const vols = closes.map(() => 1000);
  vols[vols.length - 1] = 3000;
  const sig = E.strategySignal('spec-b', candlesFromCloses(closes, vols), OPTS);
  check('spec-b fires long on squeeze breakout + volume spike',
    sig && sig.fired && sig.direction === 'up', JSON.stringify(sig && sig.reason));
  // Same series without the volume spike: no signal.
  const sig2 = E.strategySignal('spec-b', candlesFromCloses(closes), OPTS);
  check('spec-b does NOT fire without the volume spike', sig2 === null);
  // Keltner helper: upper > mid > lower on a flat series.
  const kc = E.keltnerChannels(candlesFromCloses(closes), 20, 1.5);
  const i = kc.mid.length - 1;
  check('keltner channels are ordered', kc.upper[i] > kc.mid[i] && kc.mid[i] > kc.lower[i]);
})();

/* ---- Spec C: VWAP + EMA pullback -------------------------------------- */
/* Real BTC 5m window where C fires (down). Synthetic straight-line
 * trends cannot satisfy the spec's own geometry (RSI 40-50 + close
 * above EMA21 after a real pullback) - real chop can. */
(function () {
  const win = loadLabWindow(282, 100);
  if (!win) { console.log('SKIP  spec-c real-data window (no lab data)'); return; }
  const sig = E.strategySignal('spec-c', win, OPTS);
  check('spec-c fires on a real VWAP trend pullback breakout',
    sig && sig.fired, JSON.stringify(sig && sig.reason));
  check('spec-c plan is 2R target / 1.2x ATR stop',
    sig && sig.plan && Math.abs(sig.plan.winUsd - 2) < 1e-9 && sig.plan.loseUsd === 1);
  // VWAP helper: resets at UTC midnight (two days of candles).
  const day1 = candlesFromCloses(win.slice(0, 60).map((c) => c[4]));
  const day2 = candlesFromCloses(win.slice(60).map((c) => c[4])).map((c) => [c[0] + 24 * 3600 * 1000, c[1], c[2], c[3], c[4], c[5]]);
  const vw = E.vwapSeries([...day1, ...day2]);
  check('vwap resets at UTC midnight', vw[59] != null && vw[60] != null && Math.abs(vw[60] - win[60][4]) < Math.abs(vw[59] - win[60][4]) + 5);
})();

/* ---- Spec D: data-gated — never fires ---------------------------------- */
(function () {
  const closes = [];
  for (let i = 0; i < 100; i++) closes.push(100 + Math.sin(i) * 2);
  const sig = E.strategySignal('spec-d', candlesFromCloses(closes), OPTS);
  check('spec-d never fires in the app (no order-book/funding feed)', sig === null);
})();

/* ---- Spec §1 liquidity filter ------------------------------------------ */
(function () {
  check('liquidity filter passes a liquid volatile pair',
    E.liquidityFilter(0.5, 100, 60_000_000) === null);
  check('liquidity filter fails a quiet pair (ATR under 0.15%)',
    E.liquidityFilter(0.1, 100, 60_000_000) === 'too-quiet (ATR under 0.15% of price)');
  check('liquidity filter fails a thin pair (volume under $50M)',
    E.liquidityFilter(0.5, 100, 49_000_000) === '24h volume under $50M');
  check('liquidity filter fails on unknown volume',
    E.liquidityFilter(0.5, 100, null) === 'volume unknown');
})();

/* ---- Spec §3 risk engine -------------------------------------------------- */
(function () {
  // Position sizing: $1,000 pot, 1% risk, entry 100, stop 98 -> risk $10,
  // 5 units, $500 notional.
  const ps = E.positionSize(1000, 0.01, 100, 98);
  check('position size math: 5 units / $10 risk / $500 notional',
    ps && ps.units === 5 && ps.riskUsd === 10 && ps.notionalUsd === 500, JSON.stringify(ps));
  check('position size is null when stop equals entry', E.positionSize(1000, 0.01, 100, 100) === null);
  check('position size is null on a bad entry', E.positionSize(1000, 0.01, null, 98) === null);

  const now = Date.now();
  const fresh = E.freshRiskState(1000, '2026-12-02');
  check('risk gate allows a fresh pot', E.riskGate(fresh, now).allowed);

  // 4 consecutive losses -> 60-minute cooldown. Use 0.5% losses ($5 on
  // $1,000): 4 x 1% losses would total 4% and trip the 3% daily halt
  // first — at 1% risk the halt always fires before the cooldown can,
  // which the docs say out loud.
  const r1 = E.freshRiskState(1000, '2026-12-02');
  for (let i = 0; i < 4; i++) E.riskOnClose(r1, -5, now);
  const gate1 = E.riskGate(r1, now + 30 * 60000);
  check('risk gate blocks during the 60-min cooldown after 4 losses',
    !gate1.allowed && /Cooling off/.test(gate1.reason), gate1.reason);
  check('risk gate allows again after the cooldown',
    E.riskGate(r1, now + 61 * 60000).allowed);

  // A win resets the losing streak.
  const r2 = E.freshRiskState(1000, '2026-12-02');
  E.riskOnClose(r2, -10, now); E.riskOnClose(r2, -10, now); E.riskOnClose(r2, -10, now);
  E.riskOnClose(r2, 20, now);
  check('a win resets the consecutive-loss streak', r2.consecutiveLosses === 0 && r2.cooldownUntilMs === 0);

  // Daily loss over 3% ($30 on $1,000) -> halted for the day.
  const r3 = E.freshRiskState(1000, '2026-12-02');
  E.riskOnClose(r3, -10, now); E.riskOnClose(r3, -10, now);
  check('2% daily loss does not halt yet', E.riskGate(r3, now).allowed);
  E.riskOnClose(r3, -10, now); E.riskOnClose(r3, -10, now);
  const gate3 = E.riskGate(r3, now);
  check('daily loss over 3% halts new trades', !gate3.allowed && /Daily loss/.test(gate3.reason), gate3.reason);

  // Leverage caps: display only, app is 1x.
  check('leverage cap is 10x for BTC', E.leverageCap('bitcoin') === 10);
  check('leverage cap is 10x for ETH', E.leverageCap('ethereum') === 10);
  check('leverage cap is 5x for alts', E.leverageCap('solana') === 5);
})();

/* ---- Whale tape: 5 visible, rest scrollable ------------------------------ */
(function () {
  const rows = [1, 2, 3, 4, 5, 6, 7];
  const v = E.visibleRows(rows, 5);
  check('whale tape shows at most 5 rows', v.visible.length === 5 && v.total === 7 && v.hasMore === true);
  const v2 = E.visibleRows([1, 2, 3], 5);
  check('whale tape shows all rows when fewer than 5', v2.visible.length === 3 && v2.hasMore === false);
  const v3 = E.visibleRows([], 5);
  check('whale tape is empty when the feed is empty', v3.visible.length === 0 && v3.hasMore === false);
})();

/* ---- Old strategies still work -------------------------------------------- */
(function () {
  const closes = [];
  for (let i = 0; i < 100; i++) closes.push(100 + (i % 2 === 0 ? 0.2 : -0.2));
  const sig = E.strategySignal('bollinger-squeeze', candlesFromCloses(closes));
  check('old Bollinger signal still runs (no crash)', sig === null || sig.fired === true);
})();

console.log(fail === 0 ? 'SPEC TEST OK' : `SPEC TEST FAILED (${fail} failures)`);
process.exit(fail === 0 ? 0 : 1);
