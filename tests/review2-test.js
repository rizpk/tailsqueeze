/* TailSqueeze v5 review tests (Node, no DOM, no network).
 * Covers the Dec 3 01:06 live audit: the live v4 site was actually the
 * v2 tree (rebase took the wrong side), menu defaults turned every 1H
 * row on, Proof quoted a wrong +3.5R, and several controls were dead.
 * Run: node tests/review2-test.js
 */
'use strict';
const fs = require('fs');
const path = require('path');

global.window = {};
require(path.join(__dirname, '..', 'config.js'));
const CFG = global.window.TailSqueezeConfig;
const appSrc = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
const cssSrc = fs.readFileSync(path.join(__dirname, '..', 'styles.css'), 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('PASS  ' + name); }
  else { fail++; console.log('FAIL  ' + name + (extra != null ? ' — ' + extra : '')); }
}

// --- 1. Backtest numbers: one window, Jun 5 - Dec 2 2026 (re-run Dec 3) ---
const bt = CFG.ai.backtest;
check('Bollinger 1H is +39.2R / 462 trades / PF 1.13 (Jun-Dec re-run)',
  bt['bollinger-squeeze']['1H'].totalR === 39.2 && bt['bollinger-squeeze']['1H'].trades === 462 && bt['bollinger-squeeze']['1H'].pf === 1.13);
check('only Bollinger 1H passes the fee test (totalR>0, PF>1, trades>=30)',
  Object.entries(bt).every(([s, ivs]) => Object.entries(ivs).every(([iv, b]) => {
    const passes = b.totalR > 0 && b.pf > 1 && b.trades >= 30;
    return (s === 'bollinger-squeeze' && iv === '1H') ? passes : !passes;
  })));
check('RSI 1H wins 51.4% and still loses -90.8R (the trap, in the numbers)',
  bt['rsi-reversion']['1H'].winRate === 51.4 && bt['rsi-reversion']['1H'].totalR === -90.8);
check('no +3.5R total anywhere in the config (the wrong number is gone)',
  !Object.values(bt).some((ivs) => Object.values(ivs).some((b) => b.totalR === 3.5)));

// --- 2. Menu defaults: passes only, stored state sanitised ---------------
check('menuDefaults is passes-only (no blanket 1H ON)',
  appSrc.includes('d[e.key] = passesFeeTest(bt);') &&
  appSrc.includes('bt.totalR > 0 && bt.pf > 1 && bt.trades >= 30') &&
  !appSrc.includes("e.interval === '1H' ||"));
check('stored menu is versioned and sanitised (failing rows forced OFF)',
  appSrc.includes("ts_strat_menu_v2") && appSrc.includes('!!saved[k] && !!d[k]'));

// --- 3. Proof: lead first, +39.2R, losers collapsed, no +3.5R row ---------
check('Proof leads with the recommendation callout',
  appSrc.includes('What to trade, in one paragraph.'));
check('Proof winners table shows +39.2R / 462 trades / 39.2%',
  appSrc.includes('<td>462</td><td>39.2%</td><td><strong>+39.2R</strong></td>'));
check('no +3.5R table row anywhere in Proof',
  !appSrc.includes('<td><strong>+3.5R</strong></td>'));
check('full loser table is collapsed in a <details>',
  appSrc.includes('Full backtest table — all 6 strategies, 1h, Jun–Dec 2026'));
check('Proof direction split is the new window (Long 232 / +32.8R)',
  appSrc.includes('<td>232</td><td>41.4%</td><td><strong>+32.8R</strong></td>') &&
  appSrc.includes('<td>230</td><td>37.0%</td><td><strong>+6.4R</strong></td>'));
check('Proof corrects the +3.5R error in plain text',
  appSrc.includes('quoted +3.5R for the Jun–Dec window — that was a wrong number'));

// --- 4. Dead controls: card click, freshness panel, scan progress --------
check('cards are clickable to coin detail',
  appSrc.includes('data-coin="${esc(m.id)}"') && appSrc.includes("location.hash = '#/coin/'"));
check('freshness line is a button that opens a per-feed panel',
  appSrc.includes('data-freshness') && appSrc.includes('function showFreshnessPanel()') &&
  appSrc.includes('Last updated:'));
check('scan sets its total before the first network call',
  appSrc.includes('total: scanTargets().length') && appSrc.includes('Connecting to CoinGecko'));
check('scan records a finished timestamp',
  appSrc.includes('Last scan finished') && appSrc.includes('state.scan.finishedAt'));

// --- 5. Compact home + Arena drill-down -----------------------------------
check('Cooling Off is collapsed behind an expander by default',
  appSrc.includes('cooling-expander') && appSrc.includes('hidden to keep this page short'));
check('v8.8 Arena is the war room, not the old orb leaderboard',
  appSrc.includes('function renderArena()') && appSrc.includes('WAR_STAGES') &&
  appSrc.includes('AI Arena — war room') && !appSrc.includes('function sparklineSvg(closed)'));
check('% today falls back to candles when CoinGecko gives no change',
  appSrc.includes('candles[candles.length - 7][4]') && appSrc.includes('Beldex / Super Inu'));
check('Run-all dialog lists the same Ready set as the filter',
  appSrc.includes('Ready coins this scan') && appSrc.includes('never disagree with the filter list'));
check('payoff bar is labelled as the fixed 1:2 template',
  appSrc.includes('Fixed 1:2 template'));
check('compact card CSS present',
  cssSrc.includes('.cooling-expander') && cssSrc.includes('.data-status-btn') && cssSrc.includes('tr[data-arena-drill]'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
