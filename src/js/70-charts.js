/* ============================================================================
 * Forecast Studio — Chart engine
 * Small SVG plotting layer written directly against the app's theme tokens, so
 * every chart re-colours itself when the theme changes. Charts redraw on
 * container resize and carry a crosshair/hover layer.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const NS = 'http://www.w3.org/2000/svg';
  const C = {};

  /* ------------------------------------------------------------- helpers */

  function el(tag, attrs, parent) {
    const node = document.createElementNS(NS, tag);
    if (attrs) for (const k in attrs) if (attrs[k] != null) node.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(node);
    return node;
  }
  function html(tag, cls, parent) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (parent) parent.appendChild(node);
    return node;
  }

  /** Axis tick values at human-friendly intervals. */
  function niceTicks(min, max, count) {
    if (!isFinite(min) || !isFinite(max)) return [0];
    if (min === max) return [min];
    count = count || 5;
    const span = max - min;
    const rough = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(rough)));
    const err = rough / mag;
    let step = mag;
    if (err >= 7.5) step = mag * 10;
    else if (err >= 3.5) step = mag * 5;
    else if (err >= 1.5) step = mag * 2;
    const start = Math.ceil(min / step) * step;
    const out = [];
    for (let v = start; v <= max + step * 1e-6; v += step) out.push(Math.abs(v) < step * 1e-9 ? 0 : v);
    return out;
  }

  /** Compact axis labels: 1.2k, 3.4M, 0.05. */
  function axisFormat(v, step) {
    if (!isFinite(v)) return '';
    const a = Math.abs(v);
    if (a === 0) return '0';
    const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'k']];
    for (let i = 0; i < units.length; i++) {
      if (a >= units[i][0]) {
        const scaled = v / units[i][0];
        return (Math.abs(scaled) < 10 ? scaled.toFixed(1).replace(/\.0$/, '') : Math.round(scaled)) + units[i][1];
      }
    }
    const decimals = step != null && step < 1 ? Math.min(6, Math.max(0, -Math.floor(Math.log10(step)))) : (a < 1 ? 2 : a < 10 ? 1 : 0);
    return v.toFixed(decimals);
  }
  C.axisFormat = axisFormat;

  function fullFormat(v) {
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v);
    const d = a >= 1000 ? 0 : a >= 100 ? 1 : a >= 1 ? 2 : 4;
    return v.toLocaleString(undefined, { minimumFractionDigits: d, maximumFractionDigits: d });
  }
  C.fullFormat = fullFormat;

  /**
   * Base chart: owns the container, the SVG, resize handling and the tooltip.
   * `draw(ctx)` is called with { svg, w, h, tooltip } whenever a redraw is due.
   */
  function Chart(container, draw, opts) {
    this.container = container;
    this.drawFn = draw;
    this.opts = opts || {};
    this.container.classList.add('chart-host');
    this.container.innerHTML = '';
    this.svg = el('svg', { class: 'chart-svg', role: 'img' }, this.container);
    this.tooltip = html('div', 'chart-tooltip', this.container);
    this.tooltip.setAttribute('aria-hidden', 'true');
    const self = this;
    this._ro = new ResizeObserver(function () { self.render(); });
    this._ro.observe(this.container);
    this.render();
  }
  Chart.prototype.render = function () {
    const rect = this.container.getBoundingClientRect();
    const w = Math.max(220, Math.round(rect.width));
    const h = Math.max(80, Math.round(this.opts.height || rect.height || 240));
    if (!w) return;
    this.svg.setAttribute('viewBox', '0 0 ' + w + ' ' + h);
    this.svg.setAttribute('width', w);
    this.svg.setAttribute('height', h);
    while (this.svg.firstChild) this.svg.removeChild(this.svg.firstChild);
    this.hideTooltip();
    try { this.drawFn({ svg: this.svg, w: w, h: h, chart: this }); }
    catch (e) {
      el('text', { x: 12, y: 24, class: 'chart-error' }, this.svg).textContent = 'Chart could not be drawn.';
      if (global.console) console.error(e);
    }
  };
  Chart.prototype.showTooltip = function (x, y, contentHtml) {
    this.tooltip.innerHTML = contentHtml;
    this.tooltip.classList.add('is-visible');
    const cw = this.container.clientWidth;
    const tw = this.tooltip.offsetWidth;
    let left = x + 14;
    if (left + tw > cw - 4) left = x - tw - 14;
    if (left < 4) left = 4;
    let top = y - this.tooltip.offsetHeight - 12;
    if (top < 4) top = y + 16;
    this.tooltip.style.left = left + 'px';
    this.tooltip.style.top = top + 'px';
  };
  Chart.prototype.hideTooltip = function () { this.tooltip.classList.remove('is-visible'); };
  Chart.prototype.destroy = function () { if (this._ro) this._ro.disconnect(); };
  C.Chart = Chart;

  /** Register pointer tracking that maps an x pixel to a data index. */
  function trackPointer(ctx, plot, indexFromX, onMove, onLeave) {
    const overlay = el('rect', {
      x: plot.x, y: plot.y, width: plot.w, height: plot.h,
      fill: 'transparent', style: 'cursor:crosshair'
    }, ctx.svg);
    overlay.addEventListener('pointermove', function (ev) {
      const box = ctx.svg.getBoundingClientRect();
      const scale = box.width ? ctx.w / box.width : 1;
      const px = (ev.clientX - box.left) * scale;
      const py = (ev.clientY - box.top) * scale;
      const idx = indexFromX(px);
      onMove(idx, px, py, (ev.clientX - box.left), (ev.clientY - box.top));
    });
    overlay.addEventListener('pointerleave', function () { ctx.chart.hideTooltip(); if (onLeave) onLeave(); });
    return overlay;
  }

  /** Shared axis furniture. Returns the plot rectangle and the scales. */
  function frame(ctx, cfg) {
    const pad = Object.assign({ top: 14, right: 16, bottom: 30, left: 52 }, cfg.pad);
    const plot = { x: pad.left, y: pad.top, w: ctx.w - pad.left - pad.right, h: ctx.h - pad.top - pad.bottom };
    if (plot.w < 20 || plot.h < 20) return null;

    const yTicks = cfg.yTicks || niceTicks(cfg.yMin, cfg.yMax, cfg.yTickCount || Math.max(2, Math.round(plot.h / 44)));
    const yStep = yTicks.length > 1 ? yTicks[1] - yTicks[0] : null;
    const yScale = (v) => plot.y + plot.h - ((v - cfg.yMin) / (cfg.yMax - cfg.yMin || 1)) * plot.h;

    const g = el('g', { class: 'chart-grid' }, ctx.svg);
    yTicks.forEach(function (t) {
      const yy = yScale(t);
      if (yy < plot.y - 1 || yy > plot.y + plot.h + 1) return;
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: yy, y2: yy, class: 'grid-line' }, g);
      el('text', { x: plot.x - 8, y: yy + 4, class: 'axis-label axis-label--y' }, g)
        .textContent = cfg.yFormat ? cfg.yFormat(t) : axisFormat(t, yStep);
    });
    // Baseline at zero when it is inside the range but is not already a tick
    if (cfg.yMin < 0 && cfg.yMax > 0) {
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: yScale(0), y2: yScale(0), class: 'grid-zero' }, g);
    }
    el('line', { x1: plot.x, x2: plot.x + plot.w, y1: plot.y + plot.h, y2: plot.y + plot.h, class: 'axis-line' }, ctx.svg);
    return { plot: plot, yScale: yScale, yTicks: yTicks, g: g };
  }

  /** Place at most `max` x labels without overlapping. */
  function xLabels(ctx, plot, labels, xScale, max) {
    const n = labels.length;
    if (!n) return;
    const stride = Math.max(1, Math.ceil(n / (max || Math.max(2, Math.floor(plot.w / 74)))));
    const g = el('g', { class: 'chart-xaxis' }, ctx.svg);
    for (let i = 0; i < n; i += stride) {
      const x = xScale(i);
      if (x < plot.x - 2 || x > plot.x + plot.w + 2) continue;
      el('text', { x: x, y: plot.y + plot.h + 18, class: 'axis-label axis-label--x' }, g).textContent = labels[i];
    }
    // Always show the final label when there is room for it
    const lastX = xScale(n - 1);
    if ((n - 1) % stride !== 0 && lastX - xScale(Math.floor((n - 1) / stride) * stride) > 60) {
      el('text', { x: lastX, y: plot.y + plot.h + 18, class: 'axis-label axis-label--x' }, g).textContent = labels[n - 1];
    }
  }

  function linePath(points) {
    let d = '';
    let pen = false;
    for (let i = 0; i < points.length; i++) {
      const p = points[i];
      if (!p || !isFinite(p[1])) { pen = false; continue; }
      d += (pen ? 'L' : 'M') + p[0].toFixed(2) + ' ' + p[1].toFixed(2) + ' ';
      pen = true;
    }
    return d.trim();
  }

  /* ===================================================================== *
   * Forecast chart — history, fitted values, forecast and interval bands
   * ===================================================================== */

  C.forecast = function (container, spec) {
    return new Chart(container, function (ctx) {
      const hist = spec.history;            // [{label, value}]
      const fc = spec.forecast || [];       // [{label, mean, bands:{80:{lo,hi},...}}]
      const fitted = spec.fitted || null;
      const nH = hist.length, nF = fc.length, n = nH + nF;
      if (!n) return;

      // ---- y extent across every element that will be drawn
      let lo = Infinity, hi = -Infinity;
      const consider = (v) => { if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } };
      hist.forEach((d) => consider(d.value));
      if (spec.showFitted && fitted) fitted.forEach(consider);
      fc.forEach(function (d) {
        consider(d.mean);
        if (spec.showBands && d.bands) Object.keys(d.bands).forEach(function (k) { consider(d.bands[k].lo); consider(d.bands[k].hi); });
      });
      if (!isFinite(lo)) { lo = 0; hi = 1; }
      if (lo === hi) { lo -= 1; hi += 1; }
      const padY = (hi - lo) * 0.10;
      let yMin = lo - padY, yMax = hi + padY;
      if (spec.floorAtZero && yMin < 0 && lo >= 0) yMin = 0 - (hi - lo) * 0.02;

      const f = frame(ctx, { yMin: yMin, yMax: yMax, pad: { top: 16, right: 18, bottom: 34, left: 58 } });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const xScale = (i) => plot.x + (n === 1 ? plot.w / 2 : (i / (n - 1)) * plot.w);

      const labels = hist.map((d) => d.label).concat(fc.map((d) => d.label));

      // ---- forecast region shading
      if (nF) {
        const boundary = xScale(nH - 1);
        el('rect', {
          x: boundary, y: plot.y, width: plot.x + plot.w - boundary, height: plot.h,
          class: 'forecast-region'
        }, ctx.svg);
      }

      // ---- interval bands, widest first so narrower ones sit on top
      if (spec.showBands && nF) {
        const levels = Object.keys(fc[0].bands || {}).map(Number).sort((a, b) => b - a);
        levels.forEach(function (lv, li) {
          const up = [], dn = [];
          // anchor the band to the last observed point so it grows out of the history
          up.push([xScale(nH - 1), yScale(hist[nH - 1].value)]);
          dn.push([xScale(nH - 1), yScale(hist[nH - 1].value)]);
          fc.forEach(function (d, i) {
            const b = d.bands[lv];
            if (!b) return;
            up.push([xScale(nH + i), yScale(b.hi)]);
            dn.push([xScale(nH + i), yScale(b.lo)]);
          });
          let d = 'M' + up.map((p) => p[0].toFixed(2) + ' ' + p[1].toFixed(2)).join(' L');
          for (let i = dn.length - 1; i >= 0; i--) d += ' L' + dn[i][0].toFixed(2) + ' ' + dn[i][1].toFixed(2);
          d += ' Z';
          el('path', { d: d, class: 'band band--' + (li === 0 ? 'outer' : 'inner') }, ctx.svg);
        });
      }

      // ---- fitted values
      if (spec.showFitted && fitted) {
        el('path', {
          d: linePath(fitted.map((v, i) => [xScale(i), yScale(v)])),
          class: 'series-line series-line--fitted'
        }, ctx.svg);
      }

      // ---- history
      el('path', {
        d: linePath(hist.map((d, i) => [xScale(i), yScale(d.value)])),
        class: 'series-line series-line--actual'
      }, ctx.svg);

      // ---- forecast line, joined to the last observation
      if (nF) {
        const pts = [[xScale(nH - 1), yScale(hist[nH - 1].value)]]
          .concat(fc.map((d, i) => [xScale(nH + i), yScale(d.mean)]));
        el('path', { d: linePath(pts), class: 'series-line series-line--forecast' }, ctx.svg);
      }

      // ---- markers: only when the points are far enough apart to read
      const gap = plot.w / Math.max(1, n - 1);
      if (gap > 9) {
        hist.forEach(function (d, i) {
          el('circle', { cx: xScale(i), cy: yScale(d.value), r: 3.2, class: 'point point--actual' }, ctx.svg);
        });
        fc.forEach(function (d, i) {
          el('circle', { cx: xScale(nH + i), cy: yScale(d.mean), r: 3.2, class: 'point point--forecast' }, ctx.svg);
        });
      }

      // ---- highlighted observations (outliers, break point)
      (spec.markers || []).forEach(function (mk) {
        if (mk.index < 0 || mk.index >= nH) return;
        el('circle', {
          cx: xScale(mk.index), cy: yScale(hist[mk.index].value), r: 5.5,
          class: 'point point--flag point--flag-' + (mk.kind || 'outlier')
        }, ctx.svg);
      });

      // ---- boundary rule between history and forecast
      if (nF) {
        const bx = xScale(nH - 1);
        el('line', { x1: bx, x2: bx, y1: plot.y, y2: plot.y + plot.h, class: 'boundary-line' }, ctx.svg);
        el('text', { x: bx + 6, y: plot.y + 12, class: 'boundary-label' }, ctx.svg).textContent = 'forecast';
      }

      xLabels(ctx, plot, labels, xScale);

      // ---- crosshair + tooltip
      const cross = el('line', { class: 'crosshair', y1: plot.y, y2: plot.y + plot.h, x1: -99, x2: -99 }, ctx.svg);
      const dot = el('circle', { class: 'crosshair-dot', r: 5, cx: -99, cy: -99 }, ctx.svg);
      trackPointer(ctx, plot,
        function (px) {
          const raw = n === 1 ? 0 : Math.round(((px - plot.x) / plot.w) * (n - 1));
          return Math.max(0, Math.min(n - 1, raw));
        },
        function (idx, px, py, cx, cy) {
          const x = xScale(idx);
          cross.setAttribute('x1', x); cross.setAttribute('x2', x);
          const isFc = idx >= nH;
          const val = isFc ? fc[idx - nH].mean : hist[idx].value;
          dot.setAttribute('cx', x); dot.setAttribute('cy', yScale(val));
          dot.setAttribute('class', 'crosshair-dot' + (isFc ? ' is-forecast' : ''));
          let body = '<div class="tt-title">' + labels[idx] + '</div>';
          if (isFc) {
            const d = fc[idx - nH];
            body += '<div class="tt-row"><span class="tt-key"><i class="tt-swatch tt-swatch--forecast"></i>Forecast</span><span class="tt-val">' + fullFormat(d.mean) + '</span></div>';
            Object.keys(d.bands || {}).sort((a, b) => a - b).forEach(function (lv) {
              body += '<div class="tt-row tt-row--sub"><span class="tt-key">' + lv + '% interval</span><span class="tt-val">' +
                fullFormat(d.bands[lv].lo) + ' – ' + fullFormat(d.bands[lv].hi) + '</span></div>';
            });
          } else {
            body += '<div class="tt-row"><span class="tt-key"><i class="tt-swatch tt-swatch--actual"></i>Actual</span><span class="tt-val">' + fullFormat(hist[idx].value) + '</span></div>';
            if (spec.showFitted && fitted && isFinite(fitted[idx])) {
              body += '<div class="tt-row"><span class="tt-key"><i class="tt-swatch tt-swatch--fitted"></i>Fitted</span><span class="tt-val">' + fullFormat(fitted[idx]) + '</span></div>';
              body += '<div class="tt-row tt-row--sub"><span class="tt-key">Residual</span><span class="tt-val">' + fullFormat(hist[idx].value - fitted[idx]) + '</span></div>';
            }
            const flag = (spec.markers || []).find((mk) => mk.index === idx);
            if (flag) body += '<div class="tt-note">' + flag.note + '</div>';
          }
          ctx.chart.showTooltip(cx, cy, body);
        },
        function () { cross.setAttribute('x1', -99); cross.setAttribute('x2', -99); dot.setAttribute('cx', -99); }
      );
    }, { height: spec.height || 340 });
  };

  /* ===================================================================== *
   * Correlogram (ACF / PACF)
   * ===================================================================== */

  C.correlogram = function (container, spec) {
    return new Chart(container, function (ctx) {
      const v = spec.values;                 // from lag 1
      const crit = spec.crit;
      const n = v.length;
      if (!n) return;
      // Scale to the data rather than forcing ±1: a residual correlogram whose
      // largest bar is 0.2 is unreadable on a full-range axis.
      const peak = Math.max.apply(null, v.map(Math.abs));
      const mx = Math.min(1.05, Math.max(peak * 1.18, crit * 2.0, 0.25));
      const f = frame(ctx, { yMin: -mx, yMax: mx, pad: { top: 10, right: 12, bottom: 26, left: 42 }, yTickCount: 4 });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const step = plot.w / n;
      const bw = Math.max(2, Math.min(14, step * 0.5));

      // significance band
      el('rect', {
        x: plot.x, y: yScale(crit), width: plot.w, height: Math.max(1, yScale(-crit) - yScale(crit)),
        class: 'acf-band'
      }, ctx.svg);
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: yScale(0), y2: yScale(0), class: 'axis-line' }, ctx.svg);

      v.forEach(function (val, i) {
        const cx = plot.x + step * (i + 0.5);
        const y0 = yScale(0), y1 = yScale(val);
        const significant = Math.abs(val) > crit;
        const seasonal = spec.seasonalLag && (i + 1) % spec.seasonalLag === 0;
        el('rect', {
          x: cx - bw / 2, y: Math.min(y0, y1), width: bw, height: Math.max(1.5, Math.abs(y1 - y0)),
          rx: Math.min(2, bw / 2),
          class: 'acf-bar' + (significant ? ' is-significant' : '') + (seasonal ? ' is-seasonal' : '')
        }, ctx.svg);
      });

      xLabels(ctx, plot, v.map((_, i) => String(i + 1)), (i) => plot.x + step * (i + 0.5));

      trackPointer(ctx, plot,
        (px) => Math.max(0, Math.min(n - 1, Math.floor((px - plot.x) / step))),
        function (idx, px, py, cx, cy) {
          const sig = Math.abs(v[idx]) > crit;
          ctx.chart.showTooltip(cx, cy,
            '<div class="tt-title">Lag ' + (idx + 1) + '</div>' +
            '<div class="tt-row"><span class="tt-key">' + (spec.kind || 'Correlation') + '</span><span class="tt-val">' + v[idx].toFixed(3) + '</span></div>' +
            '<div class="tt-note">' + (sig ? 'Outside the 95% band — statistically significant' : 'Inside the 95% band — not distinguishable from noise') + '</div>');
        });
    }, { height: spec.height || 190 });
  };

  /* ===================================================================== *
   * Decomposition panels (small multiples)
   * ===================================================================== */

  C.decomposition = function (container, spec) {
    return new Chart(container, function (ctx) {
      const panels = spec.panels;
      const k = panels.length;
      const gapY = 16;
      // Wide enough for the longest panel name ("Remainder") plus its range line.
      const labelW = 82;
      const panelH = (ctx.h - gapY * (k - 1) - 24) / k;
      if (panelH < 24) return;
      const n = panels[0].values.length;
      const px = labelW, pw = ctx.w - labelW - 14;

      panels.forEach(function (p, pi) {
        const top = pi * (panelH + gapY) + 6;
        const vals = p.values.filter(isFinite);
        let lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals);
        if (lo === hi) { lo -= 1; hi += 1; }
        const pad = (hi - lo) * 0.12;
        lo -= pad; hi += pad;
        const ys = (v) => top + panelH - ((v - lo) / (hi - lo)) * panelH;
        const xs = (i) => px + (n === 1 ? pw / 2 : (i / (n - 1)) * pw);

        el('rect', { x: px, y: top, width: pw, height: panelH, class: 'panel-bg' }, ctx.svg);
        if (lo < 0 && hi > 0) {
          el('line', { x1: px, x2: px + pw, y1: ys(0), y2: ys(0), class: 'grid-zero' }, ctx.svg);
        }
        el('text', { x: px - 10, y: top + panelH / 2 - 5, class: 'panel-label' }, ctx.svg).textContent = p.title;
        el('text', { x: px - 10, y: top + panelH / 2 + 9, class: 'panel-sublabel' }, ctx.svg)
          .textContent = C.axisFormat(lo) + ' – ' + C.axisFormat(hi);

        if (p.kind === 'bar') {
          const step = pw / n;
          const bw = Math.max(1, Math.min(10, step * 0.6));
          p.values.forEach(function (v, i) {
            if (!isFinite(v)) return;
            const y0 = ys(Math.max(0, lo)), y1 = ys(v);
            el('rect', {
              x: xs(i) - bw / 2, y: Math.min(y0, y1), width: bw,
              height: Math.max(1, Math.abs(y1 - y0)), class: 'panel-bar'
            }, ctx.svg);
          });
        } else {
          el('path', {
            d: linePath(p.values.map((v, i) => [xs(i), ys(v)])),
            class: 'panel-line panel-line--' + (p.tone || 'primary')
          }, ctx.svg);
        }
      });

      const bottom = (k - 1) * (panelH + gapY) + 6 + panelH;
      xLabels(ctx, { x: px, y: bottom - 18, w: pw, h: 18 }, spec.labels, (i) => px + (n === 1 ? pw / 2 : (i / (n - 1)) * pw));

      // shared crosshair across every panel
      const cross = el('line', { class: 'crosshair', y1: 6, y2: bottom, x1: -99, x2: -99 }, ctx.svg);
      trackPointer(ctx, { x: px, y: 6, w: pw, h: bottom - 6 },
        (p) => Math.max(0, Math.min(n - 1, Math.round(((p - px) / pw) * (n - 1)))),
        function (idx, p, py, cx, cy) {
          const x = px + (n === 1 ? pw / 2 : (idx / (n - 1)) * pw);
          cross.setAttribute('x1', x); cross.setAttribute('x2', x);
          let body = '<div class="tt-title">' + (spec.labels[idx] || '') + '</div>';
          panels.forEach(function (pn) {
            body += '<div class="tt-row"><span class="tt-key">' + pn.title + '</span><span class="tt-val">' + fullFormat(pn.values[idx]) + '</span></div>';
          });
          ctx.chart.showTooltip(cx, cy, body);
        },
        function () { cross.setAttribute('x1', -99); cross.setAttribute('x2', -99); });
    }, { height: spec.height || 380 });
  };

  /* ===================================================================== *
   * Seasonal indices — polarity around the average, so a diverging encoding
   * ===================================================================== */

  C.seasonalBars = function (container, spec) {
    return new Chart(container, function (ctx) {
      const idx = spec.indices;
      const n = idx.length;
      if (!n) return;
      const base = spec.multiplicative ? 1 : 0;
      const vals = idx.map((d) => d.value - base);
      let mx = Math.max.apply(null, vals.map(Math.abs));
      if (!(mx > 0)) mx = 1;
      mx *= 1.2;
      const f = frame(ctx, {
        yMin: -mx, yMax: mx, pad: { top: 12, right: 14, bottom: 32, left: 54 }, yTickCount: 4,
        yFormat: (v) => (spec.multiplicative ? '×' + (v + 1).toFixed(2) : (v >= 0 ? '+' : '') + axisFormat(v))
      });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const step = plot.w / n;
      const bw = Math.min(38, step * 0.62);

      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: yScale(0), y2: yScale(0), class: 'axis-line' }, ctx.svg);
      vals.forEach(function (v, i) {
        const cx = plot.x + step * (i + 0.5);
        const y0 = yScale(0), y1 = yScale(v);
        const h = Math.max(2, Math.abs(y1 - y0));
        el('rect', {
          x: cx - bw / 2, y: Math.min(y0, y1), width: bw, height: h, rx: 3,
          class: 'seasonal-bar ' + (v >= 0 ? 'is-above' : 'is-below')
        }, ctx.svg);
      });
      xLabels(ctx, plot, idx.map((d) => d.name), (i) => plot.x + step * (i + 0.5), n);

      trackPointer(ctx, plot,
        (px) => Math.max(0, Math.min(n - 1, Math.floor((px - plot.x) / step))),
        function (i, px, py, cx, cy) {
          const d = idx[i];
          const effect = spec.multiplicative
            ? ((d.value - 1) * 100).toFixed(1) + '% ' + (d.value >= 1 ? 'above' : 'below') + ' the trend'
            : fullFormat(d.value) + ' ' + (d.value >= 0 ? 'above' : 'below') + ' the trend';
          ctx.chart.showTooltip(cx, cy,
            '<div class="tt-title">' + d.name + '</div>' +
            '<div class="tt-row"><span class="tt-key">Seasonal effect</span><span class="tt-val">' + effect + '</span></div>');
        });
    }, { height: spec.height || 230 });
  };

  /* ===================================================================== *
   * Model ranking — one measure, one colour, winner emphasised
   * ===================================================================== */

  C.ranking = function (container, spec) {
    const items = spec.items;
    return new Chart(container, function (ctx) {
      const n = items.length;
      if (!n) return;
      const rowH = 26, labelW = Math.min(220, Math.max(120, ctx.w * 0.36));
      const plot = { x: labelW, y: 8, w: ctx.w - labelW - 62, h: n * rowH };
      const mx = Math.max.apply(null, items.map((d) => d.value)) * 1.05 || 1;
      items.forEach(function (d, i) {
        const y = plot.y + i * rowH;
        const bw = Math.max(2, (d.value / mx) * plot.w);
        el('text', { x: labelW - 10, y: y + rowH / 2 + 4, class: 'rank-label' + (d.highlight ? ' is-winner' : '') }, ctx.svg)
          .textContent = d.label.length > 30 ? d.label.slice(0, 29) + '…' : d.label;
        el('rect', {
          x: plot.x, y: y + 5, width: bw, height: rowH - 12, rx: 4,
          class: 'rank-bar' + (d.highlight ? ' is-winner' : '')
        }, ctx.svg);
        el('text', { x: plot.x + bw + 8, y: y + rowH / 2 + 4, class: 'rank-value' }, ctx.svg)
          .textContent = d.value.toFixed(3);
        const hit = el('rect', { x: 0, y: y, width: ctx.w, height: rowH, fill: 'transparent' }, ctx.svg);
        hit.addEventListener('pointermove', function (ev) {
          const box = ctx.svg.getBoundingClientRect();
          ctx.chart.showTooltip(ev.clientX - box.left, ev.clientY - box.top,
            '<div class="tt-title">' + d.label + '</div>' + (d.detail || ''));
        });
        hit.addEventListener('pointerleave', function () { ctx.chart.hideTooltip(); });
      });
    }, { height: Math.max(60, items.length * 26 + 18) });
  };

  /* ===================================================================== *
   * Residual diagnostics
   * ===================================================================== */

  C.residualSeries = function (container, spec) {
    return new Chart(container, function (ctx) {
      const v = spec.values;
      const n = v.length;
      if (!n) return;
      let mx = Math.max.apply(null, v.map((x) => Math.abs(x) || 0)) * 1.15 || 1;
      const f = frame(ctx, { yMin: -mx, yMax: mx, pad: { top: 10, right: 12, bottom: 26, left: 52 }, yTickCount: 4 });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const xs = (i) => plot.x + (n === 1 ? plot.w / 2 : (i / (n - 1)) * plot.w);
      // ±2σ reference band
      if (spec.sd > 0) {
        el('rect', {
          x: plot.x, y: yScale(2 * spec.sd), width: plot.w,
          height: Math.max(1, yScale(-2 * spec.sd) - yScale(2 * spec.sd)), class: 'acf-band'
        }, ctx.svg);
      }
      el('line', { x1: plot.x, x2: plot.x + plot.w, y1: yScale(0), y2: yScale(0), class: 'axis-line' }, ctx.svg);
      const step = plot.w / n;
      v.forEach(function (val, i) {
        const y0 = yScale(0), y1 = yScale(val);
        el('line', { x1: xs(i), x2: xs(i), y1: y0, y2: y1, class: 'resid-stem' }, ctx.svg);
        if (step > 5) el('circle', { cx: xs(i), cy: y1, r: 2.6, class: 'resid-dot' }, ctx.svg);
      });
      xLabels(ctx, plot, spec.labels || v.map((_, i) => String(i + 1)), xs);
      trackPointer(ctx, plot,
        (px) => Math.max(0, Math.min(n - 1, Math.round(((px - plot.x) / plot.w) * (n - 1)))),
        function (i, px, py, cx, cy) {
          ctx.chart.showTooltip(cx, cy,
            '<div class="tt-title">' + ((spec.labels && spec.labels[i]) || 'Period ' + (i + 1)) + '</div>' +
            '<div class="tt-row"><span class="tt-key">Residual</span><span class="tt-val">' + fullFormat(v[i]) + '</span></div>' +
            (spec.sd > 0 ? '<div class="tt-row tt-row--sub"><span class="tt-key">In σ units</span><span class="tt-val">' + (v[i] / spec.sd).toFixed(2) + 'σ</span></div>' : ''));
        });
    }, { height: spec.height || 190 });
  };

  C.histogram = function (container, spec) {
    return new Chart(container, function (ctx) {
      const v = spec.values.filter(isFinite);
      const n = v.length;
      if (n < 3) return;
      const lo = Math.min.apply(null, v), hi = Math.max.apply(null, v);
      const bins = Math.max(5, Math.min(20, Math.round(Math.sqrt(n))));
      const width = (hi - lo) / bins || 1;
      const counts = new Array(bins).fill(0);
      v.forEach(function (x) {
        let b = Math.floor((x - lo) / width);
        if (b >= bins) b = bins - 1;
        if (b < 0) b = 0;
        counts[b]++;
      });
      const mxC = Math.max.apply(null, counts);
      const f = frame(ctx, { yMin: 0, yMax: mxC * 1.15, pad: { top: 10, right: 12, bottom: 26, left: 42 }, yTickCount: 3 });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const step = plot.w / bins;
      counts.forEach(function (c, i) {
        const h = Math.max(0, yScale(0) - yScale(c));
        el('rect', {
          x: plot.x + i * step + 1, y: yScale(c), width: Math.max(1, step - 2), height: h,
          rx: 3, class: 'hist-bar'
        }, ctx.svg);
      });
      // Normal reference curve scaled to the histogram area
      if (spec.overlayNormal) {
        const mu = spec.mean, sd = spec.sd;
        if (sd > 0) {
          const pts = [];
          for (let i = 0; i <= 80; i++) {
            const x = lo + ((hi - lo) * i) / 80;
            const dens = Math.exp(-0.5 * Math.pow((x - mu) / sd, 2)) / (sd * Math.sqrt(2 * Math.PI));
            pts.push([plot.x + ((x - lo) / (hi - lo || 1)) * plot.w, yScale(dens * n * width)]);
          }
          el('path', { d: linePath(pts), class: 'hist-normal' }, ctx.svg);
        }
      }
      xLabels(ctx, plot, counts.map((_, i) => axisFormat(lo + width * (i + 0.5), width)),
        (i) => plot.x + step * (i + 0.5), 6);
      trackPointer(ctx, plot,
        (px) => Math.max(0, Math.min(bins - 1, Math.floor((px - plot.x) / step))),
        function (i, px, py, cx, cy) {
          ctx.chart.showTooltip(cx, cy,
            '<div class="tt-title">' + fullFormat(lo + width * i) + ' to ' + fullFormat(lo + width * (i + 1)) + '</div>' +
            '<div class="tt-row"><span class="tt-key">Count</span><span class="tt-val">' + counts[i] + '</span></div>' +
            '<div class="tt-row tt-row--sub"><span class="tt-key">Share</span><span class="tt-val">' + (100 * counts[i] / n).toFixed(1) + '%</span></div>');
        });
    }, { height: spec.height || 190 });
  };

  C.qqPlot = function (container, spec) {
    return new Chart(container, function (ctx) {
      const v = spec.values.filter(isFinite).slice().sort((a, b) => a - b);
      const n = v.length;
      if (n < 5) return;
      const NUMx = global.NUM;
      const mu = NUMx.mean(v), sd = NUMx.sd(v);
      if (!(sd > 0)) return;
      const theo = [];
      for (let i = 0; i < n; i++) theo.push(NUMx.normInv((i + 0.5) / n));
      const tLo = theo[0] * 1.1, tHi = theo[n - 1] * 1.1;
      const sLo = Math.min(v[0], mu + tLo * sd), sHi = Math.max(v[n - 1], mu + tHi * sd);
      const f = frame(ctx, { yMin: sLo, yMax: sHi, pad: { top: 10, right: 12, bottom: 30, left: 52 }, yTickCount: 4 });
      if (!f) return;
      const plot = f.plot, yScale = f.yScale;
      const xScale = (t) => plot.x + ((t - tLo) / (tHi - tLo || 1)) * plot.w;
      // reference line through the theoretical quantiles
      el('line', {
        x1: xScale(tLo), y1: yScale(mu + tLo * sd), x2: xScale(tHi), y2: yScale(mu + tHi * sd),
        class: 'qq-line'
      }, ctx.svg);
      v.forEach(function (val, i) {
        el('circle', { cx: xScale(theo[i]), cy: yScale(val), r: 3, class: 'qq-dot' }, ctx.svg);
      });
      const ticks = niceTicks(tLo, tHi, 5);
      const gx = el('g', {}, ctx.svg);
      ticks.forEach(function (t) {
        el('text', { x: xScale(t), y: plot.y + plot.h + 18, class: 'axis-label axis-label--x' }, gx).textContent = t.toFixed(1);
      });
      el('text', { x: plot.x + plot.w / 2, y: ctx.h - 2, class: 'axis-title' }, ctx.svg).textContent = 'Theoretical normal quantiles';
    }, { height: spec.height || 190 });
  };

  /* ---------------------------------------------------------- sparkline */

  C.sparkline = function (values, width, height) {
    const n = values.length;
    if (!n) return '';
    let lo = Infinity, hi = -Infinity;
    values.forEach(function (v) { if (isFinite(v)) { if (v < lo) lo = v; if (v > hi) hi = v; } });
    if (!isFinite(lo)) return '';
    if (lo === hi) { lo -= 1; hi += 1; }
    const pts = [];
    for (let i = 0; i < n; i++) {
      if (!isFinite(values[i])) continue;
      const x = (i / Math.max(1, n - 1)) * (width - 2) + 1;
      const y = height - 2 - ((values[i] - lo) / (hi - lo)) * (height - 4);
      pts.push(x.toFixed(1) + ' ' + y.toFixed(1));
    }
    return '<svg class="sparkline" viewBox="0 0 ' + width + ' ' + height + '" width="' + width + '" height="' + height +
      '" aria-hidden="true"><polyline points="' + pts.join(' ') + '" /></svg>';
  };

  global.CHARTS = C;
})(typeof window !== 'undefined' ? window : globalThis);
