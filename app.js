/* csvdoctor 2.0.0 - repairs messy CSV: double-encoded text, delimiters, dates,
   numbers, duplicates, ragged rows. Zero dependencies. Browser and Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Csvdoctor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var VERSION = '2.0.0';

  /* ------------------------------------------------------------------ */
  /* Double-encoded text (mojibake)                                      */
  /* ------------------------------------------------------------------ */

  var CP1252_HIGH = {
    0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
    0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
    0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
    0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
    0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
  };

  // Character pairs that show up when UTF-8 bytes were read as Windows-1252.
  var MOJIBAKE_HINT = /(Ã.|Â.|â€.|Ø.|Ù.|ï»¿|Ð.|Ñ.)/;
  var MOJIBAKE_COUNT = /Ã.|Â.|â€.|Ø.|Ù.|ï»¿/g;

  function toCp1252Bytes(text) {
    var out = [];
    for (var i = 0; i < text.length; i++) {
      var code = text.charCodeAt(i);
      if (code < 0x80) out.push(code);
      else if (code >= 0xA0 && code <= 0xFF) out.push(code);
      else if (CP1252_HIGH[code] != null) out.push(CP1252_HIGH[code]);
      else return null;
    }
    return new Uint8Array(out);
  }

  function utf8DecodeStrict(bytes) {
    try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
    catch (e) { return null; }
  }

  function countMojibake(text) {
    var m = text.match(MOJIBAKE_COUNT);
    return m ? m.length : 0;
  }

  // Try to undo one layer of double-encoding on a whole string. Returns the
  // decoded string, or null when the round trip does not clearly help.
  function tryDecodeOnce(text) {
    if (!MOJIBAKE_HINT.test(text)) return null;
    var bytes = toCp1252Bytes(text);
    if (!bytes) return null;
    var decoded = utf8DecodeStrict(bytes);
    if (decoded == null) return null;
    if (countMojibake(decoded) >= countMojibake(text)) return null;
    return decoded;
  }

  // Decode only the runs of non-ASCII characters, leaving the rest untouched.
  // This is what saves a file that mixes genuine accented text (café, €5)
  // with broken text in the same line: a whole-string decode fails on the
  // genuine characters, but each broken run still decodes cleanly on its own.
  function tryDecodeRuns(text) {
    var before = countMojibake(text);
    if (!before) return null;
    var repaired = 0;
    var out = text.replace(/[^\x00-\x7F]+/g, function (run) {
      var decoded = tryDecodeOnce(run);
      if (decoded == null) return run;
      repaired++;
      return decoded;
    });
    if (!repaired || countMojibake(out) >= before) return null;
    return out;
  }

  // Repairs double-encoded text. Runs up to three passes so text that was
  // mangled twice (triple-encoded) comes back too. Returns
  // { text, changed, cells, passes }: cells counts the mojibake markers
  // removed, passes counts how many decode layers were undone.
  function repairMojibake(text) {
    var current = text;
    var startMarkers = countMojibake(text);
    var passes = 0;
    for (var p = 0; p < 3; p++) {
      var next = tryDecodeOnce(current) || tryDecodeRuns(current);
      if (next == null) break;
      current = next;
      passes++;
    }
    if (!passes) return { text: text, changed: false, cells: 0, passes: 0 };
    return {
      text: current,
      changed: true,
      cells: startMarkers - countMojibake(current),
      passes: passes
    };
  }

  /* ------------------------------------------------------------------ */
  /* Delimiter sniffing and parsing (RFC 4180, with error reporting)    */
  /* ------------------------------------------------------------------ */

  function sniffDelimiter(text) {
    var candidates = [',', ';', '\t', '|'];
    var best = { delimiter: ',', score: -1, columns: 1, consistency: 0, singleColumn: true };
    candidates.forEach(function (d) {
      var rows = parseDelimited(text, d, 100);
      if (!rows.length) return;
      var counts = {};
      rows.forEach(function (r) { counts[r.length] = (counts[r.length] || 0) + 1; });
      var mode = 1, modeCount = 0;
      Object.keys(counts).forEach(function (k) {
        if (counts[k] > modeCount) { modeCount = counts[k]; mode = Number(k); }
      });
      if (mode < 2) return;
      var consistency = modeCount / rows.length;
      var score = consistency * 100 + mode;
      if (score > best.score) {
        best = { delimiter: d, score: score, columns: mode, consistency: consistency, singleColumn: false };
      }
    });
    return best;
  }

  // Full parse with diagnostics. parseDelimited() below keeps the old
  // rows-only signature; this is the one to use when errors matter.
  // errors: [{ row, type, message }] — row is 1-based in the input text.
  function parseDelimitedWithErrors(text, delimiter, limit) {
    var rows = [];
    var errors = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var quotedField = false; // the current field started with a quote
    var fieldStart = true;   // next char is the first of a field
    var rowNum = 1;
    var quoteRow = 0;
    var i = 0;
    var n = text.length;
    delimiter = delimiter || ',';
    if (text.charCodeAt(0) === 0xFEFF) i = 1;

    function endField() { row.push(field); field = ''; fieldStart = true; quotedField = false; }
    function endRow() {
      endField();
      rows.push(row); row = [];
      rowNum++;
      if (limit && rows.length >= limit) return true;
      return false;
    }

    while (i < n) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"' && fieldStart) { inQuotes = true; quotedField = true; quoteRow = rowNum; fieldStart = false; i++; continue; }
      if (ch === delimiter) { endField(); i++; continue; }
      if (ch === '\r' || ch === '\n') {
        // CRLF is one break; a lone CR (old Mac exports) is also a break.
        if (ch === '\r' && text[i + 1] === '\n') i++;
        i++;
        if (endRow()) return { rows: rows, errors: errors };
        continue;
      }
      // A quote in the middle of an unquoted field is data, not syntax:
      // dropping it (as a naive parser does) silently loses characters.
      field += ch; fieldStart = false; i++;
    }
    if (inQuotes) {
      errors.push({
        row: quoteRow,
        type: 'Unterminated quote',
        message: 'Row ' + quoteRow + ': a quoted field was never closed, so the rest of the file was read as part of that field'
      });
    }
    if (field !== '' || row.length || quotedField) { endField(); rows.push(row); }
    return { rows: rows, errors: errors };
  }

  function parseDelimited(text, delimiter, limit) {
    return parseDelimitedWithErrors(text, delimiter, limit).rows;
  }

  function toDelimited(rows, delimiter, bom) {
    delimiter = delimiter || ',';
    var out = rows.map(function (row) {
      return row.map(function (cell) {
        var s = cell == null ? '' : String(cell);
        if (s.indexOf('"') !== -1 || s.indexOf(delimiter) !== -1 || /[\r\n]/.test(s)) {
          return '"' + s.replace(/"/g, '""') + '"';
        }
        return s;
      }).join(delimiter);
    }).join('\r\n');
    return (bom ? '\uFEFF' : '') + out + '\r\n';
  }

  /* ------------------------------------------------------------------ */
  /* Excel date serials                                                  */
  /* ------------------------------------------------------------------ */

  // Excel's 1900 date system: serial 1 is 1 January 1900, and serial 60 is
  // 29 February 1900 — a day that never existed (1900 was not a leap year).
  // Excel kept the Lotus 1-2-3 bug on purpose, so serials 1-59 sit one day
  // earlier than a naive 30 December 1899 epoch would say, and serial 60
  // has no real calendar date at all. Serials from 61 on match the naive
  // epoch. Excel's largest serial is 2958465 (31 December 9999).
  var EXCEL_SERIAL_MAX = 2958465;

  function excelSerialToISO(n) {
    var num = typeof n === 'string' ? Number(n.trim()) : Number(n);
    if (!isFinite(num) || num < 0 || num > EXCEL_SERIAL_MAX) return null;
    var whole = Math.floor(num);
    var frac = num - whole;
    var seconds = Math.round(frac * 86400);
    if (seconds >= 86400) { whole += 1; seconds = 0; }
    var dateMs;
    if (whole === 60) {
      // The phantom day: Excel displays it, so keep it literally and let
      // the caller flag it, instead of silently moving it to 28 February.
      if (seconds) return '1900-02-29T' + secondsToClock(seconds);
      return '1900-02-29';
    }
    if (whole === 0) dateMs = Date.UTC(1899, 11, 31);
    else if (whole < 60) dateMs = Date.UTC(1899, 11, 31) + whole * 86400000;
    else dateMs = Date.UTC(1899, 11, 30) + whole * 86400000;
    var d = new Date(dateMs);
    if (isNaN(d.getTime())) return null;
    var date = d.toISOString().slice(0, 10);
    if (!seconds) return date;
    return date + 'T' + secondsToClock(seconds);
  }

  function secondsToClock(total) {
    function pad(x) { return (x < 10 ? '0' : '') + x; }
    var h = Math.floor(total / 3600);
    var m = Math.floor((total % 3600) / 60);
    var s = total % 60;
    return pad(h) + ':' + pad(m) + ':' + pad(s);
  }

  function isExcelSerial(v) {
    var s = String(v).trim();
    if (!/^\d{1,6}(\.\d+)?$/.test(s)) return false;
    return excelSerialToISO(s) != null;
  }

  // A bare number only counts as a date serial in a column whose header
  // does not say "date" when it is an integer in the modern range
  // (1980-01-01 to 2100-12-31). Without that guard, ordinary decimals
  // such as 12.00 would be "converted" to January 1900.
  var SERIAL_MODERN_MIN = 29221; // 1980-01-01
  var SERIAL_MODERN_MAX = 73415; // 2100-12-31

  function isSerialCandidate(v, dateish) {
    var s = String(v).trim();
    if (dateish) return isExcelSerial(s);
    if (!/^\d{5,6}$/.test(s)) return false;
    var n = Number(s);
    return n >= SERIAL_MODERN_MIN && n <= SERIAL_MODERN_MAX;
  }

  /* ------------------------------------------------------------------ */
  /* Dates written as text (01/02/2024)                                  */
  /* ------------------------------------------------------------------ */

  var SLASH_DATE = /^(\d{1,2})[\/.](\d{1,2})[\/.](\d{2,4})$/;
  var ISO_SLASH_DATE = /^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})$/;

  // Work out whether a column of day/month dates is day-first or
  // month-first. A value with a first part over 12 can only be day-first,
  // and one with a second part over 12 can only be month-first. When every
  // value is ambiguous (both parts 12 or under) the answer is 'ambiguous'
  // and the caller must not guess.
  function detectDateOrder(values) {
    var dmy = false, mdy = false, seen = 0;
    values.forEach(function (v) {
      var m = SLASH_DATE.exec(String(v).trim());
      if (!m) return;
      seen++;
      var a = Number(m[1]), b = Number(m[2]);
      if (a > 12) dmy = true;
      if (b > 12) mdy = true;
    });
    if (!seen) return 'none';
    if (dmy && !mdy) return 'dmy';
    if (mdy && !dmy) return 'mdy';
    if (dmy && mdy) return 'mixed';
    return 'ambiguous';
  }

  function slashDateToISO(value, order) {
    var m = ISO_SLASH_DATE.exec(String(value).trim());
    if (m) {
      var iso = toISODate(Number(m[1]), Number(m[2]), Number(m[3]));
      return iso;
    }
    m = SLASH_DATE.exec(String(value).trim());
    if (!m) return null;
    var a = Number(m[1]), b = Number(m[2]), y = Number(m[3]);
    if (y < 100) y += y <= 29 ? 2000 : 1900; // Excel's 2029 pivot
    var day, month;
    if (order === 'dmy') { day = a; month = b; }
    else if (order === 'mdy') { day = b; month = a; }
    else return null;
    return toISODate(y, month, day);
  }

  function toISODate(y, m, d) {
    if (m < 1 || m > 12 || d < 1 || d > 31) return null;
    var date = new Date(Date.UTC(y, m - 1, d));
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) return null;
    return date.toISOString().slice(0, 10);
  }

  /* ------------------------------------------------------------------ */
  /* Numbers: European, US thousands, currency                           */
  /* ------------------------------------------------------------------ */

  var EURO_NUMBER = /^-?\d{1,3}(\.\d{3})*,\d+$/;
  var EURO_THOUSANDS = /^-?\d{1,3}(\.\d{3})+$/; // 1.234 — thousands, no decimals
  var US_THOUSANDS = /^-?\d{1,3}(,\d{3})+(\.\d+)?$/;
  var PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
  var CURRENCY_PREFIX = /^[$€£¥]\s?/;
  var DATEISH_HEADER = /(date|day|dob|birth|signup|created|updated|expiry|expires|تاريخ|ميلاد)/i;
  var EMAIL_HEADER = /e-?mail/i;
  var EMAIL = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/;

  function guessType(values) {
    var filled = values.filter(function (v) { return String(v).trim() !== ''; });
    if (!filled.length) return 'empty';
    var checks = {
      number: function (v) { return PLAIN_NUMBER.test(v.trim()) || EURO_NUMBER.test(v.trim()) || US_THOUSANDS.test(v.trim()); },
      date: function (v) { return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(v.trim()) || SLASH_DATE.test(v.trim()) || ISO_SLASH_DATE.test(v.trim()); },
      email: function (v) { return EMAIL.test(v.trim()); },
      url: function (v) { return /^https?:\/\/\S+$/i.test(v.trim()); },
      boolean: function (v) { return /^(true|false|yes|no|y|n)$/i.test(v.trim()); }
    };
    var best = 'text', bestRatio = 0.6;
    Object.keys(checks).forEach(function (type) {
      var hits = filled.filter(checks[type]).length / filled.length;
      if (hits > bestRatio) { best = type; bestRatio = hits; }
    });
    return best;
  }

  function round2(x) { return Math.round(x * 100) / 100; }

  /* ------------------------------------------------------------------ */
  /* cleanTable — the main repair pass                                    */
  /* ------------------------------------------------------------------ */

  function cleanTable(rows, options) {
    var o = Object.assign({
      trim: true, dedupe: true, dedupeInsensitive: false, dates: true,
      numbers: true, headers: true, dropEmpty: true,
      dateOrder: 'auto', parseErrors: null
    }, options || {});
    var changes = [];
    var issues = [];
    var inputRows = rows.length;
    var data = rows.map(function (r) { return r.slice(); });

    (o.parseErrors || []).forEach(function (e) {
      issues.push({ column: '', severity: 'error', message: e.message });
    });

    if (o.dropEmpty) {
      var beforeRows = data.length;
      data = data.filter(function (r) { return r.some(function (c) { return String(c).trim() !== ''; }); });
      if (data.length !== beforeRows) changes.push('Removed ' + (beforeRows - data.length) + ' empty row(s)');
    }

    if (o.trim) {
      var trimmed = 0;
      data = data.map(function (r) {
        return r.map(function (c) {
          var s = String(c == null ? '' : c);
          var t = s.replace(/\s+/g, ' ').trim();
          if (t !== s) trimmed++;
          return t;
        });
      });
      if (trimmed) changes.push('Trimmed whitespace in ' + trimmed + ' cell(s)');
    }

    if (o.dropEmpty && data.length) {
      var width = Math.max.apply(null, data.map(function (r) { return r.length; }));
      var keep = [];
      for (var c = 0; c < width; c++) {
        var used = data.some(function (r, ri) {
          if (ri === 0) return false; // a header alone does not save a column
          return String(r[c] == null ? '' : r[c]).trim() !== '';
        });
        if (used) keep.push(c);
      }
      if (keep.length !== width) {
        data = data.map(function (r) { return keep.map(function (i) { return r[i] == null ? '' : r[i]; }); });
        changes.push('Dropped ' + (width - keep.length) + ' empty column(s)');
      }
    }

    if (o.headers && data.length) {
      var seen = {};
      var renamed = 0;
      var header = data[0].map(function (name, i) {
        var n = String(name || '').trim();
        if (!n) { n = 'column_' + (i + 1); renamed++; }
        var key = n.toLowerCase();
        if (seen[key]) { seen[key]++; n = n + '_' + seen[key]; renamed++; }
        else seen[key] = 1;
        return n;
      });
      data[0] = header;
      if (renamed) changes.push('Renamed ' + renamed + ' header(s)');
    }

    var width2 = data.length ? Math.max.apply(null, data.map(function (r) { return r.length; })) : 0;

    // Ragged rows: report them (with file row numbers) instead of silently
    // padding, the way csvclean and Papa Parse do. The header defines the
    // expected width.
    if (data.length > 1) {
      var expected = data[0].length;
      var ragged = [];
      for (var ri = 1; ri < data.length; ri++) {
        if (data[ri].length !== expected) ragged.push({ row: ri + 1, got: data[ri].length });
      }
      if (ragged.length) {
        var first = ragged.slice(0, 3).map(function (r) { return 'row ' + r.row + ' has ' + r.got; }).join(', ');
        issues.push({
          column: '', severity: 'warn',
          message: ragged.length + ' row(s) do not have the expected ' + expected + ' field(s) (' + first + (ragged.length > 3 ? ', …' : '') + '); short rows were padded, extra fields kept'
        });
      }
    }

    data = data.map(function (r) {
      var out = r.slice();
      while (out.length < width2) out.push('');
      return out;
    });

    if (o.dedupe && data.length > 1) {
      var seenRows = {};
      var out = [data[0]];
      var dropped = 0;
      for (var i = 1; i < data.length; i++) {
        var key = o.dedupeInsensitive ? data[i].join('\u0001').toLowerCase() : data[i].join('\u0001');
        if (seenRows[key]) { dropped++; continue; }
        seenRows[key] = 1;
        out.push(data[i]);
      }
      if (dropped) {
        changes.push('Removed ' + dropped + ' duplicate row(s)' + (o.dedupeInsensitive ? ' (matching except for letter case)' : ''));
      }
      data = out;
    }

    // Even after exact dedupe, say when rows only differ by case — the
    // classic "cairo / CAIRO" export problem.
    if (!o.dedupeInsensitive && data.length > 1) {
      var folded = {};
      var nearDupes = 0;
      data.slice(1).forEach(function (r) {
        var f = r.join('\u0001').toLowerCase();
        if (folded[f]) nearDupes++;
        folded[f] = 1;
      });
      if (nearDupes) {
        issues.push({
          column: '', severity: 'info',
          message: nearDupes + ' row(s) match another row except for letter case (e.g. "cairo" vs "CAIRO"); turn on case-insensitive dedupe to merge them'
        });
      }
    }

    var headers = data[0] || [];
    var body = data.slice(1);

    headers.forEach(function (name, col) {
      var values = body.map(function (r) { return r[col] == null ? '' : r[col]; });
      var filled = values.filter(function (v) { return String(v).trim() !== ''; });
      var dateish = DATEISH_HEADER.test(name);
      var serials = filled.filter(function (v) { return isSerialCandidate(v, dateish); }).length;
      var european = filled.filter(function (v) { return EURO_NUMBER.test(String(v).trim()); }).length;
      var usThousands = filled.filter(function (v) { return US_THOUSANDS.test(String(v).trim()); }).length;
      var currency = filled.filter(function (v) { return CURRENCY_PREFIX.test(String(v).trim()); }).length;
      var slashDates = filled.filter(function (v) { return SLASH_DATE.test(String(v).trim()) || ISO_SLASH_DATE.test(String(v).trim()); }).length;

      /* --- Excel serials --- */
      if (o.dates && filled.length) {
        var serialRatio = serials / filled.length;
        var convertSerials = dateish ? serials > 0 : serialRatio === 1;
        if (convertSerials && serials) {
          var converted = 0, phantom = 0;
          body.forEach(function (r) {
            var v = String(r[col] == null ? '' : r[col]).trim();
            if (isSerialCandidate(v, dateish)) {
              var iso = excelSerialToISO(v);
              if (iso) {
                if (Math.floor(Number(v)) === 60) phantom++;
                r[col] = iso; converted++;
              }
            }
          });
          if (converted) changes.push('Converted ' + converted + ' Excel date serial(s) in "' + name + '"');
          if (phantom) {
            issues.push({ column: name, severity: 'warn', message: phantom + ' value(s) in "' + name + '" are serial 60, Excel\'s 29 February 1900 — a day that never existed, kept literally' });
          }
        }

        /* --- Slash dates: 01/02/2024 --- */
        var slashRatio = slashDates / filled.length;
        if (slashRatio >= 0.6 && slashDates) {
          var detected = detectDateOrder(filled);
          var order = o.dateOrder !== 'auto' ? o.dateOrder : detected;
          if (order === 'dmy' || order === 'mdy') {
            var convertedS = 0;
            body.forEach(function (r) {
              var v = String(r[col] == null ? '' : r[col]).trim();
              var isoS = slashDateToISO(v, order);
              if (isoS) { r[col] = isoS; convertedS++; }
            });
            if (convertedS) {
              changes.push('Normalised ' + convertedS + ' date(s) in "' + name + '" to ISO (' + (order === 'dmy' ? 'day first' : 'month first') + ')');
            }
          } else if (detected === 'ambiguous') {
            issues.push({ column: name, severity: 'warn', message: '"' + name + '" mixes day-first and month-first dates that cannot be told apart (e.g. "' + filled[0] + '"); left unchanged — set the date order explicitly to convert them' });
          } else if (detected === 'mixed') {
            issues.push({ column: name, severity: 'warn', message: '"' + name + '" contains both day-first and month-first dates; left unchanged — a column with two date orders cannot be converted safely' });
          }
        }

        if (dateish) {
          var looksLikeDate = function (v) {
            var s = String(v).trim();
            return /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2})?)?$/.test(s) || s === '1900-02-29';
          };
          var remaining = body.map(function (r) { return String(r[col] == null ? '' : r[col]).trim(); })
            .filter(function (v) { return v !== ''; });
          var bad = remaining.filter(function (v) { return !looksLikeDate(v); });
          if (bad.length) issues.push({ column: name, severity: 'warn', message: bad.length + ' value(s) in "' + name + '" still do not look like dates, e.g. "' + bad[0] + '"' });
        }
      }

      /* --- Numbers: currency, European, US thousands --- */
      if (o.numbers && filled.length) {
        // Re-read the column: the date pass above may have rewritten values
        // (serials to ISO dates), and the junk check below must judge the
        // values as they now stand, not as they arrived.
        values = body.map(function (r) { return r[col] == null ? '' : r[col]; });
        filled = values.filter(function (v) { return String(v).trim() !== ''; });
        european = filled.filter(function (v) { return EURO_NUMBER.test(String(v).trim()); }).length;
        usThousands = filled.filter(function (v) { return US_THOUSANDS.test(String(v).trim()); }).length;
        currency = filled.filter(function (v) { return CURRENCY_PREFIX.test(String(v).trim()); }).length;
        var strippedCurrency = 0;
        if (currency / filled.length > 0.6) {
          body.forEach(function (r) {
            var v = String(r[col] == null ? '' : r[col]).trim();
            if (CURRENCY_PREFIX.test(v)) { r[col] = v.replace(CURRENCY_PREFIX, ''); strippedCurrency++; }
          });
          if (strippedCurrency) changes.push('Removed a currency symbol from ' + strippedCurrency + ' value(s) in "' + name + '"');
          values = body.map(function (r) { return r[col] == null ? '' : r[col]; });
          filled = values.filter(function (v) { return String(v).trim() !== ''; });
          european = filled.filter(function (v) { return EURO_NUMBER.test(String(v).trim()); }).length;
          usThousands = filled.filter(function (v) { return US_THOUSANDS.test(String(v).trim()); }).length;
        }

        if (european / filled.length > 0.6) {
          var usStyle = filled.filter(function (v) { return /^-?\d+\.\d{1,2}$/.test(String(v).trim()); }).length;
          if (usStyle) issues.push({ column: name, severity: 'info', message: '"' + name + '" mixes decimal separators: ' + usStyle + ' value(s) use 12.34 while the rest use 12,34' });
          var convertedN = 0;
          body.forEach(function (r) {
            var v = String(r[col] == null ? '' : r[col]).trim();
            if (EURO_NUMBER.test(v)) { r[col] = v.replace(/\./g, '').replace(',', '.'); convertedN++; }
            else if (EURO_THOUSANDS.test(v)) { r[col] = v.replace(/\./g, ''); convertedN++; }
          });
          if (convertedN) changes.push('Normalised ' + convertedN + ' number(s) in "' + name + '" from 1.234,56 to 1234.56');
        } else if (usThousands / filled.length > 0.6 || (usThousands > 0 && filled.filter(function (v) { return String(v).indexOf(',') !== -1; }).every(function (v) { return US_THOUSANDS.test(String(v).trim()); }))) {
          // Either most values use thousands separators, or every value
          // that contains a comma is a thousands separator (the rest are
          // plain decimals like 99.00, which need no conversion).
          var convertedU = 0;
          body.forEach(function (r) {
            var v = String(r[col] == null ? '' : r[col]).trim();
            if (US_THOUSANDS.test(v)) { r[col] = v.replace(/,/g, ''); convertedU++; }
          });
          if (convertedU) changes.push('Normalised ' + convertedU + ' number(s) in "' + name + '" from 1,234.56 to 1234.56');
        } else {
          // A column mixing US and European styles cannot be converted
          // column-wide, and converting each value by its own pattern
          // would guess wrong on bare values like "1,234" — so say so
          // and leave the numbers alone.
          if (european > 0 && usThousands > 0) {
            issues.push({ column: name, severity: 'info', message: '"' + name + '" mixes European (12,34) and US (1,234.56) number styles; left unchanged' });
          }
          // A column that is mostly one thousands style but has a bare
          // "1.234" in it: that value is ambiguous (1234 or 1.234), so
          // flag it instead of guessing.
          var ambiguous = filled.filter(function (v) { return EURO_THOUSANDS.test(String(v).trim()); });
          if (ambiguous.length && european > 0) {
            issues.push({ column: name, severity: 'warn', message: ambiguous.length + ' value(s) in "' + name + '" look like thousands ("' + ambiguous[0] + '") but the column is not consistently European; left unchanged' });
          }
        }

        // Junk in a mostly-numeric column (e.g. "abc" among amounts).
        // Judge the values after conversion, not before: "1.234,50" only
        // becomes numeric once it has been normalised to 1234.50.
        var afterValues = body.map(function (r) { return r[col] == null ? '' : r[col]; });
        var afterFilled = afterValues.filter(function (v) { return String(v).trim() !== ''; });
        var numeric = afterFilled.filter(function (v) { return PLAIN_NUMBER.test(String(v).trim()); }).length;
        if (afterFilled.length && numeric / afterFilled.length >= 0.6 && numeric < afterFilled.length) {
          var junk = afterFilled.filter(function (v) { return !PLAIN_NUMBER.test(String(v).trim()); });
          issues.push({ column: name, severity: 'warn', message: junk.length + ' non-numeric value(s) in "' + name + '", e.g. "' + junk[0] + '"' });
        }
      }

      /* --- Emails: flag whenever the column is about email, not only
             when most of it already validates. An "@" counts only when it
             sits inside a word ("omar@example"), not when it is a word on
             its own ("no @ in email"). --- */
      var emailish = EMAIL_HEADER.test(name) || filled.filter(function (v) { return /[^@\s]+@[^@\s]+/.test(String(v)); }).length >= 1;
      if (emailish && filled.length) {
        var invalid = filled.filter(function (v) { return !EMAIL.test(String(v).trim()); });
        if (invalid.length) issues.push({ column: name, severity: 'error', message: invalid.length + ' invalid email(s) in "' + name + '", e.g. "' + invalid[0] + '"' });
      }

      var emptyRatio = values.length ? (values.length - filled.length) / values.length : 0;
      if (emptyRatio > 0.5 && values.length > 2) {
        issues.push({ column: name, severity: 'info', message: '"' + name + '" is ' + Math.round(emptyRatio * 100) + '% empty' });
      }
    });

    var columns = headers.map(function (name, col) {
      var values = body.map(function (r) { return r[col] == null ? '' : r[col]; });
      var filled = values.filter(function (v) { return String(v).trim() !== ''; });
      var distinct = {};
      filled.forEach(function (v) { distinct[v] = 1; });
      var type = guessType(values);
      var profile = {
        name: name,
        type: type,
        filled: filled.length,
        empty: values.length - filled.length,
        distinct: Object.keys(distinct).length,
        min: null, max: null, mean: null
      };
      if (type === 'number' && filled.length) {
        var nums = filled.map(function (v) { return Number(String(v).trim()); }).filter(function (x) { return isFinite(x); });
        if (nums.length) {
          profile.min = Math.min.apply(null, nums);
          profile.max = Math.max.apply(null, nums);
          profile.mean = round2(nums.reduce(function (a, b) { return a + b; }, 0) / nums.length);
        }
      }
      return profile;
    });

    return {
      rows: data,
      headers: headers,
      body: body,
      columns: columns,
      changes: changes,
      issues: issues,
      stats: { inputRows: inputRows, outputRows: Math.max(0, data.length - 1), columns: headers.length }
    };
  }

  function toMarkdownReport(result, meta) {
    var lines = ['# csvdoctor report', ''];
    if (meta) {
      lines.push('- Input: ' + (meta.file || 'pasted text'));
      lines.push('- Delimiter: ' + (meta.delimiter === '\t' ? 'tab' : (meta.delimiter || 'auto')) + (meta.singleColumn ? ' (single column — no delimiter found)' : ''));
      lines.push('- Encoding: ' + (meta.repaired ? 'double-encoded text repaired (UTF-8 read as Windows-1252' + (meta.passes > 1 ? ', ' + meta.passes + ' layers' : '') + ')' : 'clean UTF-8'));
      if (meta.dateOrder && meta.dateOrder !== 'auto') lines.push('- Date order: ' + (meta.dateOrder === 'dmy' ? 'day first' : 'month first'));
    }
    lines.push('- Rows: ' + result.stats.inputRows + ' in, ' + result.stats.outputRows + ' out');
    lines.push('- Columns: ' + result.stats.columns);
    lines.push('');
    lines.push('## Changes');
    lines.push('');
    if (!result.changes.length) lines.push('Nothing needed repairing.');
    else result.changes.forEach(function (c) { lines.push('- ' + c); });
    lines.push('');
    lines.push('## Column profile');
    lines.push('');
    var hasStats = result.columns.some(function (c) { return c.min != null; });
    if (hasStats) {
      lines.push('| Column | Type | Filled | Empty | Distinct | Min | Max | Mean |');
      lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
      result.columns.forEach(function (c) {
        lines.push('| ' + c.name + ' | ' + c.type + ' | ' + c.filled + ' | ' + c.empty + ' | ' + c.distinct + ' | ' + (c.min == null ? '—' : c.min) + ' | ' + (c.max == null ? '—' : c.max) + ' | ' + (c.mean == null ? '—' : c.mean) + ' |');
      });
    } else {
      lines.push('| Column | Type | Filled | Empty | Distinct |');
      lines.push('| --- | --- | --- | --- | --- |');
      result.columns.forEach(function (c) {
        lines.push('| ' + c.name + ' | ' + c.type + ' | ' + c.filled + ' | ' + c.empty + ' | ' + c.distinct + ' |');
      });
    }
    lines.push('');
    lines.push('## Issues');
    lines.push('');
    if (!result.issues.length) lines.push('No issues found.');
    else result.issues.forEach(function (i) { lines.push('- **' + i.severity + '** ' + (i.column ? i.column + ': ' : '') + i.message); });
    return lines.join('\n') + '\n';
  }

  return {
    version: VERSION,
    repairMojibake: repairMojibake,
    sniffDelimiter: sniffDelimiter,
    parseDelimited: parseDelimited,
    parseDelimitedWithErrors: parseDelimitedWithErrors,
    toDelimited: toDelimited,
    excelSerialToISO: excelSerialToISO,
    isExcelSerial: isExcelSerial,
    detectDateOrder: detectDateOrder,
    slashDateToISO: slashDateToISO,
    guessType: guessType,
    cleanTable: cleanTable,
    toMarkdownReport: toMarkdownReport
  };
});
