// TailSqueeze AI Mode test — run: node tests/ai-mode-test.js (from project root)
// Uses the real bundled CoinGecko snapshot. No network, no secrets.
const path = require('path');
const E = require(path.join(__dirname, '..', 'squeeze.js'));
const sample = require(path.join(__dirname, '..', 'sample-data.json'));

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name);
  if (!cond) failures++;
}

// --- helpers to build synthetic candles: [ts, open, high, low, close] ---
function candlesFromCloses(closes, startPrice) {
  const out = [];
  let t = 1793000000000;
  let prev = startPrice;
  for (const c of closes) {
    out.push([t, prev, Math.max(prev, c) * 1.002, Math.min(prev, c) * 0.998, c]);
    prev = c; t += 4 * 3600 * 1000;
  }
  return out;
}
// Rising staircase: 120 candles, +0.5% each (strong uptrend).
const rising = candlesFromCloses(Array.from({ length: 120 }, (_, i) => 100 * Math.pow(1.005, i)), 100);
// Falling staircase: 120 candles, -0.5% each.
const falling = candlesFromCloses(Array.from({ length: 120 }, (_, i) => 100 * Math.pow(0.995, i)), 100);
// Sharp drop then flat: RSI should go oversold (<30) near the bottom.
const crashed = candlesFromCloses([
  ...Array.from({ length: 60 }, () => 100),
  ...Array.from({ length: 20 }, (_, i) => 100 * Math.pow(0.97, i + 1)),
  ...Array.from({ length: 40 }, () => 100 * Math.pow(0.97, 20)),
], 100);

// --- 1. pickTopReady on the real snapshot ---
// Review, Dec 2: Ready now means a CONFIRMED breakout (closed candle
// outside the coil + volume + no wick spike). The Dec 2 snapshot has
// NO confirmed breakout — every coin is still inside its coil — so
// the picker correctly returns nothing here. That is the point of the
// rule: Coiling is a watch, not a trade.
const items = Object.entries(sample.ohlc).map(([id, ohlc]) => ({ id, analysis: E.analyse(ohlc) }));
const picks = E.pickTopReady(items, 5);
console.log('top-5 picks on snapshot:', picks.length === 0 ? '(none — no confirmed breakouts on Dec 2)' : picks.map((p) => p.id + ' dir=' + p.direction + ' bwPct=' + p.bandwidthPct.toFixed(2)).join(' | '));
check('picks at most 5', picks.length <= 5);
check('snapshot has no confirmed breakouts, so no picks (Coiling is not Ready)',
  picks.length === 0, 'picks=' + picks.length);
// The picker still works when a real breakout exists: 119 tight
// candles, then a closed candle above the upper band on 1.5x volume.
function breakoutCandles() {
  const out = [];
  let t = 1793000000000;
  for (let i = 0; i < 119; i++) {
    const c = i % 2 === 0 ? 100.3 : 99.7;
    out.push([t, 100, 100.3, 99.7, c, 1000]);
    t += 4 * 3600 * 1000;
  }
  out.push([t, 101.0, 101.6, 101.0, 101.5, 1500]);
  return out;
}
const breakoutItems = [{ id: 'breakout-coin', analysis: E.analyse(breakoutCandles()) }];
const breakoutPicks = E.pickTopReady(breakoutItems, 5);
check('a confirmed breakout IS picked', breakoutPicks.length === 1 && breakoutPicks[0].direction === 'up');

// --- 2. pickTopReady NEVER picks Cooling off / too-stable / plan-less ---
const fakeCooling = { id: 'cool', analysis: { ok: true, state: 'cooling', direction: 'up', atr: 1, price: 100, bandwidthPct: 0.9, squeezeStrength: 0.1, plan: { long: { entry: 101, stop: 99, target: 105, sizeCoins: 1, positionUsd: 101, loseUsd: 1, winUsd: 2 } } } };
const fakeStable = { id: 'stable', analysis: { ok: true, state: 'ready', direction: 'up', atr: 0.0001, price: 1, bandwidthPct: 0.01, squeezeStrength: 0.99, plan: { long: { entry: 1, stop: 0.99, target: 1.02, sizeCoins: 1, positionUsd: 1, loseUsd: 1, winUsd: 2 } } } };
const fakeNoPlan = { id: 'noplan', analysis: { ok: true, state: 'ready', direction: 'up', atr: 1, price: 100, bandwidthPct: 0.01, squeezeStrength: 0.99, plan: { long: { entry: 100, stop: 100, target: 100 } } } };
const fakeBad = { id: 'bad', analysis: { ok: false, reason: 'too-stable' } };
const mixed = E.pickTopReady([fakeCooling, fakeStable, fakeNoPlan, fakeBad, ...items], 5);
check('cooling coin never picked', !mixed.some((p) => p.id === 'cool'));
check('too-stable coin never picked', !mixed.some((p) => p.id === 'stable'));
check('plan-less coin never picked', !mixed.some((p) => p.id === 'noplan'));
check('failed analysis never picked', !mixed.some((p) => p.id === 'bad'));
check('empty input returns empty picks', E.pickTopReady([], 5).length === 0);

// --- 3. strategy signals on synthetic series ---
const emaUp = E.strategySignal('ema-trend', rising);
check('EMA trend fires up on a rising staircase', emaUp && emaUp.fired && emaUp.direction === 'up');
const emaDown = E.strategySignal('ema-trend', falling);
check('EMA trend fires down on a falling staircase', emaDown && emaDown.fired && emaDown.direction === 'down');
const donUp = E.strategySignal('donchian', rising);
check('Donchian fires up on new highs', donUp && donUp.fired && donUp.direction === 'up');
const donDown = E.strategySignal('donchian', falling);
check('Donchian fires down on new lows', donDown && donDown.fired && donDown.direction === 'down');
const rsiUp = E.strategySignal('rsi-reversion', crashed);
check('RSI fires up after a crash (oversold bounce)', rsiUp && rsiUp.fired && rsiUp.direction === 'up');
const macdSig = E.strategySignal('macd', rising);
console.log('MACD on rising:', macdSig ? macdSig.direction : 'no signal (ok — no fresh cross at the end)');
check('every fired signal has a valid plan', [emaUp, emaDown, donUp, donDown, rsiUp].every((s) => s && E.planIsValid(s.plan, s.direction)));
const flat = []; let t = 1793000000000;
for (let i = 0; i < 120; i++) { flat.push([t, 100, 100.5, 99.5, 100]); t += 4 * 3600 * 1000; }
check('no strategy fires on a flat series (except range-bounce may)', ['ema-trend', 'donchian', 'rsi-reversion', 'macd'].every((id) => E.strategySignal(id, flat) === null));
check('unknown strategy returns null', E.strategySignal('nope', rising) === null);
check('too few candles returns null', E.strategySignal('ema-trend', rising.slice(0, 10)) === null);

// --- 4. Bollinger arena signal on the real snapshot ---
let bollingerFired = 0;
for (const [id, ohlc] of Object.entries(sample.ohlc)) {
  const s = E.strategySignal('bollinger-squeeze', ohlc);
  if (s) bollingerFired++;
}
console.log('bollinger arena signals on snapshot:', bollingerFired);
check('Bollinger arena fires exactly on the Ready coins', bollingerFired === items.filter((i) => i.analysis.ok && i.analysis.state === 'ready').length);

// --- 5. arenaStats maths ---
const st = E.arenaStats([{ r: 2 }, { r: 2 }, { r: -1 }, { r: -1 }, { r: -1 }]);
console.log('arenaStats:', JSON.stringify(st));
check('arenaStats counts trades/wins/losses', st.trades === 5 && st.wins === 2 && st.losses === 3);
check('arenaStats totalR is +1R', st.totalR === 1);
check('arenaStats expectancy is +0.2R', Math.abs(st.expectancy - 0.2) < 1e-9);
check('arenaStats win rate is 40%', st.winRate === 40);
check('arenaStats profit factor is 4/3', Math.abs(st.profitFactor - 4 / 3) < 1e-9);
const stEmpty = E.arenaStats([]);
check('arenaStats on no trades is all null/zero', stEmpty.trades === 0 && stEmpty.totalR === 0 && stEmpty.winRate === null && stEmpty.profitFactor === null);
const stNoLoss = E.arenaStats([{ r: 2 }, { r: 2 }]);
check('arenaStats profit factor is null (not Infinity) with no losing trades', stNoLoss.profitFactor === null);

// --- 6. arenaLeader margin rule ---
const stats = {
  'bollinger-squeeze': { trades: 6, totalR: 5 },
  donchian: { trades: 6, totalR: 2 },
  'ema-trend': { trades: 6, totalR: 0 },
};
check('leader needs 2R margin: 5 vs 2 leads', E.arenaLeader(stats, 5, 2) === 'bollinger-squeeze');
check('leader needs 5 trades: 4 trades is not enough',
  E.arenaLeader({ 'bollinger-squeeze': { trades: 4, totalR: 10 }, donchian: { trades: 6, totalR: 0 } }, 5, 2) === null);
check('leader needs 2R margin: 1R ahead is not enough',
  E.arenaLeader({ 'bollinger-squeeze': { trades: 6, totalR: 3 }, donchian: { trades: 6, totalR: 2 } }, 5, 2) === null);

// --- 7. STRATEGIES table matches the backtest ---
check('six strategies defined', E.STRATEGIES.length === 6);
const bb = E.STRATEGIES.find((s) => s.id === 'bollinger-squeeze');
check('Bollinger backtest baseline is +57.0R / PF 1.20', bb.backtest.totalR === 57.0 && bb.backtest.pf === 1.20);
const rsi = E.STRATEGIES.find((s) => s.id === 'rsi-reversion');
check('RSI backtest baseline is -108.4R (a loser, shown honestly)', rsi.backtest.totalR === -108.4);
const macd = E.STRATEGIES.find((s) => s.id === 'macd');
check('MACD backtest baseline is -136.6R (a loser, shown honestly)', macd.backtest.totalR === -136.6);

console.log(failures === 0 ? 'AI MODE TEST OK' : `AI MODE TEST FAILED (${failures} failures)`);
process.exit(failures === 0 ? 0 : 1);
