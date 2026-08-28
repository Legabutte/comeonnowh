/* ============================================================================
 * Forecast Studio — second-order gradient boosting with a custom objective
 *
 * The booster behind the meta-learner. It differs from the squared-error one
 * in `35-gbm.js` in two ways that matter here:
 *
 *   1. It is a *Newton* booster. Leaf values are -sum(g)/(sum(h)+lambda) and
 *      split gain is measured in the same currency, so an arbitrary twice-
 *      differentiable loss can be optimised rather than only squared error.
 *   2. It is *multi-output*. Each boosting round grows one tree per output,
 *      and the outputs are coupled through the objective.
 *
 * That is what FFORMA needs. Its objective is not "predict the error of each
 * method" — it is: emit a weight vector w(x) = softmax(z(x)) over the base
 * methods, and minimise the loss that combination actually incurs,
 *
 *      G(x) = sum_k w_k(x) * L_k(x)
 *
 * where L_k is method k's measured error on that series. Differentiating
 * through the softmax gives
 *
 *      dG/dz_k = w_k * (L_k - G)
 *
 * which is beautifully interpretable: push weight towards any method that
 * beats the current combination, away from any that does not, in proportion
 * to how much weight it already has. The model is therefore trained on the
 * quantity it is judged on, rather than on a proxy.
 *
 * No external dependencies. Models serialise to plain JSON.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const BO = {};

  /* ------------------------------------------------------------- binning */

  function quantileEdges(X, f, nBins) {
    const col = [];
    for (let i = 0; i < X.length; i++) {
      const v = X[i][f];
      if (isFinite(v)) col.push(v);
    }
    if (!col.length) return [0];
    col.sort((a, b) => a - b);
    const cuts = [];
    for (let b = 1; b < nBins; b++) {
      const q = col[Math.min(col.length - 1, Math.floor((b / nBins) * col.length))];
      if (!cuts.length || q > cuts[cuts.length - 1]) cuts.push(q);
    }
    return cuts.length ? cuts : [col[0]];
  }

  function binValue(v, cuts) {
    if (!isFinite(v)) return 0;
    let lo = 0, hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (v <= cuts[mid]) hi = mid; else lo = mid + 1;
    }
    return lo;
  }
  BO.binValue = binValue;

  /* --------------------------------------------------------- Newton tree */

  /**
   * One regression tree fitted to gradients and hessians by histogram search.
   *
   * Nodes are emitted as five parallel arrays rather than as objects. That is
   * not premature cleverness: the trained model ships inside the app as JSON,
   * and an array-of-objects encoding of the same trees is roughly five times
   * larger — megabytes of `{"leaf":false,"feat":` repeated a hundred thousand
   * times. Flat arrays are also faster to walk.
   *
   *   f[i]  split feature, or -1 for a leaf
   *   b[i]  split bin: go left when the row's bin <= b[i]
   *   l[i]  left child index      r[i]  right child index
   *   v[i]  leaf value (only meaningful where f[i] === -1)
   */
  function fitTree(B, g, h, rows, opts, featSubset, nBinsPerFeat) {
    const l2 = opts.l2;
    const f = [], b = [], l = [], r = [], v = [];
    const round = opts.leafPrecision;

    function emitLeaf(self, sg, sh) {
      f[self] = -1; b[self] = 0; l[self] = 0; r[self] = 0;
      const raw = N.clamp(-sg / (sh + l2), -opts.maxLeaf, opts.maxLeaf);
      v[self] = Math.round(raw * round) / round;
    }

    function build(idxs, depth) {
      const self = f.length;
      f.push(0); b.push(0); l.push(0); r.push(0); v.push(0);

      let sg = 0, sh = 0;
      for (let i = 0; i < idxs.length; i++) { sg += g[idxs[i]]; sh += h[idxs[i]]; }

      if (depth >= opts.maxDepth || idxs.length < 2 * opts.minSamplesLeaf) {
        emitLeaf(self, sg, sh);
        return self;
      }
      const parentGain = (sg * sg) / (sh + l2);

      let best = null;
      for (let fi = 0; fi < featSubset.length; fi++) {
        const feat = featSubset[fi];
        const nb = nBinsPerFeat[feat];
        const hg = new Float64Array(nb + 1);
        const hh = new Float64Array(nb + 1);
        const hc = new Int32Array(nb + 1);
        for (let i = 0; i < idxs.length; i++) {
          const row = idxs[i], bin = B[row][feat];
          hg[bin] += g[row]; hh[bin] += h[row]; hc[bin]++;
        }
        let gL = 0, hL = 0, cL = 0;
        for (let bin = 0; bin < nb; bin++) {
          gL += hg[bin]; hL += hh[bin]; cL += hc[bin];
          if (cL < opts.minSamplesLeaf || hL < opts.minHessian) continue;
          const cR = idxs.length - cL;
          if (cR < opts.minSamplesLeaf) break;
          const gR = sg - gL, hR = sh - hL;
          if (hR < opts.minHessian) break;
          const gain = (gL * gL) / (hL + l2) + (gR * gR) / (hR + l2) - parentGain;
          if (gain > opts.minGain && (!best || gain > best.gain)) best = { gain: gain, feat: feat, bin: bin };
        }
      }
      if (!best) { emitLeaf(self, sg, sh); return self; }

      const left = [], right = [];
      for (let i = 0; i < idxs.length; i++) {
        const row = idxs[i];
        if (B[row][best.feat] <= best.bin) left.push(row); else right.push(row);
      }
      if (!left.length || !right.length) { emitLeaf(self, sg, sh); return self; }

      f[self] = best.feat; b[self] = best.bin;
      l[self] = build(left, depth + 1);
      r[self] = build(right, depth + 1);
      return self;
    }

    build(rows, 0);

    // A tree whose every leaf rounded to zero contributes nothing and is not
    // worth the bytes; the caller drops it.
    let dead = true;
    for (let i = 0; i < v.length; i++) if (f[i] === -1 && v[i] !== 0) { dead = false; break; }
    return dead ? null : { f: f, b: b, l: l, r: r, v: v };
  }

  function predictTree(tree, binRow) {
    if (!tree) return 0;
    const f = tree.f, b = tree.b, l = tree.l, r = tree.r;
    let i = 0;
    for (let guard = 0; guard < 128; guard++) {
      if (f[i] === -1) return tree.v[i];
      i = binRow[f[i]] <= b[i] ? l[i] : r[i];
    }
    return 0;
  }
  BO.predictTree = predictTree;

  /* --------------------------------------------------- compact encoding */

  /*
   * The trained model ships inside the app, so its JSON size is a real cost.
   * In the working form every node carries five numbers, but a leaf never uses
   * `b`, `l` or `r` and an internal node never uses `v` — around 40% of the
   * bytes are zeroes standing in for fields that do not apply.
   *
   * The stored form keeps only what each node type needs: `f` marks leaves
   * with -1, `s` holds (bin, left, right) for the internal nodes in index
   * order, and `v` holds the leaf values in index order. Reading `f` in order
   * says which list the next entry comes from, so the working form is
   * recovered exactly. It is expanded once when the model loads, never during
   * a forecast.
   */
  function packTree(tree) {
    if (!tree) return null;
    const f = tree.f, out = { f: f, s: [], v: [] };
    for (let i = 0; i < f.length; i++) {
      if (f[i] === -1) out.v.push(tree.v[i]);
      else out.s.push(tree.b[i], tree.l[i], tree.r[i]);
    }
    return out;
  }

  function unpackTree(tree) {
    if (!tree) return null;
    if (tree.b) return tree;                       // already in working form
    const f = tree.f, n = f.length;
    const b = new Array(n), l = new Array(n), r = new Array(n), v = new Array(n);
    let si = 0, vi = 0;
    for (let i = 0; i < n; i++) {
      if (f[i] === -1) { b[i] = 0; l[i] = 0; r[i] = 0; v[i] = tree.v[vi++]; }
      else { b[i] = tree.s[si++]; l[i] = tree.s[si++]; r[i] = tree.s[si++]; v[i] = 0; }
    }
    return { f: f, b: b, l: l, r: r, v: v };
  }

  /** The model in its stored form: same trees, roughly 40% fewer bytes. */
  BO.pack = function (model) {
    return Object.assign({}, model, {
      trees: model.trees.map((round) => round.map(packTree)),
      predict: undefined
    });
  };

  /* ------------------------------------------------------------- softmax */

  function softmaxInto(z, out, K, off) {
    let mx = -Infinity;
    for (let k = 0; k < K; k++) if (z[off + k] > mx) mx = z[off + k];
    let s = 0;
    for (let k = 0; k < K; k++) { const e = Math.exp(z[off + k] - mx); out[off + k] = e; s += e; }
    for (let k = 0; k < K; k++) out[off + k] /= s;
  }

  /**
   * Train the FFORMA meta-learner.
   *
   * @param {Array<Array<number>>} X   one feature row per series
   * @param {Array<Array<number>>} L   one loss row per series, one column per
   *                                   base method, lower being better. Losses
   *                                   should already be scale free (an error
   *                                   ratio, not an error).
   * @param {Object} opts
   * @returns {Object} a JSON-serialisable model, plus `predict`
   */
  BO.trainSoftmax = function (X, L, opts) {
    opts = Object.assign({
      nRounds: 300, learningRate: 0.06, maxDepth: 6, minSamplesLeaf: 20,
      minHessian: 1e-3, l2: 1.0, minGain: 1e-8, maxLeaf: 4, nBins: 64,
      leafPrecision: 10000,
      featureFraction: 0.8, rowFraction: 0.8, valFraction: 0.15,
      earlyStopping: 30, seed: 20260827, verbose: false
    }, opts || {});

    const nRows = X.length, nFeat = X[0].length, K = L[0].length;
    const rand = N.rng(opts.seed);

    /* -- bin the features once ---------------------------------------- */
    const edges = [];
    for (let f = 0; f < nFeat; f++) edges.push(quantileEdges(X, f, opts.nBins));
    const nBinsPerFeat = edges.map((e) => e.length);
    const B = [];
    for (let i = 0; i < nRows; i++) {
      const row = new Uint8Array(nFeat);
      for (let f = 0; f < nFeat; f++) row[f] = binValue(X[i][f], edges[f]);
      B.push(row);
    }

    /* -- a validation split, so the round count is learned not guessed -- */
    const shuffled = [];
    for (let i = 0; i < nRows; i++) shuffled.push([i, rand()]);
    shuffled.sort((a, b) => a[1] - b[1]);
    const nVal = Math.floor(nRows * opts.valFraction);
    const valRows = shuffled.slice(0, nVal).map((s) => s[0]);
    const trainRows = shuffled.slice(nVal).map((s) => s[0]);

    /* -- scores start at the log of each method's overall competence ---- */
    const base = new Float64Array(K);
    {
      const meanLoss = new Float64Array(K);
      for (let k = 0; k < K; k++) {
        let s = 0;
        for (let i = 0; i < trainRows.length; i++) s += L[trainRows[i]][k];
        meanLoss[k] = s / trainRows.length;
      }
      const best = Math.min.apply(null, Array.from(meanLoss));
      for (let k = 0; k < K; k++) base[k] = -Math.log(Math.max(meanLoss[k] / best, 1e-6));
    }

    const z = new Float64Array(nRows * K);
    for (let i = 0; i < nRows; i++) for (let k = 0; k < K; k++) z[i * K + k] = base[k];
    const p = new Float64Array(nRows * K);
    const g = new Float64Array(nRows), hh = new Float64Array(nRows);

    function objective(rowsIdx) {
      let tot = 0;
      for (let ri = 0; ri < rowsIdx.length; ri++) {
        const i = rowsIdx[ri], off = i * K;
        softmaxInto(z, p, K, off);
        let s = 0;
        for (let k = 0; k < K; k++) s += p[off + k] * L[i][k];
        tot += s;
      }
      return tot / rowsIdx.length;
    }

    const trees = [];                 // trees[round][k]
    let bestVal = Infinity, bestRound = 0, since = 0;
    const importance = new Float64Array(nFeat);

    for (let round = 0; round < opts.nRounds; round++) {
      // Row subsample for this round, drawn from the training rows only.
      const sub = [];
      for (let i = 0; i < trainRows.length; i++) if (rand() < opts.rowFraction) sub.push(trainRows[i]);
      if (sub.length < 4 * opts.minSamplesLeaf) { for (let i = 0; i < trainRows.length; i++) sub.push(trainRows[i]); }

      // Current combination weights and objective value for those rows.
      for (let si = 0; si < sub.length; si++) softmaxInto(z, p, K, sub[si] * K);

      const roundTrees = [];
      for (let k = 0; k < K; k++) {
        for (let si = 0; si < sub.length; si++) {
          const i = sub[si], off = i * K;
          let G = 0;
          for (let j = 0; j < K; j++) G += p[off + j] * L[i][j];
          const w = p[off + k], Lk = L[i][k];
          // FFORMA's gradient and its stabilised hessian, floored so the
          // Newton step never explodes on a near-zero weight.
          g[i] = w * (Lk - G);
          hh[i] = Math.max(Lk * w * (1 - w) - g[i] * w, opts.minHessian);
        }
        const featSubset = [];
        for (let f = 0; f < nFeat; f++) if (rand() < opts.featureFraction) featSubset.push(f);
        if (!featSubset.length) for (let f = 0; f < nFeat; f++) featSubset.push(f);

        const tree = fitTree(B, g, hh, sub, opts, featSubset, nBinsPerFeat);
        if (tree) for (let i = 0; i < tree.f.length; i++) if (tree.f[i] !== -1) importance[tree.f[i]]++;
        roundTrees.push(tree);

        // Apply to every row, training and validation alike.
        if (tree) for (let i = 0; i < nRows; i++) z[i * K + k] += opts.learningRate * predictTree(tree, B[i]);
      }
      trees.push(roundTrees);

      if (nVal >= 20) {
        const v = objective(valRows);
        if (v < bestVal - 1e-7) { bestVal = v; bestRound = round + 1; since = 0; }
        else if (++since >= opts.earlyStopping) break;
      } else {
        bestRound = round + 1;
      }
      if (opts.verbose && (round + 1) % 25 === 0) {
        process.stderr.write('    round ' + (round + 1) + '  train ' + objective(trainRows).toFixed(5) +
          '  val ' + (nVal >= 20 ? objective(valRows).toFixed(5) : 'n/a') + '\n');
      }
    }

    const kept = trees.slice(0, Math.max(1, bestRound));
    const model = {
      kind: 'fforma-softmax', version: 1,
      K: K, nFeat: nFeat, edges: edges,
      base: Array.from(base),
      learningRate: opts.learningRate,
      trees: kept,
      valObjective: isFinite(bestVal) ? bestVal : null,
      nRounds: kept.length,
      importance: Array.from(importance)
    };
    model.predict = BO.predictor(model);
    return model;
  };

  /**
   * Turn a serialised model into a function from a feature row to a weight
   * vector over the base methods.
   */
  BO.predictor = function (model) {
    const K = model.K, edges = model.edges, lr = model.learningRate;
    // Expand the stored form once, here, rather than on every forecast.
    const trees = model.trees.map((round) => round.map(unpackTree));
    return function (features) {
      const binRow = new Uint8Array(edges.length);
      for (let f = 0; f < edges.length; f++) binRow[f] = binValue(features[f], edges[f]);
      const z = new Float64Array(K);
      for (let k = 0; k < K; k++) z[k] = model.base[k];
      for (let r = 0; r < trees.length; r++) {
        const roundTrees = trees[r];
        for (let k = 0; k < K; k++) z[k] += lr * predictTree(roundTrees[k], binRow);
      }
      let mx = -Infinity;
      for (let k = 0; k < K; k++) if (z[k] > mx) mx = z[k];
      let s = 0;
      const w = new Array(K);
      for (let k = 0; k < K; k++) { w[k] = Math.exp(z[k] - mx); s += w[k]; }
      for (let k = 0; k < K; k++) w[k] /= s;
      return w;
    };
  };

  global.BOOST = BO;
})(typeof window !== 'undefined' ? window : globalThis);
