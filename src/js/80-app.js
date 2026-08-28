/* ============================================================================
 * Forecast Studio — application shell
 * Wires ingestion, the diagnostic report, the forecasting pipeline and the
 * chart layer into a single-page workflow: load data → read the analysis →
 * generate and inspect a forecast.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM, DATA = global.DATA, ST = global.STATS,
    MODELS = global.MODELS, SELECT = global.SELECT, INS = global.INSIGHTS,
    CH = global.CHARTS;

  /* ------------------------------------------------------------- state */

  const state = {
    rawGrid: null,
    orientation: 'horizontal',
    orientationLocked: false,   // true once the user picks an orientation
    headerRow: null,
    labelCols: null,
    dataset: null,
    seriesId: null,
    analysis: null,
    run: null,
    activeModelId: 'auto',
    settings: {
      frequency: 'auto',
      customM: 12,
      horizon: 12,
      transform: 'auto',
      levels: '80,95',
      useGlobal: false,
      showFitted: true,
      showBands: true,
      showOutliers: true
    },
    hierarchy: null,
    reconciliation: null,
    tab: 'analysis',
    busy: false,
    error: null,
    charts: []
  };

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.prototype.slice.call((root || document).querySelectorAll(sel));

  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  const ICON = {
    upload: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5-5 5 5"/><path d="M12 5v12"/></svg>',
    chart: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M7 14l4-4 3 3 5-6"/></svg>',
    play: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4l14 8-14 8V4z"/></svg>',
    download: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><path d="M7 10l5 5 5-5"/><path d="M12 15V3"/></svg>',
    sun: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>',
    moon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>',
    key: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 2l2.6 6.6L21 9.9l-4.8 4.4 1.3 6.7L12 17.8 6.5 21l1.3-6.7L3 9.9l6.4-1.3z"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.3 3.9L1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z"/><path d="M12 9v4M12 17h.01"/></svg>',
    info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 16v-4M12 8h.01"/></svg>',
    check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6L9 17l-5-5"/></svg>',
    risk: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M15 9l-6 6M9 9l6 6"/></svg>'
  };
  const FIND_ICON = { key: ICON.key, risk: ICON.risk, warn: ICON.warn, info: ICON.info, good: ICON.check };

  /* ------------------------------------------------------------- theme */

  function initTheme() {
    const saved = safeStorage('get', 'fs-theme');
    if (saved === 'dark' || saved === 'light') document.documentElement.setAttribute('data-theme', saved);
    updateThemeButton();
  }
  function toggleTheme() {
    const cur = document.documentElement.getAttribute('data-theme');
    const sysDark = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches;
    const next = cur ? (cur === 'dark' ? 'light' : 'dark') : (sysDark ? 'light' : 'dark');
    document.documentElement.setAttribute('data-theme', next);
    safeStorage('set', 'fs-theme', next);
    updateThemeButton();
    redrawCharts();
  }
  function updateThemeButton() {
    const btn = $('#theme-toggle');
    if (!btn) return;
    const isDark = document.documentElement.getAttribute('data-theme') === 'dark' ||
      (!document.documentElement.getAttribute('data-theme') && global.matchMedia &&
        global.matchMedia('(prefers-color-scheme: dark)').matches);
    btn.innerHTML = isDark ? ICON.sun : ICON.moon;
    btn.setAttribute('aria-label', isDark ? 'Switch to light theme' : 'Switch to dark theme');
    btn.title = btn.getAttribute('aria-label');
  }
  function safeStorage(op, key, val) {
    try {
      if (op === 'get') return global.localStorage.getItem(key);
      if (op === 'set') global.localStorage.setItem(key, val);
    } catch (e) { /* private mode, blocked storage — the app works without it */ }
    return null;
  }

  function redrawCharts() { state.charts.forEach((c) => { try { c.render(); } catch (e) {} }); }
  function resetCharts() { state.charts.forEach((c) => { try { c.destroy(); } catch (e) {} }); state.charts = []; }

  /* ---------------------------------------------------------- ingestion */

  function loadGrid(grid, sourceLabel) {
    state.rawGrid = grid;
    state.headerRow = null;
    state.labelCols = null;
    state.error = null;
    state.orientationLocked = false;
    state.orientation = 'horizontal';
    state.source = sourceLabel || 'pasted data';
    interpretGrid();
  }

  function tryInterpret(grid, opts) {
    try { return { ok: true, value: DATA.interpret(grid, opts) }; }
    catch (e) { return { ok: false, error: e.message || String(e) }; }
  }

  function interpretGrid() {
    state.run = null;
    state.analysis = null;
    state.activeModelId = 'auto';
    state.autoFlipped = false;
    state.periodCache = null;
    if (!state.rawGrid) return;
    const opts = {
      headerRow: state.headerRow == null ? undefined : state.headerRow,
      labelCols: state.labelCols == null ? undefined : state.labelCols
    };
    let attempt;
    if (state.orientationLocked) {
      const grid = state.orientation === 'vertical' ? DATA.transpose(state.rawGrid) : state.rawGrid;
      attempt = tryInterpret(grid, opts);
    } else {
      // The brief says periods run across the columns, but spreadsheets vary.
      // Read it both ways and keep whichever yields the longer time axis — a
      // time series wants many periods, not many series.
      const across = tryInterpret(state.rawGrid, opts);
      const down = tryInterpret(DATA.transpose(state.rawGrid), opts);
      const nAcross = across.ok ? across.value.periods.length : -1;
      const nDown = down.ok ? down.value.periods.length : -1;
      if (nDown > nAcross) {
        attempt = down; state.orientation = 'vertical'; state.autoFlipped = true;
      } else {
        attempt = across.ok ? across : down;
        state.orientation = across.ok ? 'horizontal' : (down.ok ? 'vertical' : 'horizontal');
        state.autoFlipped = !across.ok && down.ok;
      }
    }
    if (attempt.ok) {
      state.dataset = attempt.value;
      state.error = null;
      // Prefer a non-total series by default
      const first = state.dataset.series.find((s) => !s.isTotal) || state.dataset.series[0];
      state.seriesId = first.id;
      state.settings.horizon = defaultHorizon();
      state.hierarchy = null;
      state.reconciliation = null;
      try {
        state.hierarchy = global.HIER ? HIER.detect(state.dataset.series.map(function (sr) {
          const prep = DATA.prepareSeries(sr.values);
          return { id: sr.id, name: sr.name, values: prep.values };
        })) : null;
      } catch (e) { state.hierarchy = null; }
      analyseActive();
      state.tab = 'analysis';
    } else {
      state.dataset = null;
      state.seriesId = null;
      state.error = attempt.error;
    }
    render();
  }

  function activeSeries() {
    if (!state.dataset) return null;
    return state.dataset.series.find((s) => s.id === state.seriesId) || state.dataset.series[0];
  }

  /**
   * Recover the seasonal period from the numbers when the column headers carry
   * no calendar at all. Headers reading 1, 2, 3 … used to leave the period at 1,
   * which silently disqualified every seasonal method and produced a flat line
   * no matter which model was chosen.
   *
   * Only for genuinely unlabelled columns: headers that say "2019, 2020, 2021"
   * mean annual data, and m = 1 is the right answer there.
   */
  function detectedPeriod() {
    if (!state.dataset || state.dataset.freq.unit !== 'index') return null;
    const s = activeSeries();
    if (!s) return null;
    if (state.periodCache && state.periodCache.id === s.id) return state.periodCache.value;
    const prep = DATA.prepareSeries(s.values);
    let value = null;
    if (prep.values.length >= 12) {
      try { value = ST.detectPeriod(prep.values); } catch (e) { value = null; }
    }
    state.periodCache = { id: s.id, value: value };
    return value;
  }

  function seasonalPeriod() {
    const f = state.settings.frequency;
    if (f === 'custom') return Math.max(1, Math.round(state.settings.customM));
    if (f !== 'auto') return parseInt(f, 10) || 1;
    const labelM = state.dataset ? state.dataset.freq.m : 1;
    if (labelM >= 2) return labelM;
    const det = detectedPeriod();
    return det ? det.m : 1;
  }

  /** Where the seasonal period came from: 'labels', 'data' or 'manual'. */
  function periodSource() {
    if (state.settings.frequency !== 'auto') return 'manual';
    const labelM = state.dataset ? state.dataset.freq.m : 1;
    if (labelM >= 2) return 'labels';
    return detectedPeriod() ? 'data' : 'labels';
  }

  function frequencyMeta() {
    const base = state.dataset ? state.dataset.freq : { m: 1, unit: 'index', name: 'Unlabelled periods' };
    const m = seasonalPeriod();
    if (m === base.m) return base;
    const named = { 2: 'Half-yearly', 4: 'Quarterly', 7: 'Daily', 12: 'Monthly', 24: 'Hourly', 52: 'Weekly' };
    const name = periodSource() === 'data'
      ? 'Repeating cycle of ' + m
      : (named[m] || ('Cycle of ' + m));
    return Object.assign({}, base, { m: m, name: name });
  }

  /** The cleaned series plus its aligned period labels. */
  function preparedSeries() {
    const s = activeSeries();
    if (!s) return null;
    const prep = DATA.prepareSeries(s.values);
    if (prep.values.length < 4) return null;
    const periods = state.dataset.periods.slice(prep.offset, prep.offset + prep.values.length);
    return {
      name: s.name, values: prep.values, periods: periods,
      imputed: prep.imputed,
      trimmed: s.values.length - prep.values.length,
      freq: frequencyMeta(), m: seasonalPeriod()
    };
  }

  function defaultHorizon() {
    const p = preparedSeries();
    if (!p) return 12;
    const m = p.m;
    const n = p.values.length;
    if (m >= 2) return Math.max(1, Math.min(2 * m, Math.max(m, Math.round(n / 4))));
    return Math.max(3, Math.min(12, Math.round(n / 4)));
  }
  function maxHorizon() {
    const p = preparedSeries();
    const n = p ? p.values.length : 24;
    return Math.max(6, Math.min(120, Math.round(n * 1.5)));
  }

  function analyseActive() {
    const p = preparedSeries();
    if (!p) { state.analysis = null; return; }
    state.analysis = INS.analyse(p.values, p.m, {
      periods: p.periods, freq: p.freq, name: p.name,
      imputed: p.imputed, trimmed: p.trimmed,
      periodSource: periodSource(), periodDetection: detectedPeriod()
    });
  }


  /**
   * Whether the loaded file carries a usable panel for cross-series learning,
   * and if not, what is missing. A global model is trained on every series at
   * once, so unlike everything else in the app it depends on the file as a
   * whole rather than on the selected series.
   */
  function panelStatus() {
    if (!state.dataset) return { ok: false, reason: 'no data' };
    const prepared = state.dataset.series.map(function (sr) {
      return DATA.prepareSeries(sr.values).values;
    }).filter((v) => v.length >= 12);
    const m = seasonalPeriod();
    const shortest = prepared.length ? Math.min.apply(null, prepared.map((v) => v.length)) : 0;
    const need = m >= 2 ? m + 14 : 18;
    const enoughSeries = prepared.length >= 4;
    const enoughHistory = shortest >= need;
    return {
      ok: enoughSeries && enoughHistory,
      count: prepared.length,
      shortest: shortest,
      need: need,
      enoughSeries: enoughSeries,
      enoughHistory: enoughHistory,
      series: prepared
    };
  }

  function panelForRun() {
    const st = panelStatus();
    if (!st.ok || !state.settings.useGlobal) return null;
    const active = activeSeries();
    const list = [], names = [];
    let targetIndex = 0;
    state.dataset.series.forEach(function (sr) {
      const v = DATA.prepareSeries(sr.values).values;
      if (v.length < 12) return;
      if (sr.id === active.id) targetIndex = list.length;
      list.push(v); names.push(sr.name);
    });
    return { series: list, targetIndex: targetIndex, names: names };
  }

  /* ------------------------------------------------------- forecasting */

  async function runForecast() {
    const p = preparedSeries();
    if (!p || state.busy) return;
    state.busy = true;
    state.run = null;
    state.tab = 'forecast';
    state.progress = { pct: 0, message: 'Preparing…' };
    render();
    await new Promise((r) => setTimeout(r, 30));
    try {
      const levels = state.settings.levels.split(',').map(Number);
      const multiPeriods = DATA.seasonalPeriodsFor(p.freq, p.values.length);
      state.run = await SELECT.run(p.values, p.m, {
        horizon: state.settings.horizon,
        levels: levels,
        transform: state.settings.transform,
        periods: multiPeriods.length >= 2 ? multiPeriods : null,
        panel: panelForRun(),
        progress: function (info) {
          state.progress = info;
          const bar = $('#progress-bar'), lbl = $('#progress-text');
          if (bar) bar.style.width = Math.round((info.pct || 0) * 100) + '%';
          if (lbl) lbl.textContent = info.message;
        }
      });
      state.activeModelId = 'auto';
      state.error = null;
    } catch (e) {
      state.error = e.message || String(e);
      if (global.console) console.error(e);
    }
    state.busy = false;
    render();
  }

  /**
   * How the meta-learner reached its answer, in the language of the page
   * rather than of the paper: which methods it leaned on for this series, and
   * why that decision did not come from this series' own validation windows.
   */
  function metaLearnerNarrative(run) {
    const FF = window.FFORMA;
    if (!FF || !FF.available()) return '';
    const info = FF.info() || {};
    const w = run.winner.model.weights || [];
    const named = FF.ROSTER.map(function (r, k) { return { label: r.label, w: w[k] || 0 }; })
      .sort(function (a, b) { return b.w - a.w; });
    const top = named.filter(function (r) { return r.w >= 0.02; }).slice(0, 5);
    const trained = info.trainedOn || {};

    let h = '<p class="narrative">The forecast comes from a <strong>meta-learner</strong>. Rather than testing ' +
      'methods on this series and picking the winner — which on a history this length is close to a coin flip, ' +
      'and is what this replaced — it reads the <em>shape</em> of the series as ' +
      (info.nFeat || 0) + ' features (how much trend it carries, how strong and stable its seasonality is, ' +
      'how close to unforecastable noise it is) and applies what ' +
      (trained.rows ? '<strong>' + fmtInt(trained.rows) + '</strong> other real series' : 'a large corpus of real series') +
      ' already taught it about which methods suit a series that looks like this one. It was trained on the ' +
      'M4 competition corpus, and never on your data.</p>';

    h += '<div class="weights">' + top.map(function (r) {
      return '<div class="weight-row"><div class="weight-label">' + esc(r.label) + '</div>' +
        '<div class="weight-bar"><span style="width:' + (100 * r.w).toFixed(1) + '%"></span></div>' +
        '<div class="weight-value">' + Math.round(100 * r.w) + '%</div></div>';
    }).join('') + '</div>';

    h += '<p class="narrative narrative--tight">Those are the weights it chose for <em>this</em> series; a ' +
      'different shape gets a different blend. Every method in the roster keeps a small share — a combination ' +
      'that has quietly collapsed into a selection is the failure this exists to avoid. The methods below are ' +
      'still scored on your own held-out windows, so you can see whether the meta-learner was right here, and ' +
      'you can override it from the forecast tab.</p>';
    return h;
  }

  /** Thousands separators, for counts quoted in prose. */
  function fmtInt(v) {
    return String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }

  /** The result object currently being displayed (winner, or a user override). */
  function activeResult() {
    if (!state.run) return null;
    if (state.activeModelId === 'auto') return state.run.winner;
    return state.run.results.find((r) => r.id === state.activeModelId) || state.run.winner;
  }

  /** Forecast values for the active model, recomputed if it is not the winner. */
  function activeForecast() {
    if (!state.run) return null;
    const r = activeResult();
    if (r === state.run.winner) {
      return {
        forecast: state.run.forecast, fitted: state.run.fitted, resid: state.run.resid,
        residModel: r.model.resid, result: r, calibration: state.run.calibration
      };
    }
    const levels = state.settings.levels.split(',').map(Number);
    const alt = SELECT.forecastWith(state.run, r, state.settings.horizon, levels);
    return {
      forecast: alt.forecast, fitted: alt.fitted, resid: alt.resid,
      residModel: r.model.resid, result: r, calibration: alt.calibration
    };
  }

  /* ============================================================ RENDER */

  function render() {
    resetCharts();
    renderSidebar();
    renderMain();
    updateThemeButton();
  }

  /* -------------------------------------------------------- sidebar UI */

  function renderSidebar() {
    const host = $('#sidebar');
    const ds = state.dataset;
    const p = preparedSeries();
    let h = '';

    h += '<div class="section-title">1 · Data</div>';
    h += '<div class="dropzone" id="dropzone" tabindex="0" role="button" aria-label="Upload a spreadsheet or CSV file">' +
      ICON.upload +
      '<div class="dropzone-title">Drop a file or click to browse</div>' +
      '<div class="dropzone-sub">.xlsx · .csv · .tsv · .txt</div>' +
      '</div>' +
      '<input type="file" id="file-input" accept=".xlsx,.csv,.tsv,.txt,text/csv,text/plain,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" hidden>';

    h += '<div class="field" style="margin-top:14px">' +
      '<div class="field-label"><span>Or paste from a spreadsheet</span></div>' +
      '<textarea class="textarea" id="paste-area" spellcheck="false" placeholder="Region\tJan 2023\tFeb 2023\tMar 2023\nNorth\t1200\t1350\t1290\nSouth\t880\t910\t975"></textarea>' +
      '<div style="display:flex;gap:7px;margin-top:8px">' +
      '<button class="btn btn--primary" id="btn-paste" style="flex:1">Load pasted data</button>' +
      '<button class="btn" id="btn-sample" title="Four regions and a group total — shows hierarchy reconciliation">Regions</button>' +
      '<button class="btn" id="btn-sample-panel" title="40 product lines — shows cross-series learning">Panel</button>' +
      '</div>' +
      '</div>';

    // The orientation control stays available even when the parse failed —
    // a failed read is exactly when the user needs to flip the layout.
    if (state.rawGrid) {
      h += '<div class="field">' +
        '<div class="field-label"><span>Layout</span></div>' +
        '<div class="seg" role="group" aria-label="Data orientation">' +
        '<button data-orient="horizontal" aria-pressed="' + (state.orientation === 'horizontal') + '">Rows = series</button>' +
        '<button data-orient="vertical" aria-pressed="' + (state.orientation === 'vertical') + '">Columns = series</button>' +
        '</div>' +
        (ds
          ? '<div class="field-hint">' + (state.autoFlipped ? 'Read column-wise (that orientation gave the longer time axis). ' : '') +
            'Detected header on row ' + (ds.detection.headerRow + 1) +
            ', ' + ds.detection.labelCols + ' label ' + (ds.detection.labelCols === 1 ? 'column' : 'columns') +
            ', ' + ds.periods.length + ' periods. Adjust in the <b>Data</b> tab if that is wrong.</div>'
          : '<div class="field-hint">Try the other orientation if the table was not read correctly.</div>') +
        '</div>';
    }

    if (ds) {

      h += '<div class="section-title">2 · Series</div>';
      h += '<div class="series-list" role="listbox" aria-label="Series">';
      ds.series.forEach(function (s) {
        const vals = s.values.filter((v) => v !== null);
        h += '<button class="series-item" role="option" data-series="' + esc(s.id) + '" aria-selected="' + (s.id === state.seriesId) + '">' +
          CH.sparkline(s.values.map((v) => (v === null ? NaN : v)), 46, 20) +
          '<span class="series-name" title="' + esc(s.name) + '">' + esc(s.name) + '</span>' +
          '<span class="series-meta">' + vals.length + (s.isTotal ? ' · total' : '') + '</span>' +
          '</button>';
      });
      h += '</div>';

      h += '<div class="section-title">3 · Settings</div>';

      const m = seasonalPeriod();
      h += '<div class="field">' +
        '<div class="field-label"><span>Seasonal period</span><span class="muted">m = ' + m + '</span></div>' +
        '<select class="select" id="freq-select">' +
        ['auto', '1', '2', '4', '12', '7', '52', '24', 'custom'].map(function (v) {
          const labels = {
            auto: 'Automatic (' + (periodSource() === 'data'
              ? 'detected from the data, m = ' + m
              : ds.freq.name + ', m = ' + ds.freq.m) + ')',
            1: 'None / yearly (m = 1)', 2: 'Half-yearly (m = 2)', 4: 'Quarterly (m = 4)', 12: 'Monthly (m = 12)',
            7: 'Daily, weekly cycle (m = 7)', 52: 'Weekly (m = 52)', 24: 'Hourly (m = 24)',
            custom: 'Custom…'
          };
          return '<option value="' + v + '"' + (state.settings.frequency === v ? ' selected' : '') + '>' + labels[v] + '</option>';
        }).join('') +
        '</select>' +
        (state.settings.frequency === 'custom'
          ? '<input class="input" id="custom-m" type="number" min="2" max="365" value="' + state.settings.customM + '" style="margin-top:7px">'
          : '') +
        (p && m >= 2 && p.values.length < 2 * m
          ? '<div class="field-hint" style="color:var(--warning)">Only ' + p.values.length + ' points for a cycle of ' + m +
            ' — seasonal models need at least ' + (2 * m) + '. They will be skipped.</div>'
          : periodSource() === 'data'
            ? '<div class="field-hint">The column headers carry no calendar, so the repeating cycle of <b>' + m +
              '</b> was found in the values themselves. Override it here if you know the real period.</div>'
            : (state.settings.frequency === 'auto' && m === 1 && ds.freq.unit === 'index'
              ? '<div class="field-hint" style="color:var(--warning)">No repeating cycle was found in the data and the headers ' +
                'carry no calendar, so forecasts will be non-seasonal. If you know the period, set it here.</div>'
              : '')) +
        '</div>';

      h += '<div class="field">' +
        '<div class="field-label"><span>Forecast horizon</span></div>' +
        '<div class="range-row">' +
        '<input type="range" id="horizon-range" min="1" max="' + maxHorizon() + '" value="' + state.settings.horizon + '">' +
        '<span class="range-value" id="horizon-value">' + state.settings.horizon + '</span>' +
        '</div>' +
        '<div class="field-hint">' + state.settings.horizon + ' ' +
        INS.unitWord(frequencyMeta()) + (state.settings.horizon === 1 ? '' : 's') + ' ahead' +
        (p ? ' · history is ' + p.values.length + ' periods' : '') + '</div>' +
        '</div>';

      h += '<div class="field">' +
        '<div class="field-label"><span>Variance transform</span></div>' +
        '<select class="select" id="transform-select">' +
        '<option value="auto"' + (state.settings.transform === 'auto' ? ' selected' : '') + '>Automatic (Box–Cox if needed)</option>' +
        '<option value="none"' + (state.settings.transform === 'none' ? ' selected' : '') + '>None</option>' +
        '<option value="log"' + (state.settings.transform === 'log' ? ' selected' : '') + '>Log</option>' +
        '</select>' +
        '</div>';

      h += '<div class="field">' +
        '<div class="field-label"><span>Prediction intervals</span></div>' +
        '<select class="select" id="levels-select">' +
        ['80,95', '50,90', '90,99', '95,99'].map(function (v) {
          return '<option value="' + v + '"' + (state.settings.levels === v ? ' selected' : '') + '>' +
            v.split(',').join('% and ') + '%</option>';
        }).join('') +
        '</select>' +
        '</div>';

      const ps = panelStatus();
      h += '<div class="field">' +
        '<div class="field-label"><span>Cross-series learning</span></div>' +
        (ps.ok
          ? '<label class="checkline"><input type="checkbox" id="use-global"' +
            (state.settings.useGlobal ? ' checked' : '') + '>' +
            '<span>Learn across all ' + ps.count + ' series</span></label>' +
            '<div class="field-hint">Trains one gradient-boosted model on every series in the file at once, ' +
            'so a pattern seen in many of them informs the ones where the evidence is thin — the approach that ' +
            'won the M5 competition. It joins the comparison like any other method and only wins if it earns it. ' +
            'Adds roughly 10–20 seconds.</div>'
          : '<div class="field-hint">' +
            (!ps.enoughSeries
              ? 'A global model learns across many related series at once. This file has ' +
                (ps.count || 0) + ' usable ' + (ps.count === 1 ? 'series' : 'series') + ' — it needs at least 4, ' +
                'and works best with dozens. Load a file with one row per product, region or account.'
              : 'The series here are too short to pool: the shortest has ' + ps.shortest +
                ' periods and at least ' + ps.need + ' are needed to build the lagged features.') +
            '</div>') +
        '</div>';

      h += '<button class="btn btn--primary btn--block btn--lg" id="btn-forecast"' + (state.busy ? ' disabled' : '') + '>' +
        (state.busy ? '<span class="spinner"></span>Working…' : ICON.play + 'Generate forecast') +
        '</button>';

      if (state.run) {
        h += '<div class="field-hint" style="text-align:center;margin-top:8px">' +
          state.run.results.length + ' methods compared' +
          (state.run.usedCV ? ' across ' + state.run.plan.folds.length + ' validation windows' : ' on in-sample fit') +
          '</div>';
      }
    }

    host.innerHTML = h;
    bindSidebar();
  }

  function bindSidebar() {
    const fileInput = $('#file-input'), dz = $('#dropzone');
    if (dz) {
      dz.addEventListener('click', () => fileInput.click());
      dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
      ['dragenter', 'dragover'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.add('is-over'); }));
      ['dragleave', 'drop'].forEach((ev) => dz.addEventListener(ev, (e) => { e.preventDefault(); dz.classList.remove('is-over'); }));
      dz.addEventListener('drop', (e) => { if (e.dataTransfer.files && e.dataTransfer.files[0]) handleFile(e.dataTransfer.files[0]); });
    }
    if (fileInput) fileInput.addEventListener('change', function () { if (this.files[0]) handleFile(this.files[0]); });

    const pasteBtn = $('#btn-paste');
    if (pasteBtn) pasteBtn.addEventListener('click', function () {
      const text = $('#paste-area').value;
      if (!text.trim()) { state.error = 'Nothing to load — paste some data first.'; render(); return; }
      loadGrid(DATA.parseDelimited(text), 'pasted data');
    });
    const sampleBtn = $('#btn-sample');
    if (sampleBtn) sampleBtn.addEventListener('click', function () {
      const csv = buildSample();
      $('#paste-area').value = csv;
      loadGrid(DATA.parseDelimited(csv), 'regional sample');
    });
    const panelBtn = $('#btn-sample-panel');
    if (panelBtn) panelBtn.addEventListener('click', function () {
      const csv = buildPanelSample();
      $('#paste-area').value = csv;
      state.settings.useGlobal = true;   // this sample exists to show the panel model
      loadGrid(DATA.parseDelimited(csv), 'product panel sample');
    });

    $$('.seg [data-orient]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.orientation = b.getAttribute('data-orient');
        state.orientationLocked = true;
        state.headerRow = null; state.labelCols = null;
        interpretGrid();
      });
    });
    $$('[data-series]').forEach(function (b) {
      b.addEventListener('click', function () {
        state.seriesId = b.getAttribute('data-series');
        state.run = null; state.activeModelId = 'auto';
        state.settings.horizon = defaultHorizon();
        analyseActive();
        if (state.tab === 'forecast' || state.tab === 'models' || state.tab === 'diagnostics') state.tab = 'analysis';
        render();
      });
    });

    const freq = $('#freq-select');
    if (freq) freq.addEventListener('change', function () {
      state.settings.frequency = this.value;
      state.run = null;
      state.settings.horizon = defaultHorizon();
      analyseActive(); render();
    });
    const customM = $('#custom-m');
    if (customM) customM.addEventListener('change', function () {
      state.settings.customM = Math.max(1, parseInt(this.value, 10) || 12);
      state.run = null; analyseActive(); render();
    });

    const hr = $('#horizon-range');
    if (hr) {
      hr.addEventListener('input', function () {
        state.settings.horizon = parseInt(this.value, 10);
        $('#horizon-value').textContent = state.settings.horizon;
      });
      hr.addEventListener('change', function () { if (state.run) render(); else renderSidebar(); });
    }
    const tr = $('#transform-select');
    if (tr) tr.addEventListener('change', function () { state.settings.transform = this.value; state.run = null; render(); });
    const lv = $('#levels-select');
    if (lv) lv.addEventListener('change', function () { state.settings.levels = this.value; if (state.run) render(); });

    const ug = $('#use-global');
    if (ug) ug.addEventListener('change', function () {
      state.settings.useGlobal = this.checked;
      state.run = null; render();
    });

    const fc = $('#btn-forecast');
    if (fc) fc.addEventListener('click', runForecast);
  }

  async function handleFile(file) {
    state.error = null;
    try {
      if (/\.xlsx$/i.test(file.name)) {
        const buf = await file.arrayBuffer();
        const wb = global.XLSXReader.read(buf);
        const sheet = wb.sheets.find((s) => s.rows.some((r) => r.filter((c) => String(c).trim() !== '').length > 1)) || wb.sheets[0];
        loadGrid(sheet.rows, file.name + (wb.sheets.length > 1 ? ' · ' + sheet.name : ''));
      } else if (/\.xls$/i.test(file.name)) {
        throw new Error('The legacy .xls format is not supported. Re-save the file as .xlsx or CSV.');
      } else {
        const text = await file.text();
        loadGrid(DATA.parseDelimited(text), file.name);
      }
    } catch (e) {
      state.error = 'Could not read “' + file.name + '”: ' + (e.message || e);
      render();
    }
  }

  /* ------------------------------------------------------------ main UI */

  function renderMain() {
    const host = $('#main-inner');
    if (state.error && !state.dataset) {
      host.innerHTML = alertBox('error', 'Could not read that data', state.error) + emptyState();
      return;
    }
    if (!state.dataset) { host.innerHTML = emptyState(); return; }

    const tabs = [
      { id: 'analysis', label: 'Analysis' },
      { id: 'forecast', label: 'Forecast' },
      { id: 'models', label: 'Model comparison', badge: state.run ? state.run.results.length : null },
      { id: 'diagnostics', label: 'Diagnostics' },
      { id: 'data', label: 'Data' }
    ];
    if (state.hierarchy) {
      tabs.splice(3, 0, {
        id: 'hierarchy', label: 'Hierarchy',
        badge: state.hierarchy.children.length + 1
      });
    }
    let h = '<div class="tabs" role="tablist">';
    tabs.forEach(function (t) {
      h += '<button class="tab" role="tab" data-tab="' + t.id + '" aria-selected="' + (state.tab === t.id) + '">' +
        t.label + (t.badge ? '<span class="tab-badge">' + t.badge + '</span>' : '') + '</button>';
    });
    h += '</div><div id="tab-panel"></div>';
    host.innerHTML = h;
    $$('[data-tab]').forEach(function (b) {
      b.addEventListener('click', function () { state.tab = b.getAttribute('data-tab'); render(); });
    });

    const panel = $('#tab-panel');
    let body = '';
    if (state.error) body += alertBox('error', 'Something went wrong', state.error);
    if (state.tab === 'analysis') body += renderAnalysisTab();
    else if (state.tab === 'forecast') body += renderForecastTab();
    else if (state.tab === 'models') body += renderModelsTab();
    else if (state.tab === 'hierarchy') body += renderHierarchyTab();
    else if (state.tab === 'diagnostics') body += renderDiagnosticsTab();
    else body += renderDataTab();
    panel.innerHTML = body;

    if (state.tab === 'analysis') mountAnalysisCharts();
    else if (state.tab === 'forecast') mountForecastCharts();
    else if (state.tab === 'models') mountModelsCharts();
    else if (state.tab === 'hierarchy') mountHierarchyCharts();
    else if (state.tab === 'diagnostics') mountDiagnosticsCharts();
    bindPanel();
  }

  function emptyState() {
    return '<div class="empty">' + ICON.chart +
      '<div class="empty-title">Load a dataset to begin</div>' +
      '<div class="empty-text">Paste a block of cells straight from a spreadsheet, drop in an .xlsx or CSV file, or ' +
      'load the sample. Periods run across the columns and each row is one series — the layout is detected ' +
      'automatically, including title rows, label columns and reversed date order.</div>' +
      '</div>';
  }

  function alertBox(kind, title, text) {
    const icon = kind === 'error' ? ICON.risk : kind === 'warn' ? ICON.warn : ICON.info;
    return '<div class="alert alert--' + (kind === 'error' ? 'error' : kind) + '">' + icon +
      '<div><b>' + esc(title) + '</b><div class="alert-body">' + esc(text) + '</div></div></div>';
  }

  /* --------------------------------------------------------- analysis */

  function renderAnalysisTab() {
    const a = state.analysis, p = preparedSeries();
    if (!a || !p) {
      return alertBox('warn', 'Not enough data', 'This series needs at least four numeric periods to analyse.');
    }
    let h = '';

    (state.dataset.warnings || []).forEach(function (w) { h += alertBox('info', 'Note on the import', w); });

    // headline
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">' + esc(a.name) + '</div>' +
      '<div class="card-sub">Statistical review of ' + a.n + ' observations · ' + esc(a.freq.name) + '</div>' +
      '</div><div class="card-actions">' +
      '<span class="badge badge--' + qualityTone(a.quality.score) + '"><span class="badge-dot"></span>Data quality ' + a.quality.score + '/100</span>' +
      '<span class="badge badge--' + forecastTone(a.forecastability.rating) + '">' + esc(a.forecastability.rating) + ' forecastability</span>' +
      '</div></div>' +
      '<div class="card-body"><p class="narrative">' + esc(a.headline) + '</p></div></div>';

    // series chart
    const markers = [];
    if (state.settings.showOutliers) {
      a.outliers.hits.forEach(function (o) {
        markers.push({ index: o.index, kind: 'outlier', note: 'Flagged as ' + o.severity + ' (' + o.z.toFixed(1) + ' robust σ from the local level)' });
      });
    }
    if (a.tests.structuralBreak && a.tests.structuralBreak.significant) {
      markers.push({ index: a.tests.structuralBreak.index, kind: 'break', note: 'Structural break candidate (F = ' + a.tests.structuralBreak.F.toFixed(1) + ')' });
    }
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Observed series</div>' +
      '<div class="card-sub">' + esc(p.periods[0].label) + ' to ' + esc(p.periods[p.periods.length - 1].label) +
      (markers.length ? ' · ' + markers.length + ' point' + (markers.length === 1 ? '' : 's') + ' flagged' : '') + '</div>' +
      '</div></div><div class="card-body card-body--flush"><div id="chart-series" style="padding:10px 8px 0"></div>' +
      '<div class="legend"><span class="legend-item"><span class="legend-swatch legend-swatch--actual"></span>Observed</span>' +
      (markers.length ? '<span class="legend-item"><span class="legend-swatch legend-swatch--flag"></span>Flagged observation</span>' : '') +
      '</div></div></div>';

    // key figures
    h += '<div class="section-title">Key figures</div><div class="stats">';
    const d = a.describe;
    h += stat('Mean', INS.fmt(d.mean));
    h += stat('Median', INS.fmt(d.median));
    h += stat('Std. deviation', INS.fmt(d.sd));
    h += stat('Coefficient of variation', d.cv != null ? (Math.abs(d.cv) * 100).toFixed(1) + '%' : '—');
    h += stat('Latest value', INS.fmt(d.last), p.periods[p.periods.length - 1].label);
    h += stat('Change over history', d.totalChangePct != null ? INS.pct(d.totalChangePct) : INS.fmt(d.totalChange),
      INS.fmt(d.first) + ' → ' + INS.fmt(d.last), d.totalChange > 0 ? 'is-good' : d.totalChange < 0 ? 'is-bad' : '');
    h += '</div>';

    // findings
    h += '<div class="section-title">What the data says</div><div class="findings">';
    a.findings.forEach(function (f) {
      h += '<div class="finding finding--' + f.severity + '">' +
        '<span class="finding-icon">' + (FIND_ICON[f.severity] || ICON.info) + '</span>' +
        '<div class="finding-body"><div class="finding-title">' + esc(f.title) + '</div>' +
        '<div class="finding-text">' + esc(f.body) + '</div></div></div>';
    });
    h += '</div>';

    // decomposition
    if (a.decomposition && !a.decomposition.insufficient) {
      h += '<div class="card" style="margin-top:22px"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Seasonal–trend decomposition (STL)</div>' +
        '<div class="card-sub">Trend strength ' + a.decomposition.trendStrength.toFixed(2) +
        ' · seasonal strength ' + a.decomposition.seasonalStrength.toFixed(2) +
        ' — the remainder is what no model can explain</div></div></div>' +
        '<div class="card-body card-body--flush"><div id="chart-decomp" style="padding:8px"></div></div></div>';
    }

    // seasonal profile
    if (a.seasonalIndices && a.seasonalIndices.length) {
      h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Seasonal profile</div>' +
        '<div class="card-sub">Average effect of each position in the cycle, ' +
        (a.classical && a.classical.multiplicative ? 'as a multiplier on' : 'as an offset from') + ' the trend</div>' +
        '</div></div><div class="card-body card-body--flush"><div id="chart-seasonal" style="padding:10px 8px 0"></div>' +
        '<div class="legend"><span class="legend-item"><span class="legend-swatch" style="background:var(--diverge-pos)"></span>Above the trend</span>' +
        '<span class="legend-item"><span class="legend-swatch" style="background:var(--diverge-neg)"></span>Below the trend</span></div>' +
        '</div></div>';
    }

    // correlograms
    h += '<div class="grid-2" style="margin-bottom:18px">' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Autocorrelation (ACF)</div>' +
      '<div class="card-sub">How strongly each lag predicts the present</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-acf" style="padding:8px"></div></div></div>' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Partial autocorrelation (PACF)</div>' +
      '<div class="card-sub">Each lag\'s own contribution, once shorter lags are accounted for</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-pacf" style="padding:8px"></div></div></div>' +
      '</div>';

    // measured tables
    h += '<div class="section-title">Measurements</div>';
    h += '<div class="card"><div class="card-body"><div class="kv-grid">';
    a.sections.forEach(function (sec) {
      h += '<div><div class="card-title" style="font-size:13.5px;margin:10px 0 6px">' + esc(sec.title) + '</div><div class="kv">';
      sec.items.forEach(function (it) {
        h += '<div class="kv-row"><div class="kv-key">' + esc(it.label) +
          (it.hint ? '<span class="kv-hint">' + esc(it.hint) + '</span>' : '') + '</div>' +
          '<div class="kv-val">' + esc(it.value) + '</div></div>';
      });
      h += '</div></div>';
    });
    h += '</div></div></div>';

    // data quality
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Data quality</div><div class="card-sub">Checks run against the series before modelling</div>' +
      '</div><div class="card-actions"><span class="badge badge--' + qualityTone(a.quality.score) + '">' + a.quality.score + ' / 100</span></div></div>' +
      '<div class="card-body"><div class="pill-row">';
    a.quality.issues.forEach(function (q) {
      const tone = q.severity === 'good' ? 'good' : q.severity === 'warn' ? 'warn' : 'neutral';
      h += '<span class="badge badge--' + tone + '"><span class="badge-dot"></span>' + esc(q.text) + '</span>';
    });
    h += '</div></div></div>';

    h += '<div style="display:flex;gap:10px;flex-wrap:wrap;margin-top:6px">' +
      '<button class="btn btn--primary btn--lg" id="btn-forecast-main">' + ICON.play + 'Generate forecast</button>' +
      '<button class="btn" id="btn-export-analysis">' + ICON.download + 'Export analysis (CSV)</button>' +
      '</div>';
    return h;
  }

  function stat(label, value, hint, cls) {
    return '<div class="stat"><div class="stat-label">' + esc(label) + '</div>' +
      '<div class="stat-value ' + (cls || '') + '">' + esc(value) + '</div>' +
      (hint ? '<div class="stat-hint">' + esc(hint) + '</div>' : '') + '</div>';
  }
  function qualityTone(s) { return s >= 85 ? 'good' : s >= 65 ? 'warn' : 'bad'; }
  function forecastTone(r) {
    return r === 'High' ? 'good' : r === 'Moderate' || r === 'Rate-based' ? 'info' : r === 'Limited' ? 'warn' : 'bad';
  }

  function mountAnalysisCharts() {
    const a = state.analysis, p = preparedSeries();
    if (!a || !p) return;
    const markers = [];
    if (state.settings.showOutliers) {
      a.outliers.hits.forEach(function (o) {
        markers.push({ index: o.index, kind: 'outlier', note: 'Flagged as ' + o.severity + ' — ' + o.z.toFixed(1) + ' robust σ from the local level' });
      });
    }
    if (a.tests.structuralBreak && a.tests.structuralBreak.significant) {
      markers.push({ index: a.tests.structuralBreak.index, kind: 'break', note: 'Structural break candidate (F = ' + a.tests.structuralBreak.F.toFixed(1) + ')' });
    }
    const host = $('#chart-series');
    if (host) state.charts.push(CH.forecast(host, {
      history: p.values.map((v, i) => ({ label: p.periods[i].label, value: v })),
      forecast: [], markers: markers, floorAtZero: N.min(p.values) >= 0, height: 300
    }));

    const dh = $('#chart-decomp');
    if (dh && a.decomposition && !a.decomposition.insufficient) {
      state.charts.push(CH.decomposition(dh, {
        labels: p.periods.map((q) => q.label),
        panels: [
          { title: 'Observed', values: p.values, tone: 'primary' },
          { title: 'Trend', values: a.decomposition.trend, tone: 'trend' },
          { title: 'Seasonal', values: a.decomposition.seasonal, tone: 'season' },
          { title: 'Remainder', values: a.decomposition.remainder, kind: 'bar' }
        ],
        height: 400
      }));
    }

    const sh = $('#chart-seasonal');
    if (sh && a.seasonalIndices) {
      state.charts.push(CH.seasonalBars(sh, {
        indices: a.seasonalIndices,
        multiplicative: !!(a.classical && a.classical.multiplicative),
        height: 230
      }));
    }

    const ah = $('#chart-acf');
    if (ah) state.charts.push(CH.correlogram(ah, {
      values: a.acf.slice(1), crit: a.acfCrit, kind: 'Autocorrelation',
      seasonalLag: a.m >= 2 ? a.m : null, height: 200
    }));
    const ph = $('#chart-pacf');
    if (ph) state.charts.push(CH.correlogram(ph, {
      values: a.pacf, crit: a.acfCrit, kind: 'Partial autocorrelation',
      seasonalLag: a.m >= 2 ? a.m : null, height: 200
    }));
  }

  /* --------------------------------------------------------- forecast */

  function renderForecastTab() {
    const p = preparedSeries();
    if (!p) return alertBox('warn', 'Not enough data', 'Select a series with at least four numeric periods.');

    if (state.busy) {
      return '<div class="card"><div class="progress-wrap">' +
        '<div class="progress-label"><span id="progress-text">' + esc((state.progress && state.progress.message) || 'Working…') + '</span>' +
        '<span class="muted small">fitting every candidate method</span></div>' +
        '<div class="progress-track"><div class="progress-bar" id="progress-bar" style="width:' +
        Math.round(((state.progress && state.progress.pct) || 0) * 100) + '%"></div></div>' +
        '<div class="field-hint" style="margin-top:12px">Exponential smoothing forms are ranked by AICc, ARIMA orders are found by ' +
        'stepwise search, and every method is then re-fitted on rolling training windows so they can be compared out of sample.</div>' +
        '</div></div>';
    }

    if (!state.run) {
      return '<div class="empty">' + ICON.chart +
        '<div class="empty-title">Ready to forecast</div>' +
        '<div class="empty-text">Every applicable method — benchmarks, exponential smoothing, ARIMA, Theta, regression, ' +
        'STL hybrids and intermittent-demand models — will be fitted, cross-validated on rolling windows and ranked, ' +
        'then the best performer is used to produce the forecast.</div>' +
        '<button class="btn btn--primary btn--lg" id="btn-forecast-main" style="margin-top:18px">' + ICON.play + 'Generate forecast</button>' +
        '</div>';
    }

    const af = activeForecast();
    const r = af.result;
    const run = state.run;
    const future = DATA.futurePeriods(p.periods, state.settings.horizon, p.freq);
    const levels = Object.keys(af.forecast.levels).map(Number).sort((a, b) => a - b);
    const wide = levels[levels.length - 1];

    let h = '';

    // hero
    const last = p.values[p.values.length - 1];
    const end = af.forecast.mean[af.forecast.mean.length - 1];
    // Comparing a seasonal forecast against whatever the latest actual happened
    // to be is misleading (a March forecast against a December peak reads as a
    // collapse). Against the same position in the previous cycle it is not.
    const cmp = comparisonBase(p, af.forecast.mean);
    const chg = cmp.base !== 0 && cmp.base != null ? (end - cmp.base) / Math.abs(cmp.base) : null;
    h += '<div class="hero">' +
      '<div><div class="hero-label">Forecast for ' + esc(future[future.length - 1].label) + '</div>' +
      '<div class="hero-figure">' + CH.fullFormat(end) + '</div></div>' +
      '<div><div class="hero-label">' + wide + '% interval</div>' +
      '<div class="hero-figure" style="font-size:19px">' +
      CH.fullFormat(af.forecast.levels[wide].lower[af.forecast.mean.length - 1]) + ' – ' +
      CH.fullFormat(af.forecast.levels[wide].upper[af.forecast.mean.length - 1]) + '</div></div>' +
      '<div><div class="hero-label">' + esc(cmp.label) + '</div>' +
      '<div class="hero-figure" style="font-size:19px;color:' + (chg == null ? 'inherit' : chg >= 0 ? 'var(--good)' : 'var(--critical)') + '">' +
      (chg == null ? '—' : INS.pct(chg)) + '</div></div>' +
      '<div style="flex:1"></div>' +
      '<div><div class="hero-label">Selected method</div>' +
      '<div class="hero-figure" style="font-size:17px">' + esc(r.model.spec) + '</div></div>' +
      '</div>';

    // why this model
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">' + esc(r.model.name) + '</div>' +
      '<div class="card-sub">' + esc(r.model.describeParams ? r.model.describeParams() : r.model.family) +
      (r.note ? ' · ' + esc(r.note) : '') + '</div>' +
      '</div><div class="card-actions">' +
      (state.activeModelId === 'auto' ? '<span class="badge badge--good"><span class="badge-dot"></span>Automatically selected</span>'
        : '<span class="badge badge--info"><span class="badge-dot"></span>Manual override</span>') +
      '</div></div><div class="card-body"><p class="narrative">' + selectionNarrative(run, r) + '</p></div></div>';

    // chart
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Forecast</div>' +
      '<div class="card-sub">' + state.settings.horizon + ' ' + INS.unitWord(p.freq) +
      (state.settings.horizon === 1 ? '' : 's') + ' ahead, with ' + levels.join('% and ') + '% prediction intervals</div>' +
      '</div><div class="card-actions">' +
      '<div class="seg" role="group" aria-label="Chart layers">' +
      '<button data-layer="fitted" aria-pressed="' + state.settings.showFitted + '">Fitted</button>' +
      '<button data-layer="bands" aria-pressed="' + state.settings.showBands + '">Intervals</button>' +
      '</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-forecast" style="padding:10px 8px 0"></div>' +
      '<div class="legend">' +
      '<span class="legend-item"><span class="legend-swatch legend-swatch--actual"></span>Observed</span>' +
      '<span class="legend-item"><span class="legend-swatch legend-swatch--forecast"></span>Forecast</span>' +
      (state.settings.showFitted ? '<span class="legend-item"><span class="legend-swatch legend-swatch--fitted"></span>Fitted (one-step-ahead)</span>' : '') +
      (state.settings.showBands ? '<span class="legend-item"><span class="legend-swatch legend-swatch--band"></span>' + levels[0] + '% interval</span>' +
        '<span class="legend-item"><span class="legend-swatch legend-swatch--band-outer"></span>' + wide + '% interval</span>' : '') +
      '</div></div></div>';

    // model switcher
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Use a different method</div>' +
      '<div class="card-sub">The ranking is on the <b>Model comparison</b> tab. Overriding does not change the ranking.</div>' +
      '</div></div><div class="card-body"><select class="select" id="model-select" style="max-width:520px">' +
      '<option value="auto"' + (state.activeModelId === 'auto' ? ' selected' : '') + '>Automatic — ' + esc(run.winner.model.name) + '</option>';
    run.results.forEach(function (res) {
      h += '<option value="' + esc(res.id) + '"' + (state.activeModelId === res.id ? ' selected' : '') + '>' +
        esc(res.model.name) + (res.cv ? '  (MASE ' + res.cv.mase.toFixed(3) + ')' : '') + '</option>';
    });
    h += '</select></div></div>';

    // forecast table
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Forecast values</div>' +
      '<div class="card-sub">Point forecast and interval bounds for each future period</div>' +
      '</div><div class="card-actions"><button class="btn" id="btn-export-forecast">' + ICON.download + 'CSV</button></div></div>' +
      '<div class="card-body card-body--flush"><div class="table-wrap table-scroll"><table class="data"><thead><tr>' +
      '<th>Period</th><th class="num">Forecast</th>' +
      levels.map((lv) => '<th class="num">' + lv + '% low</th><th class="num">' + lv + '% high</th>').join('') +
      '<th class="num">' + esc(cmp.columnLabel) + '</th></tr></thead><tbody>';
    const combined = p.values.concat(af.forecast.mean);
    af.forecast.mean.forEach(function (v, i) {
      const baseIdx = p.values.length + i - cmp.lag;
      const base = baseIdx >= 0 ? combined[baseIdx] : null;
      const rel = base != null && base !== 0 ? (v - base) / Math.abs(base) : null;
      h += '<tr><td>' + esc(future[i].label) + '</td><td class="num">' + CH.fullFormat(v) + '</td>' +
        levels.map((lv) => '<td class="num muted">' + CH.fullFormat(af.forecast.levels[lv].lower[i]) + '</td>' +
          '<td class="num muted">' + CH.fullFormat(af.forecast.levels[lv].upper[i]) + '</td>').join('') +
        '<td class="num">' + (rel == null ? '—' : INS.pct(rel)) + '</td></tr>';
    });
    h += '</tbody></table></div></div></div>';

    // how to read it
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">How to read this forecast</div></div></div><div class="card-body">' +
      '<p class="narrative">' + readingNotes(run, r, af, p) + '</p></div></div>';

    return h;
  }

  /**
   * Choose what a forecast value should be compared against: the same position
   * in the previous cycle for seasonal data, otherwise the latest actual.
   */
  function comparisonBase(p, mean) {
    const n = p.values.length, h = mean.length;
    if (p.m >= 2 && n >= p.m) {
      const combined = p.values.concat(mean);
      const idx = n + h - 1 - p.m;
      const cycle = INS.cycleWord(p.m, p.freq);
      return {
        base: idx >= 0 ? combined[idx] : null,
        lag: p.m,
        label: 'Change vs. previous ' + cycle,
        columnLabel: 'vs. ' + cycle + ' earlier'
      };
    }
    return {
      base: p.values[n - 1], lag: h,
      label: 'Change vs. latest actual',
      columnLabel: 'vs. latest'
    };
  }

  function selectionNarrative(run, r) {
    const bits = [];
    if (run.usedCV && r.cv) {
      bits.push('Across ' + r.cv.nFolds + ' rolling training windows this method achieved a mean absolute scaled error of <strong>' +
        r.cv.mase.toFixed(3) + '</strong>' +
        (r.cv.mase < 1 ? ', which beats the naïve benchmark (any value under 1 does)' : ', which does not beat the naïve benchmark') + '.');
      const naive = run.results.find((x) => x.id === (run.m >= 2 ? 'snaive' : 'naive')) || run.results.find((x) => x.id === 'naive');
      if (naive && naive.cv && naive !== r) {
        const gain = (naive.cv.mase - r.cv.mase) / naive.cv.mase;
        bits.push('That is ' + (gain >= 0 ? (gain * 100).toFixed(0) + '% better than' : (-gain * 100).toFixed(0) + '% worse than') +
          ' the ' + esc(naive.model.name.toLowerCase()) + ' benchmark.');
      }
      const rank = run.results.indexOf(r);
      if (r === run.winner && rank > 0) {
        bits.push('It was preferred over the marginally lower-error ' + esc(run.results[0].model.name) +
          ' because the two are within 1.5% of each other and this one is the simpler model — a difference that small is usually noise.');
      }
    } else {
      bits.push('The history is too short for rolling-origin validation, so methods were ranked by corrected Akaike information criterion (AICc) on the full sample instead. Treat the comparison as indicative.');
    }
    if (isFinite(r.aicc)) bits.push('AICc is ' + r.aicc.toFixed(1) + ' with ' + Math.round(r.k) + ' estimated parameters.');
    if (run.panelSize >= 4) {
      const usedGlobal = r.id === 'global_gbm' ||
        (r.members && r.members.indexOf('global_gbm') >= 0);
      bits.push(usedGlobal
        ? 'This forecast draws on a model trained across all ' + run.panelSize + ' series in the file at once, ' +
          'not only on this one — shared behaviour learned from the whole panel is being applied here.'
        : 'A model trained across all ' + run.panelSize + ' series was in the comparison but did not win here, ' +
          'so this series is forecast from its own history.');
    }
    if (run.periodFromData || periodSource() === 'data') {
      bits.push('The seasonal period of ' + run.m + ' was recovered from the values themselves, because the column headers carry no calendar.');
    }
    if (run.lambda !== null) {
      bits.push('The series was fitted on a Box–Cox transformed scale (λ = ' + run.lambda.toFixed(2) +
        ') to stabilise the variance, and the forecast has been mapped back with a bias correction.');
    }
    return bits.join(' ');
  }

  function readingNotes(run, r, af, p) {
    const levels = Object.keys(af.forecast.levels).map(Number).sort((a, b) => a - b);
    const wide = levels[levels.length - 1];
    const first = af.forecast.levels[wide];
    const w1 = first.upper[0] - first.lower[0];
    const wN = first.upper[first.upper.length - 1] - first.lower[first.lower.length - 1];
    const bits = [];
    bits.push('The line is the expected value; the shaded bands are where the actual outcome should fall ' +
      levels.join('% and ') + '% of the time if the model is right about the pattern <em>and</em> nothing changes structurally.');
    const cal = af.calibration;
    if (cal && cal.n >= 10) {
      const widened = levels.filter((lv) => cal.levels[lv] > 1.005);
      bits.push(widened.length
        ? 'The bands are not the textbook formula: they were calibrated against the <strong>' + cal.n + '</strong> errors this ' +
          'method actually made on held-out windows, which widened the ' + widened.join('% and ') + '% band' +
          (widened.length > 1 ? 's' : '') + ' by ' +
          widened.map((lv) => Math.round((cal.levels[lv] - 1) * 100) + '%').join(' and ') +
          '. Textbook intervals assume the fitted parameters are the truth, ignore that this model was chosen from twenty ' +
          'candidates on the same data, and assume Gaussian tails — all of which make them too narrow.'
        : 'The bands were checked against the ' + cal.n + ' errors this method made on held-out windows and needed no widening.');
    }
    bits.push('At one period ahead the ' + wide + '% band spans <strong>' + CH.fullFormat(w1) + '</strong>; by period ' +
      af.forecast.mean.length + ' it spans <strong>' + CH.fullFormat(wN) + '</strong>' +
      (wN > w1 * 1.2 ? ' — uncertainty compounds the further out you look, which is why long horizons carry wide bands.' : '.'));
    if (state.analysis && state.analysis.tests.structuralBreak && state.analysis.tests.structuralBreak.significant) {
      bits.push('A structural break was detected in the history, so the model is averaging over two different regimes. ' +
        'If the later regime is the one that matters, re-run with only the post-break periods.');
    }
    if (state.analysis && state.analysis.pattern.intermittent) {
      bits.push('Because demand is intermittent, read these numbers as an expected rate per period rather than a prediction of any individual period.');
    }
    if (run.usedCV && r.cv && r.cv.mase >= 1) {
      bits.push('A word of caution: this method did not beat the naïve benchmark out of sample, which means the series carries little forecastable structure. The interval matters more than the point forecast here.');
    }
    return bits.join(' ');
  }

  function mountForecastCharts() {
    if (!state.run || state.busy) return;
    const p = preparedSeries();
    const af = activeForecast();
    const future = DATA.futurePeriods(p.periods, state.settings.horizon, p.freq);
    const levels = Object.keys(af.forecast.levels).map(Number);
    const host = $('#chart-forecast');
    if (!host) return;
    state.charts.push(CH.forecast(host, {
      history: p.values.map((v, i) => ({ label: p.periods[i].label, value: v })),
      fitted: af.fitted,
      forecast: af.forecast.mean.map(function (v, i) {
        const bands = {};
        levels.forEach(function (lv) { bands[lv] = { lo: af.forecast.levels[lv].lower[i], hi: af.forecast.levels[lv].upper[i] }; });
        return { label: future[i].label, mean: v, bands: bands };
      }),
      showFitted: state.settings.showFitted,
      showBands: state.settings.showBands,
      floorAtZero: N.min(p.values) >= 0,
      height: 380
    }));
  }


  /* ------------------------------------------------------- reconciliation */

  /**
   * Forecast every series in the hierarchy, then project the whole set onto the
   * space where the segments add up to the total.
   */
  async function runReconciliation() {
    const hier = state.hierarchy;
    if (!hier || state.busy) return;
    state.busy = true;
    state.reconciliation = null;
    state.tab = 'hierarchy';
    state.progress = { pct: 0, message: 'Preparing…' };
    render();
    await new Promise((r) => setTimeout(r, 30));

    const order = [hier.total].concat(hier.children);
    const levels = state.settings.levels.split(',').map(Number);
    const horizon = state.settings.horizon;
    const rows = [], residuals = [], runs = [], failed = [];

    try {
      for (let i = 0; i < order.length; i++) {
        const entry = order[i];
        const src = state.dataset.series.find((x) => x.id === entry.id);
        const prep = DATA.prepareSeries(src.values);
        const periods = DATA.seasonalPeriodsFor(frequencyMeta(), prep.values.length);
        state.progress = {
          pct: i / order.length,
          message: 'Forecasting ' + entry.name + ' (' + (i + 1) + ' of ' + order.length + ')…'
        };
        const bar = $('#progress-bar'), lbl = $('#progress-text');
        if (bar) bar.style.width = Math.round(100 * i / order.length) + '%';
        if (lbl) lbl.textContent = state.progress.message;
        await new Promise((r) => setTimeout(r, 0));

        let run = null;
        try {
          const pf = panelForRun();
          if (pf) {
            const idx = pf.names.indexOf(entry.name);
            if (idx >= 0) pf.targetIndex = idx;
          }
          run = await SELECT.run(prep.values, seasonalPeriod(), {
            horizon: horizon, levels: levels, transform: state.settings.transform,
            periods: periods.length >= 2 ? periods : null,
            panel: pf,
            progress: function () {}
          });
        } catch (e) { run = null; }
        if (!run) { failed.push(entry.name); rows.push(null); residuals.push(null); runs.push(null); continue; }
        runs.push(run);
        rows.push(run.forecast.mean.slice());
        residuals.push(run.resid.slice(1).filter(isFinite));
      }

      if (rows.some((r) => !r)) throw new Error('Could not forecast: ' + failed.join(', '));
      const before = HIER.coherenceError(rows);
      const rec = HIER.reconcile(rows, residuals, 'mint');
      if (!rec) throw new Error('Reconciliation could not be computed for this hierarchy.');
      state.reconciliation = {
        names: order.map((e) => e.name),
        ids: order.map((e) => e.id),
        base: rows, reconciled: rec.reconciled,
        method: rec.method, lambda: rec.lambda, adjustments: rec.adjustments,
        before: before, after: HIER.coherenceError(rec.reconciled),
        runs: runs, horizon: horizon
      };
      state.error = null;
    } catch (e) {
      state.error = e.message || String(e);
    }
    state.busy = false;
    render();
  }

  function renderHierarchyTab() {
    const hier = state.hierarchy;
    if (!hier) return '';
    const p = preparedSeries();
    let h = '';

    if (state.busy) {
      return '<div class="card"><div class="progress-wrap">' +
        '<div class="progress-label"><span id="progress-text">' +
        esc((state.progress && state.progress.message) || 'Working…') + '</span>' +
        '<span class="muted small">every series is forecast independently first</span></div>' +
        '<div class="progress-track"><div class="progress-bar" id="progress-bar" style="width:' +
        Math.round(((state.progress && state.progress.pct) || 0) * 100) + '%"></div></div>' +
        '</div></div>';
    }

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">A hierarchy was detected in this file</div>' +
      '<div class="card-sub"><b>' + esc(hier.total.name) + '</b> is the sum of ' +
      hier.children.length + ' component series' +
      (hier.exact ? ' (exactly)' : ', to within ' + (100 * hier.fit).toFixed(2) + '%') +
      ' across ' + hier.periods + ' periods</div></div></div>' +
      '<div class="card-body"><p class="narrative">' +
      'Forecast on their own, the components will not add up to the total: each is produced by a ' +
      'different model against different noise. Reconciliation resolves that properly — every series ' +
      'is still forecast on its own, and the whole set is then projected onto the space where the sums ' +
      'hold, weighted by how reliable each forecast has proven out of sample. That is strictly better ' +
      'than the two usual shortcuts: forecasting only the total and splitting it downwards throws away ' +
      'what the components know, and summing the components ignores what the total knows.' +
      '</p><div class="pill-row" style="margin-top:12px">' +
      '<span class="badge badge--info"><span class="badge-dot"></span>' + esc(hier.total.name) + ' — total</span>' +
      hier.children.map((c) => '<span class="badge badge--neutral">' + esc(c.name) + '</span>').join('') +
      '</div>' +
      '<button class="btn btn--primary btn--lg" id="btn-reconcile" style="margin-top:16px">' + ICON.play +
      'Forecast all ' + (hier.children.length + 1) + ' series and reconcile</button>' +
      '<div class="field-hint">Uses the current horizon (' + state.settings.horizon + ') and settings.</div>' +
      '</div></div>';

    const rec = state.reconciliation;
    if (!rec) return h;

    const future = DATA.futurePeriods(p.periods, rec.horizon, p.freq);
    h += '<div class="stats" style="margin-bottom:18px">' +
      stat('Coherence gap before', (100 * rec.before).toFixed(2) + '%', 'components vs. total',
        rec.before > 0.005 ? 'is-warn' : '') +
      stat('Coherence gap after', rec.after < 1e-6 ? '0.00%' : (100 * rec.after).toFixed(4) + '%',
        'they now add up exactly', 'is-good') +
      stat('Method', rec.method === 'mint' ? 'MinT (shrunk)' : rec.method.toUpperCase(),
        rec.lambda != null ? 'shrinkage λ = ' + rec.lambda.toFixed(2) : '') +
      stat('Series reconciled', String(rec.names.length)) +
      '</div>';

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Reconciled forecasts</div>' +
      '<div class="card-sub">Each series before and after, with the change reconciliation applied</div>' +
      '</div><div class="card-actions"><button class="btn" id="btn-export-hier">' + ICON.download + 'CSV</button></div></div>' +
      '<div class="card-body card-body--flush"><div class="table-wrap table-scroll"><table class="data"><thead><tr>' +
      '<th>Series</th><th>Basis</th>' +
      future.map((f) => '<th class="num">' + esc(f.label) + '</th>').join('') +
      '</tr></thead><tbody>';
    rec.names.forEach(function (nm, i) {
      const isTotal = i === 0;
      h += '<tr class="' + (isTotal ? 'is-winner' : '') + '"><td' + (isTotal ? '' : ' style="padding-left:26px"') + '>' +
        (isTotal ? '<b>' + esc(nm) + '</b>' : esc(nm)) + '</td><td class="muted">independent</td>' +
        rec.base[i].map((v) => '<td class="num muted">' + CH.fullFormat(v) + '</td>').join('') + '</tr>';
      h += '<tr class="' + (isTotal ? 'is-winner' : '') + '"><td></td><td>reconciled</td>' +
        rec.reconciled[i].map(function (v, t) {
          const d = rec.base[i][t] !== 0 ? (v - rec.base[i][t]) / Math.abs(rec.base[i][t]) : 0;
          const tone = Math.abs(d) > 0.02 ? ' style="color:var(--warning)"' : '';
          return '<td class="num"' + tone + '>' + CH.fullFormat(v) + '</td>';
        }).join('') + '</tr>';
    });
    // proof that it adds up
    h += '<tr><td colspan="2" class="muted">components summed</td>' +
      rec.reconciled[0].map(function (_, t) {
        let sum = 0;
        for (let i = 1; i < rec.reconciled.length; i++) sum += rec.reconciled[i][t];
        return '<td class="num muted">' + CH.fullFormat(sum) + '</td>';
      }).join('') + '</tr>';
    h += '</tbody></table></div></div></div>';

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">How much each series moved</div>' +
      '<div class="card-sub">Average absolute adjustment made by reconciliation — a large move means that ' +
      'series disagreed most with the rest of the hierarchy</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-hier" style="padding:10px 8px"></div></div></div>';
    return h;
  }

  function mountHierarchyCharts() {
    const rec = state.reconciliation;
    const host = $('#chart-hier');
    if (!rec || !host) return;
    state.charts.push(CH.ranking(host, {
      items: rec.names.map(function (nm, i) {
        return {
          id: rec.ids[i], label: nm, value: 100 * rec.adjustments[i].mean,
          highlight: i === 0,
          detail: '<div class="tt-row"><span class="tt-key">Mean adjustment</span><span class="tt-val">' +
            (100 * rec.adjustments[i].mean).toFixed(2) + '%</span></div>' +
            '<div class="tt-row"><span class="tt-key">Largest</span><span class="tt-val">' +
            (100 * rec.adjustments[i].max).toFixed(2) + '%</span></div>'
        };
      })
    }));
  }

  function exportHierarchy() {
    const rec = state.reconciliation, p = preparedSeries();
    if (!rec || !p) return;
    const future = DATA.futurePeriods(p.periods, rec.horizon, p.freq);
    const rows = [['Series', 'Basis'].concat(future.map((f) => f.label))];
    rec.names.forEach(function (nm, i) {
      rows.push([nm, 'independent'].concat(rec.base[i]));
      rows.push([nm, 'reconciled'].concat(rec.reconciled[i]));
    });
    rows.push([]);
    rows.push(['Method', rec.method]);
    if (rec.lambda != null) rows.push(['Shrinkage lambda', rec.lambda]);
    rows.push(['Coherence gap before', rec.before]);
    rows.push(['Coherence gap after', rec.after]);
    download(slug(rec.names[0]) + '-reconciled.csv', rows);
  }

  /* ----------------------------------------------------------- models */

  function renderModelsTab() {
    if (!state.run) {
      return '<div class="empty">' + ICON.chart + '<div class="empty-title">No comparison yet</div>' +
        '<div class="empty-text">Generate a forecast and every method will be fitted, validated and ranked here.</div>' +
        '<button class="btn btn--primary btn--lg" id="btn-forecast-main" style="margin-top:18px">' + ICON.play + 'Generate forecast</button></div>';
    }
    const run = state.run;
    let h = '';

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">How methods were compared</div></div></div><div class="card-body"><p class="narrative">' +
      (run.usedCV
        ? 'Each method was re-fitted from scratch on <strong>' + run.plan.folds.length + '</strong> expanding training windows and asked to ' +
          'forecast up to <strong>' + run.plan.h + '</strong> periods it had never seen, giving ' +
          (run.winner.cv ? run.winner.cv.nPoints : 0) + ' out-of-sample comparisons per method. Ranking is by mean absolute scaled ' +
          'error (MASE), which divides the error by that of a naïve forecast on the same training window: <strong>below 1 beats naïve</strong>, ' +
          'above 1 does not. This is the honest way to choose — in-sample fit always favours the most complex model.'
        : 'The series is too short for rolling-origin validation, so methods are ranked by AICc on the full sample. ' +
          'AICc rewards fit and penalises parameters, but it is not a substitute for genuine out-of-sample testing.') +
      (run.arimaSearch.best ? ' The ARIMA order was found by stepwise search over ' + run.arimaSearch.considered +
        ' candidate specifications; ' + run.etsSearch.considered + ' exponential smoothing forms were compared by AICc.' : '') +
      '</p>' +
      (run.winner.id === 'fforma' ? metaLearnerNarrative(run) : '') +
      (run.winner.id === 'ensemble' && run.bestSingle && run.bestSingle.id !== 'ensemble'
        ? '<p class="narrative">The forecast is a <strong>combination</strong>, not the single best-scoring method. ' +
          'On a few dozen observations the validation scores of the leading methods differ by less than the noise in ' +
          'the scores themselves, so picking one is close to a coin flip — and the mistakes are expensive, because the ' +
          'method that wins the validation windows is usually the one extrapolating the strongest trend. Averaging the ' +
          'leaders, after dropping the highest and lowest at each step so no runaway member can dominate, removes that ' +
          'risk. The best individual method here was <strong>' + esc(run.bestSingle.model.name) + '</strong>; you can ' +
          'select it, or any other method, from the forecast tab.</p>'
        : '') +
      '</div></div>';

    const scored = run.results.filter((r) => r.cv);
    if (scored.length) {
      h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Out-of-sample error by method</div>' +
        '<div class="card-sub">Mean absolute scaled error — lower is better, 1.0 is the naïve benchmark</div>' +
        '</div></div><div class="card-body card-body--flush"><div id="chart-ranking" style="padding:10px 8px"></div></div></div>';
    }

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Full leaderboard</div>' +
      '<div class="card-sub">' + run.results.length + ' methods · the selected one is highlighted</div>' +
      '</div><div class="card-actions"><button class="btn" id="btn-export-models">' + ICON.download + 'CSV</button></div></div>' +
      '<div class="card-body card-body--flush"><div class="table-wrap table-scroll"><table class="data"><thead><tr>' +
      '<th>#</th><th>Method</th><th>Family</th>' +
      (run.usedCV ? '<th class="num">MASE</th><th class="num">RMSSE</th><th class="num">sMAPE</th><th class="num">MAPE</th>' : '') +
      '<th class="num">AICc</th><th class="num">In-sample RMSE</th><th class="num">Params</th>' +
      '</tr></thead><tbody>';
    run.results.forEach(function (r, i) {
      const isWin = r === run.winner;
      h += '<tr class="' + (isWin ? 'is-winner' : '') + '" data-model-row="' + esc(r.id) + '" style="cursor:pointer">' +
        '<td class="num muted">' + (i + 1) + '</td>' +
        '<td class="wrap">' + esc(r.model.name) +
          (isWin ? ' <span class="badge badge--good" style="margin-left:6px">selected</span>' : '') +
          (r.note ? ' <span class="badge badge--neutral" style="margin-left:6px">' + esc(r.note) + '</span>' : '') + '</td>' +
        '<td class="muted">' + esc(r.group) + '</td>' +
        (run.usedCV
          ? '<td class="num">' + (r.cv ? r.cv.mase.toFixed(3) : '—') + '</td>' +
            '<td class="num muted">' + (r.cv ? r.cv.rmsse.toFixed(3) : '—') + '</td>' +
            '<td class="num muted">' + (r.cv && r.cv.smape != null ? r.cv.smape.toFixed(1) + '%' : '—') + '</td>' +
            '<td class="num muted">' + (r.cv && r.cv.mape != null ? r.cv.mape.toFixed(1) + '%' : '—') + '</td>'
          : '') +
        '<td class="num muted">' + (isFinite(r.aicc) ? r.aicc.toFixed(1) : '—') + '</td>' +
        '<td class="num muted">' + (r.inSample ? CH.fullFormat(r.inSample.rmse) : '—') + '</td>' +
        '<td class="num muted">' + Math.round(r.k) + '</td>' +
        '</tr>';
    });
    h += '</tbody></table></div></div></div>';

    // horizon profile of the winner
    const w = run.winner;
    if (w.cv && w.cv.horizonProfile && w.cv.horizonProfile.length > 1) {
      h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Accuracy by forecast distance</div>' +
        '<div class="card-sub">How the selected method\'s error grows with the horizon</div></div></div>' +
        '<div class="card-body card-body--flush"><div class="table-wrap"><table class="data"><thead><tr><th>Periods ahead</th>' +
        w.cv.horizonProfile.map((d) => '<th class="num">' + d.h + '</th>').join('') + '</tr></thead><tbody><tr><td>MASE</td>' +
        w.cv.horizonProfile.map((d) => '<td class="num">' + d.mase.toFixed(3) + '</td>').join('') +
        '</tr></tbody></table></div></div></div>';
    }

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Methods considered</div></div></div><div class="card-body">' +
      '<div class="kv-grid">' + methodGlossary(run) + '</div></div></div>';
    return h;
  }

  function methodGlossary(run) {
    const groups = {};
    run.results.forEach(function (r) { (groups[r.group] = groups[r.group] || []).push(r); });
    const notes = {
      'Benchmark': 'Deliberately simple reference points. A serious method has to beat these to earn its place.',
      'Exponential smoothing': 'Weighted averages that decay into the past, in state-space form so level, trend and season each get their own smoothing parameter.',
      'ARIMA': 'Models the series through its own lags and past errors, after differencing away any trend or seasonality.',
      'Theta': 'Decomposes the series into a long-run trend line and a short-run smoothed line, then averages the two forecasts. A consistently strong performer in forecasting competitions.',
      'Regression': 'Explains the series with explicit time terms — a trend plus seasonal dummies or Fourier harmonics.',
      'Decomposition': 'Splits the series with STL, forecasts the seasonally adjusted part, then adds the seasonal shape back.',
      'Intermittent': 'Built for demand that is zero much of the time: they model the size of demand and how often it occurs separately.',
      'Combination': 'The simple average of the strongest methods. Combining reliably beats picking, because the errors partly cancel.'
    };
    let h = '';
    Object.keys(groups).forEach(function (g) {
      h += '<div style="margin-bottom:14px"><div class="card-title" style="font-size:13.5px;margin-bottom:3px">' + esc(g) + '</div>' +
        '<div class="small muted" style="margin-bottom:6px">' + esc(notes[g] || '') + '</div>' +
        '<div class="pill-row">' + groups[g].map((r) => '<span class="badge badge--neutral">' + esc(r.model.spec) + '</span>').join('') + '</div></div>';
    });
    return h;
  }

  function mountModelsCharts() {
    if (!state.run) return;
    const host = $('#chart-ranking');
    if (!host) return;
    const scored = state.run.results.filter((r) => r.cv).slice(0, 14);
    if (!scored.length) return;
    state.charts.push(CH.ranking(host, {
      items: scored.map(function (r) {
        return {
          id: r.id, label: r.model.spec, value: r.cv.mase,
          highlight: r === state.run.winner,
          detail: '<div class="tt-row"><span class="tt-key">MASE</span><span class="tt-val">' + r.cv.mase.toFixed(3) + '</span></div>' +
            '<div class="tt-row"><span class="tt-key">RMSSE</span><span class="tt-val">' + r.cv.rmsse.toFixed(3) + '</span></div>' +
            (r.cv.smape != null ? '<div class="tt-row"><span class="tt-key">sMAPE</span><span class="tt-val">' + r.cv.smape.toFixed(1) + '%</span></div>' : '') +
            '<div class="tt-row tt-row--sub"><span class="tt-key">Windows</span><span class="tt-val">' + r.cv.nFolds + '</span></div>'
        };
      })
    }));
  }

  /* ------------------------------------------------------ diagnostics */

  function renderDiagnosticsTab() {
    if (!state.run) {
      return '<div class="empty">' + ICON.chart + '<div class="empty-title">No model fitted yet</div>' +
        '<div class="empty-text">Residual diagnostics appear once a forecast has been generated — they are how you check ' +
        'whether the chosen model has actually captured the structure in the data.</div>' +
        '<button class="btn btn--primary btn--lg" id="btn-forecast-main" style="margin-top:18px">' + ICON.play + 'Generate forecast</button></div>';
    }
    const p = preparedSeries();
    const af = activeForecast();
    // On the modelling scale — a Box-Cox fit assumes constant variance there,
    // not on the original scale, so judging it on the original scale would
    // report the very heteroscedasticity the transform was applied to remove.
    const resid = (af.residModel || af.resid).slice(1);
    const onTransformed = state.run.lambda !== null;
    const scaleNote = onTransformed
      ? ' Measured on the Box–Cox scale (λ = ' + state.run.lambda.toFixed(2) + '), where the model\'s assumptions apply.'
      : '';
    const rep = INS.residualReport(resid, p.m, Math.round(af.result.k));
    let h = '';

    if (rep) {
      h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Residual checks for ' + esc(af.result.model.spec) + '</div>' +
        '<div class="card-sub">If a model has done its job, what is left over should look like unpredictable noise.' + scaleNote + '</div>' +
        '</div><div class="card-actions"><span class="badge badge--' + (rep.passed === rep.total ? 'good' : rep.passed >= rep.total - 1 ? 'warn' : 'bad') + '">' +
        rep.passed + ' of ' + rep.total + ' checks passed</span></div></div>' +
        '<div class="card-body"><div class="findings">';
      rep.verdicts.forEach(function (v) {
        h += '<div class="finding finding--' + (v.ok ? 'good' : 'warn') + '">' +
          '<span class="finding-icon">' + (v.ok ? ICON.check : ICON.warn) + '</span>' +
          '<div class="finding-body"><div class="finding-text">' + esc(v.text) + '</div></div></div>';
      });
      h += '</div></div></div>';
    }

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Residuals over time</div>' +
      '<div class="card-sub">Shaded band is ±2 standard deviations; a pattern here means structure the model missed</div>' +
      '</div></div><div class="card-body card-body--flush"><div id="chart-resid" style="padding:8px"></div></div></div>';

    h += '<div class="grid-2" style="margin-bottom:18px">' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Residual autocorrelation</div>' +
      '<div class="card-sub">Bars outside the band signal leftover predictable structure</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-resid-acf" style="padding:8px"></div></div></div>' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Residual distribution</div>' +
      '<div class="card-sub">Compared with a normal curve of the same mean and spread</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-resid-hist" style="padding:8px"></div></div></div>' +
      '</div>';

    h += '<div class="grid-2">' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Normal Q–Q plot</div>' +
      '<div class="card-sub">Points on the line mean normally distributed residuals; curling ends mean fat tails</div></div></div>' +
      '<div class="card-body card-body--flush"><div id="chart-qq" style="padding:8px"></div></div></div>' +
      '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">In-sample accuracy</div>' +
      '<div class="card-sub">Fit on the data the model was trained on — optimistic by construction</div></div></div>' +
      '<div class="card-body"><div class="kv">' + insampleRows(af.result) + '</div></div></div>' +
      '</div>';

    return h;
  }

  function insampleRows(r) {
    const m = r.inSample;
    if (!m) return '<div class="kv-row"><div class="kv-key">Not available</div><div class="kv-val">—</div></div>';
    const rows = [
      ['Mean error (bias)', CH.fullFormat(m.me)],
      ['Mean absolute error', CH.fullFormat(m.mae)],
      ['Root mean squared error', CH.fullFormat(m.rmse)],
      ['MAPE', m.mape != null ? m.mape.toFixed(2) + '%' : '—'],
      ['sMAPE', m.smape != null ? m.smape.toFixed(2) + '%' : '—'],
      ['MASE', m.mase != null ? m.mase.toFixed(3) : '—'],
      ['AICc', isFinite(r.aicc) ? r.aicc.toFixed(1) : '—'],
      ['BIC', isFinite(r.bic) ? r.bic.toFixed(1) : '—']
    ];
    return rows.map((x) => '<div class="kv-row"><div class="kv-key">' + x[0] + '</div><div class="kv-val">' + esc(x[1]) + '</div></div>').join('');
  }

  function mountDiagnosticsCharts() {
    if (!state.run) return;
    const p = preparedSeries();
    const af = activeForecast();
    const resid = (af.residModel || af.resid).slice(1);
    const labels = p.periods.slice(1).map((q) => q.label);
    const sd = N.sd(resid);

    const rh = $('#chart-resid');
    if (rh) state.charts.push(CH.residualSeries(rh, { values: resid, labels: labels, sd: sd, height: 200 }));

    const ah = $('#chart-resid-acf');
    if (ah) {
      const lags = Math.min(Math.max(p.m >= 2 ? 2 * p.m : 12, 6), Math.max(3, Math.floor(resid.length / 3)));
      const acf = ST.acf(resid, lags);
      state.charts.push(CH.correlogram(ah, {
        values: acf.slice(1), crit: 1.96 / Math.sqrt(resid.length),
        kind: 'Residual autocorrelation', seasonalLag: p.m >= 2 ? p.m : null, height: 200
      }));
    }
    const hh = $('#chart-resid-hist');
    if (hh) state.charts.push(CH.histogram(hh, { values: resid, overlayNormal: true, mean: N.mean(resid), sd: sd, height: 200 }));
    const qh = $('#chart-qq');
    if (qh) state.charts.push(CH.qqPlot(qh, { values: resid, height: 210 }));
  }

  /* ------------------------------------------------------------- data */

  function renderDataTab() {
    const ds = state.dataset;
    const grid = ds.grid;
    let h = '';

    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Table layout</div>' +
      '<div class="card-sub">Detected automatically from ' + esc(state.source || 'the input') +
      '. Override these if a row or column was misread.</div></div></div><div class="card-body">' +
      '<div style="display:flex;gap:18px;flex-wrap:wrap;align-items:flex-end">' +
      '<div class="field" style="margin:0"><div class="field-label">Header row</div>' +
      '<input class="input" id="header-row" type="number" min="1" max="' + grid.length + '" value="' + (ds.detection.headerRow + 1) + '" style="width:110px"></div>' +
      '<div class="field" style="margin:0"><div class="field-label">Label columns</div>' +
      '<input class="input" id="label-cols" type="number" min="1" max="' + Math.max(1, ds.detection.nCols - 3) + '" value="' + ds.detection.labelCols + '" style="width:110px"></div>' +
      '<button class="btn" id="btn-relayout">Apply</button>' +
      '<button class="btn btn--ghost" id="btn-autolayout">Reset to automatic</button>' +
      '</div>' +
      '<div class="field-hint" style="margin-top:12px">' +
      ds.series.length + ' series × ' + ds.periods.length + ' periods · frequency detected as <b>' + esc(ds.freq.name) + '</b>' +
      (ds.detection.reversed ? ' · columns were reversed into chronological order' : '') + '</div>' +
      '</div></div>';

    // preview grid
    const maxRows = Math.min(grid.length, 60), maxCols = Math.min(grid[0].length, 40);
    h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
      '<div class="card-title">Parsed table</div>' +
      '<div class="card-sub">Showing ' + maxRows + ' of ' + grid.length + ' rows and ' + maxCols + ' of ' + grid[0].length + ' columns</div>' +
      '</div></div><div class="card-body card-body--flush"><div class="table-wrap table-scroll"><table class="data"><thead><tr><th></th>';
    for (let c = 0; c < maxCols; c++) h += '<th class="num">' + (c + 1) + '</th>';
    h += '</tr></thead><tbody>';
    for (let r = 0; r < maxRows; r++) {
      const isHeader = r === ds.detection.headerRow;
      h += '<tr' + (isHeader ? ' class="is-winner"' : '') + '><td class="muted num">' + (r + 1) + '</td>';
      for (let c = 0; c < maxCols; c++) {
        const isLabel = c < ds.detection.labelCols;
        const v = grid[r][c];
        h += '<td class="' + (isLabel || isHeader ? '' : 'num') + '"' +
          (isLabel ? ' style="font-weight:560"' : '') + '>' + esc(v === '' ? '' : v) + '</td>';
      }
      h += '</tr>';
    }
    h += '</tbody></table></div></div></div>';

    // the active series
    const p = preparedSeries();
    if (p) {
      h += '<div class="card"><div class="card-head"><div class="card-head-text">' +
        '<div class="card-title">Series used for modelling: ' + esc(p.name) + '</div>' +
        '<div class="card-sub">' + p.values.length + ' periods after trimming blanks' +
        (p.imputed.length ? ', ' + p.imputed.length + ' interpolated' : '') + '</div>' +
        '</div><div class="card-actions"><button class="btn" id="btn-export-series">' + ICON.download + 'CSV</button></div></div>' +
        '<div class="card-body card-body--flush"><div class="table-wrap table-scroll"><table class="data"><thead><tr>' +
        '<th>#</th><th>Period</th><th class="num">Value</th><th class="num">Change</th><th>Note</th></tr></thead><tbody>';
      p.values.forEach(function (v, i) {
        const prev = i > 0 ? p.values[i - 1] : null;
        const chg = prev != null && prev !== 0 ? (v - prev) / Math.abs(prev) : null;
        const isImp = p.imputed.indexOf(i) >= 0;
        const outlier = state.analysis ? state.analysis.outliers.hits.find((o) => o.index === i) : null;
        h += '<tr><td class="muted num">' + (i + 1) + '</td><td>' + esc(p.periods[i].label) + '</td>' +
          '<td class="num">' + CH.fullFormat(v) + '</td>' +
          '<td class="num muted">' + (chg == null ? '—' : INS.pct(chg)) + '</td>' +
          '<td>' + (isImp ? '<span class="badge badge--warn">interpolated</span> ' : '') +
          (outlier ? '<span class="badge badge--' + (outlier.severity === 'extreme' ? 'bad' : 'warn') + '">' + outlier.severity + ' outlier</span>' : '') +
          '</td></tr>';
      });
      h += '</tbody></table></div></div></div>';
    }
    return h;
  }

  /* ---------------------------------------------------------- binding */

  function bindPanel() {
    const fm = $('#btn-forecast-main');
    if (fm) fm.addEventListener('click', runForecast);

    $$('[data-layer]').forEach(function (b) {
      b.addEventListener('click', function () {
        const k = b.getAttribute('data-layer');
        if (k === 'fitted') state.settings.showFitted = !state.settings.showFitted;
        if (k === 'bands') state.settings.showBands = !state.settings.showBands;
        render();
      });
    });

    const ms = $('#model-select');
    if (ms) ms.addEventListener('change', function () { state.activeModelId = this.value; render(); });
    $$('[data-model-row]').forEach(function (tr) {
      tr.addEventListener('click', function () {
        state.activeModelId = tr.getAttribute('data-model-row');
        state.tab = 'forecast';
        render();
      });
    });

    const rl = $('#btn-relayout');
    if (rl) rl.addEventListener('click', function () {
      state.headerRow = Math.max(0, (parseInt($('#header-row').value, 10) || 1) - 1);
      state.labelCols = Math.max(1, parseInt($('#label-cols').value, 10) || 1);
      state.tab = 'data';
      interpretGrid();
    });
    const al = $('#btn-autolayout');
    if (al) al.addEventListener('click', function () {
      state.headerRow = null; state.labelCols = null; state.tab = 'data'; interpretGrid();
    });

    const rc = $('#btn-reconcile');
    if (rc) rc.addEventListener('click', runReconciliation);
    const eh = $('#btn-export-hier');
    if (eh) eh.addEventListener('click', exportHierarchy);

    const ef = $('#btn-export-forecast');
    if (ef) ef.addEventListener('click', exportForecast);
    const ea = $('#btn-export-analysis');
    if (ea) ea.addEventListener('click', exportAnalysis);
    const em = $('#btn-export-models');
    if (em) em.addEventListener('click', exportModels);
    const es = $('#btn-export-series');
    if (es) es.addEventListener('click', exportSeries);
  }

  /* ----------------------------------------------------------- export */

  function csvEscape(v) {
    const s = String(v == null ? '' : v);
    return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  }
  /**
   * Saving a file takes two routes. Opened as a local file the page writes a
   * blob through an anchor; hosted in a viewer that mediates saves, an
   * anchor is inert and the host's save surface is used instead. Either way
   * the toast carries a clipboard fallback, so export is never a dead button.
   */
  let downloadsHandle = null;
  function hostDownloads() {
    if (downloadsHandle) return downloadsHandle;
    downloadsHandle = (global.claude && typeof global.claude.use === 'function')
      ? Promise.resolve(global.claude.use('downloads')).catch(function () { return null; })
      : Promise.resolve(null);
    return downloadsHandle;
  }

  function download(name, rows) {
    const csv = rows.map((r) => r.map(csvEscape).join(',')).join('\n');
    const data = '﻿' + csv;
    const offerCopy = function (message) {
      showToast(message, 'Copy CSV', function (btn) { copyText(csv, btn); });
    };

    hostDownloads().then(function (dl) {
      if (!dl) { anchorDownload(name, data, offerCopy); return; }
      dl.save({ filename: name, data: data })
        .then(function () { showToast('Saved ' + name + '.'); })
        .catch(function (err) {
          const code = err && err.code;
          if (code === 'declined') return;                 // the viewer said no
          if (code === 'extension_not_enabled') {
            // .csv sits in the extended type set and may be switched off;
            // the same bytes as .txt open in a spreadsheet just as well.
            const alt = name.replace(/\.csv$/i, '.txt');
            return dl.save({ filename: alt, data: data })
              .then(function () { showToast('Saved as ' + alt + ' — .csv saving is not enabled here.'); })
              .catch(function (e2) { if (!e2 || e2.code !== 'declined') offerCopy('Could not save the file.'); });
          }
          offerCopy('Could not save the file.');
        });
    }, function () { anchorDownload(name, data, offerCopy); });
  }

  function anchorDownload(name, data, offerCopy) {
    let started = false;
    try {
      const blob = new Blob([data], { type: 'text/csv;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = name; a.rel = 'noopener';
      document.body.appendChild(a); a.click();
      setTimeout(function () { document.body.removeChild(a); URL.revokeObjectURL(url); }, 0);
      started = true;
    } catch (e) { started = false; }
    offerCopy(started ? 'Saved ' + name + '. Blocked by your browser?' : 'Download unavailable here.');
  }

  function copyText(text, btn) {
    function done(okState) {
      if (!btn) return;
      btn.textContent = okState ? 'Copied' : 'Press Ctrl+C';
      btn.disabled = okState;
    }
    if (global.navigator && navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { fallback(); });
    } else fallback();

    function fallback() {
      // execCommand is deprecated but remains the only route when the async
      // clipboard API is unavailable or permission is refused.
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;top:50%;left:50%;width:1px;height:1px;opacity:0';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
      document.body.removeChild(ta);
      done(ok);
    }
  }

  function showToast(message, actionLabel, action) {
    let stack = $('#toast-stack');
    if (!stack) {
      stack = document.createElement('div');
      stack.id = 'toast-stack';
      stack.className = 'toast-stack';
      stack.setAttribute('role', 'status');
      stack.setAttribute('aria-live', 'polite');
      document.body.appendChild(stack);
    }
    const el = document.createElement('div');
    el.className = 'toast';
    el.innerHTML = '<span class="toast-text">' + esc(message) + '</span>';
    if (actionLabel) {
      const btn = document.createElement('button');
      btn.className = 'btn';
      btn.textContent = actionLabel;
      btn.addEventListener('click', function () { action(btn); });
      el.appendChild(btn);
    }
    const close = document.createElement('button');
    close.className = 'btn btn--ghost btn--icon';
    close.setAttribute('aria-label', 'Dismiss');
    close.innerHTML = '&times;';
    close.addEventListener('click', function () { dismiss(); });
    el.appendChild(close);
    stack.appendChild(el);

    let timer = setTimeout(dismiss, 9000);
    el.addEventListener('pointerenter', function () { clearTimeout(timer); });
    el.addEventListener('pointerleave', function () { timer = setTimeout(dismiss, 3000); });
    function dismiss() {
      clearTimeout(timer);
      if (!el.parentNode) return;
      el.classList.add('is-leaving');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 200);
    }
  }
  function slug(s) { return String(s).replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase() || 'series'; }

  function exportForecast() {
    const p = preparedSeries(), af = activeForecast();
    if (!p || !af) return;
    const future = DATA.futurePeriods(p.periods, state.settings.horizon, p.freq);
    const levels = Object.keys(af.forecast.levels).map(Number).sort((a, b) => a - b);
    const rows = [['Period', 'Type', 'Value', 'Fitted'].concat(
      levels.reduce((acc, lv) => acc.concat([lv + '% lower', lv + '% upper']), []))];
    p.values.forEach(function (v, i) {
      rows.push([p.periods[i].label, 'actual', v, af.fitted[i]].concat(levels.reduce((a) => a.concat(['', '']), [])));
    });
    af.forecast.mean.forEach(function (v, i) {
      rows.push([future[i].label, 'forecast', v, ''].concat(
        levels.reduce((acc, lv) => acc.concat([af.forecast.levels[lv].lower[i], af.forecast.levels[lv].upper[i]]), [])));
    });
    rows.push([]);
    rows.push(['Method', af.result.model.name]);
    rows.push(['Specification', af.result.model.spec]);
    if (af.result.model.describeParams) rows.push(['Parameters', af.result.model.describeParams()]);
    if (af.result.cv) rows.push(['Cross-validated MASE', af.result.cv.mase]);
    download(slug(p.name) + '-forecast.csv', rows);
  }

  function exportSeries() {
    const p = preparedSeries();
    if (!p) return;
    const rows = [['Period', 'Value']];
    p.values.forEach((v, i) => rows.push([p.periods[i].label, v]));
    download(slug(p.name) + '-series.csv', rows);
  }

  function exportModels() {
    if (!state.run) return;
    const rows = [['Rank', 'Method', 'Specification', 'Family', 'CV MASE', 'CV RMSSE', 'CV sMAPE', 'CV MAPE', 'AICc', 'BIC', 'In-sample RMSE', 'Parameters', 'Selected']];
    state.run.results.forEach(function (r, i) {
      rows.push([i + 1, r.model.name, r.model.spec, r.group,
        r.cv ? r.cv.mase : '', r.cv ? r.cv.rmsse : '', r.cv && r.cv.smape != null ? r.cv.smape : '',
        r.cv && r.cv.mape != null ? r.cv.mape : '',
        isFinite(r.aicc) ? r.aicc : '', isFinite(r.bic) ? r.bic : '',
        r.inSample ? r.inSample.rmse : '', Math.round(r.k), r === state.run.winner ? 'yes' : '']);
    });
    download(slug(preparedSeries().name) + '-model-comparison.csv', rows);
  }

  function exportAnalysis() {
    const a = state.analysis;
    if (!a) return;
    const rows = [['Forecast Studio — statistical analysis'], ['Series', a.name], ['Observations', a.n],
      ['Frequency', a.freq.name], ['Seasonal period', a.m], []];
    rows.push(['Summary'], [a.headline], []);
    a.sections.forEach(function (sec) {
      rows.push([sec.title]);
      sec.items.forEach((it) => rows.push([it.label, it.value, it.hint || '']));
      rows.push([]);
    });
    rows.push(['Findings']);
    a.findings.forEach((f) => rows.push([f.severity, f.title, f.body]));
    rows.push([]);
    rows.push(['Data quality', a.quality.score + '/100']);
    a.quality.issues.forEach((q) => rows.push([q.severity, q.text]));
    download(slug(a.name) + '-analysis.csv', rows);
  }

  /* ----------------------------------------------------------- sample */

  function buildSample() {
    // A monthly retail-style dataset: trend, seasonality, noise and one shock.
    const rand = N.rng(20260826);
    function g() { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const seasonal = [0.86, 0.82, 0.95, 1.00, 1.04, 1.02, 0.94, 0.92, 1.03, 1.09, 1.24, 1.42];
    const header = ['Region'], rows = {
      'North': { base: 4200, growth: 0.009, noise: 0.045 },
      'South': { base: 3100, growth: 0.014, noise: 0.055 },
      'East': { base: 2450, growth: 0.004, noise: 0.070 },
      'West': { base: 5050, growth: 0.007, noise: 0.040 }
    };
    const nMonths = 60;
    const startYear = 2020;
    for (let i = 0; i < nMonths; i++) {
      header.push(months[i % 12] + ' ' + (startYear + Math.floor(i / 12)));
    }
    const lines = [header.join(',')];
    Object.keys(rows).forEach(function (name) {
      const cfg = rows[name];
      const vals = [name];
      for (let i = 0; i < nMonths; i++) {
        let v = cfg.base * Math.pow(1 + cfg.growth, i) * seasonal[i % 12] * (1 + cfg.noise * g());
        if (name === 'East' && i >= 30) v *= 0.78;   // a step change to find
        vals.push(Math.round(v));
      }
      lines.push(vals.join(','));
    });
    const totals = ['Total'];
    for (let i = 1; i <= nMonths; i++) {
      let s = 0;
      for (let r = 1; r < lines.length; r++) s += +lines[r].split(',')[i];
      totals.push(s);
    }
    lines.push(totals.join(','));
    return lines.join('\n');
  }

  /**
   * A panel of related product lines: one shared seasonal shape carried at
   * different strengths, individual levels, growth rates and noise. This is the
   * shape of data a global model is for — no single line has enough history to
   * pin its own seasonality down, but forty of them together do.
   */
  function buildPanelSample() {
    const rand = N.rng(41723);
    function g() { let u = 0, v = 0; while (u === 0) u = rand(); while (v === 0) v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }
    const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const shape = [0.74, 0.79, 0.96, 1.03, 1.11, 1.19, 0.86, 0.71, 1.06, 1.17, 1.32, 1.12];
    const families = ['Fasteners', 'Bearings', 'Seals', 'Valves', 'Couplings', 'Gaskets', 'Actuators', 'Filters'];
    const nMonths = 42, startYear = 2022, nLines = 40;
    const header = ['Product line'];
    for (let i = 0; i < nMonths; i++) header.push(months[i % 12] + ' ' + (startYear + Math.floor(i / 12)));
    const lines = [header.join(',')];
    for (let k = 0; k < nLines; k++) {
      const name = families[k % families.length] + ' ' + String(100 + k);
      const level = 120 + 3400 * Math.abs(g());
      const growth = -0.002 + 0.010 * rand();
      const amp = 0.55 + 0.85 * rand();          // how strongly this line follows the shared shape
      const noise = 0.05 + 0.06 * rand();
      const row = [name];
      for (let i = 0; i < nMonths; i++) {
        const seas = 1 + (shape[i % 12] - 1) * amp;
        row.push(Math.max(1, Math.round(level * Math.pow(1 + growth, i) * seas * (1 + noise * g()))));
      }
      lines.push(row.join(','));
    }
    return lines.join('\n');
  }

  /* ------------------------------------------------------------- init */

  function init() {
    hostDownloads();   // resolve early; the first export should not wait on it
    initTheme();
    $('#theme-toggle').addEventListener('click', toggleTheme);
    if (global.matchMedia) {
      global.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', function () {
        updateThemeButton(); redrawCharts();
      });
    }
    render();
    // Paste straight into the page
    document.addEventListener('paste', function (e) {
      const active = document.activeElement;
      if (active && (active.tagName === 'TEXTAREA' || active.tagName === 'INPUT')) return;
      const text = (e.clipboardData || global.clipboardData).getData('text');
      if (text && text.trim() && /[\t,;]/.test(text)) {
        e.preventDefault();
        loadGrid(DATA.parseDelimited(text), 'pasted data');
      }
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();

  global.APP = { state: state, render: render };
})(typeof window !== 'undefined' ? window : globalThis);
