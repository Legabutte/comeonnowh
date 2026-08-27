/* ============================================================================
 * Forecast Studio — Data ingestion
 * Delimited-text parsing, tolerant number coercion, automatic detection of a
 * horizontally-laid-out table (periods across columns, one series per row),
 * period-label interpretation and seasonal-frequency inference.
 * ==========================================================================*/
(function (global) {
  'use strict';

  const DATA = {};

  /* --------------------------------------------------------- text parsing */

  /** Sniff the most likely delimiter of a delimited-text block. */
  DATA.sniffDelimiter = function (text) {
    const lines = text.split(/\r?\n/).filter((l) => l.trim().length).slice(0, 40);
    if (!lines.length) return ',';
    const cands = ['\t', ';', ',', '|'];
    let best = ',', bestScore = -1;
    cands.forEach(function (d) {
      const counts = lines.map(function (l) {
        // Count delimiters outside of double quotes.
        let n = 0, q = false;
        for (let i = 0; i < l.length; i++) {
          const c = l[i];
          if (c === '"') q = !q;
          else if (c === d && !q) n++;
        }
        return n;
      });
      const nonZero = counts.filter((c) => c > 0).length;
      if (!nonZero) return;
      const mean = counts.reduce((a, b) => a + b, 0) / counts.length;
      const varc = counts.reduce((a, b) => a + (b - mean) * (b - mean), 0) / counts.length;
      // Prefer many, consistently-repeated separators.
      const score = mean * (nonZero / lines.length) - varc;
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best;
  };

  /** RFC4180-ish delimited parser with quote handling. */
  DATA.parseDelimited = function (text, delim) {
    delim = delim || DATA.sniffDelimiter(text);
    const rows = [];
    let row = [], field = '', inQuotes = false;
    const src = text.replace(/\r\n?/g, '\n');
    for (let i = 0; i < src.length; i++) {
      const c = src[i];
      if (inQuotes) {
        if (c === '"') {
          if (src[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += c;
      } else if (c === '"') {
        inQuotes = true;
      } else if (c === delim) {
        row.push(field); field = '';
      } else if (c === '\n') {
        row.push(field); rows.push(row); row = []; field = '';
      } else field += c;
    }
    row.push(field);
    if (row.length > 1 || row[0].trim() !== '') rows.push(row);
    return rows.map((r) => r.map((v) => (typeof v === 'string' ? v.trim() : v)));
  };

  /* ------------------------------------------------------- number coercion */

  const NA_TOKENS = new Set(['', '-', '--', '.', 'n/a', 'na', 'nan', 'null', 'nil', 'none', '#n/a', '#value!', '#div/0!', '#ref!', 'missing', 'x']);

  /**
   * Coerce a spreadsheet cell into a number, tolerating currency symbols,
   * thousands separators (both conventions), accounting negatives and percents.
   * Returns null when the cell carries no numeric information.
   */
  DATA.toNumber = function (v, decimalMark) {
    if (v == null) return null;
    if (typeof v === 'number') return isFinite(v) ? v : null;
    let s = String(v).trim();
    if (!s) return null;
    if (NA_TOKENS.has(s.toLowerCase())) return null;

    let sign = 1;
    // Strip currency marks and ISO codes, but nothing else. The old behaviour
    // deleted every non-digit character, which turned the label "FY15 Q1" into
    // 151 and "Q3 2021" into 32021 — letting text headers pass as data.
    s = s.replace(/[$€£¥₺₹₽₩¤]/g, '')
      .replace(/(?:^|\s)(?:usd|eur|gbp|jpy|try|chf|cny|sek|nok|dkk|pln|cad|aud|rub|inr|brl|mxn|krw)(?:\s|$)/gi, ' ')
      .trim();
    // Accounting-style negatives
    if (/^\(.*\)$/.test(s)) { sign = -1; s = s.slice(1, -1).trim(); }
    const percent = /%\s*$/.test(s);
    if (percent) s = s.replace(/%\s*$/, '').trim();
    if (/^[-+]/.test(s)) { if (s[0] === '-') sign = -sign; s = s.slice(1).trim(); }
    if (/^[.,]\d/.test(s)) s = '0' + s;
    // Whatever is left has to read as a number end to end: digits, grouping
    // marks and an optional exponent, and nothing else.
    if (!/^\d[\d.,\s  '’]*(?:[eE][-+]?\d+)?$/.test(s)) return null;
    s = s.replace(/[\s  '’]/g, '');
    if (!s || !/\d/.test(s)) return null;

    const hasDot = s.indexOf('.') >= 0, hasComma = s.indexOf(',') >= 0;
    if (hasDot && hasComma) {
      // Whichever appears last is the decimal mark.
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) s = s.replace(/\./g, '').replace(',', '.');
      else s = s.replace(/,/g, '');
    } else if (hasComma) {
      const parts = s.split(',');
      const groupShaped = parts.length > 1 && parts.slice(1).every((p) => /^\d{3}$/.test(p)) && /^\d{1,3}$/.test(parts[0]);
      // "1,200" is grouping or decimal depending on convention; where the table
      // as a whole has told us which, trust that over the shape of one cell.
      const grouped = parts.length > 2 ? true
        : groupShaped ? (decimalMark ? decimalMark === '.' : true)
          : false;
      if (grouped) s = s.replace(/,/g, '');
      else s = s.replace(/,/g, '.');
    } else if (hasDot) {
      const parts = s.split('.');
      const groupShaped = parts.length > 1 && parts.slice(1).every((p) => /^\d{3}$/.test(p)) && /^\d{1,3}$/.test(parts[0]);
      const grouped = parts.length > 2 ? groupShaped
        : groupShaped ? (decimalMark ? decimalMark === ',' : false)
          : false;
      if (grouped) s = s.replace(/\./g, '');
    }
    const n = parseFloat(s);
    if (!isFinite(n)) return null;
    return sign * n * (percent ? 0.01 : 1);
  };


  /**
   * Infer whether the table writes decimals with "." or ",", using only the
   * cells that say so unambiguously. Values like "1.200" are ambiguous on their
   * own; the rest of the table usually is not.
   * @returns {'.'|','|null}
   */
  DATA.detectDecimalMark = function (cells) {
    let dot = 0, comma = 0;
    for (let i = 0; i < cells.length; i++) {
      const v = cells[i];
      if (typeof v === 'number' || v == null) continue;
      const t = String(v).trim();
      if (!/\d/.test(t)) continue;
      const hasDot = t.indexOf('.') >= 0, hasComma = t.indexOf(',') >= 0;
      if (hasDot && hasComma) {
        // The later mark is the decimal one.
        if (t.lastIndexOf(',') > t.lastIndexOf('.')) comma++; else dot++;
      } else if (hasComma) {
        if (/,\d{1,2}$/.test(t) || /,\d{4,}$/.test(t)) comma++;      // "1,5" / "1,2345"
        else if ((t.match(/,/g) || []).length > 1) dot++;              // "1,234,567"
      } else if (hasDot) {
        if (/\.\d{1,2}$/.test(t) || /\.\d{4,}$/.test(t)) dot++;
        else if ((t.match(/\./g) || []).length > 1) comma++;           // "1.234.567"
      }
    }
    if (dot === comma) return null;
    return dot > comma ? '.' : ',';
  };

  DATA.isNumericCell = function (v, d) { return DATA.toNumber(v, d) !== null; };
  DATA.isBlank = function (v) { return v == null || String(v).trim() === ''; };

  /* -------------------------------------------------------- period labels */

  const MONTHS = {
    jan: 0, january: 0, feb: 1, february: 1, mar: 2, march: 2, apr: 3, april: 3,
    may: 4, jun: 5, june: 5, jul: 6, july: 6, aug: 7, august: 7, sep: 8, sept: 8,
    september: 8, oct: 9, october: 9, nov: 10, november: 10, dec: 11, december: 11,
    // A few common non-English abbreviations seen in exported workbooks.
    oca: 0, sub: 1, nis: 3, haz: 5, tem: 6, agu: 7, eyl: 8, eki: 9, kas: 10, ara: 11,
    ene: 0, abr: 3, ago: 7, dic: 11, mai: 4, okt: 9, dez: 11, mrz: 2, mai_: 4
  };

  function mkPeriod(kind, date, label, extra) {
    return Object.assign({ kind: kind, date: date, label: label }, extra || {});
  }

  /**
   * Interpret a column header as a time period.
   * Returns null when the header carries no temporal meaning.
   */
  DATA.parsePeriod = function (raw) {
    if (DATA.isBlank(raw)) return null;
    if (raw instanceof Date) return mkPeriod('day', raw, raw.toISOString().slice(0, 10));
    const s = String(raw).trim();
    const low = s.toLowerCase().replace(/\s+/g, ' ');
    let m;

    // ISO datetime / date
    if ((m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(s))) {
      const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] || 0), +(m[5] || 0), +(m[6] || 0)));
      return mkPeriod(m[4] != null ? 'hour' : 'day', d, s);
    }
    // ISO week: 2020-W05 / 2020W05
    if ((m = /^(\d{4})[-\s]?W(\d{1,2})$/i.exec(s))) {
      const d = isoWeekToDate(+m[1], +m[2]);
      return mkPeriod('week', d, s);
    }
    if ((m = /^W(\d{1,2})[-\s\/]?(\d{4})$/i.exec(s))) {
      return mkPeriod('week', isoWeekToDate(+m[2], +m[1]), s);
    }
    // Fiscal-year quarters: FY18 Q1, FY2018Q1, Q1 FY18. The FY marker is what
    // separates these from the plain quarter forms, so they are tried first.
    let fq = /^fy\s*(\d{2,4})[\s\-\/]*q([1-4])$/i.exec(low);
    if (!fq) {
      const r = /^q([1-4])[\s\-\/]*fy\s*(\d{2,4})$/i.exec(low);
      if (r) fq = [r[0], r[2], r[1]];
    }
    if (fq) {
      let fy = +fq[1]; const fqn = +fq[2];
      if (fy < 100) fy += fy < 70 ? 2000 : 1900;
      return mkPeriod('quarter', new Date(Date.UTC(fy, (fqn - 1) * 3, 1)), s, { year: fy, q: fqn, fiscal: true });
    }
    // Half-years: H1 2020 / 2020 H1 / 1H20
    if ((m = /^(?:h([12])[-\s\/]?(\d{2,4})|(\d{4})[-\s\/]?h([12])|([12])h(\d{2,4}))$/i.exec(low.replace(/\s/g, '')))) {
      const half = +(m[1] || m[4] || m[5]);
      let hy = +(m[2] || m[3] || m[6]);
      if (hy < 100) hy += hy < 70 ? 2000 : 1900;
      return mkPeriod('half', new Date(Date.UTC(hy, (half - 1) * 6, 1)), s, { year: hy, half: half });
    }
    // Quarter: Q1 2020 / 2020 Q1 / 2020Q1 / 1Q20
    if ((m = /^(?:q([1-4])[-\s\/]?(\d{2,4})|(\d{4})[-\s\/]?q([1-4])|([1-4])q(\d{2,4}))$/i.exec(low.replace(/\s/g, '')))) {
      const q = +(m[1] || m[4] || m[5]);
      let y = +(m[2] || m[3] || m[6]);
      if (y < 100) y += y < 70 ? 2000 : 1900;
      return mkPeriod('quarter', new Date(Date.UTC(y, (q - 1) * 3, 1)), s, { year: y, q: q });
    }
    // Month-year: Jan 2020, Jan-20, January 2020, 2020-01, 01/2020, 2020/1
    if ((m = /^([a-zçğıöşü]{3,12})[-\s\.\/]?(\d{2,4})$/i.exec(low))) {
      const mi = MONTHS[m[1]];
      if (mi != null) {
        let y = +m[2]; if (y < 100) y += y < 70 ? 2000 : 1900;
        return mkPeriod('month', new Date(Date.UTC(y, mi, 1)), s);
      }
    }
    if ((m = /^(\d{2,4})[-\s\.\/]([a-zçğıöşü]{3,12})$/i.exec(low))) {
      const mi = MONTHS[m[2]];
      if (mi != null) {
        let y = +m[1]; if (y < 100) y += y < 70 ? 2000 : 1900;
        return mkPeriod('month', new Date(Date.UTC(y, mi, 1)), s);
      }
    }
    if ((m = /^(\d{4})[-\/\.](\d{1,2})$/.exec(s)) && +m[2] >= 1 && +m[2] <= 12) {
      return mkPeriod('month', new Date(Date.UTC(+m[1], +m[2] - 1, 1)), s);
    }
    if ((m = /^(\d{1,2})[-\/\.](\d{4})$/.exec(s)) && +m[1] >= 1 && +m[1] <= 12) {
      return mkPeriod('month', new Date(Date.UTC(+m[2], +m[1] - 1, 1)), s);
    }
    // Day-month-year or month-day-year
    if ((m = /^(\d{1,2})[-\/\.](\d{1,2})[-\/\.](\d{2,4})$/.exec(s))) {
      let a = +m[1], b = +m[2], y = +m[3];
      if (y < 100) y += y < 70 ? 2000 : 1900;
      let day, mon;
      if (a > 12) { day = a; mon = b; } else if (b > 12) { mon = a; day = b; } else { day = a; mon = b; }
      if (mon >= 1 && mon <= 12 && day >= 1 && day <= 31) {
        return mkPeriod('day', new Date(Date.UTC(y, mon - 1, day)), s);
      }
    }
    // Bare month name (no year) — e.g. a 12-column monthly table
    if (MONTHS[low] != null) return mkPeriod('monthname', null, s, { month: MONTHS[low] });
    // Year
    if ((m = /^(?:fy\s*)?(\d{4})$/i.exec(low)) && +m[1] >= 1500 && +m[1] <= 2200) {
      return mkPeriod('year', new Date(Date.UTC(+m[1], 0, 1)), s, { year: +m[1] });
    }
    // "Period 3", "T3", "P12", or a bare small integer — an ordinal index
    if ((m = /^(?:period|periyot|per|p|t|week|wk|hafta|month|ay|day|gün|gun|obs|step)?\s*[-#]?\s*(\d{1,4})$/i.exec(low))) {
      return mkPeriod('index', null, s, { index: +m[1] });
    }
    return null;
  };

  function isoWeekToDate(year, week) {
    const jan4 = new Date(Date.UTC(year, 0, 4));
    const dow = (jan4.getUTCDay() + 6) % 7;
    const monday1 = new Date(jan4.getTime() - dow * 86400000);
    return new Date(monday1.getTime() + (week - 1) * 7 * 86400000);
  }

  /* ------------------------------------------------- frequency inference */

  const FREQ_TABLE = {
    year: { m: 1, unit: 'year', name: 'Yearly' },
    half: { m: 2, unit: 'half', name: 'Half-yearly' },
    quarter: { m: 4, unit: 'quarter', name: 'Quarterly' },
    month: { m: 12, unit: 'month', name: 'Monthly' },
    monthname: { m: 12, unit: 'month', name: 'Monthly' },
    week: { m: 52, unit: 'week', name: 'Weekly' },
    day: { m: 7, unit: 'day', name: 'Daily' },
    hour: { m: 24, unit: 'hour', name: 'Hourly' },
    index: { m: 1, unit: 'index', name: 'Unlabelled periods' }
  };

  /**
   * Infer the seasonal period from a list of parsed period labels.
   * Falls back to the label kind when spacing is irregular.
   */
  DATA.inferFrequency = function (periods) {
    const dated = periods.filter((p) => p && p.date);
    if (dated.length >= 3) {
      const deltas = [];
      for (let i = 1; i < dated.length; i++) {
        deltas.push((dated[i].date - dated[i - 1].date) / 86400000);
      }
      deltas.sort((a, b) => a - b);
      const med = deltas[Math.floor(deltas.length / 2)];
      if (med > 0) {
        if (med >= 300 && med <= 400) return Object.assign({}, FREQ_TABLE.year, { medianDays: med });
        if (med >= 165 && med < 200) return Object.assign({}, FREQ_TABLE.half, { medianDays: med });
        if (med >= 80 && med < 100) return Object.assign({}, FREQ_TABLE.quarter, { medianDays: med });
        if (med >= 26 && med < 36) return Object.assign({}, FREQ_TABLE.month, { medianDays: med });
        if (med >= 12 && med < 17) return { m: 26, unit: 'fortnight', name: 'Fortnightly', medianDays: med };
        if (med >= 6 && med < 9) return Object.assign({}, FREQ_TABLE.week, { medianDays: med });
        if (med >= 0.9 && med < 1.6) return Object.assign({}, FREQ_TABLE.day, { medianDays: med });
        if (med > 0 && med < 0.9) return Object.assign({}, FREQ_TABLE.hour, { medianDays: med });
      }
    }
    const kinds = {};
    periods.forEach(function (p) { if (p) kinds[p.kind] = (kinds[p.kind] || 0) + 1; });
    let bestKind = null, bestN = 0;
    Object.keys(kinds).forEach(function (k) { if (kinds[k] > bestN) { bestN = kinds[k]; bestKind = k; } });
    return Object.assign({ m: 1, unit: 'index', name: 'Unlabelled periods' }, FREQ_TABLE[bestKind] || {});
  };

  /** Advance a date by n units of the given frequency. */
  DATA.addPeriods = function (date, n, unit) {
    const d = new Date(date.getTime());
    switch (unit) {
      case 'year': d.setUTCFullYear(d.getUTCFullYear() + n); break;
      case 'half': d.setUTCMonth(d.getUTCMonth() + 6 * n); break;
      case 'quarter': d.setUTCMonth(d.getUTCMonth() + 3 * n); break;
      case 'month': d.setUTCMonth(d.getUTCMonth() + n); break;
      case 'fortnight': d.setUTCDate(d.getUTCDate() + 14 * n); break;
      case 'week': d.setUTCDate(d.getUTCDate() + 7 * n); break;
      case 'day': d.setUTCDate(d.getUTCDate() + n); break;
      case 'hour': d.setUTCHours(d.getUTCHours() + n); break;
      default: return null;
    }
    return d;
  };

  const MON_ABBR = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  /** Render a date as a period label appropriate to the frequency. */
  DATA.formatPeriod = function (date, unit) {
    if (!date) return '';
    const y = date.getUTCFullYear(), mo = date.getUTCMonth(), da = date.getUTCDate();
    switch (unit) {
      case 'year': return String(y);
      case 'half': return 'H' + (mo < 6 ? 1 : 2) + ' ' + y;
      case 'quarter': return 'Q' + (Math.floor(mo / 3) + 1) + ' ' + y;
      case 'month': return MON_ABBR[mo] + ' ' + y;
      case 'week': case 'fortnight': return y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(da).padStart(2, '0');
      case 'day': return y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(da).padStart(2, '0');
      case 'hour': return y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(da).padStart(2, '0') +
        ' ' + String(date.getUTCHours()).padStart(2, '0') + ':00';
      default: return '';
    }
  };

  /** Build h future period labels continuing an observed period list. */
  DATA.futurePeriods = function (periods, h, freq) {
    const out = [];
    const last = periods[periods.length - 1];
    if (last && last.date && freq.unit !== 'index') {
      for (let i = 1; i <= h; i++) {
        const d = DATA.addPeriods(last.date, i, freq.unit);
        out.push({ kind: last.kind, date: d, label: DATA.formatPeriod(d, freq.unit), future: true });
      }
      return out;
    }
    // Unlabelled: continue the ordinal sequence.
    let base = periods.length;
    if (last && typeof last.index === 'number') base = last.index;
    for (let i = 1; i <= h; i++) out.push({ kind: 'index', date: null, label: 'T+' + i, index: base + i, future: true });
    return out;
  };

  /**
   * The seasonal periods a calendar frequency naturally carries, longest last.
   * Daily data has a weekly rhythm and a yearly one; hourly data has a daily and
   * a weekly one. Periods the history is too short to estimate are dropped.
   */
  DATA.seasonalPeriodsFor = function (freq, n) {
    const table = {
      hour: [24, 168],
      day: [7, 365],
      week: [52],
      fortnight: [26],
      month: [12],
      quarter: [4],
      half: [2],
      year: [],
      index: []
    };
    const list = table[freq && freq.unit] || [];
    return list.filter((p) => p >= 2 && n >= 2 * p + 4);
  };

  /* -------------------------------------------------- table interpretation */

  function trimGrid(grid) {
    let rows = grid.map((r) => (r || []).slice());
    // Drop trailing empty rows
    while (rows.length && rows[rows.length - 1].every(DATA.isBlank)) rows.pop();
    // Drop leading empty rows
    while (rows.length && rows[0].every(DATA.isBlank)) rows.shift();
    const width = rows.reduce((w, r) => Math.max(w, r.length), 0);
    rows = rows.map(function (r) { const c = r.slice(); while (c.length < width) c.push(''); return c; });
    // Drop columns that are empty everywhere
    const keep = [];
    for (let c = 0; c < width; c++) if (rows.some((r) => !DATA.isBlank(r[c]))) keep.push(c);
    return rows.map((r) => keep.map((c) => r[c]));
  }

  const TOTAL_RE = /^\s*(total|toplam|sum|grand total|subtotal|ara toplam|average|mean|ortalama|genel toplam)\b/i;

  /**
   * Interpret a raw cell grid laid out horizontally: one row per series,
   * period labels running across the columns.
   *
   * @param {Array<Array>} rawGrid
   * @param {Object} [opts] { headerRow, labelCols } to override detection
   * @returns {{series: Array, periods: Array, freq: Object, warnings: Array, detection: Object}}
   */
  DATA.interpret = function (rawGrid, opts) {
    opts = opts || {};
    const warnings = [];
    const grid = trimGrid(rawGrid);
    if (!grid.length) throw new Error('The pasted or uploaded data appears to be empty.');
    const nRows = grid.length, nCols = grid[0].length;
    if (nCols < 2) throw new Error('Need at least two columns: a series label and one or more period values.');

    /* --- 1. header row: the row whose cells read best as period labels --- */
    let headerRow = opts.headerRow;
    if (headerRow == null) {
      let best = -1, bestScore = -1;
      const scan = Math.min(nRows, 12);
      for (let r = 0; r < scan; r++) {
        const cells = grid[r];
        let parsed = 0, numeric = 0, filled = 0;
        for (let c = 1; c < nCols; c++) {
          if (DATA.isBlank(cells[c])) continue;
          filled++;
          if (DATA.parsePeriod(cells[c])) parsed++;
          if (DATA.isNumericCell(cells[c]) && !/^(19|20)\d{2}$/.test(String(cells[c]).trim())) numeric++;
        }
        if (filled < 2) continue;
        // A header should parse as periods and should not look like a data row.
        const score = parsed / filled * 2 + filled / (nCols - 1) - (numeric / filled) * 0.9 - r * 0.06;
        if (score > bestScore) { bestScore = score; best = r; }
      }
      headerRow = best >= 0 && bestScore > 0.35 ? best : 0;
      if (bestScore <= 0.35) warnings.push('Column headers could not be recognised as dates or periods, so columns are treated as consecutive periods 1…n.');
    }

    /* --- 2. label columns: leading columns that hold text, not values --- */
    // Decide "." vs "," once for the whole table, from the cells that are
    // unambiguous, so a lone "1.200" is read the same way as its neighbours.
    const sampleCells = [];
    for (let r = headerRow + 1; r < nRows; r++) for (let c = 0; c < nCols; c++) sampleCells.push(grid[r][c]);
    const decimalMark = DATA.detectDecimalMark(sampleCells);
    const isNum = (v) => DATA.toNumber(v, decimalMark) !== null;

    const dataRowCandidates = [];
    for (let r = headerRow + 1; r < nRows; r++) {
      const numericCount = grid[r].filter(isNum).length;
      if (numericCount >= 2) dataRowCandidates.push(r);
    }
    if (!dataRowCandidates.length) throw new Error('No rows with numeric values were found beneath the header row.');

    let labelCols = opts.labelCols;
    if (labelCols == null) {
      labelCols = 0;
      for (let c = 0; c < Math.min(nCols - 1, 6); c++) {
        let numeric = 0, filled = 0;
        dataRowCandidates.forEach(function (r) {
          if (DATA.isBlank(grid[r][c])) return;
          filled++;
          if (isNum(grid[r][c])) numeric++;
        });
        const textish = filled === 0 || numeric / filled < 0.4;
        if (textish) labelCols = c + 1; else break;
      }
      if (labelCols === 0) labelCols = 1; // always reserve one column for the series name
    }
    const valueCols = [];
    for (let c = labelCols; c < nCols; c++) valueCols.push(c);
    if (valueCols.length < 3) throw new Error('At least three period columns are required to build a time series.');

    /* --- 3. periods --- */
    const headerCells = grid[headerRow] || [];
    let periods = valueCols.map(function (c, i) {
      const p = DATA.parsePeriod(headerCells[c]);
      if (p) return p;
      const lbl = DATA.isBlank(headerCells[c]) ? 'T' + (i + 1) : String(headerCells[c]);
      return { kind: 'index', date: null, label: lbl, index: i + 1 };
    });

    // Bare month names ("Jan"…"Dec") with a year sitting above them
    if (periods.every((p) => p.kind === 'monthname')) {
      let year = null;
      for (let r = 0; r < headerRow; r++) {
        for (let c = 0; c < nCols; c++) {
          const m = /^(19|20)\d{2}$/.exec(String(grid[r][c] || '').trim());
          if (m) { year = +m[0]; break; }
        }
        if (year) break;
      }
      if (year == null) year = new Date().getUTCFullYear();
      let y = year, prevMonth = -1;
      periods = periods.map(function (p) {
        if (p.month <= prevMonth) y++;
        prevMonth = p.month;
        const d = new Date(Date.UTC(y, p.month, 1));
        return { kind: 'month', date: d, label: DATA.formatPeriod(d, 'month') };
      });
      warnings.push('Month names had no year attached; years were inferred as running consecutively from ' + year + '.');
    }

    // Order check: periods must run left to right
    const dated = periods.filter((p) => p.date);
    let reversed = false;
    if (dated.length >= 3) {
      let up = 0, down = 0;
      for (let i = 1; i < dated.length; i++) { if (dated[i].date > dated[i - 1].date) up++; else if (dated[i].date < dated[i - 1].date) down++; }
      if (down > up) reversed = true;
    }

    const freq = DATA.inferFrequency(periods);

    // Dates read from a spreadsheet arrive as raw days. Once the frequency is
    // known, relabel them in its natural form ("Q1 2019" rather than
    // "2019-01-01") — but leave labels the user already wrote that way alone.
    if (freq.unit !== 'index' && freq.unit !== 'day' && freq.unit !== 'hour') {
      periods = periods.map(function (p) {
        if (!p.date || p.kind !== 'day') return p;
        return { kind: freq.unit, date: p.date, label: DATA.formatPeriod(p.date, freq.unit) };
      });
    }

    /* --- 4. series --- */
    const series = [];
    dataRowCandidates.forEach(function (r) {
      const nameParts = [];
      for (let c = 0; c < labelCols; c++) if (!DATA.isBlank(grid[r][c])) nameParts.push(String(grid[r][c]).trim());
      const name = nameParts.join(' · ') || 'Series ' + (series.length + 1);
      const values = valueCols.map((c) => DATA.toNumber(grid[r][c], decimalMark));
      const present = values.filter((v) => v !== null).length;
      if (present < 3) return;
      series.push({
        id: 'S' + r,
        name: name,
        isTotal: TOTAL_RE.test(name),
        values: reversed ? values.slice().reverse() : values,
        row: r
      });
    });
    if (!series.length) throw new Error('No usable series were found. Each series needs at least three numeric periods.');

    const finalPeriods = reversed ? periods.slice().reverse() : periods;
    if (reversed) warnings.push('Periods ran newest-to-oldest, so the table was reversed into chronological order.');

    const nMissing = series.reduce((a, s) => a + s.values.filter((v) => v === null).length, 0);
    if (nMissing) warnings.push(nMissing + ' empty or non-numeric cell' + (nMissing === 1 ? ' was' : 's were') + ' found and treated as missing values.');

    return {
      series: series,
      periods: finalPeriods,
      freq: freq,
      warnings: warnings,
      detection: {
        headerRow: headerRow, labelCols: labelCols, nRows: nRows, nCols: nCols,
        reversed: reversed, decimalMark: decimalMark
      },
      grid: grid
    };
  };

  /** Transpose a grid — used when the user says the data runs vertically. */
  DATA.transpose = function (grid) {
    const w = grid.reduce((a, r) => Math.max(a, r.length), 0);
    const out = [];
    for (let c = 0; c < w; c++) {
      const row = [];
      for (let r = 0; r < grid.length; r++) row.push(grid[r][c] == null ? '' : grid[r][c]);
      out.push(row);
    }
    return out;
  };

  /* --------------------------------------------------- missing-value fill */

  /**
   * Fill interior gaps by linear interpolation and trim leading/trailing gaps.
   * Returns the cleaned values plus the index offset that was trimmed away.
   */
  DATA.prepareSeries = function (values) {
    let start = 0, end = values.length - 1;
    while (start <= end && values[start] === null) start++;
    while (end >= start && values[end] === null) end--;
    if (end < start) return { values: [], offset: 0, imputed: [] };
    const v = values.slice(start, end + 1);
    const imputed = [];
    for (let i = 0; i < v.length; i++) {
      if (v[i] !== null) continue;
      let a = i - 1; while (a >= 0 && v[a] === null) a--;
      let b = i + 1; while (b < v.length && v[b] === null) b++;
      if (a >= 0 && b < v.length) v[i] = v[a] + (v[b] - v[a]) * (i - a) / (b - a);
      else if (a >= 0) v[i] = v[a];
      else v[i] = v[b];
      imputed.push(i);
    }
    return { values: v, offset: start, imputed: imputed };
  };

  global.DATA = DATA;
})(typeof window !== 'undefined' ? window : globalThis);
