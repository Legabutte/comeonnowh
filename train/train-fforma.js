/* Train the FFORMA meta-learner on the built shards and emit the weights file
 * the app ships with.
 *
 *   node train/train-fforma.js [outPath]
 *
 * The output is a JavaScript file rather than JSON so that the single-file
 * build can inline it with everything else and the app stays one download with
 * no fetches.
 */
'use strict';
require('../src/js/00-core.js');
require('../src/js/36-boost.js');

const fs = require('fs');
const path = require('path');
const N = globalThis.NUM, BO = globalThis.BOOST;

const IN_DIR = '/tmp/fforma';
const OUT = process.argv[2] || path.join(__dirname, '..', 'src', 'js', '38-fforma-model.js');

/* ------------------------------------------------------------------ load */

const files = fs.readdirSync(IN_DIR).filter((f) => /\.json$/.test(f) && f !== 'smoke.json');
if (!files.length) throw new Error('no shards in ' + IN_DIR + ' — run train/build-all.sh first');

let featureNames = null, roster = null;
const X = [], L = [], meta = [];
const perFreq = {};

files.forEach(function (f) {
  const d = JSON.parse(fs.readFileSync(path.join(IN_DIR, f), 'utf8'));
  if (!d.rows || !d.rows.length) return;
  if (!featureNames) { featureNames = d.featureNames; roster = d.roster; }
  if (d.featureNames.join() !== featureNames.join()) throw new Error('feature mismatch in ' + f);
  if (d.roster.join() !== roster.join()) throw new Error('roster mismatch in ' + f);
  d.rows.forEach(function (r) {
    if (r.features.length !== featureNames.length) return;
    if (r.losses.length !== roster.length) return;
    if (!r.features.every(isFinite) || !r.losses.every(isFinite)) return;
    X.push(r.features); L.push(r.losses); meta.push(d.freq);
    perFreq[d.freq] = (perFreq[d.freq] || 0) + 1;
  });
});

console.log('training rows: ' + X.length);
Object.keys(perFreq).sort().forEach((k) => console.log('  ' + k.padEnd(12) + perFreq[k]));
console.log('features: ' + featureNames.length + '   base methods: ' + roster.length + '\n');

/* --------------------------------------------------- what there is to win */

const K = roster.length;
const meanLoss = [];
for (let k = 0; k < K; k++) meanLoss.push(N.mean(L.map((r) => r[k])));
const oracle = N.mean(L.map((r) => Math.min.apply(null, r)));
const equal = N.mean(L.map((r) => N.mean(r)));
const bestIdx = meanLoss.indexOf(Math.min.apply(null, meanLoss));

console.log('reference points (per-series OWA against Naive2, lower is better)');
roster.forEach((id, k) => console.log('  ' + id.padEnd(12) + meanLoss[k].toFixed(4) +
  (k === bestIdx ? '   <- best single method' : '')));
console.log('  ' + 'equal weights'.padEnd(12) + equal.toFixed(4));
console.log('  ' + 'ORACLE'.padEnd(12) + oracle.toFixed(4) + '   (perfect per-series choice)\n');

/* ---------------------------------------------------------------- train */

const t0 = Date.now();
// Defaults are the point chosen on the accuracy-against-size frontier: on the
// full corpus, depth 3 at lr 0.25 reaches 0.9007 in 591 KB, against 0.8996 in
// 1.27 MB for twice the trees and 0.9012 in 3.3 MB for depth 6. Deeper trees
// do not help — the target is noisy enough that they memorise rather than
// generalise — so the extra megabytes buy a difference well inside the noise.
const HYPER = {
  nRounds: +(process.env.ROUNDS || 400),
  learningRate: +(process.env.LR || 0.25),
  maxDepth: +(process.env.DEPTH || 3),
  minSamplesLeaf: +(process.env.MINLEAF || 40),
  nBins: +(process.env.BINS || 32),
  leafPrecision: +(process.env.PRECISION || 1000)
};
const model = BO.trainSoftmax(X, L, {
  nRounds: HYPER.nRounds,
  learningRate: HYPER.learningRate,
  maxDepth: HYPER.maxDepth,
  minSamplesLeaf: HYPER.minSamplesLeaf,
  nBins: HYPER.nBins,
  leafPrecision: HYPER.leafPrecision,
  l2: 1.0,
  featureFraction: 0.8,
  rowFraction: 0.8,
  valFraction: 0.15,
  earlyStopping: 40,
  seed: 20260827,
  verbose: true
});
console.log('\ntrained ' + model.nRounds + ' rounds in ' + ((Date.now() - t0) / 1000).toFixed(0) + 's');
console.log('validation objective: ' + model.valObjective.toFixed(4) +
  '   (best single ' + meanLoss[bestIdx].toFixed(4) + ', equal ' + equal.toFixed(4) +
  ', oracle ' + oracle.toFixed(4) + ')');

const gain = (meanLoss[bestIdx] - model.valObjective) / (meanLoss[bestIdx] - oracle);
console.log('closed ' + (100 * gain).toFixed(1) + '% of the gap between the best single method and the oracle');

/* --------------------------------------------------- what it learned from */

const imp = model.importance
  .map((v, i) => ({ name: featureNames[i], count: v }))
  .sort((a, b) => b.count - a.count);
console.log('\nmost-used features:');
imp.slice(0, 12).forEach((r) => console.log('  ' + r.name.padEnd(20) + r.count));

/* ------------------------------------------------------------------ emit */

const packed = BO.pack(model);
const payload = {
  kind: model.kind, version: model.version,
  K: model.K, nFeat: model.nFeat,
  edges: model.edges, base: model.base,
  learningRate: model.learningRate,
  trees: packed.trees,
  nRounds: model.nRounds,
  valObjective: model.valObjective,
  importance: model.importance,
  roster: roster,
  featureNames: featureNames,
  trainedOn: {
    rows: X.length, perFrequency: perFreq,
    corpus: 'M4', date: new Date().toISOString().slice(0, 10),
    bestSingle: { method: roster[bestIdx], owa: +meanLoss[bestIdx].toFixed(4) },
    equalWeights: +equal.toFixed(4),
    oracle: +oracle.toFixed(4),
    hyper: HYPER
  }
};

const js = '/* ============================================================================\n' +
  ' * Forecast Studio — trained FFORMA weights\n' +
  ' *\n' +
  ' * GENERATED FILE. Produced by train/train-fforma.js from the real M4 corpus;\n' +
  ' * do not edit by hand. Retrain after any change to the feature set in\n' +
  ' * 32-features.js or to the roster in 37-fforma.js — both are contracts this\n' +
  ' * blob depends on, and the loader refuses a model whose shape disagrees.\n' +
  ' *\n' +
  ' * Trained on ' + X.length + ' M4 series (' +
    Object.keys(perFreq).sort().map((k) => perFreq[k] + ' ' + k.toLowerCase()).join(', ') + ').\n' +
  ' * Validation objective ' + model.valObjective.toFixed(4) + ' OWA, against ' +
    meanLoss[bestIdx].toFixed(4) + ' for the best single method (' + roster[bestIdx] + ')\n' +
  ' * and ' + oracle.toFixed(4) + ' for a per-series oracle.\n' +
  ' * ==========================================================================*/\n' +
  '(function (global) {\n' +
  '  \'use strict\';\n' +
  '  var MODEL = ' + JSON.stringify(payload) + ';\n' +
  '  if (global.FFORMA && global.FFORMA.load) global.FFORMA.load(MODEL);\n' +
  '  else global.__FFORMA_MODEL = MODEL;\n' +
  '})(typeof window !== \'undefined\' ? window : globalThis);\n';

fs.writeFileSync(OUT, js);
console.log('\nwrote ' + OUT + '  (' + (js.length / 1024).toFixed(0) + ' KB)');
