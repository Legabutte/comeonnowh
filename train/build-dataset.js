/* Build one shard of the FFORMA training set from the real M4 corpus.
 *
 * For each series: hold out the competition horizon, fit every roster member
 * to what remains, measure what each one would have scored on the held-out
 * tail, and record that alongside the features of the training part. The
 * meta-learner then learns the map from shape to which method to trust.
 *
 * Features are taken from the *training part*, never from the whole series —
 * at forecast time the future genuinely is not available, and a feature that
 * peeked would inflate every number downstream.
 *
 *   node train/build-dataset.js <Frequency> <nSeries> <shard> <nShards> <out>
 */
'use strict';
require('../src/js/00-core.js');
require('../src/js/20-data.js');
require('../src/js/30-stats.js');
require('../src/js/35-gbm.js');
require('../src/js/36-boost.js');
require('../src/js/40-models.js');
require('../src/js/32-features.js');
require('../src/js/37-fforma.js');

const fs = require('fs');
const IO = require('./m4io.js');
const N = globalThis.NUM, FE = globalThis.FEATURES, FF = globalThis.FFORMA;

const freqName = process.argv[2];
const want = +process.argv[3];
const shard = +process.argv[4];
const nShards = +process.argv[5];
const outPath = process.argv[6];
const cfg = IO.FREQ[freqName];
if (!cfg) throw new Error('unknown frequency ' + freqName);

/* The corpus split. Series whose index is reserved for evaluation never enter
   the training set — the honest benchmark at the end depends on it. */
const HOLDOUT_SHARE = 0.30;

const all = IO.read('/tmp/m4/' + freqName + '-train.csv');
const picked = IO.sample(all, null, cfg, Math.ceil(want / (1 - HOLDOUT_SHARE)), 424242, cfg.h + 10);
const rand = N.rng(31337);
const trainPool = picked.filter(() => rand() >= HOLDOUT_SHARE).slice(0, want);

const rows = [];
let done = 0, failed = 0;
const t0 = Date.now();

for (let i = shard; i < trainPool.length; i += nShards) {
  const s = trainPool[i];
  const y = s.train;
  const cut = y.length - cfg.h;
  if (cut < cfg.m * 2 + 4 || cut < 12) continue;
  const fit = y.slice(0, cut), holdout = y.slice(cut);

  let features, losses;
  try {
    features = FE.extract(fit, cfg.m);
    const fits = FF.fitRoster(fit, cfg.m);
    const preds = FF.rosterForecasts(fits, fit, cfg.m, cfg.h);
    const denom = IO.maseDenom(fit, cfg.m);
    const ref = IO.naive2(fit, cfg.m, cfg.h);
    const refS = IO.smape(holdout, ref), refM = IO.mase(holdout, ref, denom);
    if (!isFinite(refS) || !isFinite(refM)) { failed++; continue; }
    losses = preds.map((p) => IO.owaAgainst(holdout, p, denom, refS, refM, 4));
    if (!losses.every(isFinite)) { failed++; continue; }
  } catch (e) { failed++; continue; }

  rows.push({ id: s.id, freq: freqName, features: features.map((v) => +v.toFixed(6)), losses: losses.map((v) => +v.toFixed(5)) });

  if (++done % 200 === 0) {
    const rate = done / ((Date.now() - t0) / 1000);
    process.stderr.write('  [' + freqName + ' ' + shard + '/' + nShards + '] ' + done +
      '  ' + rate.toFixed(1) + '/s\n');
  }
}

fs.writeFileSync(outPath, JSON.stringify({
  freq: freqName, shard: shard, nShards: nShards,
  featureNames: FE.FEATURES, roster: FF.ROSTER.map((r) => r.id),
  rows: rows, failed: failed
}));
process.stderr.write('  [' + freqName + ' ' + shard + '] wrote ' + rows.length + ' rows (' + failed + ' failed)\n');
