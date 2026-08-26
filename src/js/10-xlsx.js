/* ============================================================================
 * Forecast Studio — Workbook reader
 * A self-contained XLSX reader: raw DEFLATE decompression, ZIP central
 * directory walking and just enough SpreadsheetML to recover a cell grid,
 * including shared strings and date-formatted numbers.
 * No external dependencies.
 * ==========================================================================*/
(function (global) {
  'use strict';

  /* ------------------------------------------------------------- INFLATE */

  const LEN_BASE = [3, 4, 5, 6, 7, 8, 9, 10, 11, 13, 15, 17, 19, 23, 27, 31, 35, 43, 51, 59, 67, 83, 99, 115, 131, 163, 195, 227, 258];
  const LEN_EXTRA = [0, 0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 4, 4, 4, 4, 5, 5, 5, 5, 0];
  const DIST_BASE = [1, 2, 3, 4, 5, 7, 9, 13, 17, 25, 33, 49, 65, 97, 129, 193, 257, 385, 513, 769, 1025, 1537, 2049, 3073, 4097, 6145, 8193, 12289, 16385, 24577];
  const DIST_EXTRA = [0, 0, 0, 0, 1, 1, 2, 2, 3, 3, 4, 4, 5, 5, 6, 6, 7, 7, 8, 8, 9, 9, 10, 10, 11, 11, 12, 12, 13, 13];
  const CLEN_ORDER = [16, 17, 18, 0, 8, 7, 9, 6, 10, 5, 11, 4, 12, 3, 13, 2, 14, 1, 15];

  function buildHuffman(lengths) {
    const MAXBITS = 15;
    const counts = new Int32Array(MAXBITS + 1);
    for (let i = 0; i < lengths.length; i++) counts[lengths[i]]++;
    counts[0] = 0;
    const offs = new Int32Array(MAXBITS + 2);
    for (let i = 1; i <= MAXBITS; i++) offs[i + 1] = offs[i] + counts[i];
    const symbols = new Int32Array(lengths.length);
    for (let s = 0; s < lengths.length; s++) if (lengths[s]) symbols[offs[lengths[s]]++] = s;
    return { counts: counts, symbols: symbols };
  }

  function Reader(data) {
    this.d = data; this.pos = 0; this.bitbuf = 0; this.bitcnt = 0;
  }
  Reader.prototype.bits = function (need) {
    let val = this.bitbuf;
    while (this.bitcnt < need) {
      if (this.pos >= this.d.length) throw new Error('Compressed stream ended unexpectedly.');
      val |= this.d[this.pos++] << this.bitcnt;
      this.bitcnt += 8;
    }
    this.bitbuf = val >>> need;
    this.bitcnt -= need;
    return val & ((1 << need) - 1);
  };
  Reader.prototype.decode = function (h) {
    let code = 0, first = 0, index = 0;
    for (let len = 1; len <= 15; len++) {
      code |= this.bits(1);
      const count = h.counts[len];
      if (code - first < count) return h.symbols[index + (code - first)];
      index += count; first += count; first <<= 1; code <<= 1;
    }
    throw new Error('Invalid Huffman code in compressed stream.');
  };

  let FIXED_LIT = null, FIXED_DIST = null;
  function fixedTables() {
    if (FIXED_LIT) return;
    const l = new Int32Array(288);
    for (let i = 0; i < 144; i++) l[i] = 8;
    for (let i = 144; i < 256; i++) l[i] = 9;
    for (let i = 256; i < 280; i++) l[i] = 7;
    for (let i = 280; i < 288; i++) l[i] = 8;
    FIXED_LIT = buildHuffman(l);
    const d = new Int32Array(30).fill(5);
    FIXED_DIST = buildHuffman(d);
  }

  /** Decompress a raw DEFLATE stream (RFC 1951). */
  function inflateRaw(data, expectedSize) {
    const r = new Reader(data);
    let out = new Uint8Array(Math.max(1024, expectedSize || data.length * 6));
    let o = 0;
    function ensure(extra) {
      if (o + extra <= out.length) return;
      let cap = out.length;
      while (cap < o + extra) cap *= 2;
      const n = new Uint8Array(cap); n.set(out.subarray(0, o)); out = n;
    }
    let last = 0;
    do {
      last = r.bits(1);
      const type = r.bits(2);
      if (type === 0) {
        r.bitbuf = 0; r.bitcnt = 0;
        const len = r.d[r.pos] | (r.d[r.pos + 1] << 8);
        r.pos += 4;
        ensure(len);
        out.set(r.d.subarray(r.pos, r.pos + len), o);
        o += len; r.pos += len;
      } else if (type === 1 || type === 2) {
        let lit, dist;
        if (type === 1) { fixedTables(); lit = FIXED_LIT; dist = FIXED_DIST; }
        else {
          const nlen = r.bits(5) + 257, ndist = r.bits(5) + 1, ncode = r.bits(4) + 4;
          const clens = new Int32Array(19);
          for (let i = 0; i < ncode; i++) clens[CLEN_ORDER[i]] = r.bits(3);
          const ctab = buildHuffman(clens);
          const lengths = new Int32Array(nlen + ndist);
          let i = 0;
          while (i < nlen + ndist) {
            const sym = r.decode(ctab);
            if (sym < 16) lengths[i++] = sym;
            else if (sym === 16) { const prev = lengths[i - 1]; let n = 3 + r.bits(2); while (n--) lengths[i++] = prev; }
            else if (sym === 17) { let n = 3 + r.bits(3); while (n--) lengths[i++] = 0; }
            else { let n = 11 + r.bits(7); while (n--) lengths[i++] = 0; }
          }
          lit = buildHuffman(lengths.subarray(0, nlen));
          dist = buildHuffman(lengths.subarray(nlen));
        }
        for (;;) {
          const sym = r.decode(lit);
          if (sym < 256) { ensure(1); out[o++] = sym; }
          else if (sym === 256) break;
          else {
            const si = sym - 257;
            const len = LEN_BASE[si] + r.bits(LEN_EXTRA[si]);
            const ds = r.decode(dist);
            const d = DIST_BASE[ds] + r.bits(DIST_EXTRA[ds]);
            ensure(len);
            let from = o - d;
            for (let k = 0; k < len; k++) out[o++] = out[from++];
          }
        }
      } else throw new Error('Unsupported compression block in file.');
    } while (!last);
    return out.subarray(0, o);
  }

  /* ----------------------------------------------------------------- ZIP */

  function u16(b, p) { return b[p] | (b[p + 1] << 8); }
  function u32(b, p) { return (b[p] | (b[p + 1] << 8) | (b[p + 2] << 16)) + b[p + 3] * 16777216; }

  /** Read a ZIP archive into { name -> Uint8Array }. */
  function unzip(buf) {
    const b = new Uint8Array(buf);
    let eocd = -1;
    for (let i = b.length - 22; i >= Math.max(0, b.length - 66000); i--) {
      if (b[i] === 0x50 && b[i + 1] === 0x4b && b[i + 2] === 0x05 && b[i + 3] === 0x06) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a valid .xlsx file (no ZIP directory found).');
    const count = u16(b, eocd + 10);
    let p = u32(b, eocd + 16);
    const files = {};
    for (let i = 0; i < count; i++) {
      if (u32(b, p) !== 0x02014b50) break;
      const method = u16(b, p + 10);
      const csize = u32(b, p + 20);
      const usize = u32(b, p + 24);
      const nlen = u16(b, p + 28), elen = u16(b, p + 30), clen = u16(b, p + 32);
      const lho = u32(b, p + 42);
      const name = new TextDecoder('utf-8').decode(b.subarray(p + 46, p + 46 + nlen));
      const ln = u16(b, lho + 26), le = u16(b, lho + 28);
      const start = lho + 30 + ln + le;
      const raw = b.subarray(start, start + csize);
      try {
        files[name] = method === 0 ? raw : inflateRaw(raw, usize);
      } catch (e) { /* skip entries we cannot read */ }
      p += 46 + nlen + elen + clen;
    }
    return files;
  }

  /* ------------------------------------------------------------- XML bits */

  const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  function unescapeXml(s) {
    if (s.indexOf('&') === -1) return s;
    return s.replace(/&(#x?[0-9a-fA-F]+|\w+);/g, function (m, g) {
      if (g[0] === '#') {
        const code = g[1] === 'x' || g[1] === 'X' ? parseInt(g.slice(2), 16) : parseInt(g.slice(1), 10);
        return isFinite(code) ? String.fromCodePoint(code) : m;
      }
      return ENT[g] != null ? ENT[g] : m;
    });
  }
  function decodeText(bytes) { return new TextDecoder('utf-8').decode(bytes); }

  /* ------------------------------------------------------------ cell refs */

  function colToIndex(ref) {
    let n = 0;
    for (let i = 0; i < ref.length; i++) {
      const c = ref.charCodeAt(i);
      if (c < 65 || c > 90) break;
      n = n * 26 + (c - 64);
    }
    return n - 1;
  }

  /* ------------------------------------------------------- date handling */

  const BUILTIN_DATE_FMT = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 30, 36, 45, 46, 47, 50, 57]);

  function excelSerialToDate(serial) {
    // Excel's 1900 system, including the deliberate 1900 leap-year bug.
    const ms = Math.round((serial - 25569) * 86400 * 1000);
    return new Date(ms);
  }

  function parseStyles(xml) {
    if (!xml) return { dateStyles: new Set() };
    const custom = {};
    const numFmtRe = /<numFmt[^>]*numFmtId="(\d+)"[^>]*formatCode="([^"]*)"/g;
    let m;
    while ((m = numFmtRe.exec(xml))) custom[+m[1]] = unescapeXml(m[2]);
    const cellXfsBlock = /<cellXfs[^>]*>([\s\S]*?)<\/cellXfs>/.exec(xml);
    const dateStyles = new Set();
    if (cellXfsBlock) {
      const xfs = cellXfsBlock[1].match(/<xf\b[^>]*\/?>/g) || [];
      xfs.forEach(function (xf, i) {
        const idm = /numFmtId="(\d+)"/.exec(xf);
        if (!idm) return;
        const id = +idm[1];
        if (BUILTIN_DATE_FMT.has(id)) { dateStyles.add(i); return; }
        const code = custom[id];
        if (code && /[dmyhs]/i.test(code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, ''))
          && /(y{2,}|d{1,2}|m{1,5})/i.test(code)) dateStyles.add(i);
      });
    }
    return { dateStyles: dateStyles };
  }

  function parseSharedStrings(xml) {
    if (!xml) return [];
    const out = [];
    const siRe = /<si>([\s\S]*?)<\/si>/g;
    let m;
    while ((m = siRe.exec(xml))) {
      const inner = m[1];
      let text = '';
      const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g;
      let t;
      while ((t = tRe.exec(inner))) text += unescapeXml(t[1]);
      out.push(text);
    }
    return out;
  }

  function parseSheet(xml, shared, styles) {
    const rows = [];
    const rowRe = /<row\b([^>]*)>([\s\S]*?)<\/row>|<row\b[^>]*\/>/g;
    let rm;
    while ((rm = rowRe.exec(xml))) {
      const attrs = rm[1] || '';
      const body = rm[2] || '';
      const rIdx = /r="(\d+)"/.exec(attrs);
      const rowNumber = rIdx ? +rIdx[1] - 1 : rows.length;
      const cells = [];
      const cellRe = /<c\b([^>]*)(?:\/>|>([\s\S]*?)<\/c>)/g;
      let cm;
      while ((cm = cellRe.exec(body))) {
        const ca = cm[1] || '', inner = cm[2] || '';
        const refM = /r="([A-Z]+)\d+"/.exec(ca);
        const ci = refM ? colToIndex(refM[1]) : cells.length;
        const type = (/t="([^"]+)"/.exec(ca) || [])[1] || 'n';
        const styleIdx = +((/s="(\d+)"/.exec(ca) || [])[1] || -1);
        let value = null;
        if (type === 'inlineStr') {
          let text = ''; const tRe = /<t[^>]*>([\s\S]*?)<\/t>/g; let t;
          while ((t = tRe.exec(inner))) text += unescapeXml(t[1]);
          value = text;
        } else {
          const vM = /<v[^>]*>([\s\S]*?)<\/v>/.exec(inner);
          if (vM) {
            const raw = unescapeXml(vM[1]);
            if (type === 's') value = shared[+raw] != null ? shared[+raw] : '';
            else if (type === 'str' || type === 'e') value = raw;
            else if (type === 'b') value = raw === '1' ? 'TRUE' : 'FALSE';
            else {
              const num = parseFloat(raw);
              if (isFinite(num) && styles.dateStyles.has(styleIdx) && num > 0) {
                value = excelSerialToDate(num).toISOString().slice(0, 10);
              } else value = isFinite(num) ? num : raw;
            }
          }
        }
        while (cells.length < ci) cells.push('');
        cells[ci] = value == null ? '' : value;
      }
      while (rows.length < rowNumber) rows.push([]);
      rows[rowNumber] = cells;
    }
    return rows;
  }

  /**
   * Read an .xlsx ArrayBuffer.
   * @returns {{sheets: Array<{name:string, rows:Array<Array>}>}}
   */
  function readXlsx(arrayBuffer) {
    const files = unzip(arrayBuffer);
    const get = (n) => (files[n] ? decodeText(files[n]) : null);

    const shared = parseSharedStrings(get('xl/sharedStrings.xml'));
    const styles = parseStyles(get('xl/styles.xml'));

    // Map rIds -> sheet part names
    const relsXml = get('xl/_rels/workbook.xml.rels') || '';
    const rels = {};
    const relRe = /<Relationship\b[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g;
    let rm;
    while ((rm = relRe.exec(relsXml))) {
      let target = rm[2].replace(/^\//, '');
      if (!/^xl\//.test(target)) target = 'xl/' + target.replace(/^\.\//, '');
      rels[rm[1]] = target;
    }

    const wbXml = get('xl/workbook.xml') || '';
    const sheets = [];
    const shRe = /<sheet\b[^>]*name="([^"]*)"[^>]*r:id="([^"]+)"[^>]*\/?>/g;
    let sm;
    while ((sm = shRe.exec(wbXml))) {
      const name = unescapeXml(sm[1]);
      const part = rels[sm[2]];
      const xml = part ? get(part) : null;
      if (xml) sheets.push({ name: name, rows: parseSheet(xml, shared, styles) });
    }
    if (!sheets.length) {
      // Fall back to any worksheet parts we can find.
      Object.keys(files).filter((n) => /^xl\/worksheets\/sheet\d+\.xml$/.test(n)).sort()
        .forEach(function (n, i) { sheets.push({ name: 'Sheet' + (i + 1), rows: parseSheet(get(n), shared, styles) }); });
    }
    if (!sheets.length) throw new Error('No worksheets found in this workbook.');
    return { sheets: sheets };
  }

  global.XLSXReader = { read: readXlsx, unzip: unzip, inflateRaw: inflateRaw };
})(typeof window !== 'undefined' ? window : globalThis);
