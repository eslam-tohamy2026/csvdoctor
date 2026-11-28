/* csvdoctor - repairs messy CSV: double-encoded text, delimiters, dates, numbers, dupes.
   Zero dependencies. Works in the browser and in Node. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Csvdoctor = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var CP1252_HIGH = {
    0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
    0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
    0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
    0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
    0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
  };

  var MOJIBAKE_HINT = /(Ã.|Â.|â€.|Ø.|Ù.|ï»¿|Ð.|Ñ.)/;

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
    var m = text.match(/Ã.|Â.|â€.|Ø.|Ù.|ï»¿/g);
    return m ? m.length : 0;
  }

  function repairMojibake(text) {
    if (!MOJIBAKE_HINT.test(text)) return { text: text, changed: false, cells: 0 };
    var bytes = toCp1252Bytes(text);
    if (!bytes) return { text: text, changed: false, cells: 0 };
    var decoded = utf8DecodeStrict(bytes);
    if (decoded == null) return { text: text, changed: false, cells: 0 };
    var before = countMojibake(text);
    var after = countMojibake(decoded);
    if (after >= before) return { text: text, changed: false, cells: 0 };
    return { text: decoded, changed: true, cells: before };
  }

  function sniffDelimiter(text) {
    var candidates = [',', ';', '\t', '|'];
    var best = { delimiter: ',', score: -1, columns: 1 };
    candidates.forEach(function (d) {
      var rows = parseDelimited(text, d, 40);
      if (!rows.length) return;
      var counts = {};
      rows.forEach(function (r) { counts[r.length] = (counts[r.length] || 0) + 1; });
      var mode = 1, modeCount = 0;
      Object.keys(counts).forEach(function (k) {
        if (counts[k] > modeCount) { modeCount = counts[k]; mode = Number(k); }
      });
      if (mode < 2) return;
      var score = (modeCount / rows.length) * 100 + mode;
      if (score > best.score) best = { delimiter: d, score: score, columns: mode, consistency: modeCount / rows.length };
    });
    return best;
  }

  function parseDelimited(text, delimiter, limit) {
    var rows = [];
    var row = [];
    var field = '';
    var inQuotes = false;
    var i = 0;
    var n = text.length;
    delimiter = delimiter || ',';
    if (text.charCodeAt(0) === 0xFEFF) i = 1;
    while (i < n) {
      var ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
          inQuotes = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { inQuotes = true; i++; continue; }
      if (ch === delimiter) { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') {
        row.push(field); rows.push(row); row = []; field = ''; i++;
        if (limit && rows.length >= limit) return rows;
        continue;
      }
      field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    return rows;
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

  function excelSerialToISO(n) {
    var ms = Date.UTC(1899, 11, 30) + Math.round(Number(n)) * 86400000;
    var d = new Date(ms);
    if (isNaN(d.getTime())) return null;
    return d.toISOString().slice(0, 10);
  }

  var EURO_NUMBER = /^-?\d{1,3}(\.\d{3})*,\d+$/;
  var PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;
  var DATEISH_HEADER = /(date|day|dob|birth|signup|created|updated|expiry|expires|تاريخ|ميلاد)/i;
  var EMAIL = /^[^@\s]+@[^@\s]+\.[A-Za-z]{2,}$/;

  function guessType(values) {
    var filled = values.filter(function (v) { return String(v).trim() !== ''; });
    if (!filled.length) return 'empty';
    var checks = {
      number: function (v) { return PLAIN_NUMBER.test(v.trim()) || EURO_NUMBER.test(v.trim()); },
      date: function (v) { return /^\d{4}-\d{2}-\d{2}$/.test(v.trim()) || /^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(v.trim()); },
      email: function (v) { return EMAIL.test(v.trim()); },
      url: function (v) { return /^https?:\/\/\S+$/i.test(v.trim()); },
      boolean: function (v) { return /^(true|false|yes|no|y|n|0|1)$/i.test(v.trim()); }
    };
    var best = 'text', bestRatio = 0.6;
    Object.keys(checks).forEach(function (type) {
      var hits = filled.filter(checks[type]).length / filled.length;
      if (hits > bestRatio) { best = type; bestRatio = hits; }
    });
    return best;
  }

  function cleanTable(rows, options) {
    var o = Object.assign({ trim: true, dedupe: true, dates: true, numbers: true, headers: true, dropEmpty: true }, options || {});
    var changes = [];
    var issues = [];
    var inputRows = rows.length;
    var data = rows.map(function (r) { return r.slice(); });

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
        var used = data.some(function (r) { return String(r[c] == null ? '' : r[c]).trim() !== ''; });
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

    var width2 = Math.max.apply(null, data.map(function (r) { return r.length; }));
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
        var key = data[i].join('\u0001');
        if (seenRows[key]) { dropped++; continue; }
        seenRows[key] = 1;
        out.push(data[i]);
      }
      if (dropped) changes.push('Removed ' + dropped + ' duplicate row(s)');
      data = out;
    }

    var headers = data[0] || [];
    var body = data.slice(1);

    headers.forEach(function (name, col) {
      var values = body.map(function (r) { return r[col] == null ? '' : r[col]; });
      var filled = values.filter(function (v) { return String(v).trim() !== ''; });
      var dateish = DATEISH_HEADER.test(name);
      var serials = filled.filter(function (v) { return /^\d{5}(\.\d+)?$/.test(String(v).trim()); }).length;
      var european = filled.filter(function (v) { return EURO_NUMBER.test(String(v).trim()); }).length;

      var looksLikeDate = function (v) {
        var s = String(v).trim();
        return /^\d{4}-\d{2}-\d{2}$/.test(s) || /^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(s);
      };
      if (o.dates && filled.length && (dateish || serials === filled.length)) {
        var converted = 0;
        body.forEach(function (r) {
          var v = String(r[col] == null ? '' : r[col]).trim();
          if (/^\d{5}(\.\d+)?$/.test(v)) {
            var iso = excelSerialToISO(v);
            if (iso) { r[col] = iso; converted++; }
          }
        });
        if (converted) changes.push('Converted ' + converted + ' Excel date serial(s) in "' + name + '"');
        if (dateish) {
          var remaining = body.map(function (r) { return String(r[col] == null ? '' : r[col]).trim(); })
            .filter(function (v) { return v !== ''; });
          var bad = remaining.filter(function (v) { return !looksLikeDate(v); });
          if (bad.length) issues.push({ column: name, severity: 'warn', message: bad.length + ' value(s) in "' + name + '" still do not look like dates, e.g. "' + bad[0] + '"' });
        }
      }

      if (o.numbers && filled.length && european / filled.length > 0.6) {
        var usStyle = filled.filter(function (v) { return /^-?\d+\.\d{1,2}$/.test(String(v).trim()); }).length;
        if (usStyle) issues.push({ column: name, severity: 'info', message: '"' + name + '" mixes decimal separators: ' + usStyle + ' value(s) use 12.34 while the rest use 12,34' });
        var convertedN = 0;
        body.forEach(function (r) {
          var v = String(r[col] == null ? '' : r[col]).trim();
          if (EURO_NUMBER.test(v)) {
            r[col] = v.replace(/\./g, '').replace(',', '.');
            convertedN++;
          }
        });
        if (convertedN) changes.push('Normalised ' + convertedN + ' number(s) in "' + name + '" from 1.234,56 to 1234.56');
      }

      var type = guessType(values);
      if (type === 'email') {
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
      return {
        name: name,
        type: guessType(values),
        filled: filled.length,
        empty: values.length - filled.length,
        distinct: Object.keys(distinct).length
      };
    });

    return {
      rows: data,
      headers: headers,
      body: body,
      columns: columns,
      changes: changes,
      issues: issues,
      stats: { inputRows: inputRows, outputRows: data.length - 1, columns: headers.length }
    };
  }

  function toMarkdownReport(result, meta) {
    var lines = ['# csvdoctor report', ''];
    if (meta) {
      lines.push('- Input: ' + (meta.file || 'pasted text'));
      lines.push('- Delimiter: ' + (meta.delimiter === '\t' ? 'tab' : meta.delimiter));
      lines.push('- Encoding: ' + (meta.repaired ? 'double-encoded text repaired (UTF-8 read as Windows-1252)' : 'clean UTF-8'));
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
    lines.push('| Column | Type | Filled | Empty | Distinct |');
    lines.push('| --- | --- | --- | --- | --- |');
    result.columns.forEach(function (c) {
      lines.push('| ' + c.name + ' | ' + c.type + ' | ' + c.filled + ' | ' + c.empty + ' | ' + c.distinct + ' |');
    });
    lines.push('');
    lines.push('## Issues');
    lines.push('');
    if (!result.issues.length) lines.push('No issues found.');
    else result.issues.forEach(function (i) { lines.push('- **' + i.severity + '** ' + i.column + ': ' + i.message); });
    return lines.join('\n') + '\n';
  }

  return {
    repairMojibake: repairMojibake,
    sniffDelimiter: sniffDelimiter,
    parseDelimited: parseDelimited,
    toDelimited: toDelimited,
    excelSerialToISO: excelSerialToISO,
    guessType: guessType,
    cleanTable: cleanTable,
    toMarkdownReport: toMarkdownReport
  };
});
