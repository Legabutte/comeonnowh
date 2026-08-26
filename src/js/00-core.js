/* ============================================================================
 * Forecast Studio — Numerical core
 * Descriptive helpers, probability distributions, linear algebra and the
 * derivative-free optimiser used to fit every model in the application.
 * No external dependencies.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const NUM = {};

  /* ---------------------------------------------------------------- basics */

  const isNum = (v) => typeof v === 'number' && isFinite(v);
  NUM.isNum = isNum;

  NUM.clean = (a) => a.filter(isNum);

  NUM.sum = function (a) {
    // Neumaier compensated summation — matters for long series of similar magnitude.
    let s = 0, c = 0;
    for (let i = 0; i < a.length; i++) {
      const v = a[i], t = s + v;
      c += Math.abs(s) >= Math.abs(v) ? (s - t) + v : (v - t) + s;
      s = t;
    }
    return s + c;
  };

  NUM.mean = function (a) { return a.length ? NUM.sum(a) / a.length : NaN; };

  NUM.variance = function (a, ddof) {
    ddof = ddof == null ? 1 : ddof;
    const n = a.length;
    if (n - ddof <= 0) return NaN;
    const m = NUM.mean(a);
    let s = 0;
    for (let i = 0; i < n; i++) { const d = a[i] - m; s += d * d; }
    return s / (n - ddof);
  };

  NUM.sd = function (a, ddof) { const v = NUM.variance(a, ddof); return v >= 0 ? Math.sqrt(v) : NaN; };

  NUM.min = function (a) { let m = Infinity; for (let i = 0; i < a.length; i++) if (a[i] < m) m = a[i]; return m; };
  NUM.max = function (a) { let m = -Infinity; for (let i = 0; i < a.length; i++) if (a[i] > m) m = a[i]; return m; };

  /** Quantile, R type-7 (the default in R / numpy `linear`). */
  NUM.quantile = function (a, p) {
    if (!a.length) return NaN;
    const s = a.slice().sort((x, y) => x - y);
    if (p <= 0) return s[0];
    if (p >= 1) return s[s.length - 1];
    const h = (s.length - 1) * p;
    const lo = Math.floor(h), hi = Math.ceil(h);
    return s[lo] + (h - lo) * (s[hi] - s[lo]);
  };

  NUM.median = function (a) { return NUM.quantile(a, 0.5); };

  /** Median absolute deviation, scaled to be a consistent estimator of sigma. */
  NUM.mad = function (a) {
    const m = NUM.median(a);
    return 1.4826 * NUM.median(a.map((v) => Math.abs(v - m)));
  };

  NUM.skewness = function (a) {
    const n = a.length; if (n < 3) return NaN;
    const m = NUM.mean(a), s = NUM.sd(a);
    if (!(s > 0)) return 0;
    let acc = 0;
    for (let i = 0; i < n; i++) acc += Math.pow((a[i] - m) / s, 3);
    return (n / ((n - 1) * (n - 2))) * acc; // sample (adjusted Fisher-Pearson)
  };

  NUM.kurtosis = function (a) { // excess kurtosis, sample-adjusted
    const n = a.length; if (n < 4) return NaN;
    const m = NUM.mean(a), s = NUM.sd(a);
    if (!(s > 0)) return 0;
    let acc = 0;
    for (let i = 0; i < n; i++) acc += Math.pow((a[i] - m) / s, 4);
    const g2 = (n * (n + 1) / ((n - 1) * (n - 2) * (n - 3))) * acc;
    return g2 - 3 * (n - 1) * (n - 1) / ((n - 2) * (n - 3));
  };

  NUM.range = function (a, b) { const out = []; for (let i = a; i < b; i++) out.push(i); return out; };
  NUM.rep = function (v, n) { const out = new Array(n); for (let i = 0; i < n; i++) out[i] = v; return out; };
  NUM.seqBy = function (from, to, by) { const o = []; for (let v = from; v <= to + 1e-12; v += by) o.push(v); return o; };

  NUM.cumsum = function (a) { const o = []; let s = 0; for (let i = 0; i < a.length; i++) { s += a[i]; o.push(s); } return o; };

  NUM.round = function (v, d) {
    if (!isNum(v)) return v;
    const f = Math.pow(10, d == null ? 4 : d);
    return Math.round(v * f) / f;
  };

  NUM.clamp = function (v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; };

  /* --------------------------------------------------- special functions */

  const LANCZOS = [
    676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012,
    9.9843695780195716e-6, 1.5056327351493116e-7
  ];

  /** log Gamma via the Lanczos approximation (g=7, n=9). */
  function logGamma(x) {
    if (x < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * x)) - logGamma(1 - x);
    x -= 1;
    let a = 0.99999999999980993;
    const t = x + 7.5;
    for (let i = 0; i < 8; i++) a += LANCZOS[i] / (x + i + 1);
    return 0.5 * Math.log(2 * Math.PI) + (x + 0.5) * Math.log(t) - t + Math.log(a);
  }
  NUM.logGamma = logGamma;

  /** Regularised lower incomplete gamma P(a,x). */
  function gammaP(a, x) {
    if (x < 0 || a <= 0) return NaN;
    if (x === 0) return 0;
    if (x < a + 1) { // series
      let ap = a, sum = 1 / a, del = sum;
      for (let n = 0; n < 500; n++) {
        ap++; del *= x / ap; sum += del;
        if (Math.abs(del) < Math.abs(sum) * 1e-14) break;
      }
      return sum * Math.exp(-x + a * Math.log(x) - logGamma(a));
    }
    // continued fraction for Q(a,x)
    const FPMIN = 1e-300;
    let b = x + 1 - a, c = 1 / FPMIN, d = 1 / b, h = d;
    for (let i = 1; i <= 500; i++) {
      const an = -i * (i - a);
      b += 2;
      d = an * d + b; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = b + an / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c; h *= del;
      if (Math.abs(del - 1) < 1e-14) break;
    }
    return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h;
  }
  NUM.gammaP = gammaP;

  /** Regularised incomplete beta I_x(a,b). */
  function betaI(x, a, b) {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    const lbeta = logGamma(a + b) - logGamma(a) - logGamma(b);
    const front = Math.exp(lbeta + a * Math.log(x) + b * Math.log(1 - x));
    if (x < (a + 1) / (a + b + 2)) return front * betaCF(x, a, b) / a;
    return 1 - Math.exp(lbeta + b * Math.log(1 - x) + a * Math.log(x)) * betaCF(1 - x, b, a) / b;
  }
  function betaCF(x, a, b) {
    const FPMIN = 1e-300;
    let qab = a + b, qap = a + 1, qam = a - 1;
    let c = 1, d = 1 - qab * x / qap;
    if (Math.abs(d) < FPMIN) d = FPMIN;
    d = 1 / d;
    let h = d;
    for (let m = 1; m <= 300; m++) {
      const m2 = 2 * m;
      let aa = m * (b - m) * x / ((qam + m2) * (a + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d; h *= d * c;
      aa = -(a + m) * (qab + m) * x / ((a + m2) * (qap + m2));
      d = 1 + aa * d; if (Math.abs(d) < FPMIN) d = FPMIN;
      c = 1 + aa / c; if (Math.abs(c) < FPMIN) c = FPMIN;
      d = 1 / d;
      const del = d * c; h *= del;
      if (Math.abs(del - 1) < 1e-14) break;
    }
    return h;
  }
  NUM.betaI = betaI;

  /* ----------------------------------------------------------- distributions */

  NUM.normPdf = function (z) { return Math.exp(-0.5 * z * z) / Math.sqrt(2 * Math.PI); };

  /** Standard normal CDF (via the incomplete gamma; ~1e-14 accurate). */
  NUM.normCdf = function (z) {
    if (!isFinite(z)) return z > 0 ? 1 : 0;
    const p = 0.5 * gammaP(0.5, 0.5 * z * z);
    return z >= 0 ? 0.5 + p : 0.5 - p;
  };

  /** Standard normal quantile — Acklam's algorithm refined by one Halley step. */
  NUM.normInv = function (p) {
    if (p <= 0) return -Infinity;
    if (p >= 1) return Infinity;
    const a = [-3.969683028665376e+01, 2.209460984245205e+02, -2.759285104469687e+02,
      1.383577518672690e+02, -3.066479806614716e+01, 2.506628277459239e+00];
    const b = [-5.447609879822406e+01, 1.615858368580409e+02, -1.556989798598866e+02,
      6.680131188771972e+01, -1.328068155288572e+01];
    const c = [-7.784894002430293e-03, -3.223964580411365e-01, -2.400758277161838e+00,
      -2.549732539343734e+00, 4.374664141464968e+00, 2.938163982698783e+00];
    const d = [7.784695709041462e-03, 3.224671290700398e-01, 2.445134137142996e+00,
      3.754408661907416e+00];
    const pl = 0.02425;
    let q, r, x;
    if (p < pl) {
      q = Math.sqrt(-2 * Math.log(p));
      x = (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    } else if (p <= 1 - pl) {
      q = p - 0.5; r = q * q;
      x = (((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q /
        (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1);
    } else {
      q = Math.sqrt(-2 * Math.log(1 - p));
      x = -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
        ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1);
    }
    const e = NUM.normCdf(x) - p;
    const u = e * Math.sqrt(2 * Math.PI) * Math.exp(x * x / 2);
    return x - u / (1 + x * u / 2);
  };

  /** Student-t CDF with v degrees of freedom. */
  NUM.tCdf = function (t, v) {
    if (!isFinite(t)) return t > 0 ? 1 : 0;
    const x = v / (v + t * t);
    const p = 0.5 * betaI(x, v / 2, 0.5);
    return t > 0 ? 1 - p : p;
  };
  /** Two-sided p-value for a t statistic. */
  NUM.tPvalue2 = function (t, v) { return 2 * (1 - NUM.tCdf(Math.abs(t), v)); };

  /** Chi-square upper-tail probability. */
  NUM.chi2Sf = function (x, k) { if (x <= 0) return 1; return 1 - gammaP(k / 2, x / 2); };

  /** F distribution upper-tail probability. */
  NUM.fSf = function (f, d1, d2) {
    if (f <= 0) return 1;
    return betaI(d2 / (d2 + d1 * f), d2 / 2, d1 / 2);
  };

  /* ------------------------------------------------------------------ RNG */

  /** Deterministic PRNG (mulberry32) so every run of the app is reproducible. */
  NUM.rng = function (seed) {
    let a = (seed >>> 0) || 0x2f6e2b1;
    return function () {
      a |= 0; a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };

  /* -------------------------------------------------------- linear algebra */

  NUM.zeros = function (n) { return new Float64Array(n); };
  NUM.matrix = function (r, c) { const m = []; for (let i = 0; i < r; i++) m.push(new Float64Array(c)); return m; };

  /** Solve A x = b by Gaussian elimination with partial pivoting. */
  NUM.solve = function (A, b) {
    const n = b.length;
    const M = A.map((row, i) => { const r = new Float64Array(n + 1); for (let j = 0; j < n; j++) r[j] = row[j]; r[n] = b[i]; return r; });
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(M[r][col]) > Math.abs(M[piv][col])) piv = r;
      if (Math.abs(M[piv][col]) < 1e-12) return null; // singular
      const tmp = M[col]; M[col] = M[piv]; M[piv] = tmp;
      const p = M[col][col];
      for (let r = 0; r < n; r++) {
        if (r === col) continue;
        const f = M[r][col] / p;
        if (f === 0) continue;
        for (let j = col; j <= n; j++) M[r][j] -= f * M[col][j];
      }
    }
    const x = new Array(n);
    for (let i = 0; i < n; i++) x[i] = M[i][n] / M[i][i];
    return x;
  };

  /**
   * Ordinary least squares with full inference.
   * X includes every column the caller wants (add an intercept explicitly).
   */
  NUM.ols = function (X, y) {
    const n = y.length, k = X[0].length;
    if (n <= k) return null;
    const XtX = NUM.matrix(k, k), Xty = new Array(k).fill(0);
    for (let i = 0; i < k; i++) {
      for (let j = 0; j < k; j++) { let s = 0; for (let r = 0; r < n; r++) s += X[r][i] * X[r][j]; XtX[i][j] = s; }
      let s = 0; for (let r = 0; r < n; r++) s += X[r][i] * y[r]; Xty[i] = s;
    }
    // Ridge-free solve, with a whisper of regularisation only if singular.
    let beta = NUM.solve(XtX.map((r) => Array.from(r)), Xty);
    if (!beta) {
      for (let i = 0; i < k; i++) XtX[i][i] += 1e-8 * (XtX[i][i] || 1);
      beta = NUM.solve(XtX.map((r) => Array.from(r)), Xty);
      if (!beta) return null;
    }
    const fitted = new Array(n), resid = new Array(n);
    for (let r = 0; r < n; r++) {
      let s = 0; for (let j = 0; j < k; j++) s += X[r][j] * beta[j];
      fitted[r] = s; resid[r] = y[r] - s;
    }
    const dfe = n - k;
    const sse = NUM.sum(resid.map((e) => e * e));
    const sigma2 = sse / dfe;
    // (X'X)^-1 by solving against identity columns
    const inv = NUM.matrix(k, k);
    for (let j = 0; j < k; j++) {
      const e = new Array(k).fill(0); e[j] = 1;
      const col = NUM.solve(XtX.map((r) => Array.from(r)), e);
      if (!col) break;
      for (let i = 0; i < k; i++) inv[i][j] = col[i];
    }
    const se = [], tval = [], pval = [];
    for (let j = 0; j < k; j++) {
      const v = sigma2 * inv[j][j];
      const s = v > 0 ? Math.sqrt(v) : NaN;
      se.push(s);
      const t = beta[j] / s;
      tval.push(t);
      pval.push(NUM.tPvalue2(t, dfe));
    }
    const ybar = NUM.mean(y);
    const sst = NUM.sum(y.map((v) => (v - ybar) * (v - ybar)));
    const r2 = sst > 0 ? 1 - sse / sst : 0;
    return {
      beta: beta, se: se, t: tval, p: pval, fitted: fitted, resid: resid,
      sigma2: sigma2, sse: sse, df: dfe, n: n, k: k,
      r2: r2, adjR2: 1 - (1 - r2) * (n - 1) / dfe,
      xtxInv: inv
    };
  };

  /* -------------------------------------------------------------- optimiser */

  /**
   * Nelder–Mead simplex search. Derivative-free, tolerant of the ridged,
   * mildly discontinuous likelihood surfaces that state-space models produce.
   */
  NUM.nelderMead = function (fn, x0, opts) {
    opts = opts || {};
    const maxIter = opts.maxIter || 400 * Math.max(1, x0.length);
    const tolX = opts.tolX || 1e-8;
    const tolF = opts.tolF || 1e-10;
    const step = opts.step || 0.1;
    const n = x0.length;
    if (n === 0) return { x: [], fx: fn([]), iter: 0 };

    const alpha = 1, gamma = 2, rho = 0.5, sigma = 0.5;
    let simplex = [];
    const f0 = fn(x0.slice());
    simplex.push({ x: x0.slice(), f: isFinite(f0) ? f0 : 1e12 });
    for (let i = 0; i < n; i++) {
      const p = x0.slice();
      const d = (Math.abs(p[i]) > 1e-8 ? p[i] * step : step);
      p[i] = p[i] + d;
      const f = fn(p.slice());
      simplex.push({ x: p, f: isFinite(f) ? f : 1e12 });
    }

    let iter = 0;
    for (; iter < maxIter; iter++) {
      simplex.sort((a, b) => a.f - b.f);
      const best = simplex[0], worst = simplex[n];

      // convergence
      let dx = 0;
      for (let i = 0; i < n; i++) dx = Math.max(dx, Math.abs(worst.x[i] - best.x[i]));
      if (dx < tolX && Math.abs(worst.f - best.f) < tolF) break;

      const centroid = new Array(n).fill(0);
      for (let s = 0; s < n; s++) for (let i = 0; i < n; i++) centroid[i] += simplex[s].x[i] / n;

      const reflect = centroid.map((c, i) => c + alpha * (c - worst.x[i]));
      let fr = fn(reflect.slice()); if (!isFinite(fr)) fr = 1e12;

      if (fr < simplex[0].f) {
        const expand = centroid.map((c, i) => c + gamma * (reflect[i] - c));
        let fe = fn(expand.slice()); if (!isFinite(fe)) fe = 1e12;
        simplex[n] = fe < fr ? { x: expand, f: fe } : { x: reflect, f: fr };
      } else if (fr < simplex[n - 1].f) {
        simplex[n] = { x: reflect, f: fr };
      } else {
        const useReflect = fr < worst.f;
        const base = useReflect ? reflect : worst.x;
        const contract = centroid.map((c, i) => c + rho * (base[i] - c));
        let fc = fn(contract.slice()); if (!isFinite(fc)) fc = 1e12;
        if (fc < Math.min(fr, worst.f)) {
          simplex[n] = { x: contract, f: fc };
        } else { // shrink
          const b = simplex[0].x;
          for (let s = 1; s <= n; s++) {
            const p = simplex[s].x.map((v, i) => b[i] + sigma * (v - b[i]));
            let f = fn(p.slice()); if (!isFinite(f)) f = 1e12;
            simplex[s] = { x: p, f: f };
          }
        }
      }
    }
    simplex.sort((a, b) => a.f - b.f);
    return { x: simplex[0].x, fx: simplex[0].f, iter: iter };
  };

  /**
   * Box-constrained optimisation: parameters live on an unbounded scale
   * internally and are squashed into [lo,hi] with a logistic transform,
   * which keeps Nelder-Mead from wandering into invalid regions.
   */
  NUM.boxToFree = function (v, lo, hi) {
    const t = NUM.clamp((v - lo) / (hi - lo), 1e-9, 1 - 1e-9);
    return Math.log(t / (1 - t));
  };
  NUM.freeToBox = function (z, lo, hi) {
    const t = 1 / (1 + Math.exp(-NUM.clamp(z, -35, 35)));
    return lo + t * (hi - lo);
  };

  NUM.optimizeBounded = function (fn, start, lower, upper, opts) {
    const k = start.length;
    if (k === 0) return { x: [], fx: fn([]) };
    const z0 = start.map((v, i) => NUM.boxToFree(NUM.clamp(v, lower[i] + 1e-6, upper[i] - 1e-6), lower[i], upper[i]));
    const wrapped = (z) => fn(z.map((v, i) => NUM.freeToBox(v, lower[i], upper[i])));
    const res = NUM.nelderMead(wrapped, z0, Object.assign({ step: 0.35 }, opts));
    return { x: res.x.map((v, i) => NUM.freeToBox(v, lower[i], upper[i])), fx: res.fx, iter: res.iter };
  };

  /* ------------------------------------------------------ polynomial helpers */

  /** Multiply two polynomials given as coefficient arrays (index = power). */
  NUM.polyMul = function (a, b) {
    const out = new Array(a.length + b.length - 1).fill(0);
    for (let i = 0; i < a.length; i++) {
      if (a[i] === 0) continue;
      for (let j = 0; j < b.length; j++) out[i + j] += a[i] * b[j];
    }
    return out;
  };

  global.NUM = NUM;
})(typeof window !== 'undefined' ? window : globalThis);
