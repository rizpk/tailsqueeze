/* TailSqueeze review tests (Node, no DOM, no network).
 * Covers the Dec 2 review feedback: confirmed breakouts (Coiling is
 * NOT Ready), erratic-wick + thin-liquidity guards, volatility-widened
 * stops, correlation guard, AI confirmation summary, dedup, paper-fill
 * friction, arena expectancy + max drawdown + direction split, data
 * freshness, and the "Why this setup" line.
 * Run: node tests/review-test.js
 */
'use strict';
const path = require('path');
const E = require(path.join(__dirname, '..', 'squeeze.js'));
const sample = require(path.join(__dirname, '..', 'sample-data.json'));

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra != null ? ' — ' + extra : '')); }
}

/** 119 tight candles (100 ± 0.3) + one final candle we choose.
 *  Volume 1000 on the tight candles, so the 20-candle average is 1000. */
function coilCandles(lastCandle) {
  const out = [];
  let t = 1793000000000;
  for (let i = 0; i < 119; i++) {
    const c = i % 2 === 0 ? 100.3 : 99.7;
    out.push([t, 100, 100.3, 99.7, c, 1000]);
    t += 4 * 3600 * 1000;
  }
  out.push(lastCandle(t));
  return out;
}
// A clean confirmed breakout: close 101.5 above the ~100.6 upper band,
// previous close inside, tiny wick, volume 1.5x average, range 0.6.
const breakout = coilCandles((t) => [t, 101.0, 101.6, 101.0, 101.5, 1500]);
// Same, but on half the average volume — no confirmation.
const breakoutLowVol = coilCandles((t) => [t, 101.0, 101.6, 101.0, 101.5, 500]);
// Same, but the break candle is mostly upper wick (high 102.3, close
// 101.5 — wick 0.8, over 1x ATR ~0.6) while its total range stays under
// the 2x ATR erratic line, so the wick check is the one that rejects it.
const breakoutWick = coilCandles((t) => [t, 101.2, 102.3, 101.2, 101.5, 1500]);
// No break at all: last close inside the band.
const noBreak = coilCandles((t) => [t, 100, 100.3, 99.7, 100.2, 1000]);

/* ---- 1. Breakout confirmation --------------------------------------- */
(function () {
  const a = E.analyse(breakout);
  check('confirmed breakout is Ready with direction up',
    a.ok && a.state === 'ready' && a.direction === 'up', JSON.stringify(a.ok && a.state + '/' + a.direction));
  check('confirmed breakout records the break reason',
    a.ok && /Closed above the coil high/.test(a.breakReason || ''), a.ok && a.breakReason);
  check('volume ratio is recorded (about 1.5x — average includes the break candle)',
    a.ok && a.volRatio > 1.4 && a.volRatio < 1.5, a.ok && String(a.volRatio));
  const b = E.analyse(noBreak);
  check('coiling without a closed break stays Coiling (not Ready)',
    b.ok && b.state === 'coiling', JSON.stringify(b.ok && b.state));
  const c = E.analyse(breakoutLowVol);
  check('breakout on below-average volume is NOT confirmed (stays Coiling)',
    c.ok && c.state === 'coiling', JSON.stringify(c.ok && c.state));
  const d = E.analyse(breakoutWick);
  check('breakout that is mostly wick is NOT confirmed (stays Coiling)',
    d.ok && d.state === 'coiling', JSON.stringify(d.ok && d.state));
})();

/* ---- 2. Erratic-wick + thin-liquidity guards -------------------------- */
(function () {
  const erratic = coilCandles((t) => [t, 100, 200, 100, 150, 1000]);
  const e = E.analyse(erratic);
  check('a 100%-range candle is rejected as erratic',
    !e.ok && e.reason === 'erratic', JSON.stringify(e));
  const thin = E.analyse(breakout, { vol24hUsd: 5_000_000 });
  check('known 24h volume under $10M is rejected as too-thin',
    !thin.ok && thin.reason === 'too-thin', JSON.stringify(thin));
  const liquid = E.analyse(breakout, { vol24hUsd: 100_000_000 });
  check('24h volume over $10M passes the liquidity guard',
    liquid.ok && liquid.state === 'ready');
  const unknown = E.analyse(breakout, { vol24hUsd: null });
  check('unknown volume passes (guard can only filter what it knows)',
    unknown.ok && unknown.state === 'ready');
})();

/* ---- 3. Volatility-widened stops -------------------------------------- */
(function () {
  const btc = E.analyse(sample.ohlc.bitcoin);
  check('calm coin keeps the 1.5x ATR stop',
    btc.ok && btc.slAtr === 1.5, btc.ok && String(btc.slAtr));
  check('BTC plan is still -$1 / +$2',
    btc.ok && btc.plan.long.loseUsd === 1 && btc.plan.long.winUsd === 2);
  // Alternating 100/108: ATR ~8 on a ~104 price = ~7.7% — volatile.
  const vol = [];
  let t = 1793000000000;
  for (let i = 0; i < 120; i++) {
    const c = i % 2 === 0 ? 108 : 100;
    vol.push([t, c === 108 ? 100 : 108, 108.5, 99.5, c, 1000]);
    t += 4 * 3600 * 1000;
  }
  const v = E.analyse(vol);
  check('volatile coin widens its stop to 2.0x ATR',
    v.ok && v.slAtr === 2.0, JSON.stringify(v.ok && v.slAtr + ' atrPct=' + v.atrPct));
  check('widened stop still risks exactly $1 (size shrinks instead)',
    v.ok && v.plan.long.loseUsd === 1 && v.plan.long.sizeCoins < 1 / (1.5 * v.atr));
})();

/* ---- 4. Correlation guard ---------------------------------------------- */
(function () {
  const a = coilCandles((t) => [t, 101.0, 101.6, 101.0, 101.5, 1500]);
  const b = a.map((c) => c.slice()); // identical series -> correlation ~1
  const c = coilCandles((t) => [t, 99.0, 99.6, 98.4, 98.5, 1500]); // different shape
  const corr = E.returnCorrelation(a, b, 30);
  check('identical series correlate ~1.0', corr != null && corr > 0.99, String(corr));
  const picks = [
    { id: 'coin-a', analysis: E.analyse(a) },
    { id: 'coin-b', analysis: E.analyse(b) },
    { id: 'coin-c', analysis: E.analyse(c) },
  ];
  const g = E.correlationGuard(picks, { 'coin-a': a, 'coin-b': b, 'coin-c': c }, 0.7);
  check('correlation guard keeps the first pick',
    g.accepted.some((p) => p.id === 'coin-a'));
  check('correlation guard skips the near-identical second pick',
    g.skipped.some((s) => s.id === 'coin-b' && /correlation 1\.00/.test(s.reason)), JSON.stringify(g.skipped));
  check('correlation guard keeps a pick with no candles to check',
    E.correlationGuard([{ id: 'x' }], {}, 0.7).accepted.length === 1);
})();

/* ---- 5. AI confirmation summary ----------------------------------------- */
(function () {
  const s = E.aiRunSummary([1, 2, 3, 4, 5], 100, 1);
  check('5 picks risk $5 of the $100 pot', s.totalRisk === 5 && s.potUsd === 100);
  check('max loss if all 5 stop out is $5', s.maxLoss === 5);
  check('payout if all 5 hit target is $10', s.maxWin === 10);
  check('expected wins at 40.5% is about 2 of 5', Math.abs(s.expectedWins - 2.025) < 1e-9, String(s.expectedWins));
  check('expected P&L at 40.5% is about +$1.08',
    Math.abs(s.expectedPnl - 1.075) < 1e-9, String(s.expectedPnl));
})();

/* ---- 6. Dedup: pickTopReady excludes already-open coins ------------------ */
(function () {
  const a = E.analyse(breakout);
  const items = [{ id: 'coin-a', analysis: a }];
  const picks = E.pickTopReady(items, 5, { excludeIds: new Set(['coin-a']) });
  check('a coin with an open trade is never picked again', picks.length === 0);
  const picks2 = E.pickTopReady(items, 5);
  check('the same coin IS picked when nothing is open', picks2.length === 1);
})();

/* ---- 7. Paper-fill friction ---------------------------------------------- */
(function () {
  const f = E.fillPrices(100, 98, 104, 'up');
  check('long entry fill is worse than the trigger (100.07)',
    Math.abs(f.fillEntry - 100.07) < 1e-9, String(f.fillEntry));
  check('long target fill is worse than the target (103.93)',
    Math.abs(f.fillTarget - 103.9272) < 1e-9, String(f.fillTarget));
  check('long stop fill is worse than the stop (97.93)',
    Math.abs(f.fillStop - 97.9314) < 1e-9, String(f.fillStop));
  const tr = E.triggerPrices(100, 98, 104, 'up');
  check('target only triggers 0.07% past the line (104.07)',
    Math.abs(tr.targetTrigger - 104.0728) < 1e-9, String(tr.targetTrigger));
  check('stop only triggers 0.07% past the line (97.93)',
    Math.abs(tr.stopTrigger - 97.9314) < 1e-9, String(tr.stopTrigger));
  const p = E.realisedPnl('up', f.fillEntry, f.fillTarget, 0.5, 1);
  check('a target hit pays about +1.93R, not a clean +2R',
    Math.abs(p.r - 1.9286) < 1e-3, JSON.stringify(p));
  const p2 = E.realisedPnl('up', f.fillEntry, f.fillStop, 0.5, 1);
  check('a stop hit loses about −1.07R, not a clean −1R',
    Math.abs(p2.r - (-1.0693)) < 1e-3, JSON.stringify(p2));
  check('friction rate is 0.07% per fill (0.05% taker + 0.02% slippage)',
    E.FILL_FEE_PCT === 0.0007);
})();

/* ---- 8. Arena: max drawdown + direction split ----------------------------- */
(function () {
  // Stored newest-first (as the app stores closed trades).
  const closed = [
    { r: 2, direction: 'up' }, { r: 2, direction: 'down' },
    { r: -1, direction: 'up' }, { r: -1, direction: 'down' }, { r: -1, direction: 'up' },
  ];
  const st = E.arenaStats(closed);
  check('arenaStats still totals +1R over 5 trades', st.totalR === 1 && st.trades === 5);
  check('max drawdown is 3R (chronological: −1, −1, −1, +2, +2)',
    st.maxDrawdownR === 3, String(st.maxDrawdownR));
  check('direction split: longs are 3 trades, +0R',
    st.byDirection.long.trades === 3 && st.byDirection.long.totalR === 0, JSON.stringify(st.byDirection.long));
  check('direction split: shorts are 2 trades, +1R',
    st.byDirection.short.trades === 2 && st.byDirection.short.totalR === 1, JSON.stringify(st.byDirection.short));
  check('max drawdown is 0R when nothing ever falls from a peak',
    E.arenaStats([{ r: 2, direction: 'up' }, { r: 2, direction: 'up' }]).maxDrawdownR === 0);
})();

/* ---- 9. Data freshness ------------------------------------------------------ */
(function () {
  check('fresh fetch is Live', E.dataFreshness(false, 0, 300000).status === 'live');
  check('cache hit inside its TTL is Cached', E.dataFreshness(true, 120000, 300000).status === 'cached');
  check('cache hit past its TTL is Stale', E.dataFreshness(true, 600000, 300000).status === 'stale');
  check('age formats as just now / min / h',
    E.formatAge(1000) === 'just now' && E.formatAge(120000) === '2 min ago' && E.formatAge(3600000) === '1 h ago');
})();

/* ---- 10. "Why this setup" ---------------------------------------------------- */
(function () {
  const a = E.analyse(breakout);
  const w = E.whySetup(a);
  check('Ready card explains the breakout from real data',
    /Closed above the coil high/.test(w) && /tightest/.test(w), w);
  const b = E.analyse(noBreak);
  check('Coiling card explains the coil and the missing breakout',
    /tightest/.test(E.whySetup(b)) && /no breakout yet/.test(E.whySetup(b)), E.whySetup(b));
  const flat = [];
  let t = 1793000000000;
  for (let i = 0; i < 120; i++) { flat.push([t, 100, 100.5, 99.5, 100]); t += 4 * 3600 * 1000; }
  check('flat series is still Coiling (not Ready)',
    E.analyse(flat).state === 'coiling');
})();

/* ---- 11. Snapshot reality check (informational, not a pass/fail) ------------- */
(function () {
  const counts = { ready: 0, coiling: 0, cooling: 0, err: 0 };
  const erratic = [], thin = [];
  for (const [id, ohlc] of Object.entries(sample.ohlc)) {
    const a = E.analyse(ohlc);
    if (!a.ok) { counts.err++; if (a.reason === 'erratic') erratic.push(id); if (a.reason === 'too-thin') thin.push(id); continue; }
    counts[a.state]++;
  }
  console.log('snapshot states after the review rules:', JSON.stringify(counts),
    '| erratic:', erratic.join(',') || 'none', '| too-thin:', thin.join(',') || 'none');
  check('no snapshot coin is Ready without a confirmed breakout',
    Object.values(sample.ohlc).every((ohlc) => {
      const a = E.analyse(ohlc);
      return !a.ok || a.state !== 'ready' || a.confirmedBreakUp || a.confirmedBreakDown;
    }));
})();

/* ---- 12. Dec 3 bug fixes ------------------------------------------------------- */
(function () {
  // BUG 1 — minimum stop floor: a stop must never sit inside normal
  // ±0.1–0.3% jitter. Synthetic quiet coin: ATR 0.1% of price.
  const quiet = [];
  let t = 1793000000000;
  for (let i = 0; i < 120; i++) {
    const base = 100 + Math.sin(i / 6) * 0.4;
    quiet.push([t, base, base + 0.05, base - 0.05, base + 0.02]); t += 4 * 3600 * 1000;
  }
  const qa = E.analyse(quiet);
  check('stop floor: stop distance is at least 1.0% of price on a quiet coin',
    qa.ok && qa.stopDist >= 0.01 * qa.price - 1e-9, qa.ok ? 'stopDist ' + qa.stopDist.toFixed(4) + ' on $' + qa.price.toFixed(2) : qa.reason);
  check('stop floor flag is recorded on the analysis', qa.ok && qa.stopFloorApplied === true);
  const ap = E.arenaPlanCustom(100, 0.1, 'up', 1.2, 2.0);
  check('stop floor: arena plans also respect the 1.0% floor (spec C 1.2x ATR)',
    Math.abs(ap.entry - ap.stop) >= 1.0 - 1e-9, 'stopDist ' + Math.abs(ap.entry - ap.stop).toFixed(2));
  // A trade opened at its entry price must NEVER stop out in the same
  // evaluation: the stop trigger sits below the entry by construction.
  const tr = E.triggerPrices(qa.plan.long.entry, qa.plan.long.stop, qa.plan.long.target, 'up');
  check('no instant stop-out: stop trigger is below the entry price',
    tr.stopTrigger < qa.plan.long.entry && tr.targetTrigger > qa.plan.long.entry,
    'stopTrigger ' + tr.stopTrigger.toFixed(2) + ' < entry ' + qa.plan.long.entry.toFixed(2));
  check('min stop distance helper agrees with the floor',
    Math.abs(E.minStopDistance(100, 0.1) - 1.0) < 1e-9);

  // BUG 1 — cooldown: 3 hours, inside the 2–4h band; the picker skips
  // a cooling-down coin and says why.
  check('post-stop cooldown is 3h (in the 2–4h band)', E.COOLDOWN_MS === 3 * 3600 * 1000);
  const now = Date.now();
  const readyItem = { id: 'coin-a', analysis: { ok: true, state: 'ready', direction: 'up', atr: 2, price: 100,
    squeezeStrength: 0.9, bandwidthPct: 0.05,
    plan: { long: { entry: 102, stop: 100.5, target: 105 }, short: { entry: 98, stop: 99.5, target: 95 } } } };
  const picked = E.pickTopReady([readyItem], 5, { cooldownUntil: () => now + 3600 * 1000, nowMs: now });
  check('picker skips a coin in its post-stop cooldown', picked.length === 0 && picked.skipped.length === 1
    && /cooldown/i.test(picked.skipped[0].reason), JSON.stringify(picked.skipped));
  const picked2 = E.pickTopReady([readyItem], 5, { cooldownUntil: () => now - 1000, nowMs: now });
  check('picker takes the same coin once the cooldown has expired', picked2.length === 1);

  // BUG 2 — no trade without a settled direction: a Ready analysis
  // with no direction is never picked and never defaulted to "up".
  const noDir = { id: 'coin-b', analysis: { ...readyItem.analysis, direction: null } };
  const picked3 = E.pickTopReady([noDir], 5, {});
  check('picker never places a trade without a settled direction',
    picked3.length === 0 && picked3.skipped.some((s) => /direction/i.test(s.reason)));
  const coiling = [];
  t = 1793000000000;
  for (let i = 0; i < 120; i++) { coiling.push([t, 100, 100.3, 99.7, 100 + Math.sin(i / 8) * 0.15]); t += 4 * 3600 * 1000; }
  check('strategySignal fires nothing on a merely-coiling coin',
    E.strategySignal('bollinger-squeeze', coiling) === null);

  // BUG 2 — BTC trend filter: longs pause when BTC is down >2% in 24h.
  check('BTC filter pauses longs at -2.5% in 24h', E.btcTrendBlocks(-2.5).pausedLongs === true);
  check('BTC filter allows longs at -1.5% in 24h', E.btcTrendBlocks(-1.5).pausedLongs === false);
  check('BTC filter never blocks on unknown BTC move', E.btcTrendBlocks(null).pausedLongs === false);
  const picked4 = E.pickTopReady([readyItem], 5, { btcChg24h: -2.5 });
  check('picker skips longs while the BTC filter pauses them',
    picked4.length === 0 && picked4.skipped.some((s) => /Bitcoin/i.test(s.reason)));
  const shortItem = { id: 'coin-c', analysis: { ...readyItem.analysis, direction: 'down' } };
  const picked5 = E.pickTopReady([shortItem], 5, { btcChg24h: -2.5 });
  check('picker still takes shorts while longs are paused', picked5.length === 1);

  // BUG 3 — once-per-candle: the same signal carries the same candle
  // time, so the app can open at most one trade per signal candle.
  // (The churn was 74 closed / 0 wins from re-firing every 60s.)
  const donchianRows = () => {
    const rows = []; let tt = 1793000000000;
    for (let i = 0; i < 119; i++) { rows.push([tt, 100, 100.2, 99.8, 100]); tt += 4 * 3600 * 1000; }
    rows.push([tt, 101, 102.2, 100.8, 102]); // breakout candle: close above the 20-period high
    return rows;
  };
  const sig1 = E.strategySignal('donchian', donchianRows());
  check('every signal carries its candle time', sig1 !== null && typeof sig1.candleTime === 'number', sig1 && String(sig1.candleTime));
  const sig2 = E.strategySignal('donchian', donchianRows());
  check('the same unchanged candles give the same candle time (dedup key)',
    sig1 !== null && sig2 !== null && sig1.candleTime === sig2.candleTime);
  check('live counter starts empty — no backtest/seed trades leak in',
    E.arenaStats([]).trades === 0 && E.arenaStats([]).totalR === 0);
  check('arenaStats counts only the trades given to it (backtest stays separate)',
    E.arenaStats([{ r: 2 }, { r: -1 }]).totalR === 1 && E.arenaStats([{ r: 2 }, { r: -1 }]).trades === 2);
})();

// ------------------------------------------------------------------
// §13. Win-count recommendation + market-bias verdict (Dec 3).
// ------------------------------------------------------------------
(() => {
  const rec = E.arenaRecommend;
  const st = (wins, losses, totalR, pf) => ({
    wins, losses, trades: wins + losses, totalR,
    winRate: wins + losses ? 100 * wins / (wins + losses) : null,
    profitFactor: pf, expectancy: wins + losses ? totalR / (wins + losses) : null,
  });
  // (a) Most wins AND passes the gate -> recommended.
  const r1 = rec({ bb: st(8, 2, 6.0, 2.5), macd: st(3, 4, -2.0, 0.5) });
  check('recommendation: most-wins strategy that passes the gate is recommended',
    r1.recommended && r1.recommended.id === 'bb' && !r1.mostWinsLosing, JSON.stringify(r1));
  // (b) Most wins but LOSING money -> named NOT recommended; best passer recommended instead.
  const r2 = rec({ rsi: st(9, 3, -4.0, 0.6), bb: st(6, 2, 3.0, 2.0), ema: st(2, 5, -5.0, 0.4) });
  check('recommendation: most-wins-but-losing is flagged, not recommended',
    r2.mostWins && r2.mostWins.id === 'rsi' && r2.mostWinsLosing === true, JSON.stringify(r2));
  check('recommendation: best passing strategy is recommended instead of the losing most-wins one',
    r2.recommended && r2.recommended.id === 'bb', JSON.stringify(r2));
  // (c) Most wins losing, nothing passes -> no recommendation at all.
  const r3 = rec({ rsi: st(9, 3, -4.0, 0.6), ema: st(2, 5, -5.0, 0.4) });
  check('recommendation: most-wins losing + nothing passes -> no strategy qualifies',
    r3.recommended === null && r3.mostWinsLosing === true, JSON.stringify(r3));
  // (d) Gate needs 5+ closed trades: 4 wins and +2R is not enough.
  const r4 = rec({ bb: st(4, 0, 8.0, null) });
  check('recommendation: under 5 closed trades never qualifies',
    r4.recommended === null, JSON.stringify(r4));
  // (e) Zero losses with 5+ wins counts as passing PF (nothing to divide by).
  const r5 = rec({ bb: st(6, 0, 12.0, null) });
  check('recommendation: 5+ wins, zero losses, positive R passes the gate',
    r5.recommended && r5.recommended.id === 'bb', JSON.stringify(r5));
  // (f) No closed wins at all -> nothing.
  const r6 = rec({ bb: st(0, 3, -3.0, 0) });
  check('recommendation: no wins yet -> no recommendation',
    r6.recommended === null && r6.mostWins === null, JSON.stringify(r6));
  // (g) Negative R with a PF > 1 cannot pass (gate needs R > 0 too).
  const r7 = rec({ bb: st(5, 2, -0.5, 1.2) });
  check('recommendation: negative Net R never passes even with PF > 1',
    r7.recommended === null, JSON.stringify(r7));

  // Bias verdict thresholds.
  check('bias: 7 Long / 3 Short is Long (70%)',
    E.biasVerdict(7, 3).bias === 'Long' && Math.abs(E.biasVerdict(7, 3).share - 0.7) < 1e-9);
  check('bias: 3 Long / 7 Short is Short (30%)',
    E.biasVerdict(3, 7).bias === 'Short');
  check('bias: 5 Long / 5 Short is Neutral (50%)',
    E.biasVerdict(5, 5).bias === 'Neutral');
  check('bias: 6 Long / 4 Short is exactly the Long threshold (60%)',
    E.biasVerdict(6, 4).bias === 'Long');
  check('bias: 4 Long / 6 Short is exactly the Short threshold (40%)',
    E.biasVerdict(4, 6).bias === 'Short');
  check('bias: no signals at all is Neutral with a null share (never a made-up call)',
    E.biasVerdict(0, 0).bias === 'Neutral' && E.biasVerdict(0, 0).share === null);
})();


console.log(fail === 0 ? 'REVIEW TEST OK' : `REVIEW TEST FAILED (${fail} failures)`);
process.exit(fail === 0 ? 0 : 1);
