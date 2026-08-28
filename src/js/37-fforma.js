/* ============================================================================
 * Forecast Studio — FFORMA meta-learner
 *
 * Feature-based FORecast Model Averaging. The idea that placed second in the
 * M4 competition and that this file implements end to end:
 *
 *   Rather than deciding which method to trust by testing methods on the forty
 *   observations in front of you — which is what cross-validation does, and
 *   which is too little data to decide anything — decide it from what tens of
 *   thousands of *other* series have already taught you. Describe the series
 *   by its shape (features), and let a model trained across a large corpus
 *   emit the combination weights.
 *
 * The trained model is a JSON blob produced offline by `train/train-fforma.js`
 * against the real M4 corpus and embedded in the build. At forecast time this
 * file does no learning: it extracts features, runs them through the booster,
 * and returns weights.
 *
 * `ROSTER` is a contract. Its order, contents and construction must match what
 * the trainer used, or the weights mean nothing. Changing it means retraining.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM, FE = global.FEATURES, BO = global.BOOST;
  const FF = {};

  /**
   * The base methods the meta-learner weights over.
   *
   * Chosen to span the space of behaviours rather than to be individually
   * strong: a flat level, a seasonal repeat, three speeds of trend, Theta's
   * halved drift, and the two automatic search procedures. A combination is
   * only worth forming when its members disagree, so diversity is the
   * selection criterion here, not accuracy.
   */
  FF.ROSTER = [
    { id: 'naive', label: 'Naïve' },
    { id: 'snaive', label: 'Seasonal naïve' },
    { id: 'ses', label: 'Simple exponential smoothing' },
    { id: 'holt', label: 'Holt linear trend' },
    { id: 'damped', label: 'Damped trend' },
    { id: 'theta', label: 'Theta' },
    { id: 'ets_auto', label: 'ETS (automatic)' },
    { id: 'arima_auto', label: 'ARIMA (automatic)' },
    { id: 'stl_ets', label: 'STL + ETS' }
  ];

  /**
   * Fit every roster member to `y`. Returns an array parallel to ROSTER whose
   * entries are fitted models or null.
   *
   * This is the single definition used by both the trainer and the app, so the
   * two can never drift apart.
   */
  FF.fitRoster = function (y, m) {
    const MD = global.MODELS;
    const positive = N.min(y) > 0;
    const out = [];

    function attempt(fn) {
      try {
        const f = fn();
        return f && typeof f.forecast === 'function' ? f : null;
      } catch (e) { return null; }
    }

    out.push(attempt(() => MD.fitNaive(y)));
    out.push(attempt(() => (m >= 2 ? MD.fitSeasonalNaive(y, m) : MD.fitNaive(y))));
    out.push(attempt(() => MD.fitETSModel(y, 1, { error: 'A', trend: 'N', damped: false, season: 'N' })));
    out.push(attempt(() => MD.fitETSModel(y, 1, { error: 'A', trend: 'A', damped: false, season: 'N' })));
    out.push(attempt(() => MD.fitETSModel(y, 1, { error: 'A', trend: 'A', damped: true, season: 'N' })));
    out.push(attempt(() => MD.fitTheta(y, m)));
    out.push(attempt(function () {
      let best = null;
      MD.etsCandidates(y, m, positive).forEach(function (c) {
        const f = MD.fitETSModel(y, m, c);
        if (f && isFinite(f.aicc) && (!best || f.aicc < best.aicc)) best = f;
      });
      return best;
    }));
    out.push(attempt(() => MD.autoArima(y, m, {})));
    out.push(attempt(() => (m >= 2 ? MD.fitSTLHybrid(y, m, 'ets', {}) : null)));
    return out;
  };

  /**
   * Point forecasts from a fitted roster, with every gap filled.
   *
   * A missing member cannot simply be dropped: the weights were trained over
   * the full roster, so a hole would silently redistribute that member's
   * weight to whichever methods happen to be adjacent in the softmax. Instead
   * a missing member falls back to the naïve forecast — the same substitution
   * the trainer made when a fit failed there — so the weight vector keeps
   * meaning what it meant during training.
   */
  FF.rosterForecasts = function (fits, y, m, h) {
    const last = y[y.length - 1];
    const fallback = N.rep(last, h);
    return fits.map(function (f) {
      if (!f) return fallback.slice();
      try {
        const fc = f.forecast(h);
        const mean = fc && fc.mean;
        if (!mean || mean.length < h || !mean.every(isFinite)) return fallback.slice();
        return mean.slice(0, h);
      } catch (e) { return fallback.slice(); }
    });
  };

  /* --------------------------------------------------------- inference */

  let MODEL = null, PREDICT = null;

  /** Install a trained model (called by the generated weights file). */
  FF.load = function (json) {
    if (!json || json.kind !== 'fforma-softmax') return false;
    if (json.K !== FF.ROSTER.length) return false;
    if (!FE || json.nFeat !== FE.FEATURES.length) return false;
    MODEL = json;
    PREDICT = BO.predictor(json);
    return true;
  };

  FF.available = function () { return PREDICT !== null; };
  FF.info = function () {
    if (!MODEL) return null;
    return {
      rounds: MODEL.nRounds, K: MODEL.K, nFeat: MODEL.nFeat,
      trainedOn: MODEL.trainedOn || null, valObjective: MODEL.valObjective
    };
  };

  /**
   * Combination weights for one series.
   *
   * Weights are floored and renormalised: the softmax can drive a member to
   * effectively zero, and a combination that has quietly become a selection is
   * exactly the failure this replaced. A small floor keeps the answer a
   * genuine average while leaving the ranking intact.
   */
  FF.weights = function (y, m, opts) {
    if (!PREDICT) return null;
    opts = opts || {};
    const floor = opts.floor === undefined ? 0.01 : opts.floor;
    let w;
    try { w = PREDICT(FE.extract(y, m)); } catch (e) { return null; }
    if (!w || !w.every(isFinite)) return null;
    const adj = w.map((v) => Math.max(v, floor));
    const s = N.sum(adj);
    return adj.map((v) => v / s);
  };

  /**
   * The meta-learner's forecast for one series: fit the roster, ask the
   * trained model for weights, combine.
   *
   * Returned in the shape the rest of the pipeline expects of a model, so it
   * cross-validates, calibrates and reports exactly like any other candidate
   * rather than being bolted on beside them.
   */
  FF.fitCombination = function (y, m) {
    if (!PREDICT) return null;
    const n = y.length;
    if (n < Math.max(2 * (m >= 2 ? m : 1) + 4, 12)) return null;

    const w = FF.weights(y, m);
    if (!w) return null;
    const fits = FF.fitRoster(y, m);
    if (fits.every((f) => !f)) return null;

    const K = FF.ROSTER.length;
    const last = y[n - 1];

    // Members that failed to fit contribute the naïve forecast, which is what
    // the trainer scored in their place — so the weights keep their meaning.
    const fittedCols = fits.map(function (f) {
      if (f && f.fitted && f.fitted.length === n && f.fitted.every(isFinite)) return f.fitted;
      return y.slice(0, 1).concat(y.slice(0, n - 1));   // naïve in-sample fit
    });

    const fitted = [];
    for (let i = 0; i < n; i++) {
      let acc = 0;
      for (let k = 0; k < K; k++) acc += w[k] * fittedCols[k][i];
      fitted.push(acc);
    }
    const resid = y.map((v, i) => v - fitted[i]);
    const sigma2 = Math.max(N.variance(resid.slice(1)) || 0, 1e-12);

    // Mean pairwise correlation of member in-sample errors. Members disagree
    // far less than independence would imply, so the variance reduction from
    // averaging is much smaller than 1/K and must not be overstated.
    let rhoBar = 0.8;
    {
      let sum = 0, pairs = 0;
      for (let a = 0; a < K; a++) {
        for (let b = a + 1; b < K; b++) {
          const ea = y.map((v, i) => v - fittedCols[a][i]);
          const eb = y.map((v, i) => v - fittedCols[b][i]);
          const r = correlation(ea, eb);
          if (r != null) { sum += r; pairs++; }
        }
      }
      if (pairs) rhoBar = N.clamp(sum / pairs, 0, 1);
    }

    const named = FF.ROSTER
      .map((r, k) => ({ label: r.label, w: w[k] }))
      .sort((a, b) => b.w - a.w);

    return {
      name: 'Meta-learned combination',
      family: 'Meta-learner',
      spec: 'FFORMA over ' + K + ' methods',
      weights: w.slice(),
      rho: rhoBar,
      fitted: fitted,
      resid: resid,
      sigma2: sigma2,
      // Effective parameter count: the combination is not as free as the sum
      // of its members, because the weights were fixed before this series was
      // seen. Only the members carry parameters here.
      k: fits.reduce((a, f, i) => a + (f && isFinite(f.k) ? w[i] * f.k : 0), 0) + 1,
      aicc: NaN, aic: NaN, bic: NaN, loglik: NaN,
      describeParams: function () {
        return named.filter((r) => r.w >= 0.02)
          .map((r) => Math.round(r.w * 100) + '% ' + r.label).join(' + ');
      },
      forecast: function (h) {
        const fcs = fits.map(function (f) {
          if (!f) return { mean: N.rep(last, h), sd: null };
          try {
            const r = f.forecast(h, false);
            if (!r || !r.mean || r.mean.length < h || !r.mean.every(isFinite)) {
              return { mean: N.rep(last, h), sd: null };
            }
            return r;
          } catch (e) { return { mean: N.rep(last, h), sd: null }; }
        });
        const mean = [], sd = [];
        for (let i = 0; i < h; i++) {
          let acc = 0;
          for (let k = 0; k < K; k++) acc += w[k] * fcs[k].mean[i];
          mean.push(acc);

          // Total uncertainty is within-model plus between-model. Averaging K
          // errors with mean correlation rho leaves sigma^2(1+(K-1)rho)/K of
          // the within part; the between part is the weighted spread of the
          // members' own point forecasts, which no single member can see.
          const sds = [];
          for (let k = 0; k < K; k++) if (fcs[k].sd && isFinite(fcs[k].sd[i])) sds.push(fcs[k].sd[i]);
          let between = 0;
          for (let k = 0; k < K; k++) between += w[k] * Math.pow(fcs[k].mean[i] - acc, 2);
          const within = sds.length
            ? N.mean(sds.map((v) => v * v)) * (1 + (K - 1) * rhoBar) / K
            : sigma2 * Math.min(i + 1, h);
          sd.push(Math.sqrt(Math.max(1e-12, within + between)));
        }
        return { mean: mean, sd: sd };
      }
    };
  };

  /** Pearson correlation, or null when either input is constant. */
  function correlation(a, b) {
    const n = Math.min(a.length, b.length);
    if (n < 3) return null;
    const ma = N.mean(a.slice(0, n)), mb = N.mean(b.slice(0, n));
    let sab = 0, sa = 0, sb = 0;
    for (let i = 0; i < n; i++) {
      const da = a[i] - ma, db = b[i] - mb;
      sab += da * db; sa += da * da; sb += db * db;
    }
    if (!(sa > 0) || !(sb > 0)) return null;
    return sab / Math.sqrt(sa * sb);
  }

  /** Feature importances, named, most used first — for the explanation panel. */
  FF.importance = function () {
    if (!MODEL || !MODEL.importance || !FE) return [];
    return MODEL.importance
      .map((v, i) => ({ name: FE.FEATURES[i], count: v }))
      .filter((r) => r.count > 0)
      .sort((a, b) => b.count - a.count);
  };

  global.FFORMA = FF;
})(typeof window !== 'undefined' ? window : globalThis);
