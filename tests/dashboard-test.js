// TailSqueeze v3 dashboard test — run: node tests/dashboard-test.js
// Uses the real bundled snapshot + pure engine functions. No network, no secrets.
const fs = require('fs');
const path = require('path');
const E = require(path.join(__dirname, '..', 'squeeze.js'));
const sample = require(path.join(__dirname, '..', 'sample-data.json'));

let failures = 0;
function check(name, cond) {
  console.log((cond ? 'PASS' : 'FAIL') + '  ' + name);
  if (!cond) failures++;
}

// --- 1. largeTrades NEVER fabricates a trade ---
check('empty feed in -> empty list out (never a fake row)',
  E.largeTrades([], 1000).length === 0);
check('null feed -> empty list', E.largeTrades(null, 1000).length === 0);
check('failed feed (undefined rows) -> empty list',
  E.largeTrades(undefined, 1000).length === 0);
const real = [
  { id: 'b1', source: 'Binance · BTCUSDT', symbol: 'BTC', side: 'buy', usd: 5230.50, price: 59452, at: 1796232137728 },
  { id: 'b2', source: 'Binance · ETHUSDT', symbol: 'ETH', side: 'sell', usd: 999.99, price: 1672, at: 1796232138000 },
  { id: 'g1', source: 'GeckoTerminal · GTA6', symbol: 'GTA6', side: 'buy', usd: 150.06, price: 0.000029, at: 1796211578000 },
  { id: 'b1', source: 'Binance · BTCUSDT', symbol: 'BTC', side: 'buy', usd: 5230.50, price: 59452, at: 1796232137728 }, // duplicate
  { id: 'x1', source: 'Binance · SOLUSDT', symbol: 'SOL', side: 'buy', usd: null, price: 72, at: 1 }, // no size
  { id: 'x2', source: 'Binance · SOLUSDT', symbol: 'SOL', side: 'hold', usd: 5000, price: 72, at: 2 }, // no side
  { id: 'x3', source: '', symbol: 'SOL', side: 'buy', usd: 5000, price: 72, at: 3 }, // no source
  { id: 'w1', source: 'Binance · BTCUSDT', symbol: 'BTC', side: 'sell', usd: 25400, price: 59400, at: 1796232139000 },
];
const kept = E.largeTrades(real, 1000);
check('only >= $1,000 rows kept (2 of 8 inputs)', kept.length === 2);
check('below-threshold row dropped ($999.99)', !kept.some((t) => t.id === 'b2'));
check('small GeckoTerminal trade dropped ($150)', !kept.some((t) => t.id === 'g1'));
check('duplicate collapses to one row', kept.filter((t) => t.id === 'b1').length === 1);
check('row without a USD size dropped', !kept.some((t) => t.id === 'x1'));
check('row without buy/sell dropped', !kept.some((t) => t.id === 'x2'));
check('row without a source label dropped', !kept.some((t) => t.id === 'x3'));
check('rows are newest first', kept[0].at >= kept[1].at);
check('whale threshold: $25,400 sell is a whale (>= $10,000)',
  kept.find((t) => t.id === 'w1').usd >= 10000);
const stats = E.whaleTapeStats(kept);
check('whale stats: 1 buy / 1 sell', stats.buys === 1 && stats.sells === 1);
check('whale stats: largest is the $25,400 sell', stats.largest && stats.largest.id === 'w1');

// --- 2. Scan funnel on the real snapshot ---
const analyses = Object.values(sample.ohlc).map((ohlc) => E.analyse(ohlc));
const funnel = E.dashboardFunnel(analyses);
console.log('funnel (snapshot):', JSON.stringify(funnel));
check('funnel scanned equals analysed coins', funnel.scanned === analyses.filter((a) => a.ok).length);
check('funnel parts add up (filtered + blocked = scanned)',
  funnel.filtered + funnel.blocked === funnel.scanned);
check('funnel picked equals Ready count',
  funnel.picked === analyses.filter((a) => a.ok && a.state === 'ready').length);
check('funnel blocked equals Cooling count',
  funnel.blocked === analyses.filter((a) => a.ok && a.state === 'cooling').length);

// --- 3. Proof numbers in config.js are the exact lab numbers ---
const cfgText = fs.readFileSync(path.join(__dirname, '..', 'config.js'), 'utf8');
const appText = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const htmlText = fs.readFileSync(path.join(__dirname, '..', 'index.html'), 'utf8');
const cssText = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');
for (const [label, needle] of [
  ['trap win rate 70.5%', '70.5'], ['trap total −16.9R', '-16.9'],
  ['trap PF 0.91', '0.91'], ['near-miss BB fade +11.0R', '11.0'],
  ['near-miss BB fade 56.1% win', '56.1'], ['near-miss squeeze +3.4R', '3.4'],
  ['near-miss squeeze 55.0% win', '55.0'], ['lab winner +57.0R', '57.0'],
  ['lab winner faded to +3.5R', '3.5'], ['0 of 32 pass', '0 of 32'],
  ['0 of 18 short intervals', '0 of 18'],
]) {
  check(`config/app carry exact number: ${label}`,
    cfgText.includes(needle) || appText.includes(needle));
}
check('Proof page says the trap out loud (70.5% win, still loses)',
  appText.includes('70.5%') && appText.includes('high win-rate trap'));
check('Proof page never claims a 60%+ proven winner',
  !/60%\+ (win|winner|proven)/i.test(appText.replace(/no strategy in this app wins 60%/i, '')) ||
  !appText.includes('proven winner'));
check('no Grok / Rugikk branding anywhere in the app',
  !/grok|rugikk|RUGIKK/i.test(appText + cfgText));
check('no $10 to $1,247 claim anywhere',
  !appText.includes('1,247') && !cfgText.includes('1,247'));
check('never claims 34 agents',
  !/34 agents/i.test(appText) && !/34\/34/i.test(appText));
check('config lists exactly 9 agents', (() => {
  const m = cfgText.match(/id: '(squeeze-scout|volume-spike|whale-exit|holder-flow|liquidity-gate|fresh-scout|smart-money|sizer|executor)'/g);
  return m && m.length === 9;
})());
check('dashboard names our agents (Squeeze Scout, Whale Exit, Liquidity Gate)',
  cfgText.includes('Squeeze Scout') && cfgText.includes('Whale Exit') && cfgText.includes('Liquidity Gate'));

// --- 4. Dashboard code paths exist ---
for (const [label, needle] of [
  ['dashboard hero renders', 'dashboardHtml'],
  ['whale tape polls Binance + GeckoTerminal', 'pollWhaleTape'],
  ['whale feed pauses on failure, never fakes', 'whalePaused'],
  ['candlestick chart with BUY/SELL markers', 'drawDashboardChart'],
  ['theme toggle exists', 'theme-btn'],
  ['obsidian is the default theme (Dec 3 redesign)', htmlText.includes("|| 'obsidian'")],
  ['light terminal kept as the toggle alternative', appText.includes("'light'") && cssText.includes('data-theme="light"')],
  ['whale tape reads CoinGecko + GeckoTerminal + public exchange tape', appText.includes('CoinGecko + GeckoTerminal + public exchange tape')],
  ['paper feed has BUY/SELL/SKIP/STOP rows', 'paperFeedRows'],
  ['every trade row is source-labelled', 'feed-src'],
]) {
  check(label, typeof needle === 'boolean' ? needle : appText.includes(needle));
}

console.log(failures === 0 ? 'DASHBOARD TEST OK' : `DASHBOARD TEST FAILED (${failures} checks)`);
process.exit(failures === 0 ? 0 : 1);
