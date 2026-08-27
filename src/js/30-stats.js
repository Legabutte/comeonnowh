/* ============================================================================
 * Forecast Studio — Statistical engine
 * Correlogram estimation, formal hypothesis tests (ADF, KPSS, Ljung-Box,
 * Jarque-Bera, Mann-Kendall, Breusch-Pagan, structural breaks), loess/STL
 * decomposition, outlier screening and demand-pattern classification.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const ST = {};

  /* --------------------------------------------------------- correlogram */

  /** Sample autocorrelation function (lag 0..maxLag). */
  ST.acf = function (y, maxLag) {
    const n = y.length;
    maxLag = Math.min(maxLag == null ? Math.floor(10 * Math.log10(n)) : maxLag, n - 1);
    const m = N.mean(y);
    let c0 = 0;
    for (let i = 0; i < n; i++) { const d = y[i] - m; c0 += d * d; }
    const out = [1];
    for (let k = 1; k <= maxLag; k++) {
      let s = 0;
      for (let i = k; i < n; i++) s += (y[i] - m) * (y[i - k] - m);
      out.push(c0 > 0 ? s / c0 : 0);
    }
    return out;
  };

  /** Partial autocorrelations via the Durbin–Levinson recursion. */
  ST.pacf = function (y, maxLag) {
    const r = ST.acf(y, maxLag);
    const K = r.length - 1;
    const out = [];
    let phiPrev = [];
    for (let k = 1; k <= K; k++) {
      let num = r[k];
      for (let j = 1; j < k; j++) num -= phiPrev[j - 1] * r[k - j];
      let den = 1;
      for (let j = 1; j < k; j++) den -= phiPrev[j - 1] * r[j];
      const phikk = den !== 0 ? num / den : 0;
      const phi = [];
      for (let j = 1; j < k; j++) phi.push(phiPrev[j - 1] - phikk * phiPrev[k - j - 1]);
      phi.push(phikk);
      phiPrev = phi;
      out.push(phikk);
    }
    return out;
  };

  /** Ljung–Box portmanteau test for residual autocorrelation. */
  ST.ljungBox = function (y, lags, fitdf) {
    const n = y.length;
    lags = Math.min(lags || Math.max(1, Math.min(10, Math.floor(n / 5))), n - 2);
    const r = ST.acf(y, lags);
    let q = 0;
    for (let k = 1; k <= lags; k++) q += (r[k] * r[k]) / (n - k);
    q *= n * (n + 2);
    const df = Math.max(1, lags - (fitdf || 0));
    return { statistic: q, df: df, p: N.chi2Sf(q, df), lags: lags };
  };

  /* -------------------------------------------------------- unit root tests */

  const ADF_P = [0.01, 0.025, 0.05, 0.10, 0.90, 0.95, 0.975, 0.99];
  const ADF_N = [25, 50, 100, 250, 500, 100000];
  // Critical values for the constant+trend specification (Dickey–Fuller / Banerjee et al.)
  const ADF_TABLE = [
    [-4.38, -4.15, -4.04, -3.99, -3.98, -3.96],
    [-3.95, -3.80, -3.73, -3.69, -3.68, -3.66],
    [-3.60, -3.50, -3.45, -3.43, -3.42, -3.41],
    [-3.24, -3.18, -3.15, -3.13, -3.13, -3.12],
    [-1.14, -1.19, -1.22, -1.23, -1.24, -1.25],
    [-0.80, -0.87, -0.90, -0.92, -0.93, -0.94],
    [-0.50, -0.58, -0.62, -0.64, -0.65, -0.66],
    [-0.15, -0.24, -0.28, -0.31, -0.32, -0.33]
  ];

  function interp(xs, ys, x) {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[xs.length - 1]) return ys[ys.length - 1];
    for (let i = 1; i < xs.length; i++) {
      if (x <= xs[i]) {
        const t = (x - xs[i - 1]) / (xs[i] - xs[i - 1]);
        return ys[i - 1] + t * (ys[i] - ys[i - 1]);
      }
    }
    return ys[ys.length - 1];
  }

  /**
   * Augmented Dickey–Fuller test (constant and trend included).
   * H0: the series contains a unit root.
   */
  ST.adfTest = function (y, lagOrder) {
    const n = y.length;
    const k = lagOrder == null ? Math.max(1, Math.floor(Math.pow(n - 1, 1 / 3))) : lagOrder;
    if (n < k + 6) return null;
    const dy = [];
    for (let i = 1; i < n; i++) dy.push(y[i] - y[i - 1]);
    const X = [], Y = [];
    for (let t = k; t < dy.length; t++) {
      const row = [1, t + 1, y[t]]; // intercept, trend, y_{t-1}
      for (let j = 1; j <= k; j++) row.push(dy[t - j]);
      X.push(row); Y.push(dy[t]);
    }
    if (X.length <= X[0].length + 1) return null;
    const fit = N.ols(X, Y);
    if (!fit) return null;
    const stat = fit.t[2];
    const crit = ADF_TABLE.map((row) => interp(ADF_N, row, X.length));
    let p = interp(crit, ADF_P, stat);
    p = N.clamp(p, 0.01, 0.99);
    return {
      statistic: stat, p: p, lags: k, n: X.length,
      crit: { '1%': crit[0], '5%': crit[2], '10%': crit[3] },
      truncated: stat < crit[0] ? 'lower' : stat > crit[crit.length - 1] ? 'upper' : null
    };
  };

  const KPSS_CRIT_LEVEL = { p: [0.10, 0.05, 0.025, 0.01], v: [0.347, 0.463, 0.574, 0.739] };
  const KPSS_CRIT_TREND = { p: [0.10, 0.05, 0.025, 0.01], v: [0.119, 0.146, 0.176, 0.216] };

  /**
   * KPSS test. H0: the series is (trend-)stationary — the mirror image of ADF.
   * @param {string} type 'level' or 'trend'
   */
  ST.kpssTest = function (y, type) {
    type = type || 'level';
    const n = y.length;
    if (n < 8) return null;
    const X = [], Y = [];
    for (let t = 0; t < n; t++) { X.push(type === 'trend' ? [1, t + 1] : [1]); Y.push(y[t]); }
    const fit = N.ols(X, Y);
    if (!fit) return null;
    const e = fit.resid;
    const S = N.cumsum(e);
    let num = 0;
    for (let t = 0; t < n; t++) num += S[t] * S[t];
    // Long-run variance, Bartlett kernel, Newey–West style bandwidth.
    const L = Math.max(1, Math.floor(4 * Math.pow(n / 100, 0.25)));
    let s2 = N.sum(e.map((v) => v * v)) / n;
    for (let l = 1; l <= L; l++) {
      let g = 0;
      for (let t = l; t < n; t++) g += e[t] * e[t - l];
      g /= n;
      s2 += 2 * (1 - l / (L + 1)) * g;
    }
    const stat = num / (n * n * s2);
    const tab = type === 'trend' ? KPSS_CRIT_TREND : KPSS_CRIT_LEVEL;
    let p;
    if (stat <= tab.v[0]) p = 0.10;
    else if (stat >= tab.v[3]) p = 0.01;
    else p = interp(tab.v, tab.p, stat);
    return {
      statistic: stat, p: p, lags: L, type: type,
      crit: { '10%': tab.v[0], '5%': tab.v[1], '1%': tab.v[3] },
      truncated: stat <= tab.v[0] ? 'upper' : stat >= tab.v[3] ? 'lower' : null
    };
  };

  /**
   * Number of first differences needed for stationarity.
   * KPSS decides, but a variance guard vetoes the difference: differencing a
   * series that is already stationary inflates its variance rather than
   * reducing it, so that ratio catches the borderline KPSS rejections that
   * would otherwise lead to over-differencing.
   */
  ST.ndiffs = function (y, maxD, alpha) {
    maxD = maxD == null ? 2 : maxD;
    // KPSS is run at 10% rather than 5%: on short histories its power against
    // a genuine unit root is poor, and under-differencing an integrated series
    // damages long-horizon forecasts more than over-differencing does. The two
    // guards below absorb the extra false positives that buys.
    alpha = alpha || 0.10;
    let d = 0, s = y.slice();
    while (d < maxD) {
      const n = s.length;
      if (n < 10) break;
      const k = ST.kpssTest(s, 'level');
      if (!k || k.p > alpha) break;      // fail to reject stationarity -> stop
      const ds = ST.diff(s, 1);
      if (ds.length < 8) break;
      // Guard 1: differencing an already-stationary series inflates its
      // variance rather than reducing it.
      if (!(N.variance(ds) < N.variance(s))) break;
      // Guard 2: an integrated series has a lag-1 autocorrelation near one.
      // KPSS is known to over-reject on merely persistent (but stationary)
      // processes, so this second signal has to agree before we difference.
      const rho = ST.acf(s, 1)[1];
      if (!(rho >= N.clamp(1 - 2.5 / Math.sqrt(n), 0.3, 0.9))) break;
      s = ds; d++;
    }
    return d;
  };

  /** Number of seasonal differences, based on the seasonal strength measure. */
  ST.nsdiffs = function (y, m, maxD) {
    if (!m || m < 2) return 0;
    maxD = maxD == null ? 1 : maxD;
    let D = 0, s = y.slice();
    while (D < maxD) {
      if (s.length < 2 * m + 5) break;
      const dec = ST.stl(s, m);
      if (!dec || dec.seasonalStrength < 0.64) break;
      const ds = ST.diff(s, m);
      if (ds.length < m + 4) break;
      if (!(N.variance(ds) < N.variance(s))) break;  // would be over-differencing
      s = ds; D++;
    }
    return D;
  };

  /* ------------------------------------------------------- other tests */

  /** Jarque–Bera normality test. */
  ST.jarqueBera = function (y) {
    const n = y.length;
    if (n < 8) return null;
    const s = N.skewness(y), k = N.kurtosis(y);
    const jb = (n / 6) * (s * s + (k * k) / 4);
    return { statistic: jb, p: N.chi2Sf(jb, 2), skew: s, kurt: k };
  };

  /** Mann–Kendall non-parametric monotonic trend test. */
  ST.mannKendall = function (y) {
    const n = y.length;
    if (n < 8) return null;
    let S = 0;
    for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) S += Math.sign(y[j] - y[i]);
    // Tie correction
    const counts = {};
    y.forEach((v) => { counts[v] = (counts[v] || 0) + 1; });
    let tieAdj = 0;
    Object.keys(counts).forEach(function (k) { const t = counts[k]; if (t > 1) tieAdj += t * (t - 1) * (2 * t + 5); });
    const varS = (n * (n - 1) * (2 * n + 5) - tieAdj) / 18;
    const z = S > 0 ? (S - 1) / Math.sqrt(varS) : S < 0 ? (S + 1) / Math.sqrt(varS) : 0;
    // Theil–Sen slope
    const slopes = [];
    for (let i = 0; i < n - 1; i++) for (let j = i + 1; j < n; j++) slopes.push((y[j] - y[i]) / (j - i));
    return { S: S, z: z, p: 2 * (1 - N.normCdf(Math.abs(z))), sensSlope: N.median(slopes) };
  };

  /** Breusch–Pagan style test for changing variance against time. */
  ST.heteroscedasticity = function (resid) {
    const n = resid.length;
    if (n < 12) return null;
    const g = resid.map((e) => e * e);
    const gm = N.mean(g);
    if (!(gm > 0)) return null;
    const X = [], Y = [];
    for (let t = 0; t < n; t++) { X.push([1, t + 1]); Y.push(g[t] / gm); }
    const fit = N.ols(X, Y);
    if (!fit) return null;
    const ybar = N.mean(Y);
    const ssr = N.sum(fit.fitted.map((f) => (f - ybar) * (f - ybar)));
    const lm = ssr / 2;
    return { statistic: lm, p: N.chi2Sf(lm, 1), increasing: fit.beta[1] > 0 };
  };

  /**
   * Scan for a level/trend break with a sequence of Chow F statistics.
   * Reports the strongest candidate break point.
   */
  ST.structuralBreak = function (y) {
    const n = y.length;
    if (n < 20) return null;
    const t = N.range(0, n).map((i) => i + 1);
    const full = N.ols(t.map((v) => [1, v]), y);
    if (!full) return null;
    const trim = Math.max(4, Math.floor(0.15 * n));
    let best = null;
    for (let b = trim; b <= n - trim; b++) {
      const f1 = N.ols(t.slice(0, b).map((v) => [1, v]), y.slice(0, b));
      const f2 = N.ols(t.slice(b).map((v) => [1, v]), y.slice(b));
      if (!f1 || !f2) continue;
      const sseR = full.sse, sseU = f1.sse + f2.sse;
      if (!(sseU > 0)) continue;
      const F = ((sseR - sseU) / 2) / (sseU / (n - 4));
      if (!best || F > best.F) best = { index: b, F: F };
    }
    if (!best) return null;
    // The supremum of many F tests needs a stiffer threshold than the plain F
    // distribution; the Andrews (1993) 5% critical value for two parameters and
    // 15% trimming is used as the reference point.
    const p = N.fSf(best.F, 2, n - 4);
    return { index: best.index, F: best.F, p: p, significant: best.F > 11.0 };
  };

  /* ------------------------------------------------- differencing helpers */

  ST.diff = function (y, lag, times) {
    lag = lag || 1; times = times == null ? 1 : times;
    let s = y.slice();
    for (let k = 0; k < times; k++) {
      const o = [];
      for (let i = lag; i < s.length; i++) o.push(s[i] - s[i - lag]);
      s = o;
    }
    return s;
  };

  /* --------------------------------------------------------------- loess */

  /**
   * Local regression at the given evaluation points.
   * @param {Array} y  values observed at x = 0..n-1
   * @param {number} q number of neighbours in the local window
   * @param {number} degree 0, 1 or 2
   * @param {Array} rw optional robustness weights
   * @param {Array} at evaluation abscissae (defaults to 0..n-1)
   */
  ST.loess = function (y, q, degree, rw, at, jump) {
    const n = y.length;
    degree = degree == null ? 1 : degree;
    q = Math.max(degree + 1, Math.min(Math.round(q), n));
    at = at || N.range(0, n);

    // Cleveland's jump: with a wide window the fit barely moves between
    // neighbouring points, so evaluate on a coarse grid and interpolate
    // between. A span of 500 over 1000 points costs O(n·q) per call otherwise,
    // which is what made long daily series take tens of seconds.
    if (jump == null) jump = Math.max(1, Math.floor(q / 10));
    if (jump > 1 && at.length > 4 * jump) {
      const grid = [];
      for (let i = 0; i < at.length; i += jump) grid.push(at[i]);
      if (grid[grid.length - 1] !== at[at.length - 1]) grid.push(at[at.length - 1]);
      const fitted = ST.loess(y, q, degree, rw, grid, 1);
      const res = new Array(at.length);
      let gi = 0;
      for (let i = 0; i < at.length; i++) {
        while (gi < grid.length - 2 && grid[gi + 1] < at[i]) gi++;
        const x0 = grid[gi], x1 = grid[gi + 1];
        if (x1 == null || x1 === x0) { res[i] = fitted[gi]; continue; }
        const t = (at[i] - x0) / (x1 - x0);
        res[i] = fitted[gi] + t * (fitted[gi + 1] - fitted[gi]);
      }
      return res;
    }

    const out = [];
    for (let idx = 0; idx < at.length; idx++) {
      const x0 = at[idx];
      // Window: the q points nearest to x0
      let lo = Math.max(0, Math.min(n - q, Math.round(x0) - Math.floor(q / 2)));
      let hi = lo + q - 1;
      if (hi > n - 1) { hi = n - 1; lo = Math.max(0, hi - q + 1); }
      let h = Math.max(Math.abs(x0 - lo), Math.abs(x0 - hi));
      if (q > n) h += (q - n) / 2;
      if (h <= 0) h = 1;
      const xs = [], ws = [];
      let wsum = 0;
      for (let i = lo; i <= hi; i++) {
        const u = Math.abs(i - x0) / h;
        let w = u < 1 ? Math.pow(1 - u * u * u, 3) : 0;
        if (rw) w *= rw[i];
        xs.push(i); ws.push(w); wsum += w;
      }
      if (wsum <= 0) { out.push(y[N.clamp(Math.round(x0), 0, n - 1)]); continue; }
      if (degree === 0) {
        let s = 0;
        for (let i = 0; i < xs.length; i++) s += ws[i] * y[xs[i]];
        out.push(s / wsum);
        continue;
      }
      // Weighted polynomial fit of the requested degree
      const k = degree + 1;
      const XtX = [], Xty = new Array(k).fill(0);
      for (let a = 0; a < k; a++) XtX.push(new Array(k).fill(0));
      for (let i = 0; i < xs.length; i++) {
        const w = ws[i]; if (w === 0) continue;
        const dx = xs[i] - x0;
        const basis = [1];
        for (let d = 1; d < k; d++) basis.push(basis[d - 1] * dx);
        for (let a = 0; a < k; a++) {
          for (let b = 0; b < k; b++) XtX[a][b] += w * basis[a] * basis[b];
          Xty[a] += w * basis[a] * y[xs[i]];
        }
      }
      const beta = N.solve(XtX, Xty);
      if (!beta || !isFinite(beta[0])) {
        let s = 0; for (let i = 0; i < xs.length; i++) s += ws[i] * y[xs[i]];
        out.push(s / wsum);
      } else out.push(beta[0]); // value at dx = 0
    }
    return out;
  };

  function nextOdd(x) { const r = Math.round(x); return r % 2 === 0 ? r + 1 : r; }

  function movingAverage(y, k) {
    const out = [];
    for (let i = 0; i + k <= y.length; i++) {
      let s = 0; for (let j = 0; j < k; j++) s += y[i + j];
      out.push(s / k);
    }
    return out;
  }

  /**
   * Seasonal-Trend decomposition by loess (Cleveland et al., 1990).
   * Falls back to a trend-only decomposition when the series is too short
   * to support a seasonal component.
   * @returns {{trend, seasonal, remainder, seasonalStrength, trendStrength, m}}
   */
  ST.stl = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    if (!m || m < 2 || n < 2 * m) {
      // Trend + remainder only
      const trend = ST.loess(y, Math.max(5, nextOdd(n * 0.4)), 1);
      const remainder = y.map((v, i) => v - trend[i]);
      return {
        trend: trend, seasonal: N.rep(0, n), remainder: remainder, m: m || 1,
        seasonalStrength: 0,
        trendStrength: strength(remainder, remainder.map((r, i) => r + trend[i] - N.mean(trend))),
        periodic: false, insufficient: true
      };
    }
    const cycles = Math.floor(n / m);
    // Each cycle-subseries holds only `cycles` observations. Fitting a local
    // line through a handful of points overfits badly — and the robustness
    // weights then amplify it, because the smoother chases the points it still
    // trusts. Below a comfortable number of cycles the subseries smoother is
    // held to a plain (degree-0) mean, which is Cleveland's "periodic" case.
    const periodic = opts.periodic != null ? opts.periodic : cycles < 7;
    const ns = periodic ? 10 * n + 1 : nextOdd(Math.max(7, opts.ns || 11));
    const nt = nextOdd(Math.max(3, opts.nt || Math.ceil(1.5 * m / (1 - 1.5 / ns))));
    const nl = nextOdd(Math.max(3, opts.nl || m));
    const inner = opts.inner || (opts.robust ? 1 : 2);
    const outer = opts.outer || (opts.robust ? 10 : 0);

    let trend = N.rep(0, n);
    let seasonal = N.rep(0, n);
    let rw = null;

    for (let o = 0; o <= outer; o++) {
      for (let it = 0; it < inner; it++) {
        // 1. detrend
        const detr = y.map((v, i) => v - trend[i]);
        // 2. cycle-subseries smoothing, extended one cycle either side
        const C = new Array(n + 2 * m).fill(0);
        for (let s = 0; s < m; s++) {
          const idx = [];
          for (let i = s; i < n; i += m) idx.push(i);
          const sub = idx.map((i) => detr[i]);
          const subRw = rw ? idx.map((i) => rw[i]) : null;
          const at = N.range(-1, sub.length + 1);
          // Degree 1 needs enough points in the subseries to be meaningful.
          const subDegree = periodic || sub.length < 7 ? 0 : 1;
          const sm = ST.loess(sub, subDegree === 0 ? sub.length : Math.min(ns, sub.length), subDegree, subRw, at);
          for (let j = 0; j < sm.length; j++) {
            const pos = s + (j - 1) * m + m;
            if (pos >= 0 && pos < C.length) C[pos] = sm[j];
          }
        }
        // 3. low-pass filter of the extended seasonal series
        let L = movingAverage(C, m);
        L = movingAverage(L, m);
        L = movingAverage(L, 3);
        L = ST.loess(L, Math.min(nl, L.length), 1);
        // 4. seasonal component
        for (let i = 0; i < n; i++) seasonal[i] = C[i + m] - (L[i] != null ? L[i] : 0);
        // 5. deseasonalise and re-estimate the trend
        const deseas = y.map((v, i) => v - seasonal[i]);
        trend = ST.loess(deseas, Math.min(nt, n), 1, rw);
      }
      if (o < outer) {
        const rem = y.map((v, i) => v - trend[i] - seasonal[i]);
        const h = 6 * N.median(rem.map(Math.abs));
        rw = rem.map(function (r) {
          if (!(h > 0)) return 1;
          const u = Math.abs(r) / h;
          return u >= 1 ? 0 : Math.pow(1 - u * u, 2);
        });
      }
    }
    const remainder = y.map((v, i) => v - trend[i] - seasonal[i]);
    return {
      trend: trend, seasonal: seasonal, remainder: remainder, m: m,
      seasonalStrength: strength(remainder, remainder.map((r, i) => r + seasonal[i])),
      trendStrength: strength(remainder, remainder.map((r, i) => r + trend[i])),
      periodic: periodic, insufficient: false
    };
  };

  /** F_S = max(0, 1 - Var(R) / Var(R + component)) — Wang, Smith & Hyndman. */
  function strength(remainder, combined) {
    const vr = N.variance(remainder), vc = N.variance(combined);
    if (!(vc > 0)) return 0;
    return N.clamp(1 - vr / vc, 0, 1);
  }
  ST.strength = strength;

  /** Classical decomposition — kept for its readable seasonal index table. */
  ST.classicalDecompose = function (y, m, multiplicative) {
    const n = y.length;
    if (!m || m < 2 || n < 2 * m) return null;
    // Centred moving average
    const trend = new Array(n).fill(null);
    const half = Math.floor(m / 2);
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
    const detr = y.map((v, i) => (trend[i] == null ? null : (multiplicative ? (trend[i] !== 0 ? v / trend[i] : null) : v - trend[i])));
    const idx = [];
    for (let s = 0; s < m; s++) {
      const vals = [];
      for (let i = s; i < n; i += m) if (detr[i] != null && isFinite(detr[i])) vals.push(detr[i]);
      idx.push(vals.length ? N.median(vals) : (multiplicative ? 1 : 0));
    }
    // Normalise
    if (multiplicative) { const mu = N.mean(idx); if (mu > 0) for (let s = 0; s < m; s++) idx[s] /= mu; }
    else { const mu = N.mean(idx); for (let s = 0; s < m; s++) idx[s] -= mu; }
    return { trend: trend, indices: idx, multiplicative: !!multiplicative };
  };

  /* ------------------------------------------------- multiple seasonality */

  /**
   * Multiple seasonal-trend decomposition by loess (MSTL).
   *
   * Daily data usually carries a weekly rhythm and a yearly one at the same
   * time; hourly data carries a daily and a weekly one. A single STL can only
   * hold one, so each component is extracted in turn against the series with the
   * other components already removed, and the whole thing is iterated.
   *
   * @param {Array<number>} y
   * @param {Array<number>} periods ascending seasonal periods
   * @returns {{trend, seasonals:Array<Array>, seasonal, remainder, periods, strengths}}
   */
  ST.mstl = function (y, periods, opts) {
    opts = opts || {};
    const n = y.length;
    const usable = (periods || []).filter((p) => p >= 2 && n >= 2 * p + 4)
      .slice().sort((a, b) => a - b);
    if (!usable.length) return null;

    const seasonals = usable.map(() => N.rep(0, n));
    let trend = N.rep(0, n);
    const iterations = opts.iterations || 2;

    for (let it = 0; it < iterations; it++) {
      for (let k = 0; k < usable.length; k++) {
        // Remove every other seasonal component, then read this one off.
        const partial = y.map(function (v, i) {
          let acc = v;
          for (let j = 0; j < usable.length; j++) if (j !== k) acc -= seasonals[j][i];
          return acc;
        });
        const dec = ST.stl(partial, usable[k], { robust: opts.robust, outer: opts.robust ? 3 : 0 });
        if (!dec) continue;
        seasonals[k] = dec.seasonal.slice();
        trend = dec.trend.slice();
      }
    }

    const seasonal = N.rep(0, n).map(function (_, i) {
      let acc = 0;
      for (let k = 0; k < usable.length; k++) acc += seasonals[k][i];
      return acc;
    });
    const remainder = y.map((v, i) => v - trend[i] - seasonal[i]);
    const strengths = seasonals.map(function (sc) {
      return strength(remainder, remainder.map((r, i) => r + sc[i]));
    });
    return {
      trend: trend, seasonals: seasonals, seasonal: seasonal, remainder: remainder,
      periods: usable, strengths: strengths,
      trendStrength: strength(remainder, remainder.map((r, i) => r + trend[i]))
    };
  };

  /**
   * Find up to `maxCount` seasonal periods in the values, strongest first.
   * Each accepted period is removed before looking for the next, so a weekly
   * rhythm does not mask a yearly one.
   */
  ST.detectPeriods = function (y, maxCount, opts) {
    maxCount = maxCount || 2;
    const found = [];
    let work = y.slice();
    for (let i = 0; i < maxCount; i++) {
      const d = ST.detectPeriod(work, opts);
      if (!d) break;
      if (found.indexOf(d.m) >= 0) break;
      // A period that is a multiple of one already found can represent it
      // entirely (168 contains 24, 28 contains 7), so the longer cycle absorbs
      // the shorter and the pair is not independently identifiable. Only take a
      // second period that is genuinely distinct.
      if (found.length && found.some((f) => d.m % f === 0 || f % d.m === 0)) break;
      found.push(d.m);
      if (i + 1 >= maxCount) break;
      // Strip the component just found before searching again.
      const dec = ST.stl(work, d.m);
      if (!dec) break;
      work = work.map((v, k) => v - dec.seasonal[k]);
    }
    return found.sort((a, b) => a - b);
  };

  /* ------------------------------------------------- seasonal period search */

  /**
   * Strength of a candidate seasonal period, measured directly on the data:
   * the share of detrended variance explained by the period-m seasonal means,
   * adjusted for the m-1 parameters that costs. Adjusting matters — without it
   * every multiple of the true period scores at least as well as the period.
   */
  function periodScore(z, m) {
    const n = z.length;
    if (m < 2 || n < 2 * m + 2) return -Infinity;
    const sums = new Float64Array(m), counts = new Float64Array(m);
    for (let i = 0; i < n; i++) { sums[i % m] += z[i]; counts[i % m]++; }
    // Every phase of the cycle needs at least two observations to mean anything.
    for (let k = 0; k < m; k++) if (counts[k] < 2) return -Infinity;
    let sse = 0;
    for (let i = 0; i < n; i++) { const d = z[i] - sums[i % m] / counts[i % m]; sse += d * d; }
    const mu = N.mean(z);
    let sst = 0;
    for (let i = 0; i < n; i++) { const d = z[i] - mu; sst += d * d; }
    if (!(sst > 0)) return -Infinity;
    const dfe = n - m, dft = n - 1;
    if (dfe <= 1) return -Infinity;
    return 1 - (sse / dfe) / (sst / dft);   // adjusted R^2
  }
  ST.periodScore = periodScore;

  /**
   * Recover the seasonal period from the observations themselves, for when the
   * column labels carry no calendar (bare indices, unrecognised headers).
   *
   * The series is detrended, every feasible period is scored, and the smallest
   * period within a whisker of the best is preferred — a series with period 4
   * also repeats at 8 and 12, and the fundamental is the right answer.
   *
   * @returns {{m, score, acf, candidates}|null}
   */
  ST.detectPeriod = function (y, opts) {
    opts = opts || {};
    const n = y.length;
    const maxM = Math.min(opts.maxM || 60, Math.floor(n / 3));
    if (n < 12 || maxM < 2) return null;

    // Detrend first: an upward trend alone explains variance at every period
    // and would otherwise flatter long candidates.
    const span = Math.max(7, nextOdd(Math.round(n * 0.55)));
    const trend = ST.loess(y, Math.min(span, n), 1);
    const z = y.map((v, i) => v - trend[i]);
    if (!(N.variance(z) > 0)) return null;

    const acf = ST.acf(z, maxM);
    const crit = 1.96 / Math.sqrt(n);

    const scored = [];
    for (let m = 2; m <= maxM; m++) {
      const sc = periodScore(z, m);
      if (isFinite(sc)) scored.push({ m: m, score: sc, acf: acf[m] != null ? acf[m] : 0 });
    }
    if (!scored.length) return null;

    const best = scored.reduce((a, b) => (b.score > a.score ? b : a));
    const minScore = opts.minScore != null ? opts.minScore : 0.25;
    if (best.score < minScore) return null;

    // Prefer the fundamental over its harmonics: among candidates scoring
    // within 10% of the best, take the smallest that divides the best period.
    let chosen = best;
    scored.forEach(function (c) {
      if (c.m >= chosen.m) return;
      if (c.score < best.score - Math.abs(best.score) * 0.10) return;
      if (best.m % c.m !== 0) return;
      chosen = c;
    });

    // A real seasonal period also shows up as positive autocorrelation at its lag.
    if (!(chosen.acf > crit)) return null;

    return {
      m: chosen.m, score: chosen.score, acf: chosen.acf,
      candidates: scored.slice().sort((a, b) => b.score - a.score).slice(0, 5)
    };
  };

  /* ------------------------------------------------------------- outliers */

  /**
   * Outlier screening on the STL remainder (falls back to the raw series).
   * Uses a robust MAD-based rule plus the Tukey fence, and labels each hit.
   */
  ST.outliers = function (y, m) {
    const n = y.length;
    // When the series is strictly positive its noise is usually proportional to
    // its level. Screening on the log scale makes the residuals comparable
    // across the whole span; otherwise late, high-level periods get flagged
    // simply for being noisier in absolute terms.
    const relative = N.min(y) > 0 && N.max(y) / N.min(y) > 1.5;
    const work = relative ? y.map(Math.log) : y;
    let base = work, source = relative ? 'relative (log-scale) deviation' : 'level';
    if (m >= 2 && n >= 2 * m + 4) {
      // Plain (non-robust) STL here on purpose. Robustness weights are designed
      // to isolate extreme points into the remainder, which shrinks the MAD and
      // turns ordinary noise into apparent outliers. The MAD is robust enough
      // on its own to survive the handful of outliers being hunted.
      const dec = ST.stl(work, m);
      base = dec.remainder;
      source = relative ? 'seasonally adjusted relative residual' : 'seasonally adjusted residual';
    } else if (n >= 12) {
      const t = N.range(0, n).map((i) => [1, i + 1]);
      const fit = N.ols(t, work);
      if (fit) { base = fit.resid; source = relative ? 'detrended relative residual' : 'detrended residual'; }
    }
    const med = N.median(base);
    const mad = N.mad(base);
    const q1 = N.quantile(base, 0.25), q3 = N.quantile(base, 0.75);
    const iqr = q3 - q1;
    const hits = [];
    for (let i = 0; i < n; i++) {
      const z = mad > 0 ? (base[i] - med) / mad : 0;
      const fence = iqr > 0 && (base[i] < q1 - 1.5 * iqr || base[i] > q3 + 1.5 * iqr);
      const extreme = iqr > 0 && (base[i] < q1 - 3 * iqr || base[i] > q3 + 3 * iqr);
      if (Math.abs(z) >= 3.5 || extreme) hits.push({ index: i, z: z, severity: 'extreme', value: y[i] });
      else if (Math.abs(z) >= 2.5 && fence) hits.push({ index: i, z: z, severity: 'moderate', value: y[i] });
    }
    return { hits: hits, source: source, mad: mad };
  };

  /* ------------------------------------------------- demand classification */

  /**
   * Syntetos–Boylan–Croston classification of demand patterns using the
   * average inter-demand interval and the squared coefficient of variation.
   */
  ST.demandPattern = function (y) {
    const n = y.length;
    const nz = y.filter((v) => v !== 0).length;
    const zeros = n - nz;
    if (nz === 0) return { pattern: 'all zero', adi: Infinity, cv2: 0, zeros: zeros, intermittent: true };
    const adi = n / nz;
    const nzv = y.filter((v) => v !== 0);
    const mu = N.mean(nzv);
    const cv2 = mu !== 0 ? Math.pow(N.sd(nzv) / mu, 2) : 0;
    const intermittent = zeros / n > 0.2;
    let pattern;
    if (adi < 1.32 && cv2 < 0.49) pattern = 'smooth';
    else if (adi >= 1.32 && cv2 < 0.49) pattern = 'intermittent';
    else if (adi < 1.32 && cv2 >= 0.49) pattern = 'erratic';
    else pattern = 'lumpy';
    return { pattern: pattern, adi: adi, cv2: cv2, zeros: zeros, zeroShare: zeros / n, intermittent: intermittent };
  };

  /* ------------------------------------------------------------ Box–Cox */

  ST.boxCox = function (y, lambda) {
    if (Math.abs(lambda) < 1e-8) return y.map((v) => Math.log(v));
    return y.map((v) => (Math.pow(v, lambda) - 1) / lambda);
  };
  ST.invBoxCox = function (y, lambda) {
    if (Math.abs(lambda) < 1e-8) return y.map((v) => Math.exp(v));
    return y.map(function (v) {
      const b = lambda * v + 1;
      return b <= 0 ? 0 : Math.pow(b, 1 / lambda);
    });
  };

  /** Guerrero's method for choosing a variance-stabilising transformation. */
  ST.guerrero = function (y, m) {
    if (N.min(y) <= 0) return null;
    const g = Math.max(2, m >= 2 ? m : Math.min(12, Math.max(2, Math.floor(y.length / 5))));
    const groups = [];
    for (let i = 0; i + g <= y.length; i += g) groups.push(y.slice(i, i + g));
    if (groups.length < 2) return null;
    let bestL = 1, bestCv = Infinity;
    for (let l = -1; l <= 2.0001; l += 0.05) {
      const ratios = groups.map(function (grp) {
        const mu = N.mean(grp), sd = N.sd(grp);
        return sd / Math.pow(mu, 1 - l);
      }).filter(isFinite);
      if (ratios.length < 2) continue;
      const mu = N.mean(ratios);
      if (!(mu > 0)) continue;
      const cv = N.sd(ratios) / mu;
      if (cv < bestCv) { bestCv = cv; bestL = l; }
    }
    return { lambda: Math.round(bestL * 20) / 20, cv: bestCv };
  };

  /* --------------------------------------------------- descriptive summary */

  ST.describe = function (y) {
    const n = y.length;
    const mean = N.mean(y), sd = N.sd(y);
    const q1 = N.quantile(y, 0.25), q2 = N.median(y), q3 = N.quantile(y, 0.75);
    const min = N.min(y), max = N.max(y);
    const first = y[0], last = y[n - 1];
    const growth = [];
    for (let i = 1; i < n; i++) if (y[i - 1] !== 0) growth.push((y[i] - y[i - 1]) / Math.abs(y[i - 1]));
    let cagr = null;
    if (first > 0 && last > 0 && n > 1) cagr = Math.pow(last / first, 1 / (n - 1)) - 1;
    return {
      n: n, mean: mean, sd: sd, cv: mean !== 0 ? sd / Math.abs(mean) : null,
      min: min, max: max, range: max - min,
      q1: q1, median: q2, q3: q3, iqr: q3 - q1,
      skew: N.skewness(y), kurt: N.kurtosis(y),
      sum: N.sum(y), first: first, last: last,
      totalChange: last - first,
      totalChangePct: first !== 0 ? (last - first) / Math.abs(first) : null,
      cagr: cagr,
      meanGrowth: growth.length ? N.mean(growth) : null,
      medianGrowth: growth.length ? N.median(growth) : null,
      growthVol: growth.length > 1 ? N.sd(growth) : null,
      argmin: y.indexOf(min), argmax: y.indexOf(max),
      negatives: y.filter((v) => v < 0).length,
      zeros: y.filter((v) => v === 0).length
    };
  };

  global.STATS = ST;
})(typeof window !== 'undefined' ? window : globalThis);
