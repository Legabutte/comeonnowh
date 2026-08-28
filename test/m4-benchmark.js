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
 * IMPORTANT — the meta-learner is trained on M4 series, so a benchmark that
 * sampled the corpus freely would be scoring it on its own training data. Every
 * series used for training is listed by id in the shards under /tmp/fforma, and
 * this script excludes all of them. If those shards are missing it says so
 * loudly rather than quietly reporting a flattering number.
 *
 * Usage:
 *   node test/m4-benchmark.js <Yearly|Quarterly|Monthly|Weekly> [nSeries] [seed]
 *
 * Data is not vendored; fetch it first into /tmp/m4:
 *   curl -o /tmp/m4/Quarterly-train.csv \
 *     https://raw.githubusercontent.com/Mcompetitions/M4-methods/master/Dataset/Train/Quarterly-train.csv
 *   (and the matching -test.csv, and whichever other frequencies you want)
 */
'use strict';

require('../src/js/00-core.js');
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

const fs = require('fs');
const path = require('path');
const IO = require('../train/m4io.js');
const N = globalThis.NUM, MD = globalThis.MODELS, SEL = globalThis.SELECT, FF = globalThis.FFORMA;

/** Ids the meta-learner was trained on, which must never be scored. */
function trainingIds() {
  const dir = '/tmp/fforma';
  const ids = Object.create(null);
  let shards = 0;
  if (!fs.existsSync(dir)) return { ids: ids, shards: 0 };
  fs.readdirSync(dir).filter((f) => /\.json$/.test(f)).forEach(function (f) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { return; }
    if (!d.rows) return;
    shards++;
    d.rows.forEach((r) => { ids[r.id] = true; });
  });
  return { ids: ids, shards: shards, count: Object.keys(ids).length };
}

(async function () {
  const freqName = process.argv[2] || 'Quarterly';
  const want = +(process.argv[3] || 200);
  const seed = +(process.argv[4] || 12345);
  const cfg = IO.FREQ[freqName];
  if (!cfg) throw new Error('Unknown frequency: ' + freqName);

  const train = IO.read('/tmp/m4/' + freqName + '-train.csv');
  const test = IO.read('/tmp/m4/' + freqName + '-test.csv');
  const testById = {};
  test.forEach((t) => { testById[t.id] = t.values; });

  const trained = trainingIds();
  if (FF.available() && !trained.shards) {
    console.error('\n!! A trained meta-learner is loaded but /tmp/fforma holds no shards, so the');
    console.error('!! series it was trained on cannot be excluded. These numbers would be');
    console.error('!! contaminated. Rebuild the shards, or run with the placeholder model.\n');
    process.exit(2);
  }

  // Reproducible random sample of series the meta-learner has never seen.
  const rand = N.rng(seed);
  const order = train.map((s, i) => [i, rand()]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  const picked = [];
  let skippedSeen = 0;
  for (let k = 0; k < order.length && picked.length < want; k++) {
    const s = train[order[k]];
    if (trained.ids[s.id]) { skippedSeen++; continue; }
    const t = testById[s.id];
    if (!t || t.length < cfg.h) continue;
    if (s.values.length < cfg.m * 2 + 6) continue;
    picked.push({ id: s.id, train: s.values, test: t.slice(0, cfg.h) });
  }

  const info = FF.available() ? FF.info() : null;
  console.log('M4 ' + freqName + ': ' + picked.length + ' series sampled from ' + train.length +
    '  (m=' + cfg.m + ', h=' + cfg.h + ', seed=' + seed + ')');
  console.log('meta-learner: ' + (info
    ? info.rounds + ' rounds over ' + info.K + ' methods, trained on ' +
      (info.trainedOn ? info.trainedOn.rows : '?') + ' series'
    : 'not loaded (placeholder) — the local combination is used'));
  console.log('excluded ' + skippedSeen + ' series the meta-learner was trained on' +
    (trained.count ? ' (of ' + trained.count + ' known)' : '') + '\n');

  const methods = {
    'Naive2 (M4 reference)': (y, m, h) => IO.naive2(y, m, h),
    'sNaive': (y, m, h) => { const f = m >= 2 ? MD.fitSeasonalNaive(y, m) : MD.fitNaive(y); return f ? f.forecast(h).mean : IO.naive2(y, m, h); },
    'Theta (ours)': (y, m, h) => { const f = MD.fitTheta(y, m); return f ? f.forecast(h).mean : IO.naive2(y, m, h); },
    'ETS auto (ours)': (y, m, h) => {
      let best = null;
      MD.etsCandidates(y, m, N.min(y) > 0).forEach(function (c) {
        const f = MD.fitETSModel(y, m, c);
        if (f && isFinite(f.aicc) && (!best || f.aicc < best.aicc)) best = f;
      });
      return best ? best.forecast(h).mean : IO.naive2(y, m, h);
    },
    'ARIMA auto (ours)': (y, m, h) => { const f = MD.autoArima(y, m, {}); return f ? f.forecast(h).mean : IO.naive2(y, m, h); },
    'Meta-learner alone': (y, m, h) => {
      const f = FF.available() ? FF.fitCombination(y, m) : null;
      return f ? f.forecast(h).mean : IO.naive2(y, m, h);
    },
    'Forecast Studio (full)': null   // async, handled separately
  };

  const acc = {};
  Object.keys(methods).forEach((k) => { acc[k] = { smape: [], mase: [] }; });
  const winners = {};

  let done = 0;
  for (const s of picked) {
    const denom = IO.maseDenom(s.train, cfg.m);
    for (const name of Object.keys(methods)) {
      let pred;
      try {
        if (name === 'Forecast Studio (full)') {
          const run = await SEL.run(s.train, cfg.m, { horizon: cfg.h, transform: 'auto' });
          pred = run.forecast.mean;
          const id = run.winner && run.winner.id;
          if (id) winners[id] = (winners[id] || 0) + 1;
        } else {
          pred = methods[name](s.train, cfg.m, cfg.h);
        }
      } catch (e) { pred = null; }
      if (!pred || pred.length < cfg.h || !pred.every(isFinite)) pred = IO.naive2(s.train, cfg.m, cfg.h);
      acc[name].smape.push(IO.smape(s.test, pred));
      acc[name].mase.push(IO.mase(s.test, pred, denom));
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
    return { name: name, sm: sm, ma: ma, owa: 0.5 * (sm / bS + ma / bM) };
  }).sort((a, b) => a.owa - b.owa);
  rows.forEach(function (r) {
    console.log(r.name.padEnd(26) + r.sm.toFixed(3).padStart(9) + r.ma.toFixed(3).padStart(9) +
      r.owa.toFixed(4).padStart(9) + '   ' + (r.owa < 1 ? (100 * (1 - r.owa)).toFixed(1) + '% better' : (100 * (r.owa - 1)).toFixed(1) + '% worse'));
  });

  if (Object.keys(winners).length) {
    console.log('\npipeline picked: ' + Object.entries(winners).sort((a, b) => b[1] - a[1])
      .map((x) => x[0] + ':' + x[1]).join('  '));
  }

  /* Paired comparisons against the strongest single reference. */
  function paired(aName, bName) {
    const A = acc[aName], B = acc[bName], d = [];
    for (let i = 0; i < A.mase.length; i++) {
      const a = 0.5 * (A.smape[i] / bS + A.mase[i] / bM);
      const b = 0.5 * (B.smape[i] / bS + B.mase[i] / bM);
      if (isFinite(a) && isFinite(b)) d.push(a - b);
    }
    const se = N.sd(d) / Math.sqrt(d.length);
    console.log('  ' + (aName + ' - ' + bName).padEnd(48) +
      (N.mean(d) >= 0 ? '+' : '') + N.mean(d).toFixed(4) + ' ± ' + se.toFixed(4) +
      '   t=' + (N.mean(d) / se).toFixed(2) + '   better on ' + d.filter((x) => x < 0).length + '/' + d.length);
  }
  console.log('\npaired OWA differences (negative = the first one wins):');
  paired('Forecast Studio (full)', 'Theta (ours)');
  paired('Forecast Studio (full)', 'ETS auto (ours)');
  if (FF.available()) paired('Meta-learner alone', 'Theta (ours)');
})();
