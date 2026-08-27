/* ============================================================================
 * Forecast Studio — Hierarchical reconciliation
 *
 * Segment forecasts produced independently do not add up to the group forecast,
 * because each was made by a different model against different noise. Anyone
 * presenting divisional numbers alongside a group number has to resolve that,
 * and the wrong resolutions are common: forecasting only the total and
 * apportioning it downwards throws away everything the segments know, while
 * forecasting only the segments and summing them ignores what the total knows.
 *
 * Reconciliation does it properly. Every series is forecast on its own, and the
 * whole set is then projected onto the space where the sums hold, weighted by
 * how reliable each base forecast has proven. MinT (Wickramasuriya, Athanasopoulos
 * & Hyndman) is the minimum-variance version of that projection and is what this
 * implements, with OLS and variance-weighted forms available as fallbacks.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const H = {};

  /* --------------------------------------------------------- small matrices */

  function zeros(r, c) { const m = []; for (let i = 0; i < r; i++) m.push(new Array(c).fill(0)); return m; }

  function matMul(A, B) {
    const n = A.length, k = B.length, p = B[0].length;
    const C = zeros(n, p);
    for (let i = 0; i < n; i++) {
      for (let t = 0; t < k; t++) {
        const a = A[i][t];
        if (a === 0) continue;
        for (let j = 0; j < p; j++) C[i][j] += a * B[t][j];
      }
    }
    return C;
  }
  function transpose(A) {
    const T = zeros(A[0].length, A.length);
    for (let i = 0; i < A.length; i++) for (let j = 0; j < A[0].length; j++) T[j][i] = A[i][j];
    return T;
  }
  /** Inverse by solving against each identity column; null when singular. */
  function inverse(A) {
    const n = A.length;
    const inv = zeros(n, n);
    for (let j = 0; j < n; j++) {
      const e = new Array(n).fill(0); e[j] = 1;
      const col = N.solve(A.map((r) => r.slice()), e);
      if (!col || !col.every(isFinite)) return null;
      for (let i = 0; i < n; i++) inv[i][j] = col[i];
    }
    return inv;
  }
  H.matMul = matMul; H.transpose = transpose; H.inverse = inverse;

  /* ---------------------------------------------------------- structure */

  /**
   * Find aggregation relationships among the loaded series by checking, for
   * each candidate, whether it matches the sum of the others closely enough to
   * be their total. Names are a hint, never the evidence.
   *
   * @param {Array<{id,name,values}>} series
   * @param {number} [tol] relative tolerance (default 1%)
   * @returns {{total, children, fit, exact}|null}
   */
  H.detect = function (series, tol) {
    tol = tol == null ? 0.01 : tol;
    if (!series || series.length < 3) return null;

    // Only periods where every series reports can be compared.
    const nPer = Math.max.apply(null, series.map((s) => s.values.length));
    const idx = [];
    for (let t = 0; t < nPer; t++) {
      if (series.every((s) => typeof s.values[t] === 'number' && isFinite(s.values[t]))) idx.push(t);
    }
    if (idx.length < 4) return null;

    let best = null;
    for (let c = 0; c < series.length; c++) {
      const others = series.map((_, i) => i).filter((i) => i !== c);
      if (others.length < 2) continue;
      let num = 0, den = 0;
      for (let k = 0; k < idx.length; k++) {
        const t = idx[k];
        let sum = 0;
        for (let j = 0; j < others.length; j++) sum += series[others[j]].values[t];
        const v = series[c].values[t];
        num += Math.abs(v - sum);
        den += Math.abs(v);
      }
      if (!(den > 0)) continue;
      const rel = num / den;
      if (!best || rel < best.rel) best = { total: c, children: others, rel: rel };
    }
    if (!best || best.rel > tol) return null;
    return {
      total: series[best.total],
      totalIndex: best.total,
      children: best.children.map((i) => series[i]),
      childIndices: best.children,
      fit: best.rel,
      exact: best.rel < 1e-9,
      periods: idx.length
    };
  };

  /** Summing matrix for a single-total hierarchy: total row above the identity. */
  H.summingMatrix = function (k) {
    const S = zeros(k + 1, k);
    for (let j = 0; j < k; j++) S[0][j] = 1;
    for (let i = 0; i < k; i++) S[i + 1][i] = 1;
    return S;
  };

  /* ------------------------------------------------------- error covariance */

  /**
   * Covariance of the base forecast errors, shrunk towards its diagonal.
   *
   * The full sample covariance across series is badly estimated from the number
   * of residuals a business history provides, and inverting a badly estimated
   * covariance is what makes MinT unstable in practice. Shrinking towards the
   * diagonal (Schäfer–Strimmer) is the standard remedy, and the intensity is
   * estimated rather than assumed.
   */
  H.shrunkCovariance = function (residuals) {
    const m = residuals.length;
    const n = Math.min.apply(null, residuals.map((r) => r.length));
    if (n < 3) return null;
    const R = residuals.map((r) => r.slice(r.length - n));
    const means = R.map((r) => N.mean(r));
    const S = zeros(m, m);
    for (let a = 0; a < m; a++) {
      for (let b = a; b < m; b++) {
        let acc = 0;
        for (let t = 0; t < n; t++) acc += (R[a][t] - means[a]) * (R[b][t] - means[b]);
        const v = acc / (n - 1);
        S[a][b] = v; S[b][a] = v;
      }
    }
    const sd = [];
    for (let a = 0; a < m; a++) sd.push(Math.sqrt(Math.max(S[a][a], 1e-300)));

    // Shrinkage intensity from the variance of the off-diagonal correlations.
    let numer = 0, denom = 0;
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) {
        if (a === b) continue;
        const rab = S[a][b] / (sd[a] * sd[b]);
        if (!isFinite(rab)) continue;
        // Var of the sample correlation, estimated from the standardised products.
        let vsum = 0;
        for (let t = 0; t < n; t++) {
          const z = ((R[a][t] - means[a]) / sd[a]) * ((R[b][t] - means[b]) / sd[b]);
          vsum += (z - rab) * (z - rab);
        }
        numer += (n / Math.pow(n - 1, 3)) * vsum;
        denom += rab * rab;
      }
    }
    const lambda = denom > 0 ? N.clamp(numer / denom, 0, 1) : 1;
    const W = zeros(m, m);
    for (let a = 0; a < m; a++) {
      for (let b = 0; b < m; b++) {
        W[a][b] = a === b ? S[a][a] : (1 - lambda) * S[a][b];
      }
      if (!(W[a][a] > 0)) W[a][a] = 1e-8;
    }
    return { W: W, lambda: lambda, n: n };
  };

  /* ---------------------------------------------------------- reconciliation */

  /**
   * Project base forecasts onto the space where the hierarchy adds up.
   *
   * @param {Array<Array<number>>} base rows in hierarchy order (total first), each of length h
   * @param {Array<Array<number>>} residuals in-sample one-step residuals per row
   * @param {string} method 'mint' | 'wls' | 'ols'
   * @returns {{reconciled, method, lambda, adjustments}}
   */
  H.reconcile = function (base, residuals, method) {
    const m = base.length;
    const k = m - 1;
    const h = base[0].length;
    const S = H.summingMatrix(k);

    let W = null, lambda = null, used = method || 'mint';
    if (used === 'mint' && residuals) {
      const cov = H.shrunkCovariance(residuals);
      if (cov) { W = cov.W; lambda = cov.lambda; }
      else used = 'wls';
    }
    if (!W && used === 'wls' && residuals) {
      W = zeros(m, m);
      for (let a = 0; a < m; a++) {
        const v = N.variance(residuals[a]);
        W[a][a] = v > 0 ? v : 1e-8;
      }
    }
    if (!W) { W = zeros(m, m); for (let a = 0; a < m; a++) W[a][a] = 1; used = 'ols'; }

    let G = null;
    const Winv = inverse(W);
    if (Winv) {
      const St = transpose(S);
      const StWi = matMul(St, Winv);
      const core = inverse(matMul(StWi, S));
      if (core) G = matMul(core, StWi);
    }
    if (!G) {
      // Fall back to the ordinary-least-squares projection, which needs no
      // covariance estimate and is always well defined here.
      const St = transpose(S);
      const core = inverse(matMul(St, S));
      if (!core) return null;
      G = matMul(core, St);
      used = 'ols';
      lambda = null;
    }

    const SG = matMul(S, G);
    const reconciled = [];
    for (let i = 0; i < m; i++) reconciled.push(new Array(h).fill(0));
    for (let t = 0; t < h; t++) {
      for (let i = 0; i < m; i++) {
        let acc = 0;
        for (let j = 0; j < m; j++) acc += SG[i][j] * base[j][t];
        reconciled[i][t] = acc;
      }
    }
    const adjustments = base.map(function (row, i) {
      const rel = row.map(function (v, t) {
        return v !== 0 ? (reconciled[i][t] - v) / Math.abs(v) : 0;
      });
      return { mean: N.mean(rel.map(Math.abs)), max: N.max(rel.map(Math.abs)) };
    });
    return { reconciled: reconciled, method: used, lambda: lambda, adjustments: adjustments, S: S, G: G };
  };

  /** Largest relative gap between the total row and the sum of the children. */
  H.coherenceError = function (rows) {
    const h = rows[0].length;
    let worst = 0;
    for (let t = 0; t < h; t++) {
      let sum = 0;
      for (let i = 1; i < rows.length; i++) sum += rows[i][t];
      const tot = rows[0][t];
      const den = Math.abs(tot) > 1e-12 ? Math.abs(tot) : 1;
      worst = Math.max(worst, Math.abs(tot - sum) / den);
    }
    return worst;
  };

  global.HIER = H;
})(typeof window !== 'undefined' ? window : globalThis);
