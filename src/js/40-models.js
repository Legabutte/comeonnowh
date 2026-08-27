/* ============================================================================
 * Forecast Studio — Forecasting engine
 *
 * Every model exposes the same contract:
 *   fit(y, m, opts) -> {
 *     name, family, spec, fitted[], resid[], sigma2, k, loglik, aic, aicc, bic,
 *     forecast(h) -> { mean[], sd[]|paths[][] }
 *   }
 *
 * Implemented families:
 *   benchmarks   mean / naive / seasonal naive / drift / moving average
 *   ETS          full innovations state-space family with AICc selection
 *   ARIMA        Hyndman–Khandakar stepwise search, CSS estimation
 *   Theta        classic decomposition-based Theta method
 *   regression   trend + seasonal dummies, dynamic harmonic regression
 *   STL hybrids  STL decomposition with ETS or ARIMA on the adjusted series
 *   intermittent Croston, Syntetos–Boylan approximation, TSB
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const ST = global.STATS;
  const M = {};

  const EPS = 1e-10;

  /* ------------------------------------------------------------ utilities */

  function infoCriteria(loglik, k, n) {
    const aic = -2 * loglik + 2 * k;
    const denom = n - k - 1;
    return {
      loglik: loglik, k: k,
      aic: aic,
      aicc: denom > 0 ? aic + (2 * k * (k + 1)) / denom : Infinity,
      bic: -2 * loglik + k * Math.log(n)
    };
  }

  function gaussianLogLik(sse, n) {
    if (!(sse > 0)) sse = EPS;
    return -0.5 * n * (Math.log(2 * Math.PI * sse / n) + 1);
  }

  /** Wrap a constant-variance-growth point forecast into the standard shape. */
  function analytic(mean, sd) { return { mean: mean, sd: sd }; }

  M.infoCriteria = infoCriteria;

  /* =====================================================================
   * Benchmarks
   * ===================================================================*/

  M.fitMean = function (y) {
    const n = y.length;
    const mu = N.mean(y);
    const resid = y.map((v) => v - mu);
    const sse = N.sum(resid.map((e) => e * e));
    const sigma2 = sse / Math.max(1, n - 1);
    const ic = infoCriteria(gaussianLogLik(sse, n), 2, n);
    return Object.assign({
      name: 'Historical mean', family: 'Benchmark', spec: 'Mean',
      fitted: y.map(() => mu), resid: resid, sigma2: sigma2,
      forecast: function (h) {
        return analytic(N.rep(mu, h), N.rep(Math.sqrt(sigma2 * (1 + 1 / n)), h));
      }
    }, ic);
  };

  M.fitNaive = function (y) {
    const n = y.length;
    const fitted = y.map((v, i) => (i === 0 ? y[0] : y[i - 1]));
    const resid = y.map((v, i) => (i === 0 ? 0 : v - fitted[i]));
    const eff = resid.slice(1);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 1);
    const ic = infoCriteria(gaussianLogLik(sse, eff.length), 1, eff.length);
    const last = y[n - 1];
    return Object.assign({
      name: 'Naïve (random walk)', family: 'Benchmark', spec: 'Naive',
      fitted: fitted, resid: resid, sigma2: sigma2,
      forecast: function (h) {
        const sd = [];
        for (let i = 1; i <= h; i++) sd.push(Math.sqrt(sigma2 * i));
        return analytic(N.rep(last, h), sd);
      }
    }, ic);
  };

  M.fitSeasonalNaive = function (y, m) {
    if (!(m >= 2) || y.length < m + 2) return null;
    const n = y.length;
    const fitted = y.map((v, i) => (i < m ? null : y[i - m]));
    const resid = y.map((v, i) => (i < m ? 0 : v - y[i - m]));
    const eff = resid.slice(m);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 1);
    const ic = infoCriteria(gaussianLogLik(sse, eff.length), 1, eff.length);
    return Object.assign({
      name: 'Seasonal naïve', family: 'Benchmark', spec: 'SNaive',
      fitted: fitted.map((v, i) => (v == null ? y[i] : v)), resid: resid, sigma2: sigma2,
      forecast: function (h) {
        const mean = [], sd = [];
        for (let i = 1; i <= h; i++) {
          mean.push(y[n - m + ((i - 1) % m)]);
          sd.push(Math.sqrt(sigma2 * (Math.floor((i - 1) / m) + 1)));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  M.fitDrift = function (y) {
    const n = y.length;
    if (n < 3) return null;
    const drift = (y[n - 1] - y[0]) / (n - 1);
    const fitted = y.map((v, i) => (i === 0 ? y[0] : y[i - 1] + drift));
    const resid = y.map((v, i) => (i === 0 ? 0 : v - fitted[i]));
    const eff = resid.slice(1);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 1);
    const ic = infoCriteria(gaussianLogLik(sse, eff.length), 2, eff.length);
    return Object.assign({
      name: 'Random walk with drift', family: 'Benchmark', spec: 'Drift',
      fitted: fitted, resid: resid, sigma2: sigma2,
      forecast: function (h) {
        const mean = [], sd = [];
        for (let i = 1; i <= h; i++) {
          mean.push(y[n - 1] + i * drift);
          sd.push(Math.sqrt(sigma2 * i * (1 + i / (n - 1))));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  M.fitMovingAverage = function (y, k) {
    const n = y.length;
    k = k || Math.max(2, Math.min(12, Math.round(n / 6)));
    if (n < k + 3) return null;
    const fitted = y.map(function (v, i) {
      if (i < k) return null;
      let s = 0; for (let j = 1; j <= k; j++) s += y[i - j];
      return s / k;
    });
    const resid = y.map((v, i) => (fitted[i] == null ? 0 : v - fitted[i]));
    const eff = resid.slice(k);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 1);
    const ic = infoCriteria(gaussianLogLik(sse, eff.length), 1, eff.length);
    let s = 0; for (let j = 1; j <= k; j++) s += y[n - j];
    const level = s / k;
    return Object.assign({
      name: 'Moving average (k=' + k + ')', family: 'Benchmark', spec: 'MA(' + k + ')',
      fitted: fitted.map((v, i) => (v == null ? y[i] : v)), resid: resid, sigma2: sigma2,
      forecast: function (h) {
        const sd = [];
        for (let i = 1; i <= h; i++) sd.push(Math.sqrt(sigma2 * (1 + (i - 1) / k)));
        return analytic(N.rep(level, h), sd);
      }
    }, ic);
  };

  /* =====================================================================
   * ETS — exponential smoothing in innovations state-space form
   * ===================================================================*/

  const ETS_LABEL = {
    A: 'additive', M: 'multiplicative', N: 'none', Ad: 'damped additive'
  };

  function etsSeasonalInit(y, m) {
    const dec = ST.classicalDecompose(y, m, false);
    if (dec) return dec.indices.slice();
    return N.rep(0, m);
  }
  function etsSeasonalInitMult(y, m) {
    const positive = N.min(y) > 0;
    const dec = positive ? ST.classicalDecompose(y, m, true) : null;
    if (dec) return dec.indices.map((v) => (v > 0.05 ? v : 0.05));
    return N.rep(1, m);
  }

  /**
   * Run the ETS recursion.
   * @returns {{fitted, eps, states, sse, penalty, ok}}
   */
  function etsRun(y, m, model, par, init) {
    const err = model.error, tr = model.trend, se = model.season;
    const damped = model.damped;
    const alpha = par.alpha, beta = par.beta, gamma = par.gamma, phi = damped ? par.phi : 1;
    const n = y.length;
    let l = init.l, b = init.b;
    const s = init.s ? init.s.slice() : null;
    const fitted = new Array(n), eps = new Array(n);
    let sse = 0, penalty = 0;
    const states = { l: new Array(n), b: new Array(n), s: new Array(n) };

    for (let t = 0; t < n; t++) {
      const sIdx = se !== 'N' ? (t % m) : -1;
      const sPrev = se !== 'N' ? s[sIdx] : (se === 'M' ? 1 : 0);
      const mu = tr === 'N' ? l : l + phi * b;
      let yhat;
      if (se === 'N') yhat = mu;
      else if (se === 'A') yhat = mu + sPrev;
      else yhat = mu * sPrev;

      if (!isFinite(yhat)) return { ok: false };
      if (err === 'M' && Math.abs(yhat) < 1e-8) return { ok: false };
      if (se === 'M' && Math.abs(mu) < 1e-8) return { ok: false };

      const e = err === 'A' ? (y[t] - yhat) : (y[t] - yhat) / yhat;
      fitted[t] = yhat; eps[t] = e;
      sse += e * e;
      if (err === 'M') penalty += Math.log(Math.abs(yhat));

      // ---- state update
      let lNew, bNew, sNew;
      if (err === 'A') {
        if (se === 'N') {
          lNew = mu + alpha * e;
          bNew = tr === 'N' ? b : phi * b + beta * e;
        } else if (se === 'A') {
          lNew = mu + alpha * e;
          bNew = tr === 'N' ? b : phi * b + beta * e;
          sNew = sPrev + gamma * e;
        } else {
          lNew = mu + alpha * e / sPrev;
          bNew = tr === 'N' ? b : phi * b + beta * e / sPrev;
          sNew = sPrev + gamma * e / mu;
        }
      } else { // multiplicative error
        if (se === 'N') {
          lNew = mu * (1 + alpha * e);
          bNew = tr === 'N' ? b : phi * b + beta * mu * e;
        } else if (se === 'A') {
          lNew = mu + alpha * yhat * e;
          bNew = tr === 'N' ? b : phi * b + beta * yhat * e;
          sNew = sPrev + gamma * yhat * e;
        } else {
          lNew = mu * (1 + alpha * e);
          bNew = tr === 'N' ? b : phi * b + beta * mu * e;
          sNew = sPrev * (1 + gamma * e);
        }
      }
      l = lNew; b = bNew;
      if (se !== 'N') {
        if (se === 'M' && !(sNew > 0.01)) return { ok: false };
        s[sIdx] = sNew;
      }
      if (!isFinite(l) || !isFinite(b) || Math.abs(l) > 1e15) return { ok: false };
      states.l[t] = l; states.b[t] = b;
      states.s[t] = se !== 'N' ? s.slice() : null;
    }
    return { ok: true, fitted: fitted, eps: eps, sse: sse, penalty: penalty, final: { l: l, b: b, s: s } };
  }

  /** Iterate the state equations forward with zero shocks (point forecasts). */
  function etsProject(model, par, state, m, h) {
    const tr = model.trend, se = model.season;
    const phi = model.damped ? par.phi : 1;
    const l = state.l, b = state.b, s = state.s ? state.s.slice() : null;
    const out = [];
    let phiSum = 0;
    for (let i = 1; i <= h; i++) {
      phiSum += Math.pow(phi, i);
      const mu = tr === 'N' ? l : l + (model.damped ? phiSum : i) * b;
      let v;
      if (se === 'N') v = mu;
      else if (se === 'A') v = mu + s[(state.tIndex + i - 1) % m];
      else v = mu * s[(state.tIndex + i - 1) % m];
      out.push(v);
    }
    return out;
  }

  /** Simulate future sample paths by resampling the fitted innovations. */
  function etsSimulate(model, par, state, m, h, eps, nsim, rand) {
    const tr = model.trend, se = model.season, err = model.error;
    const phi = model.damped ? par.phi : 1;
    const alpha = par.alpha, beta = par.beta, gamma = par.gamma;
    const paths = [];
    const nEps = eps.length;
    for (let sim = 0; sim < nsim; sim++) {
      let l = state.l, b = state.b;
      const s = state.s ? state.s.slice() : null;
      const path = [];
      let bad = false;
      for (let i = 0; i < h; i++) {
        const sIdx = se !== 'N' ? ((state.tIndex + i) % m) : -1;
        const sPrev = se !== 'N' ? s[sIdx] : (se === 'M' ? 1 : 0);
        const mu = tr === 'N' ? l : l + phi * b;
        let yhat;
        if (se === 'N') yhat = mu; else if (se === 'A') yhat = mu + sPrev; else yhat = mu * sPrev;
        const e = eps[Math.floor(rand() * nEps) % nEps];
        const yv = err === 'A' ? yhat + e : yhat * (1 + e);
        if (!isFinite(yv)) { bad = true; break; }
        path.push(yv);
        // propagate with the realised error
        let lNew, bNew, sNew;
        if (err === 'A') {
          if (se === 'N') { lNew = mu + alpha * e; bNew = tr === 'N' ? b : phi * b + beta * e; }
          else if (se === 'A') { lNew = mu + alpha * e; bNew = tr === 'N' ? b : phi * b + beta * e; sNew = sPrev + gamma * e; }
          else {
            if (Math.abs(sPrev) < 1e-8 || Math.abs(mu) < 1e-8) { bad = true; break; }
            lNew = mu + alpha * e / sPrev; bNew = tr === 'N' ? b : phi * b + beta * e / sPrev; sNew = sPrev + gamma * e / mu;
          }
        } else {
          if (se === 'N') { lNew = mu * (1 + alpha * e); bNew = tr === 'N' ? b : phi * b + beta * mu * e; }
          else if (se === 'A') { lNew = mu + alpha * yhat * e; bNew = tr === 'N' ? b : phi * b + beta * yhat * e; sNew = sPrev + gamma * yhat * e; }
          else { lNew = mu * (1 + alpha * e); bNew = tr === 'N' ? b : phi * b + beta * mu * e; sNew = sPrev * (1 + gamma * e); }
        }
        l = lNew; b = bNew;
        if (se !== 'N') s[sIdx] = sNew;
        if (!isFinite(l) || Math.abs(l) > 1e15) { bad = true; break; }
      }
      if (!bad && path.length === h) paths.push(path);
    }
    return paths;
  }

  function etsInitialStates(y, m, model) {
    const n = y.length;
    let s = null, adj = y.slice();
    if (model.season === 'A') {
      s = etsSeasonalInit(y, m);
      adj = y.map((v, i) => v - s[i % m]);
    } else if (model.season === 'M') {
      s = etsSeasonalInitMult(y, m);
      adj = y.map((v, i) => v / s[i % m]);
    }
    const k = Math.min(n, Math.max(4, Math.min(10, n)));
    const X = [], Y = [];
    for (let i = 0; i < k; i++) { X.push([1, i + 1]); Y.push(adj[i]); }
    const fit = N.ols(X, Y);
    let l0 = fit ? fit.beta[0] + fit.beta[1] : adj[0];
    let b0 = fit ? fit.beta[1] : (adj.length > 1 ? adj[1] - adj[0] : 0);
    if (!isFinite(l0)) l0 = adj[0];
    if (!isFinite(b0)) b0 = 0;
    if (model.trend === 'N') b0 = 0;
    return { l: l0, b: b0, s: s };
  }

  /**
   * Fit one ETS specification, optimising the smoothing parameters
   * (and the initial level/trend) by maximum likelihood.
   */
  M.fitETSModel = function (y, m, model, opts) {
    opts = opts || {};
    const n = y.length;
    const seasonal = model.season !== 'N';
    if (seasonal && (!(m >= 2) || n < m + 4)) return null;
    if ((model.error === 'M' || model.season === 'M') && N.min(y) <= 0) return null;

    const names = ['alpha'];
    const lower = [0.02], upper = [0.98];
    if (model.trend !== 'N') { names.push('beta'); lower.push(0.0002); upper.push(0.95); }
    if (seasonal) { names.push('gamma'); lower.push(0.0002); upper.push(0.95); }
    if (model.damped) { names.push('phi'); lower.push(0.80); upper.push(0.98); }

    const init0 = etsInitialStates(y, m, model);
    // Initial level and trend are optimised alongside; seasonal indices stay at
    // their decomposition-based values, which is stable for short series.
    names.push('l0');
    const lScale = Math.max(1e-6, Math.abs(init0.l) || 1);
    lower.push(init0.l - 3 * lScale); upper.push(init0.l + 3 * lScale);
    if (model.trend !== 'N') {
      names.push('b0');
      const bScale = Math.max(1e-6, Math.abs(init0.b) || Math.abs(init0.l) * 0.1 || 1);
      lower.push(init0.b - 5 * bScale); upper.push(init0.b + 5 * bScale);
    }

    function unpack(v) {
      const p = { alpha: 0.3, beta: 0.05, gamma: 0.05, phi: 0.95 };
      const init = { l: init0.l, b: init0.b, s: init0.s };
      names.forEach(function (nm, i) {
        if (nm === 'l0') init.l = v[i];
        else if (nm === 'b0') init.b = v[i];
        else p[nm] = v[i];
      });
      // Traditional admissibility: beta <= alpha, gamma <= 1 - alpha
      p.beta = Math.min(p.beta, p.alpha);
      p.gamma = Math.min(p.gamma, Math.max(0.0001, 1 - p.alpha));
      return { par: p, init: init };
    }

    function objective(v) {
      const u = unpack(v);
      const r = etsRun(y, m, model, u.par, u.init);
      if (!r.ok || !(r.sse >= 0)) return 1e12;
      // Hyndman's L*: n·log(SSE) + 2·Σ log|r(x)|
      return n * Math.log(Math.max(r.sse, EPS)) + 2 * r.penalty;
    }

    const start = names.map(function (nm) {
      if (nm === 'alpha') return 0.3;
      if (nm === 'beta') return 0.05;
      if (nm === 'gamma') return 0.05;
      if (nm === 'phi') return 0.95;
      if (nm === 'l0') return init0.l;
      return init0.b;
    });

    // The simplex converges well before the nominal cap; on long series the
    // cap alone dominates the runtime, so it is scaled by length.
    const iterBudget = opts.maxIter || Math.round(N.clamp(60000 / n, 90, 260) * names.length);
    const res = N.optimizeBounded(objective, start, lower, upper, { maxIter: iterBudget });
    const u = unpack(res.x);
    const run = etsRun(y, m, model, u.par, u.init);
    if (!run.ok) return null;

    const nStates = 1 + (model.trend !== 'N' ? 1 : 0) + (seasonal ? m : 0);
    const nPar = names.length - (names.indexOf('l0') >= 0 ? 1 : 0) - (names.indexOf('b0') >= 0 ? 1 : 0);
    const k = nPar + nStates + 1; // + sigma^2
    const lstar = n * Math.log(Math.max(run.sse, EPS)) + 2 * run.penalty;
    const loglik = -0.5 * (lstar + n * (Math.log(2 * Math.PI) + 1 - Math.log(n)));
    const ic = infoCriteria(loglik, k, n);
    const sigma2 = run.sse / Math.max(1, n - nPar);

    const label = 'ETS(' + model.error + ',' + (model.damped ? 'Ad' : model.trend) + ',' + model.season + ')';
    const resid = model.error === 'A' ? run.eps.slice() : y.map((v, i) => v - run.fitted[i]);
    const state = { l: run.final.l, b: run.final.b, s: run.final.s, tIndex: n % m };
    const rand = N.rng(20240517);

    return Object.assign({
      name: label, family: 'Exponential smoothing', spec: label,
      etsModel: model, par: u.par,
      fitted: run.fitted, resid: resid, eps: run.eps, sigma2: sigma2,
      describeParams: function () {
        const bits = ['α=' + N.round(u.par.alpha, 3)];
        if (model.trend !== 'N') bits.push('β=' + N.round(u.par.beta, 3));
        if (seasonal) bits.push('γ=' + N.round(u.par.gamma, 3));
        if (model.damped) bits.push('φ=' + N.round(u.par.phi, 3));
        return bits.join(', ');
      },
      forecast: function (h, wantPaths) {
        const mean = etsProject(model, u.par, state, m, h);
        if (!wantPaths) return { mean: mean };
        const paths = etsSimulate(model, u.par, state, m, h, run.eps, 1200, rand);
        return { mean: mean, paths: paths };
      }
    }, ic);
  };

  /** Candidate ETS specifications, filtered to what the data can support. */
  M.etsCandidates = function (y, m, allowMultiplicative) {
    const list = [];
    const seasons = m >= 2 ? ['N', 'A', 'M'] : ['N'];
    const trends = [
      { trend: 'N', damped: false },
      { trend: 'A', damped: false },
      { trend: 'A', damped: true }
    ];
    ['A', 'M'].forEach(function (error) {
      trends.forEach(function (t) {
        seasons.forEach(function (season) {
          if (!allowMultiplicative && (error === 'M' || season === 'M')) return;
          list.push({ error: error, trend: t.trend, damped: t.damped, season: season });
        });
      });
    });
    return list;
  };

  /* =====================================================================
   * ARIMA
   * ===================================================================*/

  /** R's partrans: map unconstrained reals to a stationary AR polynomial. */
  function parTrans(raw) {
    const p = raw.length;
    if (!p) return [];
    const newp = raw.map((v) => Math.tanh(v));
    const work = newp.slice();
    for (let j = 1; j < p; j++) {
      const a = newp[j];
      for (let k = 0; k < j; k++) work[k] = newp[k] - a * newp[j - k - 1];
      for (let k = 0; k < j; k++) newp[k] = work[k];
    }
    return newp;
  }

  /** Expand seasonal and non-seasonal polynomials into a single lag polynomial. */
  function expandPoly(coef, scoef, m, sign) {
    // Non-seasonal: 1 + sign*Σ c_i B^i ; seasonal: 1 + sign*Σ s_j B^{jm}
    let a = [1];
    for (let i = 0; i < coef.length; i++) a.push(sign * coef[i]);
    let b = [1];
    for (let j = 0; j < scoef.length; j++) {
      for (let z = 0; z < m - 1; z++) b.push(0);
      b.push(sign * scoef[j]);
    }
    const prod = N.polyMul(a, b);
    // Return in "y_t = Σ w_i y_{t-i}" form for AR (sign=-1) or MA coefficients (sign=+1)
    const out = [];
    for (let i = 1; i < prod.length; i++) out.push(sign === -1 ? -prod[i] : prod[i]);
    return out;
  }

  function armaCSS(z, arCoef, maCoef) {
    const n = z.length;
    const p = arCoef.length, q = maCoef.length;
    const e = new Array(n).fill(0);
    const start = p;
    let sse = 0, count = 0;
    for (let t = start; t < n; t++) {
      let v = z[t];
      for (let i = 0; i < p; i++) v -= arCoef[i] * z[t - i - 1];
      for (let j = 0; j < q; j++) { const idx = t - j - 1; v -= maCoef[j] * (idx >= 0 ? e[idx] : 0); }
      if (!isFinite(v)) return null;
      e[t] = v;
      sse += v * v; count++;
    }
    if (!count) return null;
    return { e: e, sse: sse, count: count, start: start };
  }

  /**
   * Fit ARIMA(p,d,q)(P,D,Q)[m] by conditional sum of squares with
   * stationarity and invertibility enforced through the Jones transform.
   */
  M.fitArima = function (y, m, order, opts) {
    opts = opts || {};
    const p = order.p, d = order.d, q = order.q;
    const P = order.P || 0, D = order.D || 0, Q = order.Q || 0;
    const withConst = !!order.constant;
    const n = y.length;
    if (p + q + P + Q === 0 && !withConst && d === 0 && D === 0) return null;

    // --- differencing chain (kept so forecasts can be integrated back)
    const chain = [];
    let w = y.slice();
    for (let i = 0; i < d; i++) { chain.push({ lag: 1, base: w.slice() }); w = ST.diff(w, 1); }
    for (let i = 0; i < D; i++) { chain.push({ lag: m, base: w.slice() }); w = ST.diff(w, m); }
    const nw = w.length;
    const minObs = Math.max(p + q + P * m + Q * m + 4, 8);
    if (nw < minObs) return null;

    const mu = withConst ? N.mean(w) : 0;
    const z = w.map((v) => v - mu);

    const nPar = p + q + P + Q;
    let arCoef = [], maCoef = [];
    let best = null;

    function build(v) {
      const phi = parTrans(v.slice(0, p));
      const theta = parTrans(v.slice(p, p + q));
      const Phi = parTrans(v.slice(p + q, p + q + P));
      const Theta = parTrans(v.slice(p + q + P, p + q + P + Q));
      return {
        ar: expandPoly(phi, Phi, m, -1),
        ma: expandPoly(theta, Theta, m, 1),
        phi: phi, theta: theta, Phi: Phi, Theta: Theta
      };
    }

    if (nPar === 0) {
      const r = armaCSS(z, [], []);
      if (!r) return null;
      best = { v: [], res: r, coef: { ar: [], ma: [], phi: [], theta: [], Phi: [], Theta: [] } };
    } else {
      const objective = function (v) {
        const c = build(v);
        const r = armaCSS(z, c.ar, c.ma);
        if (!r) return 1e12;
        return r.count * Math.log(Math.max(r.sse / r.count, EPS));
      };
      const start = N.rep(0, nPar).map(() => 0.05);
      const opt = N.nelderMead(objective, start, { maxIter: opts.maxIter || 220 * nPar, step: 0.5 });
      const c = build(opt.x);
      const r = armaCSS(z, c.ar, c.ma);
      if (!r) return null;
      best = { v: opt.x, res: r, coef: c };
    }
    arCoef = best.coef.ar; maCoef = best.coef.ma;
    const r = best.res;
    const kPar = nPar + (withConst ? 1 : 0);
    const sigma2 = r.sse / Math.max(1, r.count - kPar);
    const loglik = gaussianLogLik(r.sse, r.count);
    const ic = infoCriteria(loglik, kPar + 1, r.count);
    if (!isFinite(ic.aicc)) return null;

    // --- fitted / residuals on the original scale (one-step ahead)
    // Walking the differencing chain backwards recovers the level forecast:
    // if c_{k+1} = diff(c_k, lag) then c_k[i + lag] = c_{k+1}[i] + c_k[i].
    const fitted = new Array(n).fill(null);
    const resid = new Array(n).fill(0);
    const offset = n - nw;
    for (let t = r.start; t < nw; t++) {
      let acc = (z[t] - r.e[t]) + mu; // one-step forecast of the differenced series
      let idx = t;
      let ok = true;
      for (let ci = chain.length - 1; ci >= 0; ci--) {
        const lvl = chain[ci];
        if (idx < 0 || idx >= lvl.base.length) { ok = false; break; }
        acc += lvl.base[idx];
        idx += lvl.lag;
      }
      if (ok && isFinite(acc)) { fitted[offset + t] = acc; resid[offset + t] = y[offset + t] - acc; }
    }
    for (let i = 0; i < n; i++) if (fitted[i] == null) { fitted[i] = y[i]; resid[i] = 0; }

    // --- psi weights for prediction variance
    function psiWeights(h) {
      const psi = [1];
      for (let j = 1; j < h; j++) {
        let v = j - 1 < maCoef.length ? maCoef[j - 1] : 0;
        for (let i = 1; i <= Math.min(j, arCoefFull.length); i++) v += arCoefFull[i - 1] * psi[j - i];
        psi.push(v);
      }
      return psi;
    }
    // AR polynomial including the differencing operators
    let fullAr = [1];
    for (let i = 0; i < arCoef.length; i++) fullAr.push(-arCoef[i]);
    for (let i = 0; i < d; i++) fullAr = N.polyMul(fullAr, [1, -1]);
    for (let i = 0; i < D; i++) {
      const sd = [1]; for (let z2 = 0; z2 < m - 1; z2++) sd.push(0); sd.push(-1);
      fullAr = N.polyMul(fullAr, sd);
    }
    const arCoefFull = [];
    for (let i = 1; i < fullAr.length; i++) arCoefFull.push(-fullAr[i]);

    const label = 'ARIMA(' + p + ',' + d + ',' + q + ')' +
      (m >= 2 && (P || D || Q) ? '(' + P + ',' + D + ',' + Q + ')[' + m + ']' : '') +
      (withConst ? (d + D === 0 ? ' with mean' : ' with drift') : '');

    return Object.assign({
      name: label, family: 'ARIMA', spec: label,
      order: { p: p, d: d, q: q, P: P, D: D, Q: Q, constant: withConst, m: m },
      coef: best.coef, mu: mu,
      fitted: fitted, resid: resid, sigma2: sigma2,
      describeParams: function () {
        const bits = [];
        best.coef.phi.forEach((v, i) => bits.push('φ' + (i + 1) + '=' + N.round(v, 3)));
        best.coef.theta.forEach((v, i) => bits.push('θ' + (i + 1) + '=' + N.round(v, 3)));
        best.coef.Phi.forEach((v, i) => bits.push('Φ' + (i + 1) + '=' + N.round(v, 3)));
        best.coef.Theta.forEach((v, i) => bits.push('Θ' + (i + 1) + '=' + N.round(v, 3)));
        if (withConst) bits.push((d + D === 0 ? 'mean' : 'drift') + '=' + N.round(mu, 4));
        return bits.length ? bits.join(', ') : 'no parameters';
      },
      forecast: function (h) {
        // forecast the fully differenced series
        const zf = [];
        const zHist = z.slice(), eHist = r.e.slice();
        for (let i = 0; i < h; i++) {
          let v = 0;
          for (let a = 0; a < arCoef.length; a++) {
            const idx = zHist.length - 1 - a;
            v += arCoef[a] * (idx >= 0 ? zHist[idx] : 0);
          }
          for (let b = 0; b < maCoef.length; b++) {
            const idx = eHist.length - 1 - b;
            v += maCoef[b] * (idx >= 0 && idx < r.e.length ? eHist[idx] : 0);
          }
          zHist.push(v); eHist.push(0); zf.push(v);
        }
        let fc = zf.map((v) => v + mu);
        // integrate back up the differencing chain
        for (let ci = chain.length - 1; ci >= 0; ci--) {
          const lvl = chain[ci];
          const hist = lvl.base.slice();
          const out = [];
          for (let i = 0; i < h; i++) {
            const prev = hist[hist.length - lvl.lag];
            const v = fc[i] + (prev == null ? 0 : prev);
            hist.push(v); out.push(v);
          }
          fc = out;
        }
        const psi = psiWeights(h);
        const sd = [];
        let acc = 0;
        for (let i = 0; i < h; i++) { acc += psi[i] * psi[i]; sd.push(Math.sqrt(sigma2 * acc)); }
        return analytic(fc, sd);
      }
    }, ic);
  };

  /**
   * Hyndman–Khandakar stepwise search over ARIMA orders.
   * d and D are fixed first by unit-root and seasonal-strength tests, so the
   * information criterion stays comparable across the models being compared.
   */
  M.autoArima = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    const seasonal = m >= 2 && n >= 2 * m + 6 && opts.seasonal !== false;
    const D = seasonal ? ST.nsdiffs(y, m, 1) : 0;
    let base = D > 0 ? ST.diff(y, m, D) : y;
    const d = opts.d != null ? opts.d : ST.ndiffs(base, 2);
    const maxP = Math.min(opts.maxP || 5, Math.max(1, Math.floor(n / 4)));
    const maxQ = Math.min(opts.maxQ || 5, Math.max(1, Math.floor(n / 4)));
    const maxSeasonal = seasonal ? (n >= 3 * m + 6 ? 2 : 1) : 0;

    const cache = {};
    let evaluated = 0;
    function tryModel(o) {
      const key = [o.p, o.d, o.q, o.P, o.D, o.Q, o.constant ? 1 : 0].join(',');
      if (key in cache) return cache[key];
      if (o.p > maxP || o.q > maxQ || o.P > maxSeasonal || o.Q > maxSeasonal ||
        o.p < 0 || o.q < 0 || o.P < 0 || o.Q < 0) return (cache[key] = null);
      if (o.p + o.q + o.P + o.Q > 8) return (cache[key] = null);
      evaluated++;
      let fit = null;
      try { fit = M.fitArima(y, m, o, opts); } catch (e) { fit = null; }
      cache[key] = fit;
      return fit;
    }

    const allowConst = d + D <= 1;
    const starts = [
      { p: 2, d: d, q: 2, P: seasonal ? 1 : 0, D: D, Q: seasonal ? 1 : 0 },
      { p: 0, d: d, q: 0, P: 0, D: D, Q: 0 },
      { p: 1, d: d, q: 0, P: seasonal ? 1 : 0, D: D, Q: 0 },
      { p: 0, d: d, q: 1, P: 0, D: D, Q: seasonal ? 1 : 0 }
    ];
    let best = null;
    starts.forEach(function (s) {
      [true, false].forEach(function (c) {
        if (c && !allowConst) return;
        const o = Object.assign({}, s, { constant: c, P: Math.min(s.P, maxSeasonal), Q: Math.min(s.Q, maxSeasonal) });
        const f = tryModel(o);
        if (f && (!best || f.aicc < best.aicc)) best = f;
      });
    });
    if (!best) return null;

    // Stepwise neighbourhood search
    for (let iter = 0; iter < 40; iter++) {
      const o = best.order;
      const neighbours = [];
      const deltas = [[1, 0, 0, 0], [-1, 0, 0, 0], [0, 1, 0, 0], [0, -1, 0, 0],
        [1, 1, 0, 0], [-1, -1, 0, 0]];
      deltas.forEach(function (dd) {
        neighbours.push({ p: o.p + dd[0], q: o.q + dd[1], P: o.P, Q: o.Q, constant: o.constant });
      });
      if (seasonal) {
        [[0, 0, 1, 0], [0, 0, -1, 0], [0, 0, 0, 1], [0, 0, 0, -1], [0, 0, 1, 1], [0, 0, -1, -1]].forEach(function (dd) {
          neighbours.push({ p: o.p, q: o.q, P: o.P + dd[2], Q: o.Q + dd[3], constant: o.constant });
        });
      }
      if (allowConst) neighbours.push({ p: o.p, q: o.q, P: o.P, Q: o.Q, constant: !o.constant });

      let improved = false;
      for (let i = 0; i < neighbours.length; i++) {
        const cand = Object.assign({ d: d, D: D }, neighbours[i]);
        const f = tryModel(cand);
        if (f && f.aicc < best.aicc - 1e-8) { best = f; improved = true; break; }
      }
      if (!improved) break;
    }
    best.searchSize = evaluated;
    return best;
  };

  /* =====================================================================
   * Theta method
   * ===================================================================*/

  M.fitTheta = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    if (n < 5) return null;
    // Seasonal adjustment when a seasonal signal is present and data is positive
    let seasIdx = null, adj = y.slice(), multiplicative = false;
    if (m >= 2 && n >= 2 * m + 2 && opts.seasonal !== false) {
      const r = ST.acf(y, m);
      const critical = 1.645 / Math.sqrt(n) * Math.sqrt(1 + 2 * N.sum(r.slice(1, m).map((v) => v * v)));
      if (Math.abs(r[m]) > critical) {
        multiplicative = N.min(y) > 0;
        const dec = ST.classicalDecompose(y, m, multiplicative);
        if (dec) {
          seasIdx = dec.indices;
          adj = y.map((v, i) => (multiplicative ? v / seasIdx[i % m] : v - seasIdx[i % m]));
        }
      }
    }
    // Linear trend (theta = 0 line)
    const X = [], Y = [];
    for (let t = 0; t < n; t++) { X.push([1, t + 1]); Y.push(adj[t]); }
    const lin = N.ols(X, Y);
    if (!lin) return null;
    const a = lin.beta[0], b = lin.beta[1];
    // The theta decomposition writes the series as a weighted blend of the
    // linear "theta = 0" line and a "theta" line:
    //     y = (1/theta)·Z^theta + (1 - 1/theta)·(a + b·t)
    // Classic Theta fixes theta at 2. Estimating it alongside alpha is the
    // Optimised Theta Method (Fiorucci et al.), which generalises the drift the
    // method applies instead of assuming it is exactly half the OLS slope.
    const optimise = opts.optimised !== false;
    function runTheta(theta, alpha) {
      const line = (t) => a + b * (t + 1);
      const zt = adj.map((v, t) => theta * v - (theta - 1) * line(t));
      const se = fitSES(zt, alpha);
      if (!se) return null;
      const fitted = adj.map((v, t) => se.fitted[t] / theta + (1 - 1 / theta) * line(t));
      let sse = 0;
      for (let t = 1; t < n; t++) { const e = adj[t] - fitted[t]; sse += e * e; }
      return { theta: theta, ses: se, fitted: fitted, sse: sse };
    }

    let best = null;
    if (optimise) {
      const res = N.optimizeBounded(function (v) {
        const r = runTheta(v[0], v[1]);
        return r ? r.sse : 1e12;
      }, [2, 0.3], [1.0, 0.02], [8, 0.98], { maxIter: 260 });
      best = runTheta(res.x[0], res.x[1]);
    }
    if (!best) best = runTheta(2, null);
    if (!best) return null;
    const theta = best.theta;
    const ses = best.ses;
    const fittedAdj = best.fitted;
    const fitted = fittedAdj.map((v, i) => (seasIdx ? (multiplicative ? v * seasIdx[i % m] : v + seasIdx[i % m]) : v));
    const resid = y.map((v, i) => v - fitted[i]);
    const eff = resid.slice(1);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 2);
    const ic = infoCriteria(gaussianLogLik(sse, eff.length), optimise ? 5 : 4, eff.length);
    const alpha = ses.alpha;

    return Object.assign({
      name: optimise ? 'Optimised Theta method' : 'Theta method',
      family: 'Theta', spec: optimise ? 'Theta(opt)' : 'Theta',
      fitted: fitted, resid: resid, sigma2: sigma2,
      describeParams: function () {
        return 'α=' + N.round(alpha, 3) + ', θ=' + N.round(theta, 3) +
          ', drift=' + N.round(b * (1 - 1 / theta), 4) +
          (seasIdx ? ', seasonally adjusted (' + (multiplicative ? 'multiplicative' : 'additive') + ')' : '');
      },
      forecast: function (h) {
        const mean = [], sd = [];
        for (let i = 1; i <= h; i++) {
          let v = ses.level / theta + (1 - 1 / theta) * (a + b * (n + i));
          if (seasIdx) v = multiplicative ? v * seasIdx[(n + i - 1) % m] : v + seasIdx[(n + i - 1) % m];
          mean.push(v);
          sd.push(Math.sqrt(sigma2 * (1 + (i - 1) * alpha * alpha)));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  /** Bare simple exponential smoothing, used internally by Theta and Croston. */
  function fitSES(y, fixedAlpha) {
    const n = y.length;
    if (n < 3) return null;
    function run(alpha) {
      let l = y[0];
      const fitted = new Array(n);
      let sse = 0;
      for (let t = 0; t < n; t++) {
        fitted[t] = l;
        const e = y[t] - l;
        if (t > 0) sse += e * e;
        l = l + alpha * e;
      }
      return { fitted: fitted, sse: sse, level: l };
    }
    let alpha = fixedAlpha;
    if (alpha == null) {
      const res = N.optimizeBounded((v) => run(v[0]).sse, [0.3], [0.02], [0.98], { maxIter: 120 });
      alpha = res.x[0];
    }
    const r = run(alpha);
    return { alpha: alpha, fitted: r.fitted, level: r.level, sse: r.sse };
  }
  M.fitSESRaw = fitSES;

  /* =====================================================================
   * Bagged exponential smoothing
   * ===================================================================*/

  /**
   * Moving-block bootstrap: resample contiguous runs so short-range structure
   * in the remainder survives the resampling.
   */
  function movingBlockBootstrap(x, blockSize, rand) {
    const n = x.length;
    const out = [];
    const nBlocks = Math.ceil(n / blockSize);
    for (let b = 0; b < nBlocks; b++) {
      const start = Math.floor(rand() * Math.max(1, n - blockSize + 1));
      for (let i = 0; i < blockSize && out.length < n; i++) out.push(x[start + i]);
    }
    return out;
  }

  /**
   * Bagged ETS (Bergmeir, Hyndman & Benítez).
   *
   * A single fitted model commits to one estimate of the level, trend and
   * seasonal shape. Bootstrapping the series — Box-Cox, STL, then a moving-block
   * resample of the remainder — and averaging an ETS forecast across the
   * replicates averages over that estimation uncertainty, which is a measurable
   * accuracy gain rather than a smoothing trick.
   *
   * The specification is chosen once on the original series and only the
   * parameters are re-estimated per replicate, which keeps it affordable.
   */
  M.fitBaggedETS = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    // Each replicate is a full ETS fit, so the count is traded against the
    // length of the series to keep the total work roughly constant.
    const nSim = opts.nSim || N.clamp(Math.round(2400 / n), 8, 24);
    if (n < 12) return null;

    // Pick the specification once, on the data as given.
    let spec = null, base = null;
    M.etsCandidates(y, m, N.min(y) > 0).forEach(function (c) {
      const f = M.fitETSModel(y, m, c);
      if (f && isFinite(f.aicc) && (!base || f.aicc < base.aicc)) { base = f; spec = c; }
    });
    if (!base) return null;

    const positive = N.min(y) > 0;
    const g = positive ? ST.guerrero(y, m) : null;
    const lambda = g && g.lambda > -0.5 && g.lambda < 1.6 ? g.lambda : null;
    const work = lambda !== null ? ST.boxCox(y, lambda) : y.slice();

    const dec = (m >= 2 && n >= 2 * m + 4)
      ? ST.stl(work, m, { robust: true, outer: 3 })
      : { trend: ST.loess(work, Math.max(7, Math.round(n * 0.5)), 1), seasonal: N.rep(0, n) };
    const remainder = work.map((v, i) => v - dec.trend[i] - dec.seasonal[i]);
    const blockSize = Math.max(3, Math.min(m >= 2 ? 2 * m : 8, Math.floor(n / 3)));

    const rand = N.rng(0x5eed1);
    const members = [];
    for (let b = 0; b < nSim; b++) {
      const boot = movingBlockBootstrap(remainder, blockSize, rand);
      let series = dec.trend.map((t, i) => t + dec.seasonal[i] + boot[i]);
      if (lambda !== null) series = ST.invBoxCox(series, lambda);
      if (!series.every(isFinite)) continue;
      if ((spec.error === 'M' || spec.season === 'M') && N.min(series) <= 0) continue;
      let f = null;
      try { f = M.fitETSModel(series, m, spec, { maxIter: 120 }); } catch (e) { f = null; }
      if (f) members.push(f);
    }
    if (members.length < 4) return null;

    const label = 'Bagged ETS (' + members.length + ' replicates)';
    return Object.assign({
      name: label, family: 'Exponential smoothing', spec: 'Bagged ' + base.spec,
      fitted: base.fitted, resid: base.resid, sigma2: base.sigma2,
      describeParams: function () {
        return members.length + ' bootstrap replicates of ' + base.spec +
          (lambda !== null ? ', Box–Cox λ=' + N.round(lambda, 2) : '') +
          ', block size ' + blockSize;
      },
      forecast: function (h) {
        const all = members.map((f) => f.forecast(h).mean);
        const mean = [], sd = [];
        const baseFc = base.forecast(h, false);
        for (let i = 0; i < h; i++) {
          const col = all.map((a) => a[i]).filter(isFinite);
          mean.push(col.length ? N.mean(col) : baseFc.mean[i]);
          // Estimation spread across replicates, on top of the base model's own
          // one-step uncertainty scaled the way that model scales it.
          const spread = col.length > 2 ? N.variance(col) : 0;
          const own = base.sigma2 * (i + 1);
          sd.push(Math.sqrt(Math.max(1e-12, own + spread)));
        }
        return analytic(mean, sd);
      }
    }, M.infoCriteria(base.loglik, base.k, n));
  };

  /* =====================================================================
   * Regression models
   * ===================================================================*/

  function regressionForecast(fit, futureX, sigma2) {
    const mean = [], sd = [];
    futureX.forEach(function (x0) {
      let mu = 0;
      for (let j = 0; j < x0.length; j++) mu += x0[j] * fit.beta[j];
      // Var(pred) = sigma^2 (1 + x0' (X'X)^-1 x0)
      let quad = 0;
      for (let a = 0; a < x0.length; a++) for (let b = 0; b < x0.length; b++) quad += x0[a] * fit.xtxInv[a][b] * x0[b];
      mean.push(mu);
      sd.push(Math.sqrt(Math.max(EPS, sigma2 * (1 + Math.max(0, quad)))));
    });
    return analytic(mean, sd);
  }

  /** Linear/quadratic trend with seasonal dummy variables. */
  M.fitTSLM = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    const quadratic = !!opts.quadratic;
    const seasonal = opts.seasonal !== false && m >= 2 && n >= 2 * m + 2;
    const k = 1 + 1 + (quadratic ? 1 : 0) + (seasonal ? m - 1 : 0);
    if (n < k + 3) return null;
    function row(t) { // t is 1-based
      const r = [1, t];
      if (quadratic) r.push(t * t / n);
      if (seasonal) {
        const s = (t - 1) % m;
        for (let j = 1; j < m; j++) r.push(s === j ? 1 : 0);
      }
      return r;
    }
    const X = [], Y = [];
    for (let t = 1; t <= n; t++) { X.push(row(t)); Y.push(y[t - 1]); }
    const fit = N.ols(X, Y);
    if (!fit) return null;
    const ic = infoCriteria(gaussianLogLik(fit.sse, n), k + 1, n);
    const label = (quadratic ? 'Quadratic' : 'Linear') + ' trend' + (seasonal ? ' + seasonal dummies' : '');
    return Object.assign({
      name: label, family: 'Regression', spec: quadratic ? 'TSLM-quad' : 'TSLM',
      fitted: fit.fitted, resid: fit.resid, sigma2: fit.sigma2,
      describeParams: function () {
        return 'slope=' + N.round(fit.beta[1], 4) + ' per period, R²=' + N.round(fit.r2, 3) +
          ', adj. R²=' + N.round(fit.adjR2, 3);
      },
      forecast: function (h) {
        const fx = [];
        for (let i = 1; i <= h; i++) fx.push(row(n + i));
        return regressionForecast(fit, fx, fit.sigma2);
      }
    }, ic);
  };

  /** Dynamic harmonic regression: trend plus Fourier terms, order by AICc. */
  M.fitHarmonic = function (y, m, opts) {
    opts = opts || {};
    const n = y.length;
    if (!(m >= 3) || n < 2 * m + 4) return null;
    const maxK = Math.min(Math.floor(m / 2), Math.max(1, Math.floor((n - 6) / 4)), 6);
    let best = null;
    for (let K = 1; K <= maxK; K++) {
      const k = 2 + 2 * K;
      if (n < k + 4) break;
      const row = function (t) {
        const r = [1, t];
        for (let j = 1; j <= K; j++) {
          r.push(Math.sin(2 * Math.PI * j * t / m));
          r.push(Math.cos(2 * Math.PI * j * t / m));
        }
        return r;
      };
      const X = [], Y = [];
      for (let t = 1; t <= n; t++) { X.push(row(t)); Y.push(y[t - 1]); }
      const fit = N.ols(X, Y);
      if (!fit) continue;
      const ic = infoCriteria(gaussianLogLik(fit.sse, n), k + 1, n);
      if (!best || ic.aicc < best.ic.aicc) best = { K: K, fit: fit, ic: ic, row: row };
    }
    if (!best) return null;
    const fit = best.fit;
    return Object.assign({
      name: 'Harmonic regression (K=' + best.K + ')', family: 'Regression', spec: 'Fourier',
      fitted: fit.fitted, resid: fit.resid, sigma2: fit.sigma2,
      describeParams: function () {
        return best.K + ' Fourier pair' + (best.K > 1 ? 's' : '') + ', slope=' + N.round(fit.beta[1], 4) +
          ', R²=' + N.round(fit.r2, 3);
      },
      forecast: function (h) {
        const fx = [];
        for (let i = 1; i <= h; i++) fx.push(best.row(n + i));
        return regressionForecast(fit, fx, fit.sigma2);
      }
    }, best.ic);
  };

  /* =====================================================================
   * STL hybrids
   * ===================================================================*/

  /**
   * Decompose with STL, forecast the seasonally adjusted series with a
   * non-seasonal method, then add the seasonal component back using its
   * last observed cycle (seasonal naïve on the seasonal component).
   */
  M.fitSTLHybrid = function (y, m, inner, opts) {
    if (!(m >= 2) || y.length < 2 * m + 4) return null;
    const dec = ST.stl(y, m, { robust: true, outer: 5 });
    if (!dec || dec.insufficient) return null;
    const adj = y.map((v, i) => v - dec.seasonal[i]);
    const n = y.length;
    let core;
    if (inner === 'arima') {
      core = M.autoArima(adj, 1, Object.assign({ seasonal: false }, opts));
    } else {
      const cands = [
        { error: 'A', trend: 'N', damped: false, season: 'N' },
        { error: 'A', trend: 'A', damped: false, season: 'N' },
        { error: 'A', trend: 'A', damped: true, season: 'N' }
      ];
      let bestInner = null;
      cands.forEach(function (c) {
        const f = M.fitETSModel(adj, 1, c, opts);
        if (f && (!bestInner || f.aicc < bestInner.aicc)) bestInner = f;
      });
      core = bestInner;
    }
    if (!core) return null;
    const fitted = core.fitted.map((v, i) => v + dec.seasonal[i]);
    const resid = y.map((v, i) => v - fitted[i]);
    const sse = N.sum(resid.map((e) => e * e));
    const kExtra = m - 1;
    const ic = infoCriteria(gaussianLogLik(sse, n), core.k + kExtra, n);
    const label = 'STL + ' + (inner === 'arima' ? 'ARIMA' : 'ETS');
    return Object.assign({
      name: label, family: 'Decomposition', spec: label,
      fitted: fitted, resid: resid, sigma2: sse / Math.max(1, n - core.k),
      describeParams: function () {
        return 'inner model ' + core.name + (core.describeParams ? ' (' + core.describeParams() + ')' : '') +
          ', seasonal strength ' + N.round(dec.seasonalStrength, 3);
      },
      forecast: function (h) {
        const f = core.forecast(h);
        const mean = [], sd = [];
        for (let i = 0; i < h; i++) {
          const seas = dec.seasonal[n - m + ((i) % m)];
          mean.push(f.mean[i] + seas);
          sd.push(f.sd ? f.sd[i] : Math.sqrt(sse / n * (i + 1)));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  /* =====================================================================
   * Multiple seasonality
   * ===================================================================*/

  /**
   * MSTL decomposition, a non-seasonal model on the adjusted series, then every
   * seasonal component added back from its own last cycle.
   *
   * This is the only route in the roster that can hold two rhythms at once —
   * a weekly shape and a yearly one in daily data, or a daily and a weekly shape
   * in hourly data. A single-period method has to discard one of them.
   */
  M.fitMSTL = function (y, periods, inner, opts) {
    opts = opts || {};
    const n = y.length;
    const usable = (periods || []).filter((p) => p >= 2 && n >= 2 * p + 4);
    if (usable.length < 2) return null;
    const dec = ST.mstl(y, usable, { robust: true });
    if (!dec) return null;

    const adj = y.map((v, i) => v - dec.seasonal[i]);
    let core;
    if (inner === 'arima') {
      core = M.autoArima(adj, 1, Object.assign({ seasonal: false }, opts));
    } else {
      let bestInner = null;
      [{ error: 'A', trend: 'N', damped: false, season: 'N' },
        { error: 'A', trend: 'A', damped: false, season: 'N' },
        { error: 'A', trend: 'A', damped: true, season: 'N' }].forEach(function (c) {
        const f = M.fitETSModel(adj, 1, c, opts);
        if (f && (!bestInner || f.aicc < bestInner.aicc)) bestInner = f;
      });
      core = bestInner;
    }
    if (!core) return null;

    const fitted = core.fitted.map((v, i) => v + dec.seasonal[i]);
    const resid = y.map((v, i) => v - fitted[i]);
    const sse = N.sum(resid.map((e) => e * e));
    const kExtra = usable.reduce((a, p) => a + (p - 1), 0);
    const ic = M.infoCriteria(gaussianLogLik(sse, n), core.k + kExtra, n);
    const label = 'MSTL + ' + (inner === 'arima' ? 'ARIMA' : 'ETS') + ' [' + usable.join(', ') + ']';

    return Object.assign({
      name: 'Multiple seasonality — ' + label, family: 'Decomposition', spec: label,
      fitted: fitted, resid: resid, sigma2: sse / Math.max(1, n - core.k),
      describeParams: function () {
        return usable.map(function (p, k) {
          return 'period ' + p + ' strength ' + N.round(dec.strengths[k], 2);
        }).join(', ') + '; inner model ' + core.spec;
      },
      forecast: function (h) {
        const f = core.forecast(h);
        const mean = [], sd = [];
        for (let i = 0; i < h; i++) {
          let seas = 0;
          for (let k = 0; k < usable.length; k++) {
            const p = usable[k];
            seas += dec.seasonals[k][n - p + (i % p)];
          }
          mean.push(f.mean[i] + seas);
          sd.push(f.sd ? f.sd[i] : Math.sqrt(sse / n * (i + 1)));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  /* =====================================================================
   * Global (cross-series) learning
   * ===================================================================*/

  /**
   * Feature row for one (series, time) pair, expressed RELATIVE to a recent
   * level.
   *
   * This relative framing is the whole trick. A regression tree predicts a
   * constant within each leaf, so it can never extrapolate beyond the target
   * values it was trained on — handed raw levels it would saturate the moment a
   * trending series left its training range, and it could not transfer anything
   * between a series measured in millions and one measured in dozens. Dividing
   * by a trailing level makes the target scale-free and roughly stationary, so
   * one model can learn the *shape* of behaviour shared across every series in
   * the panel and apply it at any magnitude.
   */
  function globalFeatures(y, t, m, statics, lags) {
    const L = Math.max(1, Math.min(m >= 2 ? m : 4, 12));
    let level = 0, ln = 0;
    for (let k = 1; k <= L && t - k >= 0; k++) { level += y[t - k]; ln++; }
    level = ln ? level / ln : 0;
    const positive = level > 1e-9;
    const rel = (v) => (positive ? v / level : v - level);

    const row = [];
    for (let i = 0; i < lags.length; i++) {
      const idx = t - lags[i];
      row.push(idx >= 0 ? rel(y[idx]) : NaN);
    }
    // rolling summaries over a few windows
    [3, m >= 2 ? m : 6, m >= 2 ? 2 * m : 12].forEach(function (w) {
      let sum = 0, cnt = 0, sq = 0;
      for (let k = 1; k <= w && t - k >= 0; k++) { const v = y[t - k]; sum += v; sq += v * v; cnt++; }
      if (!cnt) { row.push(NaN, NaN); return; }
      const mu = sum / cnt;
      row.push(rel(mu));
      const varr = Math.max(0, sq / cnt - mu * mu);
      row.push(positive ? Math.sqrt(varr) / level : Math.sqrt(varr));
    });
    // momentum: last step, and the same step a cycle ago
    row.push(t - 2 >= 0 ? rel(y[t - 1]) - rel(y[t - 2]) : NaN);
    if (m >= 2 && t - m - 1 >= 0) row.push(rel(y[t - 1]) - rel(y[t - 1 - m]));
    else row.push(NaN);
    // seasonal position, encoded cyclically so the model sees adjacency
    if (m >= 2) {
      const ph = 2 * Math.PI * (t % m) / m;
      row.push(Math.sin(ph), Math.cos(ph), t % m);
    } else row.push(0, 0, 0);
    // where we are in the history, and who this series is
    row.push(t / Math.max(1, y.length));
    row.push(statics.cv, statics.seasonalStrength, statics.logScale, statics.zeroShare);
    return row;
  }

  /**
   * A single model trained across every series in the panel at once.
   *
   * Per-series models see only their own history. A global model sees the whole
   * file, so a seasonal shape or a response to a level shift that appears in
   * twenty segments is learned twenty times over and applied to the one segment
   * where the evidence was thin. This is the approach that won M5, and it is
   * why the panel matters: with three series there is nothing to pool, and with
   * two hundred there is a great deal.
   *
   * @param {Array<Array<number>>} panel every series, aligned on the same periods
   * @param {number} targetIndex which series to forecast
   */
  M.fitGlobalGBM = function (panel, targetIndex, m, opts) {
    opts = opts || {};
    const learner = opts.learner || 'gbm';
    if (learner === 'gbm' && !global.GBM) return null;
    if (learner === 'mlp' && !global.MLP) return null;
    const series = panel.filter((sr) => sr && sr.length >= 12);
    if (series.length < (opts.minSeries || 4)) return null;
    const target = panel[targetIndex];
    if (!target || target.length < 12) return null;

    // The lag set has to fit the history. Demanding a two-cycle lag on three
    // years of monthly data leaves almost no usable rows, and the model then
    // learns from a handful of feature-poor examples — which measured markedly
    // WORSE than per-series models rather than merely unhelpful.
    const nShortest = Math.min.apply(null, series.map((sr) => sr.length));
    const lags = [];
    for (let i = 1; i <= Math.min(m >= 2 ? m : 6, 12); i++) lags.push(i);
    if (m >= 2 && nShortest >= 2 * m + 10) lags.push(m + 1);
    if (m >= 2 && nShortest >= 3 * m + 10) lags.push(2 * m);
    const maxLag = Math.max.apply(null, lags) + 2;
    // Each series must contribute a meaningful number of training rows.
    const rowsPerSeries = nShortest - maxLag;
    if (rowsPerSeries < (opts.minRowsPerSeries || 12)) return null;

    // Static descriptors let one model condition on what kind of series it is.
    const staticsOf = function (y) {
      const mu = N.mean(y), sd = N.sd(y);
      let seasonalStrength = 0;
      if (m >= 2 && y.length >= 2 * m + 4) {
        const dec = ST.stl(y, m);
        if (dec) seasonalStrength = dec.seasonalStrength;
      }
      return {
        cv: mu !== 0 ? Math.abs(sd / mu) : 0,
        seasonalStrength: seasonalStrength,
        logScale: Math.log(Math.max(1e-9, Math.abs(mu) + 1)),
        zeroShare: y.filter((v) => v === 0).length / y.length
      };
    };

    // Direct multi-horizon: a row is (series, origin, horizon) and the horizon is
    // itself a feature. Recursive prediction feeds each forecast back in as if it
    // were an observation, so its own error compounds over the horizon; training
    // directly on the h-step target avoids that entirely and lets the model learn
    // that a one-step and a twelve-step forecast are different problems.
    const H = Math.max(1, Math.min(opts.maxHorizon || 24, Math.floor(nShortest / 3)));
    // Direct training multiplies rows by the horizon, so a wide panel can blow
    // past anything a browser should attempt. Thin by striding over origins,
    // which costs the oldest and most redundant windows rather than any horizon.
    const maxRows = opts.maxRows || 6000;
    const usableSeries = series.length;
    const originsPer = Math.max(1, nShortest - maxLag);
    const projected = usableSeries * originsPer * H;
    const originStride = projected > maxRows ? Math.max(1, Math.ceil(projected / maxRows)) : 1;
    const levelAt = function (ys, t) {
      const L = Math.max(1, Math.min(m >= 2 ? m : 4, 12));
      let level = 0, ln = 0;
      for (let k = 1; k <= L && t - k >= 0; k++) { level += ys[t - k]; ln++; }
      return ln ? level / ln : 0;
    };

    const X = [], yy = [], rowTime = [];
    const staticsCache = [];
    for (let s = 0; s < panel.length; s++) {
      const ys = panel[s];
      if (!ys || ys.length < maxLag + 4) { staticsCache.push(null); continue; }
      const st = staticsOf(ys);
      staticsCache.push(st);
      // Stride from the most recent origin backwards, so the windows kept are
      // the ones closest to the period being forecast.
      for (let t = ys.length - 1; t >= maxLag; t -= originStride) {
        const level = levelAt(ys, t);
        if (!(Math.abs(level) > 1e-9)) continue;
        const base = globalFeatures(ys, t, m, st, lags);
        for (let hh = 1; hh <= H; hh++) {
          const idx = t + hh - 1;
          if (idx >= ys.length) break;
          const targetRel = ys[idx] / level;
          if (!isFinite(targetRel) || Math.abs(targetRel) > 20) continue;
          // horizon, and where in the seasonal cycle the target period falls
          const row = base.slice();
          row.push(hh);
          if (m >= 2) {
            const ph = 2 * Math.PI * (idx % m) / m;
            row.push(Math.sin(ph), Math.cos(ph));
          } else row.push(0, 0);
          X.push(row);
          yy.push(targetRel);
          rowTime.push(t / ys.length);
        }
      }
    }
    if (X.length < (opts.minRows || 120)) return null;

    /** Assemble the prediction row for one origin and horizon. */
    const rowFor = function (ys, t, hh, st) {
      const row = globalFeatures(ys, t, m, st, lags);
      row.push(hh);
      const idx = t + hh - 1;
      if (m >= 2) {
        const ph = 2 * Math.PI * (idx % m) / m;
        row.push(Math.sin(ph), Math.cos(ph));
      } else row.push(0, 0);
      return row;
    };

    const model = learner === 'mlp'
      ? global.MLP.train(X, yy, Object.assign({ hidden: 20, epochs: 160 }, opts.mlp || {}))
      : global.GBM.train(X, yy, Object.assign({
        nTrees: 300, learningRate: 0.06, maxDepth: 4,
        minSamplesLeaf: Math.max(5, Math.round(X.length / 200)),
        rowTime: rowTime
      }, opts.gbm || {}));
    if (!model) return null;

    const tStat = staticsCache[targetIndex] || staticsOf(target);
    const n = target.length;

    // In-sample one-step fitted values for the target series only.
    const fitted = new Array(n).fill(null);
    for (let t = maxLag; t < n; t++) {
      const level = levelAt(target, t);
      if (!(Math.abs(level) > 1e-9)) continue;
      fitted[t] = model.predictRow(rowFor(target, t, 1, tStat)) * level;
    }
    for (let i = 0; i < n; i++) if (fitted[i] == null || !isFinite(fitted[i])) fitted[i] = target[i];
    const resid = target.map((v, i) => v - fitted[i]);
    const eff = resid.slice(maxLag);
    const sse = N.sum(eff.map((e) => e * e));
    const sigma2 = sse / Math.max(1, eff.length - 1);
    const ic = M.infoCriteria(gaussianLogLik(sse, Math.max(1, eff.length)), Math.min(model.nTrees || 30, 30), Math.max(1, eff.length));

    return Object.assign({
      name: (learner === 'mlp' ? 'Global neural network (' : 'Global gradient boosting (') + series.length + ' series)',
      family: 'Global', spec: learner === 'mlp' ? 'NN-global' : 'GBM-global',
      fitted: fitted, resid: resid, sigma2: sigma2,
      panelSize: series.length, rows: X.length, trees: model.nTrees || null,
      learner: learner,
      describeParams: function () {
        const core = learner === 'mlp'
          ? 'two hidden layers of ' + model.hidden + ' units'
          : model.nTrees + ' trees (early stopped)';
        return series.length + ' series pooled, ' + X.length + ' training rows, ' +
          core + ', ' + X[0].length + ' features, direct to h=' + H +
          (originStride > 1 ? ', every ' + originStride + 'th origin' : '');
      },
      forecast: function (h) {
        // Every horizon is predicted from the same, real origin — nothing the
        // model produced is ever fed back to it as if it were an observation.
        const t = target.length;
        const level = levelAt(target, t);
        const mean = [], sd = [];
        for (let i = 0; i < h; i++) {
          const hh = Math.min(i + 1, H);      // beyond training range, hold the furthest learned horizon
          let v;
          if (!(Math.abs(level) > 1e-9)) v = target[t - 1];
          else {
            const rel = model.predictRow(rowFor(target, t, hh, tStat));
            v = isFinite(rel) ? rel * level : target[t - 1];
          }
          if (!isFinite(v)) v = target[t - 1];
          mean.push(v);
          sd.push(Math.sqrt(sigma2 * Math.min(i + 1, H)));
        }
        return analytic(mean, sd);
      }
    }, ic);
  };

  /* =====================================================================
   * Intermittent demand
   * ===================================================================*/

  /**
   * Croston's method and its variants. `variant` is 'croston', 'sba' or 'tsb'.
   */
  M.fitCroston = function (y, variant) {
    const n = y.length;
    const nz = y.filter((v) => v !== 0).length;
    if (nz < 3 || nz === n) return null;
    if (N.min(y) < 0) return null;

    if (variant === 'tsb') {
      // Teunter–Syntetos–Babai: smooth demand size and demand probability.
      const objective = function (v) {
        const r = tsbRun(y, v[0], v[1]);
        return r.sse;
      };
      const opt = N.optimizeBounded(objective, [0.1, 0.05], [0.01, 0.005], [0.6, 0.6], { maxIter: 200 });
      const r = tsbRun(y, opt.x[0], opt.x[1]);
      const sse = r.sse;
      const ic = infoCriteria(gaussianLogLik(sse, n), 4, n);
      return Object.assign({
        name: 'TSB (intermittent demand)', family: 'Intermittent', spec: 'TSB',
        fitted: r.fitted, resid: y.map((v, i) => v - r.fitted[i]), sigma2: sse / Math.max(1, n - 2),
        describeParams: function () { return 'α(size)=' + N.round(opt.x[0], 3) + ', β(prob)=' + N.round(opt.x[1], 3); },
        forecast: function (h) {
          const mean = N.rep(r.level * r.prob, h);
          const sd = N.rep(Math.sqrt(sse / Math.max(1, n - 2)), h);
          return analytic(mean, sd);
        }
      }, ic);
    }

    // Croston / SBA
    const sizes = [], intervals = [];
    let gap = 0;
    for (let t = 0; t < n; t++) {
      gap++;
      if (y[t] !== 0) { sizes.push(y[t]); intervals.push(gap); gap = 0; }
    }
    if (sizes.length < 3) return null;
    const objective = function (v) {
      const zs = fitSES(sizes, v[0]), ps = fitSES(intervals, v[0]);
      if (!zs || !ps) return 1e12;
      return zs.sse + ps.sse;
    };
    const opt = N.optimizeBounded(objective, [0.1], [0.01], [0.6], { maxIter: 120 });
    const alpha = opt.x[0];
    const zs = fitSES(sizes, alpha), ps = fitSES(intervals, alpha);
    if (!zs || !ps) return null;
    const bias = variant === 'sba' ? (1 - alpha / 2) : 1;
    const rate = bias * zs.level / ps.level;

    // In-sample fitted values on the original time axis
    const fitted = new Array(n).fill(rate);
    let di = 0, g = 0;
    for (let t = 0; t < n; t++) {
      const z = di > 0 ? zs.fitted[Math.min(di, zs.fitted.length - 1)] : zs.fitted[0];
      const p = di > 0 ? ps.fitted[Math.min(di, ps.fitted.length - 1)] : ps.fitted[0];
      fitted[t] = bias * z / Math.max(p, 1e-6);
      g++;
      if (y[t] !== 0) { di++; g = 0; }
    }
    const resid = y.map((v, i) => v - fitted[i]);
    const sse = N.sum(resid.map((e) => e * e));
    const ic = infoCriteria(gaussianLogLik(sse, n), 3, n);
    return Object.assign({
      name: variant === 'sba' ? 'Croston–SBA (intermittent demand)' : "Croston's method",
      family: 'Intermittent', spec: variant === 'sba' ? 'SBA' : 'Croston',
      fitted: fitted, resid: resid, sigma2: sse / Math.max(1, n - 2),
      describeParams: function () {
        return 'α=' + N.round(alpha, 3) + ', mean size=' + N.round(zs.level, 3) +
          ', mean interval=' + N.round(ps.level, 3) + (variant === 'sba' ? ', bias-corrected' : '');
      },
      forecast: function (h) {
        return analytic(N.rep(rate, h), N.rep(Math.sqrt(sse / Math.max(1, n - 2)), h));
      }
    }, ic);
  };

  function tsbRun(y, alpha, beta) {
    const n = y.length;
    let z = N.mean(y.filter((v) => v !== 0)) || 0;
    let p = y.filter((v) => v !== 0).length / n;
    const fitted = new Array(n);
    let sse = 0;
    for (let t = 0; t < n; t++) {
      fitted[t] = z * p;
      const e = y[t] - fitted[t];
      if (t > 0) sse += e * e;
      if (y[t] !== 0) { z = z + alpha * (y[t] - z); p = p + beta * (1 - p); }
      else p = p + beta * (0 - p);
    }
    return { fitted: fitted, sse: sse, level: z, prob: p };
  }

  global.MODELS = M;
})(typeof window !== 'undefined' ? window : globalThis);
