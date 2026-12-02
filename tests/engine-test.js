// TailSqueeze engine test — run: node tests/engine-test.js (from project root)
// Uses the real bundled CoinGecko snapshot. No network, no secrets.
const path = require('path');
const E = require(path.join(__dirname, '..', 'squeeze.js'));
const sample = require(path.join(__dirname, '..', 'sample-data.json'));

// 1. flat price -> bandwidth 0 -> must be coiling
const flat = []; let t = 1793000000000;
for (let i = 0; i < 120; i++) { flat.push([t, 100, 100.5, 99.5, 100]); t += 4 * 3600 * 1000; }
const f = E.analyse(flat);
console.log('flat:', f.ok, f.state, 'bwPct=', f.bandwidthPct?.toFixed(2));
console.assert(f.ok && f.state === 'coiling', 'flat series must be coiling');
// 2. too few candles
console.log('short:', JSON.stringify(E.analyse(flat.slice(0, 10))));
// 3. real snapshot
const rows = [];
for (const [id, ohlc] of Object.entries(sample.ohlc)) {
  const a = E.analyse(ohlc);
  if (!a.ok) { rows.push([id, 'ERR', a.reason]); continue; }
  rows.push([id, a.state, a.direction || '-', 'bwPct=' + (a.bandwidthPct * 100).toFixed(0) + '%',
    E.fmtPrice(a.price), 'ATR=' + E.fmtPrice(a.atr)]);
}
rows.sort((x, y) => (x[1] === 'ready' ? 0 : x[1] === 'coiling' ? 1 : 2) - (y[1] === 'ready' ? 0 : y[1] === 'coiling' ? 1 : 2));
for (const r of rows) console.log(r.join('  '));
const counts = {}; for (const r of rows) counts[r[1]] = (counts[r[1]] || 0) + 1;
console.log('counts:', JSON.stringify(counts), 'total:', rows.length);
const btc = E.analyse(sample.ohlc.bitcoin);
console.log('BTC plan long:', JSON.stringify(btc.plan.long, (k, v) => typeof v === 'number' ? +v.toFixed(4) : v));
console.assert(btc.plan.long.loseUsd === 1 && btc.plan.long.winUsd === 2, 'plan must be -$1 / +$2');
// 4. fresh safety flags
const good = E.freshFlags({ volume24h: 5000000, marketCap: 50000000, reserveUsd: 500000, top10Pct: 12 });
console.log('fresh good verdict:', good.verdict.level, '|', good.verdict.text);
console.assert(good.verdict.level === 'pass', 'healthy coin must pass');
const bad = E.freshFlags({ volume24h: 5000, marketCap: 1000000, reserveUsd: 2000, top10Pct: 80 });
console.log('fresh bad verdict:', bad.verdict.level, '|', bad.verdict.text);
console.assert(bad.verdict.level === 'risky', 'thin/ruggy coin must be risky');
const unk = E.freshFlags({ volume24h: null, marketCap: null, reserveUsd: null, top10Pct: null });
console.log('fresh unknown verdict:', unk.verdict.level, '|', unk.verdict.text);
console.assert(unk.verdict.level === 'caution', 'all-unknown must be caution, never a fake pass');
console.assert(unk.liquidity.level === 'unknown' && unk.holders.level === 'unknown', 'unknowns must stay unknown');
console.log('ENGINE TEST OK');
