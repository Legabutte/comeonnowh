/* Shared M4 loading, metrics and sampling for the training and evaluation
 * scripts. Kept out of src/ because it is never shipped: the app reads the
 * trained weights, never the corpus. */
'use strict';
const fs = require('fs');

// Loaded here rather than assumed: this module is required by both the training
// scripts and the benchmark, and a caller that forgot the core would otherwise
// fail late and confusingly rather than immediately.
require('../src/js/00-core.js');
require('../src/js/20-data.js');
require('../src/js/30-stats.js');
const N = globalThis.NUM, ST = globalThis.STATS;

/* M4's frequencies, their seasonal period and their competition horizon. */
const FREQ = {
  Yearly: { m: 1, h: 6 },
  Quarterly: { m: 4, h: 8 },
  Monthly: { m: 12, h: 18 },
  Weekly: { m: 1, h: 13 }
};

function read(path) {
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

/* --- M4's own Naive2, the reference every score is read against --------- */

function isSeasonal(y, m) {
  if (m < 2 || y.length < 3 * m) return false;
  const acf = ST.acf(y, m);
  let s = 0;
  for (let i = 1; i < m; i++) s += acf[i] * acf[i];
  return Math.abs(acf[m]) > 1.645 * Math.sqrt((1 + 2 * s) / y.length);
}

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
    for (let i = p; i < n; i += m) if (trend[i] != null && trend[i] !== 0) vals.push(y[i] / trend[i]);
    idx.push(vals.length ? N.mean(vals) : 1);
  }
  const mu = N.mean(idx);
  return mu > 0 ? idx.map((v) => v / mu) : idx.map(() => 1);
}

function naive2(y, m, h) {
  const n = y.length;
  const idx = isSeasonal(y, m) ? seasonalIndices(y, m) : null;
  const adj = idx ? y.map((v, i) => v / idx[i % m]) : y;
  const level = adj[n - 1];
  const out = [];
  for (let i = 0; i < h; i++) out.push(idx ? level * idx[(n + i) % m] : level);
  return out;
}

/* --- competition metrics ------------------------------------------------ */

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

/**
 * Per-series OWA of one method: the average of its sMAPE and MASE, each
 * divided by Naive2's on the same series. 1.0 means "no better than Naive2".
 *
 * Clipped, because the ratio is unbounded above: a series where Naive2 happens
 * to be nearly exact produces a denominator near zero, and a handful of those
 * would otherwise dominate the training objective entirely.
 */
function owaAgainst(actual, pred, denom, refSmape, refMase, cap) {
  const s = smape(actual, pred), a = mase(actual, pred, denom);
  if (!isFinite(s) || !isFinite(a)) return cap;
  const rs = s / Math.max(refSmape, 1e-6);
  const ra = a / Math.max(refMase, 1e-6);
  const owa = 0.5 * (rs + ra);
  return isFinite(owa) ? Math.min(owa, cap) : cap;
}

/** A reproducible random sample of series long enough to be usable. */
function sample(train, testById, cfg, want, seed, minExtra) {
  const rand = N.rng(seed);
  const order = train.map((s, i) => [i, rand()]).sort((a, b) => a[1] - b[1]).map((x) => x[0]);
  const picked = [];
  const need = Math.max(cfg.m * 2 + 6, cfg.h + (minExtra || 8));
  for (let k = 0; k < order.length && picked.length < want; k++) {
    const s = train[order[k]];
    const t = testById ? testById[s.id] : null;
    if (testById && (!t || t.length < cfg.h)) continue;
    if (s.values.length < need) continue;
    picked.push({ id: s.id, train: s.values, test: t ? t.slice(0, cfg.h) : null });
  }
  return picked;
}

module.exports = {
  FREQ, read, naive2, isSeasonal, smape, mase, maseDenom, owaAgainst, sample
};
