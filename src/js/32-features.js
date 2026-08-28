/* ============================================================================
 * Forecast Studio — time-series features
 *
 * The feature vector a meta-learner sees. This is the `tsfeatures` set that
 * FFORMA was built on (Montero-Manso, Athanasopoulos, Hyndman & Talagala,
 * 2020), which took second place in the M4 competition: a few dozen numbers
 * that describe the *shape* of a series — how much trend it has, how strong
 * its seasonality is, how much of it is predictable at all — so that a model
 * trained across thousands of series can recognise "this looks like the kind
 * of series where damped trend wins" without ever having seen this series.
 *
 * Every feature must be:
 *   - scale free, so a series in millions and a series in units land in the
 *     same place;
 *   - finite for every input, including constant series, series shorter than
 *     two seasonal cycles, and series containing zeros;
 *   - cheap, because training reads tens of thousands of series.
 *
 * The order of FEATURES is the contract with a trained model and must not
 * change without retraining.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM, ST = global.STATS;
  const FE = {};

  /** Names, in the order `FE.extract` returns them. */
  FE.FEATURES = [
    'log_n', 'seasonal_period',
    'x_acf1', 'x_acf10', 'diff1_acf1', 'diff1_acf10', 'diff2_acf1', 'diff2_acf10',
    'seas_acf1', 'sdiff_acf1',
    'x_pacf5', 'diff1_pacf5',
    'entropy', 'trend_strength', 'seasonal_strength', 'spike',
    'linearity', 'curvature', 'e_acf1', 'e_acf10',
    'unitroot_kpss', 'unitroot_adf', 'ndiffs', 'nsdiffs',
    'stability', 'lumpiness', 'crossing_points', 'flat_spots',
    'hurst', 'nonlinearity',
    'arch_lm', 'heterogeneity',
    'ses_alpha', 'holt_alpha', 'holt_beta', 'damped_phi',
    'cv', 'skewness', 'kurtosis', 'zero_share',
    'last_over_mean', 'diff_mean_ratio', 'series_slope', 'peak', 'trough'
  ];

  function safe(v, fallback) {
    return isFinite(v) ? v : (fallback === undefined ? 0 : fallback);
  }

  /** ACF at lag 1 and the sum of squared ACF over the first 10 lags. */
  function acfPair(y) {
    if (y.length < 4) return [0, 0];
    const a = ST.acf(y, Math.min(10, y.length - 2));
    let s = 0;
    for (let i = 1; i < a.length; i++) s += a[i] * a[i];
    return [safe(a[1]), safe(s)];
  }

  /**
   * Spectral entropy: the entropy of the normalised periodogram. Near 0 means
   * the series is dominated by a few frequencies and is highly forecastable;
   * near 1 means it is close to white noise and nothing will forecast it well.
   * This is the single most useful "should I even try" feature.
   */
  function spectralEntropy(y) {
    const n = y.length;
    if (n < 8) return 1;
    const mu = N.mean(y);
    const z = y.map((v) => v - mu);
    const half = Math.floor(n / 2);
    const power = [];
    let total = 0;
    for (let k = 1; k <= half; k++) {
      let re = 0, im = 0;
      const w = (2 * Math.PI * k) / n;
      for (let t = 0; t < n; t++) { re += z[t] * Math.cos(w * t); im -= z[t] * Math.sin(w * t); }
      const p = (re * re + im * im) / n;
      power.push(p); total += p;
    }
    if (!(total > 0)) return 1;
    let h = 0;
    for (let i = 0; i < power.length; i++) {
      const p = power[i] / total;
      if (p > 1e-12) h -= p * Math.log(p);
    }
    return safe(h / Math.log(power.length), 1);
  }

  /**
   * Trend and seasonal strength, and the properties of the remainder, read off
   * an STL decomposition. Strength is 1 - Var(remainder)/Var(component +
   * remainder): 0 when the component explains nothing, approaching 1 when it
   * explains everything.
   */
  function decompositionFeatures(y, m) {
    const out = {
      trend_strength: 0, seasonal_strength: 0, spike: 0,
      linearity: 0, curvature: 0, e_acf1: 0, e_acf10: 0
    };
    let dec = null;
    try {
      dec = m >= 2 && y.length >= 2 * m + 4 ? ST.stl(y, m) : null;
    } catch (e) { dec = null; }

    let trend, remainder, seasonal;
    if (dec && dec.trend && dec.remainder) {
      trend = dec.trend; remainder = dec.remainder; seasonal = dec.seasonal;
    } else {
      // No usable seasonal decomposition: a loess trend and its residual still
      // give a meaningful trend strength.
      try { trend = ST.loess(y, Math.max(0.3, Math.min(1, 10 / y.length))); }
      catch (e) { trend = N.rep(N.mean(y), y.length); }
      remainder = y.map((v, i) => v - trend[i]);
      seasonal = null;
    }

    const vr = N.variance(remainder);
    const vtr = N.variance(trend.map((v, i) => v + remainder[i]));
    out.trend_strength = vtr > 1e-12 ? N.clamp(1 - vr / vtr, 0, 1) : 0;
    if (seasonal) {
      const vsr = N.variance(seasonal.map((v, i) => v + remainder[i]));
      out.seasonal_strength = vsr > 1e-12 ? N.clamp(1 - vr / vsr, 0, 1) : 0;
    }

    // Spikiness: how much the remainder variance moves when one point is
    // dropped. A series with one huge outlier scores high.
    const n = remainder.length;
    if (n > 3 && vr > 1e-12) {
      const looVars = [];
      const s1 = N.sum(remainder), s2 = N.sum(remainder.map((v) => v * v));
      for (let i = 0; i < n; i++) {
        const k = n - 1;
        const mu = (s1 - remainder[i]) / k;
        looVars.push((s2 - remainder[i] * remainder[i]) / k - mu * mu);
      }
      out.spike = safe(N.variance(looVars) / (vr * vr), 0);
    }

    // Shape of the trend, as the linear and quadratic coefficients of an
    // orthogonal polynomial fit — scaled by the trend's own spread so the
    // numbers are comparable across series.
    if (n > 4) {
      const t = [], X = [];
      for (let i = 0; i < n; i++) {
        const u = (2 * i) / (n - 1) - 1;               // t on [-1, 1]
        t.push(u);
        X.push([1, u, 1.5 * u * u - 0.5]);             // constant, linear, quadratic (orthogonal)
      }
      const fit = N.ols(X, trend);
      const sd = N.sd(trend) || 1;
      if (fit && fit.beta) {
        out.linearity = safe(fit.beta[1] / sd, 0);
        out.curvature = safe(fit.beta[2] / sd, 0);
      }
    }

    const ep = acfPair(remainder);
    out.e_acf1 = ep[0]; out.e_acf10 = ep[1];
    return out;
  }

  /**
   * Stability and lumpiness: the series is cut into non-overlapping tiles of
   * one seasonal cycle and the variance of the tile means (stability) and of
   * the tile variances (lumpiness) is measured. Together they say whether the
   * level and the noise are constant over time.
   */
  function tiledFeatures(y, m) {
    const width = Math.max(2, m >= 2 ? m : Math.min(10, Math.floor(y.length / 4) || 2));
    const means = [], vars = [];
    for (let i = 0; i + width <= y.length; i += width) {
      const tile = y.slice(i, i + width);
      means.push(N.mean(tile)); vars.push(N.variance(tile));
    }
    if (means.length < 2) return { stability: 0, lumpiness: 0 };
    const scale = Math.abs(N.mean(y)) + 1e-9;
    return {
      stability: safe(N.variance(means) / (scale * scale), 0),
      lumpiness: safe(N.variance(vars) / (scale * scale * scale * scale), 0)
    };
  }

  /** How often the series crosses its own median — a simple roughness measure. */
  function crossingPoints(y) {
    const med = N.median(y);
    let c = 0;
    for (let i = 1; i < y.length; i++) {
      if ((y[i - 1] <= med) !== (y[i] <= med)) c++;
    }
    return c / Math.max(1, y.length - 1);
  }

  /** Longest run of (near) identical values, as a share of the series. */
  function flatSpots(y) {
    const rng = N.max(y) - N.min(y);
    if (!(rng > 0)) return 1;
    const tol = rng * 1e-6;
    let best = 1, run = 1;
    for (let i = 1; i < y.length; i++) {
      run = Math.abs(y[i] - y[i - 1]) <= tol ? run + 1 : 1;
      if (run > best) best = run;
    }
    return best / y.length;
  }

  /**
   * Hurst exponent by rescaled range, which distinguishes a mean-reverting
   * series (H < 0.5) from a trending / long-memory one (H > 0.5).
   */
  function hurst(y) {
    const n = y.length;
    if (n < 16) return 0.5;
    const pts = [];
    for (let size = 8; size <= n; size = Math.floor(size * 2)) {
      const chunks = Math.floor(n / size);
      if (!chunks) break;
      const rs = [];
      for (let c = 0; c < chunks; c++) {
        const seg = y.slice(c * size, (c + 1) * size);
        const mu = N.mean(seg);
        let cum = 0, lo = 0, hi = 0;
        for (let i = 0; i < seg.length; i++) {
          cum += seg[i] - mu;
          if (cum < lo) lo = cum;
          if (cum > hi) hi = cum;
        }
        const s = N.sd(seg);
        if (s > 1e-12) rs.push((hi - lo) / s);
      }
      if (rs.length) pts.push([Math.log(size), Math.log(N.mean(rs) || 1e-9)]);
    }
    if (pts.length < 2) return 0.5;
    const X = pts.map((p) => [1, p[0]]);
    const fit = N.ols(X, pts.map((p) => p[1]));
    return fit && fit.beta ? N.clamp(safe(fit.beta[1], 0.5), 0, 1.5) : 0.5;
  }

  /**
   * Teräsvirta-style nonlinearity: how much extra variance a quadratic and
   * cubic function of the first lag explains beyond the linear AR(1).
   */
  function nonlinearity(y) {
    const n = y.length;
    if (n < 12) return 0;
    const sd = N.sd(y) || 1, mu = N.mean(y);
    const z = y.map((v) => (v - mu) / sd);
    const X = [], X2 = [], t = [];
    for (let i = 1; i < n; i++) {
      X.push([1, z[i - 1]]);
      X2.push([1, z[i - 1], z[i - 1] * z[i - 1], z[i - 1] * z[i - 1] * z[i - 1]]);
      t.push(z[i]);
    }
    const a = N.ols(X, t), b = N.ols(X2, t);
    if (!a || !b) return 0;
    const ssrA = N.sum(a.resid.map((v) => v * v));
    const ssrB = N.sum(b.resid.map((v) => v * v));
    return ssrA > 1e-12 ? safe(N.clamp(1 - ssrB / ssrA, 0, 1), 0) : 0;
  }

  /** Engle's ARCH LM statistic on the squared residuals about the mean. */
  function archLM(y) {
    const n = y.length;
    if (n < 16) return 0;
    const mu = N.mean(y);
    const e2 = y.map((v) => (v - mu) * (v - mu));
    const lags = Math.min(4, Math.floor(n / 5));
    const X = [], t = [];
    for (let i = lags; i < n; i++) {
      const row = [1];
      for (let l = 1; l <= lags; l++) row.push(e2[i - l]);
      X.push(row); t.push(e2[i]);
    }
    const fit = N.ols(X, t);
    if (!fit) return 0;
    const ss = N.variance(t);
    if (!(ss > 1e-12)) return 0;
    const r2 = 1 - N.variance(fit.resid) / ss;
    return safe(N.clamp(r2, 0, 1), 0);
  }

  /**
   * Smoothing parameters, fitted directly. These say something no summary
   * statistic does: how fast the level and the trend of *this* series actually
   * need to adapt. A near-zero alpha means a stable mean; alpha near one means
   * the last observation is all that matters.
   */
  function smoothingFeatures(y) {
    const out = { ses_alpha: 0.5, holt_alpha: 0.5, holt_beta: 0.05, damped_phi: 0.95 };
    const MD = global.MODELS;
    if (!MD) return out;
    try {
      const ses = MD.fitSES && MD.fitSES(y);
      if (ses && ses.params && isFinite(ses.params.alpha)) out.ses_alpha = ses.params.alpha;
    } catch (e) { /* keep the default */ }
    try {
      const holt = MD.fitHolt && MD.fitHolt(y, false);
      if (holt && holt.params) {
        if (isFinite(holt.params.alpha)) out.holt_alpha = holt.params.alpha;
        if (isFinite(holt.params.beta)) out.holt_beta = holt.params.beta;
      }
    } catch (e) { /* keep the default */ }
    try {
      const d = MD.fitHolt && MD.fitHolt(y, true);
      if (d && d.params && isFinite(d.params.phi)) out.damped_phi = d.params.phi;
    } catch (e) { /* keep the default */ }
    return out;
  }

  /**
   * The full feature vector for one series.
   *
   * @param {Array<number>} y the series, oldest first
   * @param {number} m seasonal period (1 for none)
   * @returns {Array<number>} values in `FE.FEATURES` order, all finite
   */
  FE.extract = function (y, m) {
    y = y.filter(isFinite);
    const n = y.length;
    if (n < 4) return N.rep(0, FE.FEATURES.length);
    m = m >= 2 ? Math.round(m) : 1;

    // Work on a scale-free copy: features must not depend on the units.
    const scale = N.mean(y.map(Math.abs)) || 1;
    const z = y.map((v) => v / scale);

    const d1 = ST.diff(z, 1, 1);
    const d2 = d1.length > 2 ? ST.diff(d1, 1, 1) : d1;
    const sd1 = m >= 2 && n > m + 2 ? ST.diff(z, m, 1) : d1;

    const a0 = acfPair(z), a1 = acfPair(d1), a2 = acfPair(d2), as = acfPair(sd1);
    const seasAcf = m >= 2 && n > m + 2 ? safe(ST.acf(z, m)[m]) : 0;

    function pacf5(v) {
      if (v.length < 8) return 0;
      try {
        const p = ST.pacf(v, Math.min(5, v.length - 3));
        let s = 0;
        for (let i = 1; i < p.length; i++) s += p[i] * p[i];
        return safe(s);
      } catch (e) { return 0; }
    }

    const dec = decompositionFeatures(z, m);
    const tiled = tiledFeatures(z, m);
    const sm = smoothingFeatures(z);

    let kpss = 0, adf = 0, nd = 0, nsd = 0;
    try { const k = ST.kpssTest(z); kpss = safe(k && k.stat, 0); } catch (e) { /* leave 0 */ }
    try { const a = ST.adfTest(z); adf = safe(a && a.stat, 0); } catch (e) { /* leave 0 */ }
    try { nd = safe(ST.ndiffs(z), 0); } catch (e) { /* leave 0 */ }
    try { nsd = m >= 2 ? safe(ST.nsdiffs(z, m), 0) : 0; } catch (e) { /* leave 0 */ }

    const mu = N.mean(z), sdv = N.sd(z);
    const zeros = z.filter((v) => v === 0).length / n;
    const diffs = d1.length ? N.mean(d1.map(Math.abs)) : 0;

    // Where in the seasonal cycle the largest and smallest values sit — the
    // only features that encode seasonal *phase* rather than strength.
    let peak = 0, trough = 0;
    if (m >= 2 && n >= m) {
      const byPhase = [];
      for (let p = 0; p < m; p++) {
        const vals = [];
        for (let i = p; i < n; i += m) vals.push(z[i]);
        byPhase.push(vals.length ? N.mean(vals) : 0);
      }
      let bi = 0, si = 0;
      for (let p = 1; p < m; p++) {
        if (byPhase[p] > byPhase[bi]) bi = p;
        if (byPhase[p] < byPhase[si]) si = p;
      }
      peak = bi / m; trough = si / m;
    }

    let slope = 0;
    {
      const X = [], t = [];
      for (let i = 0; i < n; i++) { X.push([1, i / (n - 1)]); t.push(z[i]); }
      const fit = N.ols(X, t);
      if (fit && fit.beta) slope = safe(fit.beta[1] / (sdv || 1), 0);
    }

    const v = [
      Math.log(n), m,
      a0[0], a0[1], a1[0], a1[1], a2[0], a2[1],
      seasAcf, as[0],
      pacf5(z), pacf5(d1),
      spectralEntropy(z), dec.trend_strength, dec.seasonal_strength, dec.spike,
      dec.linearity, dec.curvature, dec.e_acf1, dec.e_acf10,
      kpss, adf, nd, nsd,
      tiled.stability, tiled.lumpiness, crossingPoints(z), flatSpots(z),
      hurst(z), nonlinearity(z),
      archLM(z), safe(N.sd(d1) / (sdv || 1), 0),
      sm.ses_alpha, sm.holt_alpha, sm.holt_beta, sm.damped_phi,
      safe(sdv / (Math.abs(mu) + 1e-9), 0), safe(N.skewness(z), 0), safe(N.kurtosis(z), 0), zeros,
      safe(z[n - 1] / (mu || 1e-9), 1), safe(diffs / (Math.abs(mu) + 1e-9), 0), slope, peak, trough
    ];

    // Nothing downstream may ever see a NaN or an infinity, and extreme values
    // are clipped: a single pathological series must not dominate the bins.
    return v.map((x) => N.clamp(safe(x, 0), -1e6, 1e6));
  };

  global.FEATURES = FE;
})(typeof window !== 'undefined' ? window : globalThis);
