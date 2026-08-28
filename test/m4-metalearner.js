/* Large-sample M4 evaluation of the meta-learner.
 *
 * `m4-benchmark.js` runs the whole pipeline — twenty-odd candidates, rolling
 * origin cross-validation, conformal calibration — which costs seconds per
 * series and limits how many can be scored. Since the meta-learner is what the
 * pipeline outputs (its forecast and the pipeline's are identical, by
 * construction), scoring it directly is the same measurement an order of
 * magnitude cheaper, which buys error bars worth quoting.
 *
 * Series used for training are excluded by id, exactly as in the full
 * benchmark, and the script refuses to run if it cannot identify them.
 *
 *   node test/m4-metalearner.js <Frequency> [nSeries] [seed]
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

const fs = require('fs');
const path = require('path');
const IO = require('../train/m4io.js');
const N = globalThis.NUM, MD = globalThis.MODELS, FF = globalThis.FFORMA;

function trainingIds() {
  const dir = '/tmp/fforma';
  const ids = Object.create(null);
  let shards = 0;
  if (!fs.existsSync(dir)) return { ids: ids, shards: 0, count: 0 };
  fs.readdirSync(dir).filter((f) => /\.json$/.test(f)).forEach(function (f) {
    let d;
    try { d = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')); } catch (e) { return; }
    if (!d.rows) return;
    shards++;
    d.rows.forEach((r) => { ids[r.id] = true; });
  });
  return { ids: ids, shards: shards, count: Object.keys(ids).length };
}

const freqName = process.argv[2] || 'Quarterly';
const want = +(process.argv[3] || 2000);
const seed = +(process.argv[4] || 777);
const cfg = IO.FREQ[freqName];
if (!cfg) throw new Error('Unknown frequency: ' + freqName);

if (!FF.available()) { console.error('No trained meta-learner is loaded.'); process.exit(2); }
const trained = trainingIds();
if (!trained.shards) {
  console.error('/tmp/fforma holds no shards, so training series cannot be excluded. Refusing to report.');
  process.exit(2);
}

const train = IO.read('/tmp/m4/' + freqName + '-train.csv');
const test = IO.read('/tmp/m4/' + freqName + '-test.csv');
const testById = {};
test.forEach((t) => { testById[t.id] = t.values; });

const rand = N.rng(seed);
const order = train.map((s, i) => [i, rand()]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
const picked = [];
let skipped = 0;
for (let k = 0; k < order.length && picked.length < want; k++) {
  const s = train[order[k]];
  if (trained.ids[s.id]) { skipped++; continue; }
  const t = testById[s.id];
  if (!t || t.length < cfg.h) continue;
  if (s.values.length < cfg.m * 2 + 6) continue;
  picked.push({ id: s.id, train: s.values, test: t.slice(0, cfg.h) });
}

console.log('M4 ' + freqName + ': ' + picked.length + ' held-out series (m=' + cfg.m + ', h=' + cfg.h +
  ', seed=' + seed + '), ' + skipped + ' training series excluded\n');

const methods = {
  'Naive2 (M4 reference)': (y, m, h) => IO.naive2(y, m, h),
  'Theta': (y, m, h) => { const f = MD.fitTheta(y, m); return f ? f.forecast(h).mean : null; },
  'ETS auto': (y, m, h) => {
    let best = null;
    MD.etsCandidates(y, m, N.min(y) > 0).forEach(function (c) {
      const f = MD.fitETSModel(y, m, c);
      if (f && isFinite(f.aicc) && (!best || f.aicc < best.aicc)) best = f;
    });
    return best ? best.forecast(h).mean : null;
  },
  'Equal-weight roster': (y, m, h) => {
    const fits = FF.fitRoster(y, m);
    const fcs = FF.rosterForecasts(fits, y, m, h);
    const out = [];
    for (let i = 0; i < h; i++) out.push(N.mean(fcs.map((f) => f[i])));
    return out;
  },
  'Meta-learner': (y, m, h) => { const f = FF.fitCombination(y, m); return f ? f.forecast(h).mean : null; }
};

const acc = {};
Object.keys(methods).forEach((k) => { acc[k] = { smape: [], mase: [] }; });

let done = 0;
const t0 = Date.now();
for (const s of picked) {
  const denom = IO.maseDenom(s.train, cfg.m);
  for (const name of Object.keys(methods)) {
    let pred = null;
    try { pred = methods[name](s.train, cfg.m, cfg.h); } catch (e) { pred = null; }
    if (!pred || pred.length < cfg.h || !pred.every(isFinite)) pred = IO.naive2(s.train, cfg.m, cfg.h);
    acc[name].smape.push(IO.smape(s.test, pred));
    acc[name].mase.push(IO.mase(s.test, pred, denom));
  }
  if (++done % 250 === 0) {
    process.stderr.write('  ' + done + '/' + picked.length + '  ' +
      (done / ((Date.now() - t0) / 1000)).toFixed(1) + '/s\n');
  }
}

const base = acc['Naive2 (M4 reference)'];
const bS = N.mean(base.smape.filter(isFinite));
const bM = N.mean(base.mase.filter(isFinite));

console.log('method'.padEnd(24) + 'sMAPE'.padStart(9) + 'MASE'.padStart(9) + 'OWA'.padStart(9) + '   vs Naive2');
console.log('-'.repeat(64));
Object.keys(methods).map(function (name) {
  const a = acc[name];
  const sm = N.mean(a.smape.filter(isFinite)), ma = N.mean(a.mase.filter(isFinite));
  return { name: name, sm: sm, ma: ma, owa: 0.5 * (sm / bS + ma / bM) };
}).sort((a, b) => a.owa - b.owa).forEach(function (r) {
  console.log(r.name.padEnd(24) + r.sm.toFixed(3).padStart(9) + r.ma.toFixed(3).padStart(9) +
    r.owa.toFixed(4).padStart(9) + '   ' +
    (r.owa < 1 ? (100 * (1 - r.owa)).toFixed(1) + '% better' : (100 * (r.owa - 1)).toFixed(1) + '% worse'));
});

console.log('\npaired OWA, meta-learner minus each reference (negative = meta-learner wins):');
['Theta', 'ETS auto', 'Equal-weight roster'].forEach(function (ref) {
  const A = acc['Meta-learner'], B = acc[ref], d = [];
  for (let i = 0; i < A.mase.length; i++) {
    const a = 0.5 * (A.smape[i] / bS + A.mase[i] / bM);
    const b = 0.5 * (B.smape[i] / bS + B.mase[i] / bM);
    if (isFinite(a) && isFinite(b)) d.push(a - b);
  }
  const se = N.sd(d) / Math.sqrt(d.length);
  console.log('  vs ' + ref.padEnd(22) + (N.mean(d) >= 0 ? '+' : '') + N.mean(d).toFixed(4) +
    ' ± ' + se.toFixed(4) + '   t=' + (N.mean(d) / se).toFixed(2) +
    '   better on ' + d.filter((x) => x < 0).length + '/' + d.length);
});
