/* M4 competition benchmark for Forecast Studio.
 *
 * Scores the pipeline on real M4 series using the competition's own metrics,
 * against the competition's own reference method.
 *
 *   sMAPE = (200/h) * sum |y - yhat| / (|y| + |yhat|)
 *   MASE  = mean |y - yhat| / mean_{t>m} |y_t - y_{t-m}|   (in-sample denominator)
 *   OWA   = 0.5 * ( sMAPE / sMAPE_Naive2  +  MASE / MASE_Naive2 )
 *
 * Naive2 is M4's reference: seasonally adjust by classical multiplicative
 * decomposition when a 90% autocorrelation test says the series is seasonal,
 * forecast the last value, then put the seasonality back. By construction it
 * scores OWA 1.000, so every other number is read against it.
 *
 * Usage:
 *   node test/m4-benchmark.js <Quarterly|Monthly> [nSeries] [seed]
 *
 * Data is not vendored; fetch it first into /tmp/m4:
 *   curl -o /tmp/m4/Quarterly-train.csv \
 *     https://raw.githubusercontent.com/Mcompetitions/M4-methods/master/Dataset/Train/Quarterly-train.csv
 *   (and the matching -test.csv, and/or Monthly)
 */
'use strict';

require('../src/js/00-core.js');
require('../src/js/20-data.js');
require('../src/js/30-stats.js');
require('../src/js/35-gbm.js');
require('../src/js/40-models.js');
require('../src/js/45-hierarchy.js');
require('../src/js/50-select.js');

const fs = require('fs');
const N = globalThis.NUM, ST = globalThis.STATS, MD = globalThis.MODELS, SEL = globalThis.SELECT;

const FREQ = { Quarterly: { m: 4, h: 8 }, Monthly: { m: 12, h: 18 } };

/* ------------------------------------------------------------------ data */

function readM4(path) {
  const text = fs.readFileSync(path, 'utf8');
  const lines = text.split(/\r?\n/);
  const out = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const cells = line.split(',');
    const id = cells[0].replace(/"/g, '');
    const vals = [];
    for (let c = 1; c < cells.length; c++) {
      const raw = cells[c].replace(/"/g, '').trim();
      if (raw === '' || raw === 'NA') continue;
      const v = parseFloat(raw);
      if (isFinite(v)) vals.push(v);
    }
    if (vals.length) out.push({ id: id, values: vals });
  }
  return out;
}

/* ------------------------------------------------------- M4's own Naive2 */

/** M4's 90% autocorrelation seasonality test. */
function isSeasonal(y, m) {
  if (m < 2 || y.length < 3 * m) return false;
  const acf = ST.acf(y, m);
  let s = 0;
  for (let i = 1; i < m; i++) s += acf[i] * acf[i];
  const clim = 1.645 * Math.sqrt((1 + 2 * s) / y.length);
  return Math.abs(acf[m]) > clim;
}

/** Multiplicative seasonal indices from a centred moving average. */
function seasonalIndices(y, m) {
  const n = y.length, half = Math.floor(m / 2);
  const trend = new Array(n).fill(null);
  for (let i = half; i < n - half; i++) {
    let s = 0;
    if (m % 2 === 0) {
      s += 0.5 * y[i - half] + 0.5 * y[i + half];
      for (let j = -half + 1; j <= half - 1; j++) s += y[i + j];
      s /= m;
    } else {
      for (let j = -half; j <= half; j++) s += y[i + j];
      s /= m;
    }
    trend[i] = s;
  }
  const idx = [];
  for (let p = 0; p < m; p++) {
    const vals = [];
    for (let i = p; i < n; i += m) {
      if (trend[i] != null && trend[i] !== 0) vals.push(y[i] / trend[i]);
    }
    idx.push(vals.length ? N.mean(vals) : 1);
  }
  const mu = N.mean(idx);
  return mu > 0 ? idx.map((v) => v / mu) : idx.map(() => 1);
}

function naive2(y, m, h) {
  const n = y.length;
  let idx = null;
  if (isSeasonal(y, m)) idx = seasonalIndices(y, m);
  const adj = idx ? y.map((v, i) => v / idx[i % m]) : y.slice();
  const level = adj[n - 1];
  const out = [];
  for (let i = 0; i < h; i++) out.push(idx ? level * idx[(n + i) % m] : level);
  return out;
}

/* --------------------------------------------------------------- metrics */

function smape(actual, pred) {
  let s = 0, c = 0;
  for (let i = 0; i < actual.length; i++) {
    const den = Math.abs(actual[i]) + Math.abs(pred[i]);
    if (den === 0) continue;
    s += Math.abs(actual[i] - pred[i]) / den;
    c++;
  }
  return c ? (200 / c) * s : NaN;
}
function maseDenom(train, m) {
  const lag = train.length > m ? m : 1;
  let s = 0, c = 0;
  for (let i = lag; i < train.length; i++) { s += Math.abs(train[i] - train[i - lag]); c++; }
  const d = c ? s / c : 0;
  return d > 1e-12 ? d : (N.sd(train) || 1);
}
function mase(actual, pred, denom) {
  let s = 0;
  for (let i = 0; i < actual.length; i++) s += Math.abs(actual[i] - pred[i]);
  return (s / actual.length) / denom;
}

/* ------------------------------------------------------------------ main */

(async function () {
  const freqName = process.argv[2] || 'Quarterly';
  const want = +(process.argv[3] || 200);
  const seed = +(process.argv[4] || 12345);
  const cfg = FREQ[freqName];
  if (!cfg) throw new Error('Unknown frequency: ' + freqName);

  const train = readM4('/tmp/m4/' + freqName + '-train.csv');
  const test = readM4('/tmp/m4/' + freqName + '-test.csv');
  const testById = {};
  test.forEach((t) => { testById[t.id] = t.values; });

  // Reproducible random sample of the full set.
  const rand = N.rng(seed);
  const order = train.map((s, i) => [i, rand()]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  const picked = [];
  for (let k = 0; k < order.length && picked.length < want; k++) {
    const s = train[order[k]];
    const t = testById[s.id];
    if (!t || t.length < cfg.h) continue;
    if (s.values.length < cfg.m * 2 + 6) continue;
    picked.push({ id: s.id, train: s.values, test: t.slice(0, cfg.h) });
  }

  console.log('M4 ' + freqName + ': ' + picked.length + ' series sampled from ' + train.length +
    '  (m=' + cfg.m + ', h=' + cfg.h + ', seed=' + seed + ')\n');

  const methods = {
    'Naive2 (M4 reference)': (y, m, h) => naive2(y, m, h),
    'sNaive': (y, m, h) => { const f = MD.fitSeasonalNaive(y, m); return f ? f.forecast(h).mean : naive2(y, m, h); },
    'Theta (ours)': (y, m, h) => { const f = MD.fitTheta(y, m); return f ? f.forecast(h).mean : naive2(y, m, h); },
    'ETS auto (ours)': (y, m, h) => {
      let best = null;
      MD.etsCandidates(y, m, N.min(y) > 0).forEach(function (c) {
        const f = MD.fitETSModel(y, m, c);
        if (f && isFinite(f.aicc) && (!best || f.aicc < best.aicc)) best = f;
      });
      return best ? best.forecast(h).mean : naive2(y, m, h);
    },
    'ARIMA auto (ours)': (y, m, h) => { const f = MD.autoArima(y, m, {}); return f ? f.forecast(h).mean : naive2(y, m, h); },
    'Forecast Studio (full)': null   // async, handled separately
  };

  const acc = {};
  Object.keys(methods).forEach((k) => { acc[k] = { smape: [], mase: [] }; });

  let done = 0;
  for (const s of picked) {
    const denom = maseDenom(s.train, cfg.m);
    for (const name of Object.keys(methods)) {
      let pred;
      try {
        if (name === 'Forecast Studio (full)') {
          const run = await SEL.run(s.train, cfg.m, { horizon: cfg.h, transform: 'auto' });
          pred = run.forecast.mean;
        } else {
          pred = methods[name](s.train, cfg.m, cfg.h);
        }
      } catch (e) { pred = null; }
      if (!pred || pred.length < cfg.h || !pred.every(isFinite)) pred = naive2(s.train, cfg.m, cfg.h);
      acc[name].smape.push(smape(s.test, pred));
      acc[name].mase.push(mase(s.test, pred, denom));
    }
    if (++done % 25 === 0) process.stderr.write('  ' + done + '/' + picked.length + '\n');
  }

  const base = acc['Naive2 (M4 reference)'];
  const bS = N.mean(base.smape.filter(isFinite));
  const bM = N.mean(base.mase.filter(isFinite));

  console.log('method'.padEnd(26) + 'sMAPE'.padStart(9) + 'MASE'.padStart(9) + 'OWA'.padStart(9) + '   vs Naive2');
  console.log('-'.repeat(66));
  const rows = Object.keys(methods).map(function (name) {
    const a = acc[name];
    const sm = N.mean(a.smape.filter(isFinite));
    const ma = N.mean(a.mase.filter(isFinite));
    const owa = 0.5 * (sm / bS + ma / bM);
    return { name: name, sm: sm, ma: ma, owa: owa };
  }).sort((a, b) => a.owa - b.owa);
  rows.forEach(function (r) {
    console.log(r.name.padEnd(26) + r.sm.toFixed(3).padStart(9) + r.ma.toFixed(3).padStart(9) +
      r.owa.toFixed(4).padStart(9) + '   ' + (r.owa < 1 ? (100 * (1 - r.owa)).toFixed(1) + '% better' : (100 * (r.owa - 1)).toFixed(1) + '% worse'));
  });

  // Paired standard error of the ours-vs-Theta difference, per series.
  const ours = acc['Forecast Studio (full)'], th = acc['Theta (ours)'];
  const d = [];
  for (let i = 0; i < ours.mase.length; i++) {
    const a = 0.5 * (ours.smape[i] / bS + ours.mase[i] / bM);
    const b = 0.5 * (th.smape[i] / bS + th.mase[i] / bM);
    if (isFinite(a) && isFinite(b)) d.push(a - b);
  }
  const se = N.sd(d) / Math.sqrt(d.length);
  console.log('\npaired OWA, Forecast Studio - Theta: ' + (N.mean(d) >= 0 ? '+' : '') +
    N.mean(d).toFixed(4) + ' ± ' + se.toFixed(4) + '   t=' + (N.mean(d) / se).toFixed(2) +
    '   better on ' + d.filter((x) => x < 0).length + '/' + d.length + ' series');
})();
