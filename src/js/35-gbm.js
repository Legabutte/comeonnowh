/* ============================================================================
 * Forecast Studio — Gradient-boosted regression trees
 *
 * A histogram-based gradient boosting implementation, in the shape LightGBM
 * popularised and the M5 competition was won with: features are bucketed once
 * into bins, and every split is then found by scanning bin histograms rather
 * than re-sorting the rows. That is what makes boosting affordable here.
 *
 * Squared-error loss only, which is all the forecasting use needs: the gradient
 * is the residual and the hessian is one, so the leaf value is a regularised
 * mean of the residuals in that leaf.
 *
 * No external dependencies.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const GBM = {};

  /* ------------------------------------------------------------- binning */

  /**
   * Bin edges per feature, taken at quantiles so that bins carry roughly equal
   * numbers of rows rather than equal widths — skewed features would otherwise
   * put almost every row in one bucket.
   */
  function buildBins(X, nBins) {
    const nRows = X.length, nFeat = X[0].length;
    const edges = [];
    for (let f = 0; f < nFeat; f++) {
      const col = [];
      for (let i = 0; i < nRows; i++) {
        const v = X[i][f];
        if (isFinite(v)) col.push(v);
      }
      if (!col.length) { edges.push([0]); continue; }
      col.sort((a, b) => a - b);
      const cuts = [];
      for (let b = 1; b < nBins; b++) {
        const q = col[Math.min(col.length - 1, Math.floor((b / nBins) * col.length))];
        if (!cuts.length || q > cuts[cuts.length - 1]) cuts.push(q);
      }
      edges.push(cuts.length ? cuts : [col[0]]);
    }
    return edges;
  }

  function binValue(v, cuts) {
    if (!isFinite(v)) return 0;                 // missing values share the lowest bin
    let lo = 0, hi = cuts.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (v <= cuts[mid]) hi = mid; else lo = mid + 1;
    }
    return lo;
  }

  function binMatrix(X, edges) {
    const nRows = X.length, nFeat = edges.length;
    const B = [];
    for (let i = 0; i < nRows; i++) {
      const row = new Uint8Array(nFeat);
      for (let f = 0; f < nFeat; f++) row[f] = binValue(X[i][f], edges[f]);
      B.push(row);
    }
    return B;
  }

  /* --------------------------------------------------------------- trees */

  /**
   * Fit one regression tree to the current residuals by histogram split search.
   * Nodes are grown breadth-first to a depth limit.
   */
  function fitTree(B, grad, rows, opts, featSubset, nBinsPerFeat) {
    const l2 = opts.l2;
    const nodes = [];

    function leafValue(idxs) {
      let s = 0;
      for (let i = 0; i < idxs.length; i++) s += grad[idxs[i]];
      return s / (idxs.length + l2);
    }

    function build(idxs, depth) {
      const self = nodes.length;
      nodes.push(null);
      if (depth >= opts.maxDepth || idxs.length < 2 * opts.minSamplesLeaf) {
        nodes[self] = { leaf: true, value: leafValue(idxs) };
        return self;
      }
      let total = 0;
      for (let i = 0; i < idxs.length; i++) total += grad[idxs[i]];
      const parentGain = (total * total) / (idxs.length + l2);

      let best = null;
      for (let fi = 0; fi < featSubset.length; fi++) {
        const f = featSubset[fi];
        const nb = nBinsPerFeat[f];
        const hg = new Float64Array(nb + 1);
        const hc = new Int32Array(nb + 1);
        for (let i = 0; i < idxs.length; i++) {
          const r = idxs[i], b = B[r][f];
          hg[b] += grad[r]; hc[b]++;
        }
        let sumL = 0, cntL = 0;
        for (let b = 0; b < nb; b++) {
          sumL += hg[b]; cntL += hc[b];
          if (cntL < opts.minSamplesLeaf) continue;
          const cntR = idxs.length - cntL;
          if (cntR < opts.minSamplesLeaf) break;
          const sumR = total - sumL;
          const gain = (sumL * sumL) / (cntL + l2) + (sumR * sumR) / (cntR + l2) - parentGain;
          if (gain > opts.minGain && (!best || gain > best.gain)) {
            best = { gain: gain, feat: f, bin: b };
          }
        }
      }
      if (!best) {
        nodes[self] = { leaf: true, value: leafValue(idxs) };
        return self;
      }
      const left = [], right = [];
      for (let i = 0; i < idxs.length; i++) {
        const r = idxs[i];
        if (B[r][best.feat] <= best.bin) left.push(r); else right.push(r);
      }
      if (!left.length || !right.length) {
        nodes[self] = { leaf: true, value: leafValue(idxs) };
        return self;
      }
      const l = build(left, depth + 1);
      const r2 = build(right, depth + 1);
      nodes[self] = { leaf: false, feat: best.feat, bin: best.bin, left: l, right: r2 };
      return self;
    }

    build(rows, 0);
    return nodes;
  }

  function predictTree(nodes, binRow) {
    let i = 0;
    for (let guard = 0; guard < 64; guard++) {
      const nd = nodes[i];
      if (nd.leaf) return nd.value;
      i = binRow[nd.feat] <= nd.bin ? nd.left : nd.right;
    }
    return 0;
  }

  /* ------------------------------------------------------------ boosting */

  /**
   * Train a boosted ensemble.
   *
   * @param {Array<Array<number>>} X rows of features
   * @param {Array<number>} y targets
   * @param {Object} opts
   * @returns {{predict, predictRow, nTrees, featureImportance, valRmse}}
   */
  GBM.train = function (X, y, opts) {
    opts = Object.assign({
      nTrees: 200,
      learningRate: 0.06,
      maxDepth: 4,
      minSamplesLeaf: 8,
      subsample: 0.85,
      colsample: 0.8,
      nBins: 48,
      l2: 1.0,
      minGain: 1e-7,
      valFraction: 0.15,
      patience: 20,
      seed: 0x51ee7
    }, opts || {});

    const nRows = X.length;
    if (nRows < 20 || !X[0] || !X[0].length) return null;
    const nFeat = X[0].length;

    const edges = buildBins(X, opts.nBins);
    const B = binMatrix(X, edges);
    const nBinsPerFeat = edges.map((e) => e.length + 1);

    const rand = N.rng(opts.seed);

    // A tail hold-out for early stopping. The rows are ordered by time within
    // each series, so taking the tail keeps the check honest rather than
    // letting the model validate against its own neighbours.
    const nVal = opts.valFraction > 0 ? Math.max(4, Math.floor(nRows * opts.valFraction)) : 0;
    const valSet = new Uint8Array(nRows);
    if (nVal) {
      const order = [];
      for (let i = 0; i < nRows; i++) order.push(i);
      order.sort((a, b) => (opts.rowTime ? opts.rowTime[b] - opts.rowTime[a] : b - a));
      for (let i = 0; i < nVal; i++) valSet[order[i]] = 1;
    }
    const trainRows = [], valRows = [];
    for (let i = 0; i < nRows; i++) (valSet[i] ? valRows : trainRows).push(i);
    if (trainRows.length < 15) return null;

    let bias = 0;
    for (let i = 0; i < trainRows.length; i++) bias += y[trainRows[i]];
    bias /= trainRows.length;

    const pred = new Float64Array(nRows).fill(bias);
    const grad = new Float64Array(nRows);
    const trees = [];
    const importance = new Float64Array(nFeat);

    let bestVal = Infinity, bestCount = 0, since = 0;

    for (let t = 0; t < opts.nTrees; t++) {
      for (let i = 0; i < nRows; i++) grad[i] = y[i] - pred[i];

      // Row and column subsampling: both regularise, and both cut the work.
      let sample = trainRows;
      if (opts.subsample < 1) {
        sample = [];
        for (let i = 0; i < trainRows.length; i++) if (rand() < opts.subsample) sample.push(trainRows[i]);
        if (sample.length < 2 * opts.minSamplesLeaf) sample = trainRows;
      }
      let feats = [];
      for (let f = 0; f < nFeat; f++) if (opts.colsample >= 1 || rand() < opts.colsample) feats.push(f);
      if (!feats.length) feats = [Math.floor(rand() * nFeat)];

      const nodes = fitTree(B, grad, sample, opts, feats, nBinsPerFeat);
      trees.push(nodes);
      nodes.forEach(function (nd) { if (nd && !nd.leaf) importance[nd.feat]++; });

      for (let i = 0; i < nRows; i++) pred[i] += opts.learningRate * predictTree(nodes, B[i]);

      if (valRows.length) {
        let se = 0;
        for (let i = 0; i < valRows.length; i++) {
          const d = y[valRows[i]] - pred[valRows[i]];
          se += d * d;
        }
        const rmse = Math.sqrt(se / valRows.length);
        if (rmse < bestVal - 1e-12) { bestVal = rmse; bestCount = trees.length; since = 0; }
        else if (++since >= opts.patience) break;
      }
    }

    const useTrees = bestCount > 0 ? bestCount : trees.length;
    const lr = opts.learningRate;

    function predictRow(row) {
      const b = new Uint8Array(nFeat);
      for (let f = 0; f < nFeat; f++) b[f] = binValue(row[f], edges[f]);
      let v = bias;
      for (let t = 0; t < useTrees; t++) v += lr * predictTree(trees[t], b);
      return v;
    }

    return {
      predictRow: predictRow,
      predict: function (rows) { return rows.map(predictRow); },
      nTrees: useTrees,
      valRmse: isFinite(bestVal) ? bestVal : null,
      featureImportance: Array.from(importance)
    };
  };

  global.GBM = GBM;
})(typeof window !== 'undefined' ? window : globalThis);

/* ============================================================================
 * Forecast Studio — Small neural regressor
 *
 * A compact multilayer perceptron trained by Adam, offered on exactly the same
 * feature rows the booster uses so the two can be compared like for like.
 *
 * The M4 competition was won by a neural method, but by one trained across a
 * hundred thousand series. On the panel sizes a spreadsheet actually holds, a
 * network has far less to work with than a booster does, so this exists to be
 * measured rather than assumed — it competes in the same ranking and only
 * survives if it earns its place.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const MLP = {};

  function standardise(X) {
    const nFeat = X[0].length, mu = new Float64Array(nFeat), sd = new Float64Array(nFeat);
    for (let f = 0; f < nFeat; f++) {
      let s = 0, c = 0;
      for (let i = 0; i < X.length; i++) if (isFinite(X[i][f])) { s += X[i][f]; c++; }
      mu[f] = c ? s / c : 0;
      let v = 0;
      for (let i = 0; i < X.length; i++) if (isFinite(X[i][f])) v += Math.pow(X[i][f] - mu[f], 2);
      sd[f] = c > 1 ? Math.sqrt(v / (c - 1)) : 1;
      if (!(sd[f] > 1e-9)) sd[f] = 1;
    }
    return { mu: mu, sd: sd };
  }
  function encode(row, norm) {
    const out = new Float64Array(row.length);
    for (let f = 0; f < row.length; f++) {
      const v = isFinite(row[f]) ? (row[f] - norm.mu[f]) / norm.sd[f] : 0;
      out[f] = N.clamp(v, -6, 6);      // missing values sit at the mean; tails are capped
    }
    return out;
  }

  /**
   * Train a two-hidden-layer network with ReLU activations.
   * @returns {{predictRow, epochs, valRmse}|null}
   */
  MLP.train = function (X, y, opts) {
    opts = Object.assign({
      hidden: 24, epochs: 220, batch: 64, lr: 0.006,
      l2: 1e-5, valFraction: 0.15, patience: 25, seed: 0xa11ce
    }, opts || {});
    const nRows = X.length;
    if (nRows < 40 || !X[0] || !X[0].length) return null;
    const nFeat = X[0].length, H = opts.hidden;

    const norm = standardise(X);
    const Z = X.map((r) => encode(r, norm));
    const yMu = N.mean(y), ySd = N.sd(y) || 1;
    const t = y.map((v) => (v - yMu) / ySd);

    const rand = N.rng(opts.seed);
    const gauss = function () {
      let u = 0, v = 0;
      while (u === 0) u = rand();
      while (v === 0) v = rand();
      return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
    };
    // He initialisation, which is what ReLU layers need to keep signal alive.
    const mk = (n, fanIn) => { const a = new Float64Array(n); for (let i = 0; i < n; i++) a[i] = gauss() * Math.sqrt(2 / fanIn); return a; };
    const W1 = mk(nFeat * H, nFeat), b1 = new Float64Array(H);
    const W2 = mk(H * H, H), b2 = new Float64Array(H);
    const W3 = mk(H, H), b3 = new Float64Array(1);

    const params = [W1, b1, W2, b2, W3, b3];
    const mAdam = params.map((p) => new Float64Array(p.length));
    const vAdam = params.map((p) => new Float64Array(p.length));
    const beta1 = 0.9, beta2 = 0.999, eps = 1e-8;
    let step = 0;

    const nVal = Math.max(4, Math.floor(nRows * opts.valFraction));
    const idx = [];
    for (let i = 0; i < nRows; i++) idx.push(i);
    const valIdx = idx.slice(nRows - nVal), trainIdx = idx.slice(0, nRows - nVal);
    if (trainIdx.length < 30) return null;

    const h1 = new Float64Array(H), h2 = new Float64Array(H);
    const d1 = new Float64Array(H), d2 = new Float64Array(H);

    function forward(z) {
      for (let j = 0; j < H; j++) {
        let s = b1[j];
        for (let f = 0; f < nFeat; f++) s += z[f] * W1[f * H + j];
        h1[j] = s > 0 ? s : 0;
      }
      for (let j = 0; j < H; j++) {
        let s = b2[j];
        for (let k = 0; k < H; k++) s += h1[k] * W2[k * H + j];
        h2[j] = s > 0 ? s : 0;
      }
      let out = b3[0];
      for (let j = 0; j < H; j++) out += h2[j] * W3[j];
      return out;
    }

    function adam(pi, grads) {
      step++;
      const p = params[pi], m = mAdam[pi], v = vAdam[pi];
      const bc1 = 1 - Math.pow(beta1, step), bc2 = 1 - Math.pow(beta2, step);
      for (let i = 0; i < p.length; i++) {
        const g = grads[i] + opts.l2 * p[i];
        m[i] = beta1 * m[i] + (1 - beta1) * g;
        v[i] = beta2 * v[i] + (1 - beta2) * g * g;
        p[i] -= opts.lr * (m[i] / bc1) / (Math.sqrt(v[i] / bc2) + eps);
      }
    }

    const gW1 = new Float64Array(W1.length), gb1 = new Float64Array(H);
    const gW2 = new Float64Array(W2.length), gb2 = new Float64Array(H);
    const gW3 = new Float64Array(H), gb3 = new Float64Array(1);

    let best = Infinity, sinceBest = 0;
    const snapshot = () => params.map((p) => Float64Array.from(p));
    let bestParams = snapshot();

    for (let epoch = 0; epoch < opts.epochs; epoch++) {
      // shuffle
      for (let i = trainIdx.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        const tmp = trainIdx[i]; trainIdx[i] = trainIdx[j]; trainIdx[j] = tmp;
      }
      for (let start = 0; start < trainIdx.length; start += opts.batch) {
        const end = Math.min(start + opts.batch, trainIdx.length);
        gW1.fill(0); gb1.fill(0); gW2.fill(0); gb2.fill(0); gW3.fill(0); gb3[0] = 0;
        const nb = end - start;
        for (let s = start; s < end; s++) {
          const r = trainIdx[s], z = Z[r];
          const out = forward(z);
          const err = (out - t[r]) * 2 / nb;
          gb3[0] += err;
          for (let j = 0; j < H; j++) {
            gW3[j] += err * h2[j];
            d2[j] = h2[j] > 0 ? err * W3[j] : 0;
          }
          for (let j = 0; j < H; j++) {
            gb2[j] += d2[j];
            for (let k = 0; k < H; k++) gW2[k * H + j] += d2[j] * h1[k];
          }
          for (let k = 0; k < H; k++) {
            let s2 = 0;
            for (let j = 0; j < H; j++) s2 += d2[j] * W2[k * H + j];
            d1[k] = h1[k] > 0 ? s2 : 0;
          }
          for (let j = 0; j < H; j++) {
            gb1[j] += d1[j];
            for (let f = 0; f < nFeat; f++) gW1[f * H + j] += d1[j] * z[f];
          }
        }
        adam(0, gW1); adam(1, gb1); adam(2, gW2); adam(3, gb2); adam(4, gW3); adam(5, gb3);
      }
      let se = 0;
      for (let i = 0; i < valIdx.length; i++) {
        const r = valIdx[i];
        const d = forward(Z[r]) - t[r];
        se += d * d;
      }
      const rmse = Math.sqrt(se / valIdx.length);
      if (rmse < best - 1e-9) { best = rmse; sinceBest = 0; bestParams = snapshot(); }
      else if (++sinceBest >= opts.patience) break;
    }
    bestParams.forEach((p, i) => params[i].set(p));

    return {
      predictRow: function (row) { return forward(encode(row, norm)) * ySd + yMu; },
      valRmse: isFinite(best) ? best : null,
      hidden: H
    };
  };

  global.MLP = MLP;
})(typeof window !== 'undefined' ? window : globalThis);
