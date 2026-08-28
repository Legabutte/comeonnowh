/* Node test harness for the Forecast Studio numerical core.
 * Run with:  node test/run-tests.js
 */
'use strict';

require('../src/js/00-core.js');
require('../src/js/10-xlsx.js');
require('../src/js/20-data.js');
require('../src/js/30-stats.js');
require('../src/js/32-features.js');
require('../src/js/35-gbm.js');
require('../src/js/36-boost.js');
require('../src/js/40-models.js');
require('../src/js/37-fforma.js');
require('../src/js/38-fforma-model.js');
require('../src/js/45-hierarchy.js');
require('../src/js/50-select.js');
require('../src/js/60-insights.js');

const FE = globalThis.FEATURES, BO = globalThis.BOOST, FF = globalThis.FFORMA;
const N = globalThis.NUM, ST = globalThis.STATS, MD = globalThis.MODELS,
  SEL = globalThis.SELECT, DATA = globalThis.DATA, INS = globalThis.INSIGHTS,
  HIER = globalThis.HIER;

let pass = 0, fail = 0;
const failures = [];

function ok(cond, label, detail) {
  if (cond) { pass++; return true; }
  fail++; failures.push(label + (detail ? '  → ' + detail : ''));
  return false;
}
function close(a, b, tol, label) {
  const d = Math.abs(a - b);
  return ok(d <= tol, label, 'got ' + a + ', expected ' + b + ' (±' + tol + ')');
}
function section(t) { console.log('\n\x1b[1m' + t + '\x1b[0m'); }

/* ------------------------------------------------------------ distributions */
section('Distributions and special functions');

close(N.normCdf(0), 0.5, 1e-12, 'normCdf(0)');
close(N.normCdf(1.959964), 0.975, 1e-6, 'normCdf(1.96)');
close(N.normCdf(-2.326348), 0.01, 1e-6, 'normCdf(-2.3263)');
close(N.normInv(0.975), 1.959964, 1e-6, 'normInv(0.975)');
close(N.normInv(0.025), -1.959964, 1e-6, 'normInv(0.025)');
close(Math.exp(N.logGamma(5)), 24, 1e-8, 'Gamma(5) = 4!');
close(Math.exp(N.logGamma(0.5)), Math.sqrt(Math.PI), 1e-10, 'Gamma(0.5)');
// Student-t: two-sided 5% critical value with 10 df is 2.228
close(N.tPvalue2(2.228139, 10), 0.05, 1e-5, 't p-value at t=2.2281, df=10');
close(N.tCdf(0, 7), 0.5, 1e-12, 'tCdf(0)');
// chi-square: 5% upper tail with 2 df is 5.991
close(N.chi2Sf(5.991465, 2), 0.05, 1e-6, 'chi2 upper tail at 5.9915, df=2');
close(N.chi2Sf(3.841459, 1), 0.05, 1e-6, 'chi2 upper tail at 3.8415, df=1');
// F: 5% critical value F(3, 10) = 3.7083
close(N.fSf(3.708265, 3, 10), 0.05, 1e-5, 'F upper tail at 3.7083, df=(3,10)');

/* --------------------------------------------------------- descriptive stats */
section('Descriptive statistics');

const dd = [2, 4, 4, 4, 5, 5, 7, 9];
close(N.mean(dd), 5, 1e-12, 'mean');
close(N.sd(dd, 0), 2, 1e-12, 'population sd');
close(N.median(dd), 4.5, 1e-12, 'median');
close(N.quantile([1, 2, 3, 4], 0.25), 1.75, 1e-12, 'quantile type-7');
// R: skewness/kurtosis of 1..10 under the adjusted-Fisher-Pearson definition
close(N.skewness([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 0, 1e-12, 'skewness of a symmetric ramp');
close(N.kurtosis([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), -1.2000, 1e-3, 'excess kurtosis of a uniform ramp');
close(N.sum([0.1, 0.2, 0.3, 0.4, 1e16, -1e16]), 1.0, 1e-9, 'compensated summation');

/* ------------------------------------------------------------ linear algebra */
section('Linear algebra and optimisation');

const sol = N.solve([[2, 1], [1, 3]], [5, 10]);
close(sol[0], 1, 1e-10, 'solve x');
close(sol[1], 3, 1e-10, 'solve y');

// OLS against a known exact fit
const olsX = [], olsY = [];
for (let i = 1; i <= 20; i++) { olsX.push([1, i]); olsY.push(3 + 2 * i); }
const olsFit = N.ols(olsX, olsY);
close(olsFit.beta[0], 3, 1e-8, 'OLS intercept');
close(olsFit.beta[1], 2, 1e-8, 'OLS slope');
close(olsFit.r2, 1, 1e-10, 'OLS R² on an exact line');

// Nelder-Mead on Rosenbrock
const rosen = (v) => Math.pow(1 - v[0], 2) + 100 * Math.pow(v[1] - v[0] * v[0], 2);
const nm = N.nelderMead(rosen, [-1.2, 1], { maxIter: 4000, tolX: 1e-10, tolF: 1e-14 });
close(nm.x[0], 1, 1e-3, 'Nelder-Mead Rosenbrock x');
close(nm.x[1], 1, 1e-3, 'Nelder-Mead Rosenbrock y');

// Bounded optimisation respects its box
const bd = N.optimizeBounded((v) => Math.pow(v[0] - 5, 2), [0.5], [0], [1], { maxIter: 300 });
ok(bd.x[0] <= 1 + 1e-9 && bd.x[0] > 0.9, 'bounded optimiser stays inside the box', 'got ' + bd.x[0]);

/* ------------------------------------------------------------- data parsing */
section('Data ingestion');

ok(DATA.toNumber('1,234.56') === 1234.56, 'US thousands separator');
ok(DATA.toNumber('1.234,56') === 1234.56, 'European decimal comma');
ok(DATA.toNumber('1 234,56') === 1234.56, 'space-grouped European number');
ok(DATA.toNumber('(1,200)') === -1200, 'accounting negative');
ok(DATA.toNumber('$1,000') === 1000, 'currency prefix');
ok(DATA.toNumber('12%') === 0.12, 'percentage');
ok(DATA.toNumber('1.234.567') === 1234567, 'European grouped thousands');
ok(DATA.toNumber('') === null && DATA.toNumber('n/a') === null, 'missing tokens');
ok(DATA.toNumber('-3.5') === -3.5, 'plain negative');
ok(DATA.toNumber('2020') === 2020, 'bare year is numeric');

ok(DATA.parsePeriod('2020-03').kind === 'month', 'ISO month');
ok(DATA.parsePeriod('Q3 2021').kind === 'quarter', 'quarter label');
ok(DATA.parsePeriod('2021Q3').kind === 'quarter', 'compact quarter label');
ok(DATA.parsePeriod('Jan-20').kind === 'month', 'abbreviated month-year');
ok(DATA.parsePeriod('2019').kind === 'year', 'year label');
ok(DATA.parsePeriod('hello') === null, 'non-temporal label rejected');

// A horizontally-laid-out table with a title row, label column, and messy numbers
const csv = [
  'Regional sales report,,,,,,',
  'Region,Jan 2021,Feb 2021,Mar 2021,Apr 2021,May 2021,Jun 2021',
  'North,"1,200",1300,1250,1400,1500,1450',
  'South,900,950,1000,"1,050",1100,1150',
  'Total,2100,2250,2250,2450,2600,2600'
].join('\n');
const grid = DATA.parseDelimited(csv);
const interp = DATA.interpret(grid);
ok(interp.detection.headerRow === 1, 'header row detected below the title', 'got ' + interp.detection.headerRow);
ok(interp.detection.labelCols === 1, 'one label column detected', 'got ' + interp.detection.labelCols);
ok(interp.series.length === 3, 'three series recovered', 'got ' + interp.series.length);
ok(interp.series[0].values[0] === 1200, 'quoted thousands parsed');
ok(interp.freq.m === 12 && interp.freq.unit === 'month', 'monthly frequency inferred', JSON.stringify(interp.freq));
ok(interp.series[2].isTotal === true, 'total row flagged');

// Reversed (newest first) columns get flipped back
const rev = DATA.interpret(DATA.parseDelimited(
  'Item,2024,2023,2022,2021\nA,40,30,20,10'
));
ok(rev.series[0].values[0] === 10 && rev.series[0].values[3] === 40, 'reversed period order corrected');

// Future period generation
const fut = DATA.futurePeriods(interp.periods, 3, interp.freq);
ok(fut.length === 3 && fut[0].label === 'Jul 2021', 'future monthly labels', fut.map((f) => f.label).join(','));

/* ------------------------------------------------------------------ XLSX */
section('Workbook reader (DEFLATE round-trip)');
{
  const zlib = require('zlib');
  const payload = Buffer.from('The quick brown fox jumps over the lazy dog. '.repeat(200), 'utf8');
  const deflated = zlib.deflateRawSync(payload);
  const back = Buffer.from(globalThis.XLSXReader.inflateRaw(new Uint8Array(deflated), payload.length));
  ok(back.equals(payload), 'raw DEFLATE decompression matches zlib', 'lengths ' + back.length + ' vs ' + payload.length);

  // Fixed-Huffman and stored blocks
  const small = Buffer.from('abcabcabcabc', 'utf8');
  const d2 = zlib.deflateRawSync(small, { level: 9 });
  const b2 = Buffer.from(globalThis.XLSXReader.inflateRaw(new Uint8Array(d2), small.length));
  ok(b2.equals(small), 'short DEFLATE stream round-trips');
  const d3 = zlib.deflateRawSync(payload, { level: 0 });
  const b3 = Buffer.from(globalThis.XLSXReader.inflateRaw(new Uint8Array(d3), payload.length));
  ok(b3.equals(payload), 'stored (uncompressed) DEFLATE block round-trips');
}

/* ------------------------------------------------------------- time series */
section('Time-series statistics');

const rand = N.rng(42);
function gauss() { // Box-Muller
  let u = 0, v = 0;
  while (u === 0) u = rand();
  while (v === 0) v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

// AR(1) with phi = 0.7 — ACF(1) should be near 0.7
const ar1 = [0];
for (let i = 1; i < 4000; i++) ar1.push(0.7 * ar1[i - 1] + gauss());
const a1 = ST.acf(ar1, 3);
close(a1[1], 0.7, 0.05, 'ACF(1) of an AR(1) process');
close(a1[2], 0.49, 0.06, 'ACF(2) of an AR(1) process');
const p1 = ST.pacf(ar1, 3);
close(p1[0], 0.7, 0.05, 'PACF(1) of an AR(1) process');
ok(Math.abs(p1[1]) < 0.07, 'PACF(2) of an AR(1) process is ~0', 'got ' + p1[1]);

// White noise should pass Ljung-Box; a strong trend should fail it
const wn = []; for (let i = 0; i < 600; i++) wn.push(gauss());
ok(ST.ljungBox(wn, 10, 0).p > 0.05, 'Ljung-Box does not reject white noise');
const trendy = []; for (let i = 0; i < 200; i++) trendy.push(i + gauss());
ok(ST.ljungBox(trendy, 10, 0).p < 0.01, 'Ljung-Box rejects a trending series');

// Unit-root tests: random walk vs stationary noise
const rw = [0]; for (let i = 1; i < 300; i++) rw.push(rw[i - 1] + gauss());
const adfRW = ST.adfTest(rw), adfWN = ST.adfTest(wn.slice(0, 300));
ok(adfRW.p > 0.10 - 1e-9, 'ADF does not reject a unit root for a random walk', 'p=' + adfRW.p);
ok(adfWN.p < 0.05, 'ADF rejects a unit root for white noise', 'p=' + adfWN.p);
const kpssRW = ST.kpssTest(rw, 'level'), kpssWN = ST.kpssTest(wn.slice(0, 300), 'level');
ok(kpssRW.p <= 0.05, 'KPSS rejects stationarity for a random walk', 'p=' + kpssRW.p);
ok(kpssWN.p > 0.05, 'KPSS does not reject stationarity for white noise', 'p=' + kpssWN.p);
ok(ST.ndiffs(rw, 2) === 1, 'ndiffs finds one difference for a random walk', 'got ' + ST.ndiffs(rw, 2));
ok(ST.ndiffs(wn.slice(0, 300), 2) === 0, 'ndiffs finds none for white noise');

// Jarque-Bera
ok(ST.jarqueBera(wn).p > 0.05, 'Jarque-Bera accepts Gaussian noise');
const skewed = wn.map((v) => Math.exp(v));
ok(ST.jarqueBera(skewed).p < 0.01, 'Jarque-Bera rejects a lognormal sample');

// Mann-Kendall
ok(ST.mannKendall(trendy).p < 1e-6, 'Mann-Kendall detects a strong trend');
ok(ST.mannKendall(wn).p > 0.05, 'Mann-Kendall finds no trend in noise');
close(ST.mannKendall(trendy).sensSlope, 1, 0.05, "Theil-Sen slope of a unit ramp");

// Structural break
const broken = [];
for (let i = 0; i < 120; i++) broken.push((i < 60 ? 10 : 40) + gauss());
const brk = ST.structuralBreak(broken);
ok(brk && Math.abs(brk.index - 60) <= 4, 'structural break located near the true change point', brk ? 'index ' + brk.index : 'none');
ok(brk.significant, 'structural break flagged as significant');

/* --------------------------------------------------------------- STL */
section('STL decomposition');
{
  const m = 12, nn = 120;
  const seas = [];
  for (let i = 0; i < nn; i++) seas.push(50 + 0.5 * i + 10 * Math.sin(2 * Math.PI * (i % m) / m) + 0.5 * gauss());
  const dec = ST.stl(seas, m);
  ok(dec.seasonalStrength > 0.85, 'strong seasonality detected', 'F_S=' + dec.seasonalStrength.toFixed(3));
  ok(dec.trendStrength > 0.9, 'strong trend detected', 'F_T=' + dec.trendStrength.toFixed(3));
  // The recovered seasonal shape should track the truth
  const trueSeas = [];
  for (let i = 0; i < nn; i++) trueSeas.push(10 * Math.sin(2 * Math.PI * (i % m) / m));
  let err = 0;
  for (let i = 12; i < nn - 12; i++) err += Math.abs(dec.seasonal[i] - trueSeas[i]);
  ok(err / (nn - 24) < 1.5, 'recovered seasonal component is close to the truth', 'MAE=' + (err / (nn - 24)).toFixed(3));
  ok(Math.abs(N.sum(dec.trend.map((t, i) => t + dec.seasonal[i] + dec.remainder[i] - seas[i]))) < 1e-6,
    'components sum back to the original series');

  // Non-seasonal noise should show little seasonal strength
  const flat = ST.stl(wn.slice(0, 120), 12);
  ok(flat.seasonalStrength < 0.5, 'no spurious seasonality in noise', 'F_S=' + flat.seasonalStrength.toFixed(3));
}

/* ------------------------------------------------------------- Box-Cox */
section('Transformations');
{
  const v = [1, 2, 3, 4, 5];
  const t = ST.boxCox(v, 0);
  ok(Math.abs(t[1] - Math.log(2)) < 1e-12, 'Box-Cox at lambda 0 is the log');
  const back = ST.invBoxCox(ST.boxCox(v, 0.3), 0.3);
  ok(back.every((x, i) => Math.abs(x - v[i]) < 1e-9), 'Box-Cox round-trips');
}

/* --------------------------------------------------------------- models */
section('Forecasting models');

function mkSeasonal(nn, m, level, slope, amp, noise) {
  const out = [];
  for (let i = 0; i < nn; i++) {
    out.push(level + slope * i + amp * Math.sin(2 * Math.PI * (i % m) / m) + noise * gauss());
  }
  return out;
}

// Benchmarks behave as defined
{
  const y = [10, 12, 14, 16, 18];
  const nv = MD.fitNaive(y);
  ok(nv.forecast(3).mean.every((v) => v === 18), 'naive forecast is the last value');
  const dr = MD.fitDrift(y);
  const dm = dr.forecast(3).mean;
  close(dm[0], 20, 1e-9, 'drift forecast step 1');
  close(dm[2], 24, 1e-9, 'drift forecast step 3');
  ok(dr.forecast(3).sd.every((v) => v === 0), 'a perfectly linear history gives zero-width intervals');
  const drN = MD.fitDrift([10, 12, 13, 16, 18, 19, 23, 24]);
  const drSd = drN.forecast(4).sd;
  ok(drSd[3] > drSd[0] && drSd[0] > 0, 'drift intervals widen with horizon', drSd.join(','));
  const sn = MD.fitSeasonalNaive([1, 2, 3, 4, 1, 2, 3, 4], 4);
  ok(sn.forecast(4).mean.join(',') === '1,2,3,4', 'seasonal naive repeats the last cycle');
}

// SES on a level series recovers the level
{
  const level = []; for (let i = 0; i < 80; i++) level.push(25 + gauss());
  const ses = MD.fitETSModel(level, 1, { error: 'A', trend: 'N', damped: false, season: 'N' });
  ok(ses, 'SES fits');
  close(ses.forecast(5).mean[0], 25, 1.2, 'SES forecast is near the true level');
  ok(ses.forecast(5).mean.every((v) => Math.abs(v - ses.forecast(5).mean[0]) < 1e-9), 'SES forecast is flat');
}

// Holt on a clean linear trend extrapolates it
{
  const lin = []; for (let i = 0; i < 60; i++) lin.push(100 + 3 * i + 0.4 * gauss());
  const holt = MD.fitETSModel(lin, 1, { error: 'A', trend: 'A', damped: false, season: 'N' });
  ok(holt, 'Holt fits');
  const f = holt.forecast(5).mean;
  close(f[0], 100 + 3 * 60, 3.5, 'Holt one-step forecast follows the trend');
  close(f[4] - f[0], 12, 1.5, 'Holt slope is about 3 per period');
}

// Holt-Winters recovers a seasonal pattern
{
  const m = 12;
  const sy = mkSeasonal(96, m, 200, 1.5, 30, 3);
  const hw = MD.fitETSModel(sy, m, { error: 'A', trend: 'A', damped: false, season: 'A' });
  ok(hw, 'Holt-Winters additive fits');
  const f = hw.forecast(12).mean;
  const truth = [];
  for (let i = 96; i < 108; i++) truth.push(200 + 1.5 * i + 30 * Math.sin(2 * Math.PI * (i % m) / m));
  const mape = N.mean(f.map((v, i) => Math.abs(v - truth[i]) / Math.abs(truth[i]))) * 100;
  ok(mape < 6, 'Holt-Winters forecast is within 6% of the truth', 'MAPE=' + mape.toFixed(2) + '%');
  ok(hw.forecast(12, true).paths.length > 500, 'ETS produces simulated paths for intervals');
}

// ETS automatic selection prefers a seasonal model on seasonal data
{
  const m = 4;
  const sy = mkSeasonal(60, m, 100, 0.8, 20, 2);
  const cands = MD.etsCandidates(sy, m, true);
  let best = null, bestSpec = null;
  cands.forEach(function (c) {
    const f = MD.fitETSModel(sy, m, c);
    if (f && isFinite(f.aicc) && (!best || f.aicc < best.aicc)) { best = f; bestSpec = c; }
  });
  ok(best, 'automatic ETS finds a model');
  ok(bestSpec.season !== 'N', 'automatic ETS chooses a seasonal form', best.spec);
}

// ARIMA: a known AR(1) should be identified with a low order and forecast sensibly
{
  const ar = [0];
  for (let i = 1; i < 300; i++) ar.push(5 + 0.6 * (ar[i - 1] - 5) + gauss());
  const fit = MD.fitArima(ar, 1, { p: 1, d: 0, q: 0, P: 0, D: 0, Q: 0, constant: true });
  ok(fit, 'ARIMA(1,0,0) fits');
  close(fit.coef.phi[0], 0.6, 0.12, 'AR(1) coefficient recovered');
  close(fit.mu, 5, 0.5, 'ARIMA mean recovered');
  const f = fit.forecast(10);
  ok(f.mean.every(isFinite), 'ARIMA forecasts are finite');
  // An AR(1) forecast decays geometrically towards its own estimated mean.
  let monotone = true;
  for (let i = 1; i < 10; i++) {
    if (Math.abs(f.mean[i] - fit.mu) > Math.abs(f.mean[i - 1] - fit.mu) + 1e-9) monotone = false;
  }
  ok(monotone, 'AR(1) forecast reverts monotonically towards its estimated mean',
    f.mean.map((v) => v.toFixed(2)).join(' '));
  ok(Math.abs(f.mean[9] - fit.mu) < 0.25 * Math.abs(f.mean[0] - fit.mu) + 1e-9,
    'AR(1) forecast has largely converged by h=10');
  ok(f.sd[9] > f.sd[0], 'ARIMA intervals widen with horizon');

  // Residuals of a correctly specified model should look like white noise
  const lb = ST.ljungBox(fit.resid.slice(5), 10, 1);
  ok(lb.p > 0.01, 'ARIMA residuals pass Ljung-Box', 'p=' + lb.p.toFixed(3));
}

// ARIMA with differencing reproduces a random-walk-with-drift forecast
{
  const wd = [0];
  for (let i = 1; i < 200; i++) wd.push(wd[i - 1] + 2 + gauss());
  const fit = MD.fitArima(wd, 1, { p: 0, d: 1, q: 0, P: 0, D: 0, Q: 0, constant: true });
  ok(fit, 'ARIMA(0,1,0) with drift fits');
  const f = fit.forecast(5);
  close(f.mean[0] - wd[199], 2, 0.4, 'drift of about 2 per period');
  close(f.mean[4] - f.mean[0], 8, 1.0, 'drift compounds over the horizon');
}

// Seasonal ARIMA runs end to end
{
  const m = 12;
  const sy = mkSeasonal(120, m, 500, 2, 60, 8);
  const fit = MD.fitArima(sy, m, { p: 1, d: 0, q: 0, P: 1, D: 1, Q: 0, constant: false });
  ok(fit, 'seasonal ARIMA fits');
  if (fit) {
    const f = fit.forecast(12);
    ok(f.mean.every(isFinite), 'seasonal ARIMA forecasts are finite');
    const truth = [];
    for (let i = 120; i < 132; i++) truth.push(500 + 2 * i + 60 * Math.sin(2 * Math.PI * (i % m) / m));
    const mape = N.mean(f.mean.map((v, i) => Math.abs(v - truth[i]) / Math.abs(truth[i]))) * 100;
    ok(mape < 8, 'seasonal ARIMA forecast within 8% of the truth', 'MAPE=' + mape.toFixed(2) + '%');
  }
}

// auto.arima end to end
{
  const ar = [0];
  for (let i = 1; i < 200; i++) ar.push(10 + 0.55 * (ar[i - 1] - 10) + gauss());
  const auto = MD.autoArima(ar, 1, {});
  ok(auto, 'auto ARIMA returns a model');
  ok(auto.order.d === 0, 'auto ARIMA leaves a stationary series undifferenced', 'd=' + auto.order.d);
  ok(auto.order.p + auto.order.q <= 4, 'auto ARIMA keeps the order small', auto.spec);
}

// Theta — classic fixes theta at 2, the optimised form estimates it
{
  const lin = []; for (let i = 0; i < 60; i++) lin.push(50 + 1.2 * i + gauss());
  const classic = MD.fitTheta(lin, 1, { optimised: false });
  const opt = MD.fitTheta(lin, 1);
  ok(classic && opt, 'both Theta variants fit');
  const fc = classic.forecast(8).mean, fo = opt.forecast(8).mean;
  ok(fc[7] > fc[0] && fo[7] > fo[0], 'Theta extrapolates an upward drift');
  close((fc[7] - fc[0]) / 7, 0.6, 0.45, 'classic Theta drifts at about half the OLS slope');
  // The whole point of optimising theta: the drift is no longer pinned to half.
  const truth = [];
  for (let i = 60; i < 68; i++) truth.push(50 + 1.2 * i);
  const errC = N.mean(fc.map((v, i) => Math.abs(v - truth[i])));
  const errO = N.mean(fo.map((v, i) => Math.abs(v - truth[i])));
  ok(errO < errC, 'optimised Theta tracks a clean trend better than classic',
    'optimised ' + errO.toFixed(2) + ' vs classic ' + errC.toFixed(2));
  ok(opt.spec === 'Theta(opt)' && classic.spec === 'Theta', 'the two variants are labelled distinctly');
}

// Bagged ETS
{
  const m = 12;
  const by = mkSeasonal(72, m, 900, 1.2, 90, 12);
  const bag = MD.fitBaggedETS(by, m, { nSim: 12 });
  ok(bag, 'bagged ETS fits');
  if (bag) {
    const f = bag.forecast(12);
    ok(f.mean.every(isFinite), 'bagged forecasts are finite');
    ok(f.sd.every((v) => v > 0) && f.sd[11] >= f.sd[0], 'bagged intervals widen with horizon');
    ok(/Bagged/.test(bag.spec), 'bagged model is labelled');
  }
}

// Combination weights
{
  // Two members: one accurate, one poor. Optimal weighting must favour the good one,
  // and the shrunk default must sit between optimal and equal.
  const good = [], bad = [];
  for (let i = 0; i < 40; i++) { good.push(gauss() * 0.5); bad.push(gauss() * 4); }
  const eq = SEL.combinationWeights([good, bad], 'equal');
  const opt = SEL.combinationWeights([good, bad], 'optimal');
  const shr = SEL.combinationWeights([good, bad]);
  close(eq[0], 0.5, 1e-9, 'equal weighting is equal');
  ok(opt[0] > 0.8, 'optimal weighting favours the accurate member', opt.map((v) => v.toFixed(2)).join(','));
  ok(shr[0] > eq[0] && shr[0] < opt[0], 'the default shrinks optimal towards equal', shr[0].toFixed(3));
  ok(Math.abs(N.sum(shr) - 1) < 1e-9 && shr.every((v) => v >= 0), 'weights form a valid simplex');
}

// Regression models
{
  const m = 4;
  const sy = mkSeasonal(48, m, 100, 2, 15, 1);
  const lm = MD.fitTSLM(sy, m);
  ok(lm, 'TSLM fits');
  const f = lm.forecast(4);
  ok(f.mean.every(isFinite) && f.sd.every((v) => v > 0), 'TSLM produces finite forecasts with positive standard errors');
  const har = MD.fitHarmonic(sy, m);
  ok(har, 'harmonic regression fits');
  ok(har.forecast(4).mean.every(isFinite), 'harmonic forecasts are finite');
}

// STL hybrids
{
  const m = 12;
  const sy = mkSeasonal(96, m, 300, 1, 40, 4);
  const se = MD.fitSTLHybrid(sy, m, 'ets');
  const sa = MD.fitSTLHybrid(sy, m, 'arima');
  ok(se, 'STL+ETS fits');
  ok(sa, 'STL+ARIMA fits');
  ok(se.forecast(12).mean.every(isFinite), 'STL+ETS forecasts are finite');
  ok(sa.forecast(12).mean.every(isFinite), 'STL+ARIMA forecasts are finite');
}

// Intermittent demand
{
  const inter = [];
  for (let i = 0; i < 80; i++) inter.push(rand() < 0.3 ? Math.round(5 + 3 * Math.abs(gauss())) : 0);
  const pat = ST.demandPattern(inter);
  ok(pat.intermittent, 'intermittent pattern detected', pat.pattern + ' ADI=' + pat.adi.toFixed(2));
  const cr = MD.fitCroston(inter, 'croston');
  const sba = MD.fitCroston(inter, 'sba');
  const tsb = MD.fitCroston(inter, 'tsb');
  ok(cr && sba && tsb, 'Croston, SBA and TSB all fit');
  const rate = cr.forecast(4).mean[0];
  const truth = 0.3 * N.mean(inter.filter((v) => v > 0));
  ok(Math.abs(rate - truth) / truth < 0.5, 'Croston rate is in the right ballpark',
    'got ' + rate.toFixed(2) + ' vs ' + truth.toFixed(2));
  ok(sba.forecast(1).mean[0] < cr.forecast(1).mean[0], 'SBA applies a downward bias correction');
}

/* ------------------------------------------------- calibration properties */
section('Calibration (Monte Carlo)');
{
  function stream(seed) {
    const r = N.rng(seed);
    return () => { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  }
  const seas = [0.86, 0.82, 0.95, 1.00, 1.04, 1.02, 0.94, 0.92, 1.03, 1.09, 1.24, 1.42];
  function clean(seed, multiplicative) {
    const g = stream(seed), out = [];
    for (let i = 0; i < 60; i++) {
      out.push(multiplicative
        ? 4200 * Math.pow(1.009, i) * seas[i % 12] * (1 + 0.045 * g())
        : 4200 + 40 * i + 600 * (seas[i % 12] - 1) + 180 * g());
    }
    return out;
  }

  // Outlier screening must not cry wolf on clean data. Noise proportional to
  // the level used to trip this badly before the screen moved to a relative scale.
  [true, false].forEach(function (mult) {
    let extreme = 0;
    const T = 150;
    for (let t = 0; t < T; t++) extreme += ST.outliers(clean(4000 + t, mult), 12).hits.filter((h) => h.severity === 'extreme').length;
    ok(extreme / T < 0.5, 'clean ' + (mult ? 'multiplicative' : 'additive') + '-noise series average < 0.5 false extreme outliers',
      (extreme / T).toFixed(2) + ' per series');
  });
  // ...and it must still find a real one.
  let found = 0;
  for (let t = 0; t < 100; t++) {
    const y = clean(4500 + t, true);
    y[35] *= 1.5;
    if (ST.outliers(y, 12).hits.some((h) => h.index === 35)) found++;
  }
  ok(found >= 90, 'a 50% spike is detected in at least 90% of runs', found + '/100');

  // STL must not overfit the cycle-subseries when cycles are few: a remainder
  // whose sd greatly exceeds its MAD is the signature of that failure.
  let ratio = 0;
  for (let t = 0; t < 60; t++) {
    const r = ST.stl(clean(4800 + t, false), 12).remainder;
    ratio += N.sd(r) / N.mad(r);
  }
  ok(ratio / 60 < 1.25, 'STL remainder is well behaved (sd/MAD near 1)', (ratio / 60).toFixed(2));

  // Differencing: integrated processes get differenced, stationary ones do not.
  function share(gen, n) {
    let c = 0; const T = 120;
    for (let t = 0; t < T; t++) c += ST.ndiffs(gen(5000 + t, n), 2) >= 1 ? 1 : 0;
    return c / T;
  }
  const rwGen = (seed, n) => { const g = stream(seed), a = [0]; for (let i = 1; i < n; i++) a.push(a[i - 1] + g()); return a; };
  const arGen = (phi) => (seed, n) => { const g = stream(seed), a = [0]; for (let i = 1; i < n; i++) a.push(phi * a[i - 1] + g()); return a; };
  const wnGen = (seed, n) => { const g = stream(seed), a = []; for (let i = 0; i < n; i++) a.push(g()); return a; };
  ok(share(rwGen, 120) > 0.9, 'random walk is differenced in > 90% of runs', (100 * share(rwGen, 120)).toFixed(0) + '%');
  ok(share(rwGen, 30) > 0.75, 'short random walk is still differenced in > 75% of runs', (100 * share(rwGen, 30)).toFixed(0) + '%');
  ok(share(arGen(0.55), 120) < 0.10, 'stationary AR(1) is left alone in > 90% of runs', (100 * share(arGen(0.55), 120)).toFixed(0) + '%');
  ok(share(wnGen, 120) < 0.05, 'white noise is never differenced', (100 * share(wnGen, 120)).toFixed(0) + '%');
}

/* ------------------------------------------- label vs number disambiguation */
section('Labels must never be read as numbers');
{
  // Every one of these used to coerce to a number, which let a header row pass
  // as data and broke table detection outright.
  [['FY15 Q1'], ['Q3 2021'], ['Jan 2020'], ['H1 2020'], ['Mar-24'], ['W05 2020'],
    ['2019-01'], ['Period 3'], ['Total'], ['n/a']].forEach(function (c) {
    ok(DATA.toNumber(c[0]) === null, 'label "' + c[0] + '" is not a number', String(DATA.toNumber(c[0])));
  });
  // ...while real numbers still parse
  [['1,234.56', 1234.56], ['1.234,56', 1234.56], ['1 234,56', 1234.56], ['(1,200)', -1200],
    ['$1,000', 1000], ['12%', 0.12], ['1.234.567', 1234567], ['-3.5', -3.5], ['.5', 0.5],
    ['1.2e3', 1200], ['2020', 2020]].forEach(function (c) {
    ok(DATA.toNumber(c[0]) === c[1], 'number "' + c[0] + '" parses', String(DATA.toNumber(c[0])));
  });

  // Table-wide decimal convention
  ok(DATA.detectDecimalMark(['1.200', '2.450', '1.234,56', '980']) === ',', 'European convention detected');
  ok(DATA.detectDecimalMark(['1,200', '2,450', '1,234.56', '980']) === '.', 'US convention detected');
  ok(DATA.toNumber('1.200', ',') === 1200, 'ambiguous value follows the table convention');
  ok(DATA.toNumber('1.200', '.') === 1.2, 'ambiguous value follows the other convention');

  // Fiscal-year and half-year headers
  ok(DATA.parsePeriod('FY15 Q1').kind === 'quarter', 'FY-quarter header');
  ok(DATA.parsePeriod('Q1 FY18').kind === 'quarter', 'quarter-FY header');
  ok(DATA.parsePeriod('H1 2020').kind === 'half', 'half-year header');
  ok(DATA.parsePeriod('1H20').kind === 'half', 'compact half-year header');

  const fy = DATA.interpret(DATA.parseDelimited(
    'Segment,' + N.range(0, 12).map((i) => 'FY' + (18 + Math.floor(i / 4)) + ' Q' + (i % 4 + 1)).join(',') + '\n' +
    'Construction,' + N.range(0, 12).map((i) => 3000 + i * 40 + (i % 4 === 3 ? 900 : 0)).join(',')));
  ok(fy.freq.m === 4 && fy.freq.unit === 'quarter', 'a table of FY quarters reads as quarterly', fy.freq.name);
  ok(fy.series.length === 1 && fy.periods.length === 12, 'FY table shape recovered');
}

/* --------------------------------------------- seasonal period from data */
section('Seasonal period recovered from the values');
{
  function stream(seed) {
    const r = N.rng(seed);
    return () => { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  }
  const Q = [0.86, 0.94, 0.96, 1.24];
  const MO = [0.93, 0.88, 1.02, 0.99, 1.05, 1.08, 0.82, 0.74, 1.06, 1.10, 1.12, 1.21];
  const build = {
    quarterly: (g, n) => { const y = []; for (let i = 0; i < n; i++) y.push(3200 * Math.pow(1.012, i) * Q[i % 4] * (1 + 0.035 * g())); return y; },
    monthly: (g, n) => { const y = []; for (let i = 0; i < n; i++) y.push(880 * MO[i % 12] * (1 + 0.04 * g())); return y; },
    weekly: (g, n) => { const s = [1.1, 1.05, 1.0, 1.02, 1.15, 0.7, 0.6]; const y = []; for (let i = 0; i < n; i++) y.push(500 + 2 * i + 500 * (s[i % 7] - 1) + 15 * g()); return y; },
    none: (g, n) => { const y = []; for (let i = 0; i < n; i++) y.push(100 + 0.5 * i + 8 * g()); return y; }
  };
  function rate(kind, n, want) {
    let hit = 0; const T = 40;
    for (let t = 0; t < T; t++) {
      const d = ST.detectPeriod(build[kind](stream(6000 + t * 11), n));
      if (want === null ? !d : (d && d.m === want)) hit++;
    }
    return hit / T;
  }
  ok(rate('quarterly', 48, 4) >= 0.95, 'quarterly period found in unlabelled values', (100 * rate('quarterly', 48, 4)) + '%');
  ok(rate('monthly', 72, 12) >= 0.95, 'monthly period found in unlabelled values', (100 * rate('monthly', 72, 12)) + '%');
  ok(rate('weekly', 70, 7) >= 0.95, 'weekly period found in unlabelled values', (100 * rate('weekly', 70, 7)) + '%');
  ok(rate('none', 60, null) >= 0.80, 'no period invented for a trend with noise', (100 * rate('none', 60, null)) + '%');
  ok(ST.detectPeriod([1, 2, 3, 4, 5]) === null, 'too-short series returns nothing');
}

/* ------------------------------------------------- hierarchy & reconciliation */
section('Hierarchical reconciliation');
{
  function stream(seed) {
    const r = N.rng(seed);
    return () => { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  }
  const g = stream(4242);
  const nP = 48, K = 4;
  const base = [3000, 1800, 900, 2400], gr = [0.010, 0.016, 0.004, 0.008];
  const segs = [[], [], [], []], tot = [];
  for (let t = 0; t < nP; t++) {
    let s = 0;
    for (let k = 0; k < K; k++) { const v = base[k] * Math.pow(1 + gr[k], t) * (1 + 0.05 * g()); segs[k].push(v); s += v; }
    tot.push(s);
  }
  const series = [{ id: 'T', name: 'Group', values: tot }]
    .concat(segs.map((v, i) => ({ id: 'S' + i, name: 'Seg' + i, values: v })));

  const det = HIER.detect(series);
  ok(det && det.total.name === 'Group', 'the total is identified numerically, not by its name');
  ok(det && det.children.length === 4, 'all four components attached to the total');
  ok(det && det.exact, 'an exact total is reported as exact');

  // Order must not matter, and a set with no total must not be forced into one.
  const shuffled = [series[3], series[0], series[4], series[1], series[2]];
  ok(HIER.detect(shuffled) && HIER.detect(shuffled).total.name === 'Group', 'detection is order-independent');
  ok(HIER.detect(segs.map((v, i) => ({ id: 'x' + i, name: 'Seg' + i, values: v }))) === null,
    'a set with no total is not forced into a hierarchy');

  // Summing matrix
  const S = HIER.summingMatrix(3);
  ok(S.length === 4 && S[0].join(',') === '1,1,1' && S[1].join(',') === '1,0,0', 'summing matrix shape');

  // Reconciliation must make the hierarchy add up, exactly.
  const h = 6;
  const rows = [[], [], [], [], []];
  for (let t = 0; t < h; t++) {
    let s = 0;
    for (let k = 0; k < K; k++) { const v = base[k] * Math.pow(1 + gr[k], nP + t) * (1 + 0.04 * g()); rows[k + 1].push(v); s += v; }
    rows[0].push(s * 1.03);            // deliberately incoherent total
  }
  const resid = [[], [], [], [], []];
  for (let t = 0; t < nP; t++) {
    resid[0].push(tot[t] * 0.02 * g());
    for (let k = 0; k < K; k++) resid[k + 1].push(segs[k][t] * 0.05 * g());
  }
  ok(HIER.coherenceError(rows) > 0.02, 'the base forecasts really are incoherent',
    (100 * HIER.coherenceError(rows)).toFixed(2) + '%');
  ['ols', 'wls', 'mint'].forEach(function (meth) {
    const rec = HIER.reconcile(rows, resid, meth);
    ok(rec, meth + ' reconciliation returns a result');
    ok(rec && HIER.coherenceError(rec.reconciled) < 1e-9,
      meth + ' makes the components sum to the total',
      rec ? String(HIER.coherenceError(rec.reconciled)) : 'none');
  });
  const mint = HIER.reconcile(rows, resid, 'mint');
  ok(mint.method === 'mint' && mint.lambda >= 0 && mint.lambda <= 1,
    'MinT reports a shrinkage intensity in [0,1]', String(mint.lambda));
  // Reconciliation is a projection: applying it twice changes nothing further.
  const twice = HIER.reconcile(mint.reconciled, resid, 'mint');
  let drift = 0;
  for (let i = 0; i < mint.reconciled.length; i++) {
    for (let t = 0; t < h; t++) drift = Math.max(drift, Math.abs(twice.reconciled[i][t] - mint.reconciled[i][t]) / Math.abs(mint.reconciled[i][t]));
  }
  ok(drift < 1e-9, 'reconciliation is idempotent, as a projection must be', String(drift));
  // Degenerate covariance must fall back rather than throw.
  const flat = [[], [], [], [], []].map(() => N.rep(0, 20));
  const fb = HIER.reconcile(rows, flat, 'mint');
  ok(fb && HIER.coherenceError(fb.reconciled) < 1e-9, 'a degenerate covariance falls back safely');
}

/* --------------------------------------------------- multiple seasonality */
section('Multiple seasonality');
{
  function stream(seed) {
    const r = N.rng(seed);
    return () => { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  }
  const g = stream(515);
  const wk = [1.12, 1.06, 1.00, 1.03, 1.18, 0.70, 0.60];
  const n = 420, y = [];
  for (let i = 0; i < n; i++) y.push(1000 + 0.5 * i + 1000 * (wk[i % 7] - 1) + 300 * Math.sin(2 * Math.PI * i / 30) + 25 * g());

  const dec = ST.mstl(y, [7, 30]);
  ok(dec && dec.periods.join(',') === '7,30', 'MSTL holds both periods');
  ok(dec.strengths.every((v) => v > 0.5), 'both seasonal components are strong',
    dec.strengths.map((v) => v.toFixed(2)).join(','));
  let sumErr = 0;
  for (let i = 0; i < n; i++) sumErr = Math.max(sumErr, Math.abs(dec.trend[i] + dec.seasonal[i] + dec.remainder[i] - y[i]));
  ok(sumErr < 1e-8, 'MSTL components reconstruct the series', String(sumErr));

  ok(ST.detectPeriods(y, 2).join(',') === '7,30', 'two distinct periods are found in the values');
  // A nested pair cannot be separated, and must not be reported as two.
  const nested = [];
  for (let i = 0; i < n; i++) nested.push(1000 + 1000 * (wk[i % 7] - 1) + 300 * Math.sin(2 * Math.PI * i / 28) + 25 * g());
  ok(ST.detectPeriods(nested, 2).length === 1, 'a nested pair (7 inside 28) is reported as one period');

  const fit = MD.fitMSTL(y, [7, 30], 'ets');
  ok(fit, 'MSTL + ETS fits');
  if (fit) {
    const f = fit.forecast(21);
    ok(f.mean.every(isFinite), 'MSTL forecasts are finite');
    // The weekly rhythm must survive into the forecast.
    const byDow = [];
    for (let d = 0; d < 7; d++) { const a = []; for (let i = d; i < 21; i += 7) a.push(f.mean[i]); byDow.push(N.mean(a)); }
    const spread = (N.max(byDow) - N.min(byDow)) / N.mean(byDow);
    ok(spread > 0.2, 'the weekly shape is carried into the forecast', (100 * spread).toFixed(1) + '%');
  }
  ok(MD.fitMSTL(y, [7], 'ets') === null, 'MSTL needs at least two usable periods');
  ok(DATA.seasonalPeriodsFor({ unit: 'day' }, 800).join(',') === '7,365', 'daily data offers weekly and yearly');
  ok(DATA.seasonalPeriodsFor({ unit: 'day' }, 200).join(',') === '7', 'a short daily history drops the yearly cycle');
  ok(DATA.seasonalPeriodsFor({ unit: 'hour' }, 900).join(',') === '24,168', 'hourly data offers daily and weekly');
}

/* ------------------------------------------------- global cross-series model */
section('Gradient boosting and global learning');
{
  function stream(seed) {
    const r = N.rng(seed);
    return () => { let u = 0, v = 0; while (u === 0) u = r(); while (v === 0) v = r(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
  }
  // The booster must recover a known non-linear function.
  {
    const r = N.rng(202), g = stream(203);
    const X = [], yv = [];
    for (let i = 0; i < 1600; i++) {
      const a = r() * 4 - 2, b = r() * 4 - 2, c = r() < 0.5 ? 0 : 1;
      const row = [a, b, c];
      for (let k = 0; k < 4; k++) row.push(r() * 10 - 5);   // pure noise features
      X.push(row);
      yv.push(Math.sin(a * 1.6) * 3 + (c ? 2.5 * b : -1.2 * b) + 0.3 * g());
    }
    const model = globalThis.GBM.train(X.slice(0, 1300), yv.slice(0, 1300));
    ok(model, 'GBM trains');
    const pred = model.predict(X.slice(1300));
    const act = yv.slice(1300);
    const rmse = Math.sqrt(N.mean(pred.map((v, i) => (v - act[i]) * (v - act[i]))));
    const nullRmse = Math.sqrt(N.mean(act.map((v) => (v - N.mean(yv.slice(0, 1300))) ** 2)));
    ok(rmse < 0.35 * nullRmse, 'GBM recovers a non-linear signal', 'RMSE ' + rmse.toFixed(3) + ' vs null ' + nullRmse.toFixed(3));
    ok(model.nTrees > 0 && model.nTrees <= 200, 'early stopping keeps the ensemble bounded', String(model.nTrees));
    const imp = model.featureImportance;
    const topThree = imp.map((v, i) => [i, v]).sort((a, b) => b[1] - a[1]).slice(0, 3).map((x) => x[0]);
    ok(topThree.filter((i) => i < 3).length >= 2, 'the real features dominate the importance', topThree.join(','));
    ok(globalThis.GBM.train([[1], [2]], [1, 2]) === null, 'GBM refuses a sample too small to learn from');
  }

  // A panel with one shared seasonal shape.
  const SHAPE = [0.74, 0.79, 0.96, 1.03, 1.11, 1.19, 0.86, 0.71, 1.06, 1.17, 1.32, 1.12];
  function buildPanel(seed, nSeries, n) {
    const g = stream(seed), out = [];
    for (let s = 0; s < nSeries; s++) {
      const level = 150 + 1800 * Math.abs(g()), amp = 0.6 + 0.8 * Math.abs(g());
      const y = [];
      for (let t = 0; t < n; t++) {
        const seas = 1 + (SHAPE[t % 12] - 1) * amp;
        y.push(Math.max(1, level * Math.pow(1.004, t) * seas * (1 + 0.07 * g())));
      }
      out.push(y);
    }
    return out;
  }

  const panel = buildPanel(909, 24, 48);
  const gm = MD.fitGlobalGBM(panel, 0, 12, { maxHorizon: 12 });
  ok(gm, 'the global model fits a panel');
  if (gm) {
    ok(gm.panelSize === 24, 'it reports how many series it pooled', String(gm.panelSize));
    const f = gm.forecast(12);
    ok(f.mean.every(isFinite), 'global forecasts are finite');
    ok(f.mean.every((v) => v > 0 && v < 20 * N.max(panel[0])), 'global forecasts stay in a plausible range',
      N.max(f.mean).toExponential(2) + ' vs history max ' + N.max(panel[0]).toFixed(0));
    // The shared seasonal shape must come through.
    const byMonth = [];
    for (let mo = 0; mo < 12; mo++) { const a = []; for (let i = mo; i < 12; i += 12) a.push(f.mean[i]); byMonth.push(N.mean(a)); }
    const spread = (N.max(byMonth) - N.min(byMonth)) / N.mean(byMonth);
    ok(spread > 0.15, 'the pooled seasonal shape reaches the forecast', (100 * spread).toFixed(0) + '%');
  }
  // The neural learner is implemented and exercised, but measured worse than the
  // booster on panels of this size and is not in the default roster. See README.
  {
    const nn = MD.fitGlobalGBM(panel, 0, 12, { maxHorizon: 12, learner: 'mlp', mlp: { epochs: 40 } });
    ok(nn, 'the neural global learner fits');
    if (nn) {
      ok(nn.spec === 'NN-global' && nn.learner === 'mlp', 'it identifies itself distinctly', nn.spec);
      const f = nn.forecast(12);
      ok(f.mean.every(isFinite), 'neural forecasts are finite');
      ok(f.mean.every((v) => v > 0 && v < 20 * N.max(panel[0])), 'neural forecasts stay in a plausible range');
    }
    const raw = globalThis.MLP.train([[1, 2], [2, 3]], [1, 2]);
    ok(raw === null, 'the network refuses a sample too small to train on');
  }

  ok(MD.fitGlobalGBM(buildPanel(4, 2, 48), 0, 12, {}) === null, 'too few series: no global model');
  ok(MD.fitGlobalGBM(buildPanel(4, 24, 16), 0, 12, {}) === null, 'histories too short: no global model');

  // Regression guard for a bug chain that produced forecasts 10^5 times too large.
  // A model presenting on the Box-Cox scale must carry a Box-Cox-scale sigma2:
  // left raw it is fed into the back-transform bias correction as if it were a
  // log-scale variance, and the forecast explodes.
  (async function () {
    const pnl = buildPanel(717, 20, 60);
    for (let k = 0; k < 4; k++) {
      const run = await SEL.run(pnl[k], 12, {
        horizon: 12, transform: 'auto', panel: { series: pnl, targetIndex: k }
      });
      const histMax = N.max(pnl[k]), histMin = N.min(pnl[k]);
      ok(run.forecast.mean.every((v) => isFinite(v) && v > histMin / 20 && v < histMax * 5),
        'series ' + k + ': the panel-enabled forecast stays plausible',
        'max ' + N.max(run.forecast.mean).toExponential(2) + ' vs history max ' + histMax.toFixed(0));
      ok(run.lambda === null || (run.lambda >= 0 && run.lambda <= 2),
        'series ' + k + ': lambda avoids the negative range where the back-transform has an asymptote',
        String(run.lambda));
      const g2 = run.results.find((r) => r.id === 'global_gbm');
      if (g2 && run.lambda !== null) {
        ok(g2.model.sigma2 < 10 * N.variance(run.yModel) + 1e-6,
          'series ' + k + ': the global model reports sigma2 on the modelling scale',
          g2.model.sigma2.toExponential(2) + ' vs series variance ' + N.variance(run.yModel).toExponential(2));
      }
    }
  })();

  // The plausibility guard itself
  {
    const hist = [100, 110, 105, 120, 115];
    const bands = { mean: [118, 1e9, -1e9, NaN], levels: { 95: { lower: [100, -1e12], upper: [130, 1e12] } } };
    const res = SEL.enforcePlausible(bands, hist, true);
    ok(res.clamped >= 5, 'implausible values are caught', String(res.clamped));
    ok(bands.mean.every(isFinite), 'nothing non-finite survives');
    ok(N.max(bands.mean) < 1e6 && N.min(bands.mean) >= 0, 'values are pulled into a sane envelope',
      bands.mean.join(','));
    const clean = { mean: [118, 121], levels: { 95: { lower: [110, 112], upper: [126, 130] } } };
    ok(SEL.enforcePlausible(clean, hist, true).clamped === 0, 'a sane forecast is left untouched');
    ok(clean.mean[0] === 118, 'and its values are unchanged');
  }
}

/* --------------------------------------------------------------- metrics */
section('Accuracy metrics and cross-validation');
{
  const actual = [10, 20, 30], pred = [12, 18, 33];
  const sc = SEL.scaleFactor([1, 2, 3, 4, 5, 6], 1);
  close(sc.value, 1, 1e-12, 'scale factor of a unit ramp');
  const mm = SEL.errorMetrics(actual, pred, sc.value);
  close(mm.mae, (2 + 2 + 3) / 3, 1e-12, 'MAE');
  close(mm.rmse, Math.sqrt((4 + 4 + 9) / 3), 1e-12, 'RMSE');
  close(mm.me, (-2 + 2 - 3) / 3, 1e-12, 'ME');
  close(mm.mape, 100 * ((2 / 10) + (2 / 20) + (3 / 30)) / 3, 1e-10, 'MAPE');
  close(mm.mase, mm.mae / 1, 1e-12, 'MASE');

  const plan = SEL.cvPlan(60, 12, 6, {});
  ok(plan.feasible && plan.folds.length >= 3, 'CV plan produces several folds', 'folds=' + plan.folds.length);
  ok(plan.folds.every((f) => f.origin >= plan.minTrain && f.origin + f.h <= 60), 'CV folds stay inside the series');
  const tiny = SEL.cvPlan(9, 1, 3, {});
  ok(!tiny.feasible || tiny.folds.length >= 1, 'CV plan degrades gracefully on a short series');

  close(SEL.coverage([1, 2, 3, 4], [0, 0, 0, 10], [2, 3, 4, 20]), 0.75, 1e-12, 'interval coverage');
}

/* -------------------------------------------------------------- pipeline */
section('End-to-end pipeline');

(async function () {
  // 1. Seasonal series with trend
  {
    const m = 12;
    const y = mkSeasonal(96, m, 400, 2, 50, 6);
    const run = await SEL.run(y, m, { horizon: 12, transform: 'none' });
    ok(run.winner, 'pipeline selects a winner', run.winner && run.winner.model.name);
    ok(run.results.length >= 8, 'many methods evaluated', 'n=' + run.results.length);
    ok(run.forecast.mean.length === 12, 'forecast has the requested horizon');
    ok(run.forecast.mean.every(isFinite), 'forecast values are finite');
    ok(run.forecast.levels[95].lower.every((v, i) => v <= run.forecast.mean[i] + 1e-9), '95% lower bound sits below the mean');
    ok(run.forecast.levels[95].upper.every((v, i) => v >= run.forecast.mean[i] - 1e-9), '95% upper bound sits above the mean');
    ok(run.forecast.levels[95].upper.every((v, i) => v >= run.forecast.levels[80].upper[i] - 1e-9),
      '95% band is wider than the 80% band');
    // The chosen method should beat the seasonal naive benchmark
    const snaive = run.results.find((r) => r.id === 'snaive');
    if (snaive && snaive.cv && run.winner.cv) {
      ok(run.winner.cv.mase <= snaive.cv.mase + 1e-9, 'winner is no worse than seasonal naive out of sample',
        run.winner.cv.mase.toFixed(3) + ' vs ' + snaive.cv.mase.toFixed(3));
    }
    // Forecast should continue the seasonal shape
    const truth = [];
    for (let i = 96; i < 108; i++) truth.push(400 + 2 * i + 50 * Math.sin(2 * Math.PI * (i % m) / m));
    const mape = N.mean(run.forecast.mean.map((v, i) => Math.abs(v - truth[i]) / truth[i])) * 100;
    ok(mape < 10, 'end-to-end seasonal forecast is within 10% of the truth', 'MAPE=' + mape.toFixed(2) + '%');
  }

  // 2. Short non-seasonal series (the 10-period floor the brief calls for)
  {
    const y = [12, 14, 13, 16, 18, 17, 20, 22, 21, 24];
    const run = await SEL.run(y, 1, { horizon: 5, transform: 'none' });
    ok(run.winner, 'pipeline handles a 10-point series');
    ok(run.forecast.mean.length === 5 && run.forecast.mean.every(isFinite), 'short-series forecast is finite');
    ok(run.forecast.mean[4] > run.forecast.mean[0] - 1e-9, 'short upward series keeps rising');
  }

  // 3. Pure random walk — the naive family should be competitive
  {
    const y = [100];
    for (let i = 1; i < 80; i++) y.push(y[i - 1] + 2 * gauss());
    const run = await SEL.run(y, 1, { horizon: 8, transform: 'none' });
    ok(run.winner, 'pipeline handles a random walk', run.winner.model.name);
    const naive = run.results.find((r) => r.id === 'naive');
    ok(naive && naive.cv && run.winner.cv && run.winner.cv.mase <= naive.cv.mase * 1.15,
      'random walk: winner is close to or better than naive');
  }

  // 4. Intermittent demand
  {
    const y = [];
    for (let i = 0; i < 60; i++) y.push(rand() < 0.25 ? Math.round(4 + 4 * rand()) : 0);
    const run = await SEL.run(y, 1, { horizon: 6, transform: 'none' });
    ok(run.winner, 'pipeline handles intermittent demand', run.winner.model.name);
    ok(run.forecast.mean.every((v) => v >= 0), 'intermittent forecasts are non-negative');
    ok(run.results.some((r) => r.group === 'Intermittent'), 'intermittent methods were considered');
  }

  // 5. Exponential growth with the automatic transform
  {
    const y = [];
    for (let i = 0; i < 60; i++) y.push(100 * Math.exp(0.04 * i) * (1 + 0.05 * gauss()));
    const run = await SEL.run(y, 1, { horizon: 6, transform: 'auto' });
    ok(run.winner, 'pipeline handles exponential growth');
    ok(run.forecast.mean.every((v) => v > 0), 'forecasts stay positive');
    ok(run.forecast.mean[5] > run.forecast.mean[0], 'growth continues');
    const truth = 100 * Math.exp(0.04 * 65);
    ok(Math.abs(run.forecast.mean[5] - truth) / truth < 0.30,
      'exponential extrapolation is within 30% at h=6', 'got ' + run.forecast.mean[5].toFixed(0) + ' vs ' + truth.toFixed(0));

    // The transform is a property of the fallback path only. A run the
    // meta-learner drives is untransformed by design — it was trained on
    // untransformed series — so both behaviours are pinned here, or a
    // regression in either would hide behind the other.
    if (FF.available()) {
      ok(run.lambda === null, 'a meta-learner run is untransformed', 'lambda=' + run.lambda);
      ok(run.winner.id === 'fforma', 'the meta-learner drives a series long enough for it', run.winner.id);
    }
    const local = await SEL.run(y, 1, { horizon: 6, transform: 'auto', noFforma: true });
    ok(local.lambda !== null, 'without the meta-learner the automatic transform engages on exponential data',
      'lambda=' + local.lambda);

    // Accuracy is reported on the original scale, never the transformed one.
    const w = local.winner;
    ok(w.inSample && w.inSample.rmse > 1,
      'in-sample RMSE is on the original scale, not the log scale', w.inSample ? String(w.inSample.rmse) : 'none');
    ok(!w.cv || (w.cv.mape == null || w.cv.mape > 0.5),
      'cross-validated MAPE is on the original scale', w.cv ? String(w.cv.mape) : 'none');
  }

  // 7b. Unlabelled seasonal data must still forecast seasonally.
  //     This is the regression guard for the flat-line failure: with no calendar
  //     in the headers the period used to fall back to 1, which disqualified
  //     every seasonal method and produced a straight line for any dataset.
  {
    const Q = [0.86, 0.94, 0.96, 1.24];
    const y = [];
    for (let i = 0; i < 48; i++) y.push(3200 * Math.pow(1.012, i) * Q[i % 4] * (1 + 0.035 * gauss()));
    const run = await SEL.run(y, 1, { horizon: 8, transform: 'auto' });   // m = 1 on purpose
    ok(run.periodFromData && run.periodFromData.m === 4,
      'the engine recovers the period when the caller passes m = 1',
      run.periodFromData ? String(run.periodFromData.m) : 'none');
    const f = run.forecast.mean;
    const spread = (Math.max.apply(null, f) - Math.min.apply(null, f)) / N.mean(f);
    ok(spread > 0.15, 'the forecast repeats the seasonal shape rather than running flat',
      'spread ' + (100 * spread).toFixed(1) + '%');
    // and it should track the truth
    const truth = [];
    for (let i = 48; i < 56; i++) truth.push(3200 * Math.pow(1.012, i) * Q[i % 4]);
    const mape = 100 * N.mean(f.map((v, i) => Math.abs(v - truth[i]) / truth[i]));
    ok(mape < 12, 'unlabelled seasonal forecast is within 12% of the truth', 'MAPE=' + mape.toFixed(1) + '%');
  }

  // 7c. Interval calibration widens rather than narrows, and reports itself
  {
    const m = 12;
    const y = mkSeasonal(84, m, 400, 1.5, 45, 12);
    const run = await SEL.run(y, m, { horizon: 12, transform: 'none', levels: [80, 95] });
    ok(run.calibration && run.calibration.n > 0, 'intervals are calibrated against out-of-sample errors',
      run.calibration ? 'n=' + run.calibration.n : 'none');
    ok(run.calibration.levels[80] >= 1 && run.calibration.levels[95] >= 1,
      'calibration only ever widens',
      JSON.stringify(run.calibration.levels));
    ok(run.calibration.levels[95] <= 4, 'calibration is bounded');
    const w80 = run.forecast.levels[80].upper[0] - run.forecast.levels[80].lower[0];
    const w95 = run.forecast.levels[95].upper[0] - run.forecast.levels[95].lower[0];
    ok(w95 > w80, 'the 95% band stays wider than the 80% band after calibration');
  }

  // 8. A combination, when one is formed, must be fully specified
  {
    const m = 12;
    const y = mkSeasonal(96, m, 400, 2, 50, 6);
    const run = await SEL.run(y, m, { horizon: 12, transform: 'none' });
    const ens = run.results.find((r) => r.id === 'ensemble');
    if (ens) {
      ok(isFinite(ens.k) && ens.k > 0, 'combination reports a finite parameter count', String(ens.k));
      ok(ens.rho >= 0 && ens.rho <= 1, 'member error correlation is estimated in [0,1]', String(ens.rho));
      const f = ens.model.forecast(12);
      ok(f.sd.every((v) => v > 0 && isFinite(v)), 'combination intervals are positive and finite');
      ok(f.sd[11] >= f.sd[0], 'combination intervals widen with horizon');
      ok(ens.inSample && ens.inSample.rmse > 0, 'combination has in-sample metrics');
    } else {
      ok(true, 'no combination was formed for this series (acceptable)');
    }
  }

  // 6. Flat constant series should not crash anything
  {
    const y = N.rep(42, 30);
    const run = await SEL.run(y, 1, { horizon: 4, transform: 'none' });
    ok(run.winner, 'pipeline handles a perfectly flat series');
    ok(run.forecast.mean.every((v) => Math.abs(v - 42) < 1e-6), 'flat series forecasts stay at 42');
  }

  // 7. Insight generation
  {
    const m = 12;
    const y = mkSeasonal(72, m, 250, 1.2, 35, 5);
    const report = INS.analyse(y, m, {
      periods: null, freq: { m: 12, unit: 'month', name: 'Monthly' }, name: 'Test series'
    });
    ok(report && report.sections && report.sections.length >= 5, 'insight report has sections',
      report ? 'n=' + report.sections.length : 'none');
    ok(report.headline && report.headline.length > 20, 'insight report has a headline');
    ok(report.findings.length >= 4, 'several findings generated', 'n=' + report.findings.length);
    ok(report.findings.some((f) => /season/i.test(f.title + f.body)), 'seasonality is reported');
    ok(report.findings.some((f) => /trend|growth/i.test(f.title + f.body)), 'trend is reported');
    ok(report.quality && typeof report.quality.score === 'number', 'data quality score computed');
  }


  /* ============================================================ features */
  section('Time-series features');
  {
    const mkTrendSeason = (n, m, amp) => {
      const rnd = N.rng(11), y = [];
      for (let i = 0; i < n; i++) y.push(100 + 1.5 * i + amp * Math.sin((2 * Math.PI * i) / m) + rnd() * 3);
      return y;
    };
    const seasonal = mkTrendSeason(80, 4, 20);
    const f = FE.extract(seasonal, 4);
    ok(f.length === FE.FEATURES.length, 'feature vector has the declared length', String(f.length));
    ok(f.every(isFinite), 'every feature is finite');

    // Scale invariance is the whole point: a series in units and the same
    // series in millions must land in the same place.
    const scaled = seasonal.map((v) => v * 1e6);
    const g = FE.extract(scaled, 4);
    let maxDiff = 0;
    for (let i = 0; i < f.length; i++) maxDiff = Math.max(maxDiff, Math.abs(f[i] - g[i]));
    ok(maxDiff < 1e-6, 'features are invariant to the units of the series', 'max diff ' + maxDiff.toExponential(2));

    const iT = FE.FEATURES.indexOf('trend_strength');
    const iS = FE.FEATURES.indexOf('seasonal_strength');
    const iE = FE.FEATURES.indexOf('entropy');
    ok(f[iT] > 0.8, 'a strong trend scores high trend strength', f[iT].toFixed(3));
    ok(f[iS] > 0.6, 'a strong seasonal scores high seasonal strength', f[iS].toFixed(3));

    const rnd2 = N.rng(5), noise = [];
    for (let i = 0; i < 80; i++) noise.push(rnd2() * 2 - 1);
    const fn = FE.extract(noise, 4);
    ok(fn[iE] > f[iE], 'white noise has higher spectral entropy than a seasonal trend',
      fn[iE].toFixed(3) + ' vs ' + f[iE].toFixed(3));
    ok(fn[iT] < 0.6, 'white noise does not report a strong trend', fn[iT].toFixed(3));

    // Degenerate inputs must produce a vector, never a crash or a NaN.
    [N.rep(42, 30), N.rep(0, 30), [1, 2, 3], [-5, -3, -9, -1, -7, -2, -8, -4, -6, -3, -5, -7, -2, -9],
     [0, 0, 5, 0, 0, 0, 9, 0, 0, 0, 0, 3, 0, 0, 0, 7]].forEach(function (y, i) {
      const v = FE.extract(y, 4);
      ok(v.length === FE.FEATURES.length && v.every(isFinite),
        'degenerate series ' + i + ' still yields a finite feature vector');
    });
  }

  /* ================================================ meta-learning booster */
  section('Meta-learning booster');
  {
    // Method 0 should win on the left, method 1 on the right, method 2 never.
    const rnd = N.rng(7), X = [], L = [];
    for (let i = 0; i < 2500; i++) {
      const x0 = rnd() * 2 - 1;
      X.push([x0, rnd(), rnd()]);
      L.push(x0 < 0 ? [0.5 + 0.1 * rnd(), 1.5, 2.0] : [1.5, 0.5 + 0.1 * rnd(), 2.0]);
    }
    const model = BO.trainSoftmax(X, L, { nRounds: 80, valFraction: 0.2, seed: 3 });
    const wNeg = model.predict([-0.7, 0.5, 0.5]);
    const wPos = model.predict([0.7, 0.5, 0.5]);
    ok(Math.abs(N.sum(wNeg) - 1) < 1e-9, 'predicted weights sum to one', N.sum(wNeg).toFixed(9));
    ok(wNeg.every((v) => v >= 0), 'predicted weights are non-negative');
    ok(wNeg[0] > 0.7, 'the booster learns the conditional rule on the left', wNeg[0].toFixed(3));
    ok(wPos[1] > 0.7, 'the booster learns the conditional rule on the right', wPos[1].toFixed(3));
    ok(wNeg[2] < 0.1 && wPos[2] < 0.1, 'a method that never wins is suppressed',
      Math.max(wNeg[2], wPos[2]).toFixed(3));

    // The shipped model is JSON, so a round trip must be exact.
    const revived = BO.predictor(JSON.parse(JSON.stringify({
      K: model.K, edges: model.edges, base: model.base,
      learningRate: model.learningRate, trees: model.trees
    })));
    const a = model.predict([0.2, 0.4, 0.6]), b = revived([0.2, 0.4, 0.6]);
    let same = true;
    for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 1e-12) same = false;
    ok(same, 'a serialised model predicts identically to the trained one');

    // The objective it optimises must actually beat a fixed equal weighting.
    let combo = 0, eq = 0;
    for (let i = 0; i < X.length; i++) {
      const w = model.predict(X[i]);
      for (let k = 0; k < 3; k++) { combo += w[k] * L[i][k]; eq += L[i][k] / 3; }
    }
    ok(combo < eq, 'the learned combination beats equal weights on its own objective',
      (combo / X.length).toFixed(3) + ' vs ' + (eq / X.length).toFixed(3));
  }

  /* ========================================================= FFORMA layer */
  section('Meta-learned combination');
  {
    const rnd = N.rng(19), y = [];
    for (let i = 0; i < 72; i++) y.push(200 + 3 * i + 30 * Math.sin((2 * Math.PI * i) / 12) + rnd() * 8);

    const fits = FF.fitRoster(y, 12);
    ok(fits.length === FF.ROSTER.length, 'the roster fits one model per declared member');
    ok(fits.filter(Boolean).length >= FF.ROSTER.length - 1, 'almost every roster member fits a clean series',
      fits.filter(Boolean).length + '/' + FF.ROSTER.length);

    const fcs = FF.rosterForecasts(fits, y, 12, 6);
    ok(fcs.length === FF.ROSTER.length, 'one forecast per roster member');
    ok(fcs.every((f) => f.length === 6 && f.every(isFinite)), 'every roster forecast is finite and complete');

    // A hole in the roster must be filled, not dropped: the trained weights
    // assume every position carries a forecast.
    const holed = fits.slice(); holed[3] = null;
    const holedFcs = FF.rosterForecasts(holed, y, 12, 6);
    ok(holedFcs[3].every((v) => v === y[y.length - 1]),
      'a missing roster member falls back to the naive forecast rather than vanishing');

    ok(FF.load({ kind: 'fforma-softmax', K: 2, nFeat: 3 }) === false,
      'a model whose shape disagrees with the roster is refused');

    if (FF.available()) {
      const w = FF.weights(y, 12);
      ok(w && w.length === FF.ROSTER.length, 'weights are produced for every roster member');
      ok(Math.abs(N.sum(w) - 1) < 1e-9, 'weights sum to one', N.sum(w).toFixed(9));
      ok(w.every((v) => v >= 0.005), 'every weight clears the floor, so the answer stays an average',
        Math.min.apply(null, w).toFixed(4));

      const model = FF.fitCombination(y, 12);
      ok(model && model.fitted.length === y.length, 'the combination fits the whole series');
      ok(model.fitted.every(isFinite) && model.resid.every(isFinite), 'fitted values and residuals are finite');
      ok(model.sigma2 > 0 && isFinite(model.sigma2), 'the combination reports a positive residual variance');
      const fc = model.forecast(6);
      ok(fc.mean.length === 6 && fc.mean.every(isFinite), 'the combination forecasts finite values');
      ok(fc.sd.every((v) => v > 0 && isFinite(v)), 'combination intervals are positive and finite');
      ok(fc.sd[5] >= fc.sd[0], 'combination intervals widen with the horizon');
      ok(typeof model.describeParams() === 'string' && model.describeParams().length > 0,
        'the combination can describe its own weights');
      ok(FF.fitCombination([1, 2, 3, 4], 12) === null, 'a series too short for the meta-learner is refused');
    } else {
      ok(true, 'no trained meta-learner in this build — the local combination is used instead');
    }
  }

  /* -------------------------------------------------------------- summary */
  console.log('\n' + '─'.repeat(60));
  if (fail === 0) {
    console.log('\x1b[32m✓ all ' + pass + ' checks passed\x1b[0m');
  } else {
    console.log('\x1b[31m✗ ' + fail + ' of ' + (pass + fail) + ' checks failed\x1b[0m');
    failures.forEach((f) => console.log('  \x1b[31m•\x1b[0m ' + f));
  }
  console.log('─'.repeat(60));
  process.exit(fail === 0 ? 0 : 1);
})();
