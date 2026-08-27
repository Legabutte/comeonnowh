/* ============================================================================
 * Forecast Studio — Diagnostic report
 * Turns the statistical engine's output into a structured, readable analysis:
 * measured facts in tables, and a ranked set of narrative findings written the
 * way an analyst would present them before committing to a forecast.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const N = global.NUM;
  const ST = global.STATS;
  const INS = {};

  /* ------------------------------------------------------------ formatting */

  function fmt(v, opts) {
    opts = opts || {};
    if (v == null || !isFinite(v)) return '—';
    const a = Math.abs(v);
    let d = opts.digits;
    if (d == null) {
      if (a === 0) d = 0;
      else if (a >= 1000) d = 0;
      else if (a >= 100) d = 1;
      else if (a >= 1) d = 2;
      else if (a >= 0.01) d = 3;
      else d = 4;
    }
    const s = v.toFixed(d);
    // thin space thousands separators
    const parts = s.split('.');
    parts[0] = parts[0].replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
    return parts.join('.');
  }
  function pct(v, digits) {
    if (v == null || !isFinite(v)) return '—';
    return (v >= 0 ? '+' : '') + (v * 100).toFixed(digits == null ? 1 : digits) + '%';
  }
  function pval(p) {
    if (p == null || !isFinite(p)) return '—';
    if (p < 0.001) return '< 0.001';
    return p.toFixed(3);
  }
  function plural(n, one, many) { return n === 1 ? one : (many || one + 's'); }

  /** "p < 0.001" or "p = 0.042" — avoids the "p = < 0.001" double symbol. */
  function pstr(p) {
    if (p == null || !isFinite(p)) return 'p = —';
    return p < 0.001 ? 'p < 0.001' : 'p = ' + p.toFixed(3);
  }

  INS.fmt = fmt;
  INS.pct = pct;
  INS.pval = pval;
  INS.pstr = pstr;

  /* ------------------------------------------------------- period labelling */

  function periodLabel(meta, i) {
    if (meta && meta.periods && meta.periods[i]) return meta.periods[i].label;
    return 'period ' + (i + 1);
  }
  function unitWord(freq) {
    if (!freq) return 'period';
    switch (freq.unit) {
      case 'year': return 'year';
      case 'quarter': return 'quarter';
      case 'month': return 'month';
      case 'week': return 'week';
      case 'day': return 'day';
      case 'hour': return 'hour';
      default: return 'period';
    }
  }
  function cycleWord(m, freq) {
    if (!freq) return m + ' periods';
    if (freq.unit === 'month' && m === 12) return 'year';
    if (freq.unit === 'quarter' && m === 4) return 'year';
    if (freq.unit === 'day' && m === 7) return 'week';
    if (freq.unit === 'hour' && m === 24) return 'day';
    if (freq.unit === 'week' && m === 52) return 'year';
    return m + ' periods';
  }
  function seasonName(m, freq, idx) {
    const MON = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
      'August', 'September', 'October', 'November', 'December'];
    const DOW = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
    if (!freq) return 'position ' + (idx + 1);
    if (freq.unit === 'month' && m === 12) return MON[idx % 12];
    if (freq.unit === 'quarter' && m === 4) return 'Q' + ((idx % 4) + 1);
    if (freq.unit === 'day' && m === 7) return DOW[idx % 7];
    if (freq.unit === 'hour' && m === 24) return String(idx % 24).padStart(2, '0') + ':00';
    return 'position ' + (idx + 1);
  }
  INS.seasonName = seasonName;
  INS.cycleWord = cycleWord;
  INS.unitWord = unitWord;

  /**
   * Align the seasonal cycle to the actual calendar so that "position 0" of the
   * cycle maps to the right month/quarter rather than to the first observation.
   */
  function seasonOffset(meta, m) {
    if (!meta || !meta.periods || !meta.periods.length || !meta.freq) return 0;
    const p0 = meta.periods[0];
    if (!p0 || !p0.date) return 0;
    const d = p0.date;
    if (meta.freq.unit === 'month' && m === 12) return d.getUTCMonth();
    if (meta.freq.unit === 'quarter' && m === 4) return Math.floor(d.getUTCMonth() / 3);
    if (meta.freq.unit === 'day' && m === 7) return (d.getUTCDay() + 6) % 7;
    if (meta.freq.unit === 'hour' && m === 24) return d.getUTCHours();
    return 0;
  }
  INS.seasonOffset = seasonOffset;

  /* ----------------------------------------------------------- max drawdown */

  function maxDrawdown(y) {
    let peak = y[0], peakIdx = 0, worst = 0, from = 0, to = 0;
    for (let i = 1; i < y.length; i++) {
      if (y[i] > peak) { peak = y[i]; peakIdx = i; }
      const dd = peak !== 0 ? (y[i] - peak) / Math.abs(peak) : 0;
      if (dd < worst) { worst = dd; from = peakIdx; to = i; }
    }
    return { depth: worst, from: from, to: to };
  }

  /* ------------------------------------------------------------- main entry */

  /**
   * Produce the full diagnostic report for one series.
   * @param {Array<number>} y   the cleaned series
   * @param {number} m          seasonal period (1 = none)
   * @param {Object} meta       { periods, freq, name, imputed }
   */
  INS.analyse = function (y, m, meta) {
    meta = meta || {};
    const freq = meta.freq || { m: m, unit: 'index', name: 'Unlabelled periods' };
    const n = y.length;
    const d = ST.describe(y);
    const unit = unitWord(freq);

    const findings = [];
    const addFinding = (severity, title, body, tag) => findings.push({ severity: severity, title: title, body: body, tag: tag });

    /* ---------------------------------------------------------- trend ---- */
    const tIdx = N.range(0, n).map((i) => [1, i + 1]);
    const trendFit = N.ols(tIdx, y);
    const mk = ST.mannKendall(y);
    const slope = trendFit ? trendFit.beta[1] : null;
    const slopeP = trendFit ? trendFit.p[1] : null;
    const relSlope = slope != null && d.mean !== 0 ? slope / Math.abs(d.mean) : null;

    /* --------------------------------------------------- decomposition ---- */
    const dec = m >= 2 && n >= 2 * m ? ST.stl(y, m) : null;
    const seasonalStrength = dec ? dec.seasonalStrength : 0;
    const trendStrength = dec ? dec.trendStrength : (trendFit ? Math.max(0, trendFit.r2) : 0);
    const offset = seasonOffset(meta, m);

    let seasonalIdx = null, classical = null;
    if (m >= 2 && n >= 2 * m) {
      const useMult = N.min(y) > 0 && d.cv != null && d.cv > 0.1;
      classical = ST.classicalDecompose(y, m, useMult);
      if (classical) {
        seasonalIdx = classical.indices.map(function (v, i) {
          return { pos: i, name: seasonName(m, freq, (i + offset) % m), value: v };
        });
      }
    }

    /* ------------------------------------------------------- correlation -- */
    const maxLag = Math.max(4, Math.min(Math.floor(n / 3), m >= 2 ? 3 * m : 24));
    const acf = ST.acf(y, maxLag);
    const pacf = ST.pacf(y, maxLag);
    const acfCrit = 1.96 / Math.sqrt(n);
    const lb = ST.ljungBox(y, Math.min(Math.max(m, 10), Math.max(2, Math.floor(n / 5))), 0);

    /* --------------------------------------------------------- unit root -- */
    const adf = n >= 14 ? ST.adfTest(y) : null;
    const kpss = n >= 10 ? ST.kpssTest(y, 'level') : null;
    const nd = n >= 12 ? ST.ndiffs(y, 2) : 0;
    const nsd = m >= 2 && n >= 2 * m + 5 ? ST.nsdiffs(y, m, 1) : 0;

    /* ------------------------------------------------------- distribution - */
    const jb = ST.jarqueBera(y);
    const resid = trendFit ? trendFit.resid : y.map((v) => v - d.mean);
    const het = ST.heteroscedasticity(resid);
    const brk = ST.structuralBreak(y);
    const out = ST.outliers(y, m);
    const pattern = ST.demandPattern(y);
    const dd2 = maxDrawdown(y);
    const guerrero = N.min(y) > 0 ? ST.guerrero(y, m) : null;

    /* ==================================================================== *
     * Narrative findings, ordered by how much they matter to a forecaster.
     * ==================================================================== */

    // --- length / adequacy
    const cycles = m >= 2 ? n / m : null;
    if (n < 10) {
      addFinding('risk', 'Very short history',
        'Only ' + n + ' observations are available. Anything beyond a simple trend or level extrapolation ' +
        'will be fitting noise, and prediction intervals should be read as indicative rather than reliable.', 'length');
    } else if (m >= 2 && cycles < 2) {
      addFinding('risk', 'Less than two full ' + plural(1, cycleWord(m, freq)) + 's of history',
        'The data covers ' + cycles.toFixed(1) + ' complete ' + plural(2, cycleWord(m, freq)) + '. A seasonal pattern cannot be ' +
        'estimated from this, so seasonal models are excluded and any repeating shape you can see ' +
        'is being treated as noise or trend.', 'length');
    } else if (m >= 2 && cycles < 3) {
      addFinding('warn', 'Thin seasonal evidence',
        'With ' + cycles.toFixed(1) + ' ' + plural(2, cycleWord(m, freq)) + ' of history, seasonal indices rest on two or three ' +
        'observations each. They are estimated, but treat the seasonal shape as provisional.', 'length');
    }

    // --- trend
    if (slope != null && mk) {
      const dir = slope > 0 ? 'upward' : 'downward';
      const strong = slopeP < 0.01 && mk.p < 0.01;
      const weak = slopeP > 0.10 && mk.p > 0.10;
      if (weak) {
        addFinding('info', 'No reliable trend',
          'Neither the fitted linear trend (slope ' + fmt(slope) + ' per ' + unit + ', ' + pstr(slopeP) + ') nor the ' +
          'non-parametric Mann–Kendall test (' + pstr(mk.p) + ') finds a direction that stands out from the noise. ' +
          'The series is best described as fluctuating around a level of about ' + fmt(d.mean) + '.', 'trend');
      } else {
        addFinding(strong ? 'key' : 'info', (strong ? 'Clear ' : 'Mild ') + dir + ' trend',
          'The series moves ' + fmt(Math.abs(slope)) + ' per ' + unit + ' on average' +
          (relSlope != null ? ' (' + pct(Math.abs(relSlope)) .replace('+', '') + ' of the mean level)' : '') +
          ', with ' + pstr(slopeP) + ' for the linear trend and ' + pstr(mk.p) + ' for Mann–Kendall. ' +
          'The robust Theil–Sen slope is ' + fmt(mk.sensSlope) + ' per ' + unit + '. ' +
          'Over the whole history the level moved from ' + fmt(d.first) + ' to ' + fmt(d.last) +
          (d.totalChangePct != null ? ' (' + pct(d.totalChangePct) + ')' : '') + '.', 'trend');
      }
    }
    if (d.cagr != null && n > 3) {
      addFinding('info', 'Compound growth rate',
        'Measured end to end, the series compounds at ' + pct(d.cagr, 2) + ' per ' + unit + '. ' +
        (d.medianGrowth != null
          ? 'The median period-on-period change is ' + pct(d.medianGrowth, 2) + ', and the mean is ' + pct(d.meanGrowth, 2) +
            (Math.abs(d.meanGrowth - d.medianGrowth) > Math.abs(d.medianGrowth) * 0.5
              ? ' — the gap between them says a few large moves are pulling the average around.' : '.')
          : ''), 'growth');
    }

    // --- seasonality
    if (m >= 2 && dec && !dec.insufficient) {
      const acfSeason = acf[m] != null ? acf[m] : 0;
      if (seasonalStrength >= 0.6) {
        const peak = seasonalIdx ? seasonalIdx.slice().sort((a, b) => b.value - a.value)[0] : null;
        const trough = seasonalIdx ? seasonalIdx.slice().sort((a, b) => a.value - b.value)[0] : null;
        const mult = classical && classical.multiplicative;
        addFinding('key', 'Strong seasonality every ' + cycleWord(m, freq),
          'Seasonal strength is ' + seasonalStrength.toFixed(2) + ' on the 0–1 STL scale, and the autocorrelation at lag ' +
          m + ' is ' + acfSeason.toFixed(2) + '. ' +
          (peak && trough
            ? 'The pattern peaks in ' + peak.name + ' (' + (mult ? '×' + peak.value.toFixed(2) : (peak.value >= 0 ? '+' : '') + fmt(peak.value)) +
              ') and bottoms out in ' + trough.name + ' (' + (mult ? '×' + trough.value.toFixed(2) : (trough.value >= 0 ? '+' : '') + fmt(trough.value)) + '). '
            : '') +
          'A model that ignores this will be systematically wrong in the same ' + plural(2, unit) + ' every ' + cycleWord(m, freq) + '.', 'seasonality');
      } else if (seasonalStrength >= 0.3) {
        addFinding('info', 'Moderate seasonality',
          'Seasonal strength is ' + seasonalStrength.toFixed(2) + ' — a repeating shape is present but it is not the ' +
          'dominant feature. Seasonal and non-seasonal models are both plausible, which is exactly what the ' +
          'out-of-sample comparison is for.', 'seasonality');
      } else {
        addFinding('info', 'Little or no seasonality',
          'Seasonal strength is only ' + seasonalStrength.toFixed(2) + ' and the lag-' + m + ' autocorrelation is ' +
          acfSeason.toFixed(2) + '. Adding seasonal terms would cost degrees of freedom without buying accuracy.', 'seasonality');
      }
    } else if (m < 2) {
      addFinding('info', 'No seasonal frequency to test',
        'The period labels do not imply a repeating cycle (or the frequency is yearly), so the analysis treats the ' +
        'series as non-seasonal. If you know the data has a cycle, set the seasonal period manually.', 'seasonality');
    }

    if (meta.periodSource === 'data' && meta.periodDetection) {
      addFinding('key', 'Repeating cycle of ' + m + ' periods found in the data',
        'The column headers carry no calendar, so the period was recovered from the values themselves: a cycle of ' + m +
        ' explains ' + Math.round(meta.periodDetection.score * 100) + '% of the variation left after the trend is removed, ' +
        'and the autocorrelation at lag ' + m + ' is ' + meta.periodDetection.acf.toFixed(2) + '. Seasonal methods are ' +
        'therefore in the comparison. If you know the real period, set it in the sidebar rather than relying on this.', 'seasonality');
    }

    // --- persistence / stationarity
    if (acf[1] != null) {
      const a1 = acf[1];
      if (Math.abs(a1) > acfCrit) {
        addFinding('info', a1 > 0 ? 'Strong period-to-period persistence' : 'Alternating period-to-period pattern',
          'The lag-1 autocorrelation is ' + a1.toFixed(2) + ' against a ±' + acfCrit.toFixed(2) + ' significance band. ' +
          (a1 > 0.7 ? 'Values carry over heavily from one ' + unit + ' to the next, which is what makes the series forecastable at all. '
            : a1 > 0 ? 'There is useful short-term memory to exploit. '
              : 'Consecutive values tend to move in opposite directions — a sign of over-correction or of an alternating reporting artefact. ') +
          'Ljung–Box on ' + lb.lags + ' lags gives ' + pstr(lb.p) + '.', 'dynamics');
      } else {
        addFinding('warn', 'Little exploitable structure',
          'The lag-1 autocorrelation (' + a1.toFixed(2) + ') sits inside the ±' + acfCrit.toFixed(2) + ' noise band and Ljung–Box ' +
          'returns ' + pstr(lb.p) + '. The series behaves close to independent draws around its level, so no method ' +
          'will beat a simple average by much — expect wide intervals and treat point forecasts with caution.', 'dynamics');
      }
    }
    if (adf && kpss) {
      const adfSays = adf.p > 0.05 ? 'unit root' : 'stationary';
      const kpssSays = kpss.p > 0.05 ? 'stationary' : 'non-stationary';
      const agree = (adfSays === 'stationary' && kpssSays === 'stationary') || (adfSays === 'unit root' && kpssSays === 'non-stationary');
      addFinding(agree ? 'info' : 'warn',
        agree ? (adfSays === 'stationary' ? 'Stationary in level' : 'Needs differencing') : 'Ambiguous stationarity',
        'ADF ' + pstr(adf.p) + (adf.truncated ? ' (at the table limit)' : '') +
        ', KPSS ' + pstr(kpss.p) + (kpss.truncated ? ' (at the table limit)' : '') + '. ' +
        (agree
          ? (adfSays === 'stationary'
            ? 'Both tests point the same way: the series varies around a stable level, so differencing is unnecessary.'
            : 'Both tests agree the level wanders, so ' + nd + ' regular ' + plural(nd, 'difference') +
              (nsd ? ' and ' + nsd + ' seasonal ' + plural(nsd, 'difference') : '') + ' will be applied inside ARIMA.')
          : 'The two tests disagree, which usually means a slow-moving or borderline trend. The automatic order ' +
            'selection uses ' + nd + ' regular ' + plural(nd, 'difference') + (nsd ? ' and ' + nsd + ' seasonal ' + plural(nsd, 'difference') : '') + '.'),
        'stationarity');
    }

    // --- volatility and shape
    if (d.cv != null) {
      const cv = Math.abs(d.cv);
      addFinding(cv > 0.6 ? 'warn' : 'info',
        cv > 0.6 ? 'High relative variability' : cv > 0.25 ? 'Moderate variability' : 'Low variability',
        'The coefficient of variation is ' + (cv * 100).toFixed(1) + '% (σ = ' + fmt(d.sd) + ' against a mean of ' + fmt(d.mean) + '). ' +
        (cv > 0.6
          ? 'That much dispersion puts a floor under forecast error no matter which method wins.'
          : 'Dispersion is contained, which is favourable for forecast accuracy.') +
        ' The observed range runs from ' + fmt(d.min) + ' (' + periodLabel(meta, d.argmin) + ') to ' +
        fmt(d.max) + ' (' + periodLabel(meta, d.argmax) + ').', 'variability');
    }
    if (het && het.p < 0.05) {
      addFinding('warn', het.increasing ? 'Variance grows over time' : 'Variance shrinks over time',
        'A Breusch–Pagan style test on the detrended residuals returns ' + pstr(het.p) + ', so the spread is ' +
        (het.increasing ? 'widening' : 'narrowing') + ' as the series progresses. ' +
        (guerrero && het.increasing
          ? 'A variance-stabilising transform (Box–Cox λ ≈ ' + guerrero.lambda.toFixed(2) + ') would even this out; the "Auto" transform setting will apply one.'
          : 'Prediction intervals built on a constant-variance assumption will be the wrong width at one end of the sample.'), 'variance');
    }
    if (jb && jb.p < 0.05) {
      addFinding('info', 'Non-normal distribution',
        'Jarque–Bera returns ' + pstr(jb.p) + ' (skewness ' + jb.skew.toFixed(2) + ', excess kurtosis ' + jb.kurt.toFixed(2) + '). ' +
        (Math.abs(jb.skew) > 0.8 ? 'The ' + (jb.skew > 0 ? 'right' : 'left') + ' tail is the long one. ' : '') +
        (jb.kurt > 1.5 ? 'Fat tails mean occasional large surprises are normal for this series. ' : '') +
        'Interval widths from Gaussian formulas will be approximate; the simulated intervals used for exponential ' +
        'smoothing resample the actual residuals and handle this better.', 'distribution');
    }

    // --- anomalies
    if (out.hits.length) {
      const extreme = out.hits.filter((h) => h.severity === 'extreme');
      const list = out.hits.slice(0, 5).map((h) => periodLabel(meta, h.index) + ' (' + fmt(h.value) + ')').join(', ');
      addFinding(extreme.length ? 'warn' : 'info',
        out.hits.length + ' unusual ' + plural(out.hits.length, 'observation'),
        'Screening the ' + out.source + ' with a robust MAD rule flags: ' + list +
        (out.hits.length > 5 ? ' and ' + (out.hits.length - 5) + ' more' : '') + '. ' +
        (extreme.length
          ? extreme.length + ' of these ' + (extreme.length === 1 ? 'is' : 'are') + ' extreme (beyond 3.5 robust standard ' +
            'deviations). Check whether they are real events or data errors — a single bad cell can drag a forecast a long way.'
          : out.hits.length === 1
            ? 'It is mild and is unlikely to distort the fit materially.'
            : 'These are mild and are unlikely to distort the fit materially.'), 'outliers');
    } else {
      addFinding('good', 'No outliers detected',
        'A robust MAD screen of the ' + out.source + ' finds nothing beyond the usual noise band. The history is clean.', 'outliers');
    }

    if (brk && brk.significant) {
      addFinding('warn', 'Structural break around ' + periodLabel(meta, brk.index),
        'A supremum-Chow scan peaks at ' + periodLabel(meta, brk.index) + ' with F = ' + brk.F.toFixed(1) + ', which is well past the ' +
        'conventional threshold. The behaviour before and after that point differs enough that fitting one model to the ' +
        'whole span may be misleading. If the break reflects a permanent change — a repricing, a new market, a definition ' +
        'change — the forecast will be more accurate if you keep only the post-break data.', 'break');
    }

    if (dd2.depth < -0.2) {
      addFinding('info', 'Largest peak-to-trough fall of ' + (Math.abs(dd2.depth) * 100).toFixed(1) + '%',
        'The series fell ' + (Math.abs(dd2.depth) * 100).toFixed(1) + '% from its peak at ' + periodLabel(meta, dd2.from) + ' to ' +
        periodLabel(meta, dd2.to) + '. Worth knowing when judging whether the interval widths look plausible.', 'drawdown');
    }

    // --- intermittency
    if (pattern.intermittent) {
      addFinding('key', 'Intermittent demand pattern (' + pattern.pattern + ')',
        Math.round(pattern.zeroShare * 100) + '% of ' + plural(2, unit) + ' are zero. The average interval between non-zero ' +
        'values is ' + pattern.adi.toFixed(2) + ' ' + plural(2, unit) + ' and the squared coefficient of variation of the non-zero ' +
        'sizes is ' + pattern.cv2.toFixed(2) + ', which is the "' + pattern.pattern + '" quadrant of the Syntetos–Boylan scheme. ' +
        'Ordinary smoothing and ARIMA are the wrong tools here; Croston, SBA and TSB are included in the comparison and ' +
        'forecast an expected rate per ' + unit + ' rather than a specific value.', 'intermittent');
    }

    // --- transformation advice
    if (guerrero && (guerrero.lambda < 0.6 || guerrero.lambda > 1.4) && !pattern.intermittent) {
      addFinding('info', 'A variance-stabilising transform is worth applying',
        "Guerrero's method suggests a Box–Cox λ of " + guerrero.lambda.toFixed(2) +
        (Math.abs(guerrero.lambda) < 0.15 ? ' — effectively a log transform, i.e. the series is better described in percentage terms than in absolute ones.'
          : '. ') +
        ' Set the transform control to "Automatic" to have models fitted on the transformed scale and forecasts mapped back.', 'transform');
    }

    /* -------------------------------------------------------- data quality */
    const qIssues = [];
    if (meta.imputed && meta.imputed.length) {
      qIssues.push({ severity: 'warn', text: meta.imputed.length + ' missing ' + plural(meta.imputed.length, 'value') + ' filled by linear interpolation' });
    }
    if (meta.trimmed) qIssues.push({ severity: 'info', text: meta.trimmed + ' leading/trailing blank ' + plural(meta.trimmed, 'period') + ' trimmed' });
    if (d.zeros) qIssues.push({ severity: pattern.intermittent ? 'info' : 'warn', text: d.zeros + ' zero ' + plural(d.zeros, 'value') });
    if (d.negatives) qIssues.push({ severity: 'info', text: d.negatives + ' negative ' + plural(d.negatives, 'value') + ' — forecasts are not floored at zero' });
    if (out.hits.filter((h) => h.severity === 'extreme').length) {
      qIssues.push({ severity: 'warn', text: out.hits.filter((h) => h.severity === 'extreme').length + ' extreme outliers' });
    }
    if (n < 20) qIssues.push({ severity: n < 12 ? 'warn' : 'info', text: 'Short history (' + n + ' observations)' });
    // Duplicate-value runs often signal a copy-paste or carry-forward error.
    let longestRun = 1, run = 1;
    for (let i = 1; i < n; i++) { if (y[i] === y[i - 1]) { run++; longestRun = Math.max(longestRun, run); } else run = 1; }
    if (longestRun >= Math.max(4, Math.ceil(n * 0.15)) && !pattern.intermittent) {
      qIssues.push({ severity: 'warn', text: longestRun + ' identical consecutive values — check for carried-forward entries' });
      addFinding('warn', 'A run of ' + longestRun + ' identical values',
        'The same number repeats ' + longestRun + ' times in a row. That is unusual in genuine measurements and often means a ' +
        'value was carried forward, or a placeholder was used where data was missing.', 'quality');
    }

    let score = 100;
    qIssues.forEach(function (q) { score -= q.severity === 'warn' ? 12 : 4; });
    if (n < 12) score -= 15;
    score = Math.max(0, Math.min(100, score));
    if (!qIssues.length) qIssues.push({ severity: 'good', text: 'No data quality issues detected' });

    /* ------------------------------------------------------ forecastability */
    let forecastability, fcNote;
    const a1abs = Math.abs(acf[1] || 0);
    const signal = Math.max(trendStrength, seasonalStrength, a1abs);
    if (pattern.intermittent) {
      forecastability = 'Rate-based';
      fcNote = 'Individual periods are essentially unpredictable; what can be forecast is the average rate of demand.';
    } else if (signal > 0.75) {
      forecastability = 'High';
      fcNote = 'Strong, repeatable structure. Expect the winning model to beat a naïve benchmark comfortably.';
    } else if (signal > 0.45) {
      forecastability = 'Moderate';
      fcNote = 'Real structure is present alongside substantial noise. Point forecasts are useful; respect the intervals.';
    } else if (signal > 0.2) {
      forecastability = 'Limited';
      fcNote = 'Only weak structure. A simple method is likely to win, and the intervals will be wide relative to the level.';
    } else {
      forecastability = 'Low';
      fcNote = 'The series is close to unpredictable noise around its level. Use the interval, not the point forecast.';
    }

    /* -------------------------------------------------------------- tables */
    const spanText = (meta.periods && meta.periods.length)
      ? periodLabel(meta, 0) + ' → ' + periodLabel(meta, n - 1)
      : n + ' periods';

    const sections = [
      {
        id: 'overview', title: 'Overview',
        items: [
          { label: 'Observations', value: String(n) },
          { label: 'Span', value: spanText },
          { label: 'Frequency', value: freq.name + (m >= 2 ? ' (cycle of ' + m + ')' : '') },
          { label: 'Forecastability', value: forecastability, hint: fcNote },
          { label: 'Data quality', value: score + ' / 100' }
        ]
      },
      {
        id: 'level', title: 'Level and spread',
        items: [
          { label: 'Mean', value: fmt(d.mean) },
          { label: 'Median', value: fmt(d.median) },
          { label: 'Std. deviation', value: fmt(d.sd) },
          { label: 'Coef. of variation', value: d.cv != null ? (d.cv * 100).toFixed(1) + '%' : '—' },
          { label: 'Minimum', value: fmt(d.min), hint: periodLabel(meta, d.argmin) },
          { label: 'Maximum', value: fmt(d.max), hint: periodLabel(meta, d.argmax) },
          { label: 'Q1 / Q3', value: fmt(d.q1) + ' / ' + fmt(d.q3) },
          { label: 'IQR', value: fmt(d.iqr) },
          { label: 'Skewness', value: d.skew != null ? d.skew.toFixed(2) : '—' },
          { label: 'Excess kurtosis', value: d.kurt != null ? d.kurt.toFixed(2) : '—' },
          { label: 'Sum', value: fmt(d.sum) }
        ]
      },
      {
        id: 'trend', title: 'Trend and growth',
        items: [
          { label: 'First → last', value: fmt(d.first) + ' → ' + fmt(d.last) },
          { label: 'Total change', value: fmt(d.totalChange) + (d.totalChangePct != null ? ' (' + pct(d.totalChangePct) + ')' : '') },
          { label: 'Linear slope', value: slope != null ? fmt(slope) + ' / ' + unit : '—', hint: pstr(slopeP) },
          { label: 'Theil–Sen slope', value: mk ? fmt(mk.sensSlope) + ' / ' + unit : '—', hint: 'robust to outliers' },
          { label: 'Mann–Kendall', value: mk ? 'z = ' + mk.z.toFixed(2) : '—', hint: mk ? pstr(mk.p) : '' },
          { label: 'CAGR', value: d.cagr != null ? pct(d.cagr, 2) + ' / ' + unit : '—' },
          { label: 'Median growth', value: d.medianGrowth != null ? pct(d.medianGrowth, 2) : '—' },
          { label: 'Growth volatility', value: d.growthVol != null ? (d.growthVol * 100).toFixed(1) + ' pp' : '—' },
          { label: 'Trend strength', value: trendStrength.toFixed(2), hint: 'STL scale, 0–1' },
          { label: 'R² of linear fit', value: trendFit ? trendFit.r2.toFixed(3) : '—' }
        ]
      },
      {
        id: 'dynamics', title: 'Dynamics and stationarity',
        items: [
          { label: 'ACF lag 1', value: acf[1] != null ? acf[1].toFixed(3) : '—', hint: '95% band ±' + acfCrit.toFixed(3) },
          { label: 'ACF lag ' + (m >= 2 ? m : 2), value: acf[m >= 2 ? m : 2] != null ? acf[m >= 2 ? m : 2].toFixed(3) : '—' },
          { label: 'PACF lag 1', value: pacf[0] != null ? pacf[0].toFixed(3) : '—' },
          { label: 'Ljung–Box', value: 'Q = ' + lb.statistic.toFixed(1), hint: lb.lags + ' lags, ' + pstr(lb.p) },
          { label: 'ADF (unit root)', value: adf ? adf.statistic.toFixed(2) : '—', hint: adf ? 'p ' + (adf.truncated ? (adf.truncated === 'lower' ? '< 0.01' : '> 0.99') : '= ' + pval(adf.p)) : 'needs ≥ 14 points' },
          { label: 'KPSS (stationarity)', value: kpss ? kpss.statistic.toFixed(3) : '—', hint: kpss ? 'p ' + (kpss.truncated === 'lower' ? '< 0.01' : kpss.truncated === 'upper' ? '> 0.10' : '= ' + pval(kpss.p)) : '' },
          { label: 'Differences needed', value: String(nd) + (nsd ? ' + ' + nsd + ' seasonal' : '') },
          { label: 'Heteroscedasticity', value: het ? pstr(het.p) : '—', hint: het ? (het.p < 0.05 ? (het.increasing ? 'variance rising' : 'variance falling') : 'constant variance') : '' },
          { label: 'Jarque–Bera', value: jb ? jb.statistic.toFixed(2) : '—', hint: jb ? pstr(jb.p) : '' }
        ]
      }
    ];

    if (m >= 2 && dec && !dec.insufficient) {
      const seasonItems = [
        { label: 'Seasonal strength', value: seasonalStrength.toFixed(3), hint: '0 = none, 1 = dominant' },
        { label: 'Cycle length', value: m + ' ' + plural(m, unit) },
        { label: 'Complete cycles', value: (n / m).toFixed(1) },
        { label: 'ACF at lag ' + m, value: acf[m] != null ? acf[m].toFixed(3) : '—' },
        { label: 'Seasonal differences', value: String(nsd) },
        { label: 'Decomposition', value: classical && classical.multiplicative ? 'Multiplicative' : 'Additive' }
      ];
      sections.push({ id: 'seasonality', title: 'Seasonality', items: seasonItems, seasonalIndices: seasonalIdx, multiplicative: classical && classical.multiplicative });
    }

    if (pattern.intermittent) {
      sections.push({
        id: 'intermittent', title: 'Demand pattern',
        items: [
          { label: 'Classification', value: pattern.pattern.charAt(0).toUpperCase() + pattern.pattern.slice(1) },
          { label: 'Zero periods', value: pattern.zeros + ' of ' + n + ' (' + Math.round(pattern.zeroShare * 100) + '%)' },
          { label: 'Avg. demand interval', value: pattern.adi.toFixed(2), hint: 'ADI' },
          { label: 'CV² of non-zero sizes', value: pattern.cv2.toFixed(2) }
        ]
      });
    }

    /* ------------------------------------------------------------ headline */
    const bits = [];
    bits.push('This is a ' + freq.name.toLowerCase() + ' series of ' + n + ' observations' +
      (meta.periods && meta.periods.length ? ' running from ' + periodLabel(meta, 0) + ' to ' + periodLabel(meta, n - 1) : '') +
      ', averaging ' + fmt(d.mean) + ' with a coefficient of variation of ' +
      (d.cv != null ? (Math.abs(d.cv) * 100).toFixed(0) + '%' : 'n/a') + '.');
    if (slope != null && slopeP != null && slopeP < 0.10) {
      bits.push('It trends ' + (slope > 0 ? 'upward' : 'downward') + ' by about ' + fmt(Math.abs(slope)) + ' per ' + unit +
        ', a total move of ' + (d.totalChangePct != null ? pct(d.totalChangePct) : fmt(d.totalChange)) + ' across the history.');
    } else {
      bits.push('It shows no statistically reliable trend, fluctuating around its mean instead.');
    }
    if (m >= 2 && seasonalStrength >= 0.45) {
      const peak = seasonalIdx ? seasonalIdx.slice().sort((a, b) => b.value - a.value)[0] : null;
      bits.push('A repeating ' + cycleWord(m, freq) + ' pattern is present (strength ' + seasonalStrength.toFixed(2) + ')' +
        (peak ? ', peaking in ' + peak.name : '') + '.');
    } else if (m >= 2) {
      bits.push('Seasonality is weak or absent (strength ' + seasonalStrength.toFixed(2) + ').');
    }
    if (pattern.intermittent) bits.push('Demand is intermittent, so the forecast is an expected rate rather than a period-by-period value.');
    if (out.hits.filter((h) => h.severity === 'extreme').length) {
      bits.push('Watch the ' + out.hits.filter((h) => h.severity === 'extreme').length + ' extreme observations flagged below before trusting the fit.');
    }
    bits.push('Forecastability is rated ' + forecastability.toLowerCase() + ': ' + fcNote.charAt(0).toLowerCase() + fcNote.slice(1));

    // Order findings by importance
    const SEV_ORDER = { key: 0, risk: 1, warn: 2, info: 3, good: 4 };
    // `|| 9` would be wrong here: the highest priority is 0, which is falsy,
    // and would sink the most important findings to the bottom of the list.
    const rank = (sev) => (SEV_ORDER[sev] != null ? SEV_ORDER[sev] : 9);
    findings.sort((a, b) => rank(a.severity) - rank(b.severity));

    return {
      name: meta.name || 'Series',
      n: n, m: m, freq: freq,
      headline: bits.join(' '),
      findings: findings,
      sections: sections,
      quality: { score: score, issues: qIssues },
      forecastability: { rating: forecastability, note: fcNote, signal: signal },
      describe: d,
      decomposition: dec,
      classical: classical,
      seasonalIndices: seasonalIdx,
      acf: acf, pacf: pacf, acfCrit: acfCrit,
      tests: { adf: adf, kpss: kpss, ljungBox: lb, jarqueBera: jb, mannKendall: mk, heteroscedasticity: het, structuralBreak: brk },
      outliers: out,
      pattern: pattern,
      trendFit: trendFit,
      drawdown: dd2,
      guerrero: guerrero,
      diffs: { d: nd, D: nsd }
    };
  };

  /* --------------------------------------------- residual diagnostics ---- */

  /**
   * Post-fit residual checks for the selected model — the second half of a
   * professional workflow, after the model has been chosen.
   */
  INS.residualReport = function (resid, m, k) {
    const clean = resid.filter((v) => isFinite(v));
    const n = clean.length;
    if (n < 8) return null;
    const lags = Math.min(Math.max(m >= 2 ? 2 * m : 10, 5), Math.max(3, Math.floor(n / 5)));
    const lb = ST.ljungBox(clean, lags, k || 0);
    const jb = ST.jarqueBera(clean);
    const mean = N.mean(clean);
    const sd = N.sd(clean);
    const tStat = sd > 0 ? mean / (sd / Math.sqrt(n)) : 0;
    const biasP = N.tPvalue2(tStat, n - 1);
    const het = ST.heteroscedasticity(clean);
    const acf = ST.acf(clean, Math.min(lags, n - 2));
    const crit = 1.96 / Math.sqrt(n);
    const breaches = [];
    for (let i = 1; i < acf.length; i++) if (Math.abs(acf[i]) > crit) breaches.push(i);

    const verdicts = [];
    if (lb.p > 0.05) verdicts.push({ ok: true, text: 'Residuals show no significant autocorrelation (Ljung–Box ' + pstr(lb.p) + ' on ' + lb.lags + ' lags). The model has extracted the available structure.' });
    else verdicts.push({ ok: false, text: 'Residuals are still autocorrelated (Ljung–Box ' + pstr(lb.p) + '), with lag' + (breaches.length === 1 ? ' ' : 's ') + breaches.slice(0, 5).join(', ') + ' outside the noise band. Some predictable structure remains unmodelled, so the intervals are likely too narrow.' });

    if (biasP > 0.05) verdicts.push({ ok: true, text: 'Residuals are centred on zero (mean ' + fmt(mean) + ', ' + pstr(biasP) + ') — the forecast is unbiased in sample.' });
    else verdicts.push({ ok: false, text: 'Residuals have a non-zero mean of ' + fmt(mean) + ' (' + pstr(biasP) + '), so the model is systematically ' + (mean > 0 ? 'under' : 'over') + '-forecasting.' });

    if (jb && jb.p > 0.05) verdicts.push({ ok: true, text: 'Residuals are consistent with normality (Jarque–Bera ' + pstr(jb.p) + '), which supports the stated interval widths.' });
    else if (jb) verdicts.push({ ok: false, text: 'Residuals depart from normality (Jarque–Bera ' + pstr(jb.p) + ', skewness ' + jb.skew.toFixed(2) + ', excess kurtosis ' + jb.kurt.toFixed(2) + '). Interval widths are approximate, particularly in the tails.' });

    if (het) {
      if (het.p > 0.05) verdicts.push({ ok: true, text: 'Residual variance is stable over time (' + pstr(het.p) + ').' });
      else verdicts.push({ ok: false, text: 'Residual variance is ' + (het.increasing ? 'increasing' : 'decreasing') + ' over time (' + pstr(het.p) + '); consider a variance-stabilising transform.' });
    }

    return {
      n: n, mean: mean, sd: sd, acf: acf, acfCrit: crit,
      ljungBox: lb, jarqueBera: jb, bias: { mean: mean, p: biasP }, heteroscedasticity: het,
      verdicts: verdicts,
      passed: verdicts.filter((v) => v.ok).length,
      total: verdicts.length
    };
  };

  global.INSIGHTS = INS;
})(typeof window !== 'undefined' ? window : globalThis);
