#!/usr/bin/env node
/* csvdoctor CLI 2.0.0 - repairs messy CSV. No dependencies. */
'use strict';
var fs = require('fs');
var path = require('path');
var C = require('./app.js');
var PKG_VERSION = '2.0.0';
try { PKG_VERSION = require('./package.json').version; } catch (e) { /* fall back to the constant */ }

var HELP = [
  'csvdoctor ' + PKG_VERSION + ' - repair messy CSV files',
  '',
  'Usage: node cli.js <file.csv> [options]',
  '       cat data.csv | node cli.js - [options]',
  '',
  'Options:',
  '  --out <file|->       write the cleaned file ("-" writes to stdout; default: report only)',
  '  --format <csv|tsv|json>  output format (default: csv)',
  '  --delimiter <auto|,|;|tab||>  input delimiter (default: auto)',
  '  --encoding <utf8|windows-1252|latin1>  input encoding (default: utf8)',
  '  --date-order <auto|dmy|mdy>  how to read 01/02/2024 (default: auto-detect)',
  '  --report <file.md>  write a markdown report',
  '  --bom               start the output with a UTF-8 BOM (Excel-friendly)',
  '  --no-repair         leave double-encoded text alone',
  '  --no-trim           keep whitespace',
  '  --no-dedupe         keep duplicate rows',
  '  --dedupe-insensitive  dedupe rows that differ only by letter case',
  '  --no-dates          keep Excel date serials as numbers',
  '  --no-numbers        keep 1.234,56 style numbers',
  '  --dry-run           report what would change; write nothing',
  '  --json              machine readable summary',
  '  --fail-on <error|warn|none>  exit 1 at this level (default none)',
  '  --help, --version',
  '',
  'Exit codes: 0 ok, 1 issues at the fail level, 2 usage error.'
].join('\n');

function val(argv, name) { var i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; }

function failUsage(msg) {
  process.stderr.write('csvdoctor: ' + msg + '\n');
  process.stderr.write('Run with --help for usage.\n');
  return 2;
}

function decodeBuffer(buf, encoding) {
  // TextDecoder with fatal:false keeps undecodable bytes as U+FFFD instead
  // of throwing; the repair pass can still fix double-encoded text after it.
  try {
    return new TextDecoder(encoding, { fatal: false }).decode(buf);
  } catch (e) {
    return null;
  }
}

function main(argv) {
  if (!argv.length || argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if (argv.indexOf('--version') !== -1) { process.stdout.write('csvdoctor ' + PKG_VERSION + '\n'); return 0; }

  var takesValue = ['--out', '--format', '--delimiter', '--report', '--fail-on', '--encoding', '--date-order'];
  var positional = [];
  for (var k = 0; k < argv.length; k++) {
    if (takesValue.indexOf(argv[k]) !== -1) { k++; continue; }
    if (argv[k].charAt(0) === '-') {
      if (['--bom', '--no-repair', '--no-trim', '--no-dedupe', '--dedupe-insensitive',
           '--no-dates', '--no-numbers', '--dry-run', '--json', '--help', '--version'].indexOf(argv[k]) === -1) {
        return failUsage('unknown option: ' + argv[k]);
      }
      continue;
    }
    positional.push(argv[k]);
  }
  var file = positional[0];
  if (positional.length > 1) return failUsage('only one input file is supported');

  var format = val(argv, '--format') || 'csv';
  if (['csv', 'tsv', 'json'].indexOf(format) === -1) return failUsage('--format must be csv, tsv or json');
  var failOn = val(argv, '--fail-on') || 'none';
  if (['error', 'warn', 'none'].indexOf(failOn) === -1) return failUsage('--fail-on must be error, warn or none');
  var dateOrder = val(argv, '--date-order') || 'auto';
  if (['auto', 'dmy', 'mdy'].indexOf(dateOrder) === -1) return failUsage('--date-order must be auto, dmy or mdy');
  var encoding = val(argv, '--encoding') || 'utf8';
  var encMap = { 'utf8': 'utf-8', 'utf-8': 'utf-8', 'windows-1252': 'windows-1252', 'latin1': 'windows-1252', 'iso-8859-1': 'windows-1252' };
  if (!encMap[encoding]) return failUsage('--encoding must be utf8, windows-1252 or latin1');
  var delimArg = val(argv, '--delimiter');
  if (delimArg && ['auto', ',', ';', 'tab', '\\t', '|'].indexOf(delimArg) === -1) {
    return failUsage('--delimiter must be auto, ",", ";", "tab" or "|"');
  }

  var rawBuf;
  if (!file || file === '-') rawBuf = fs.readFileSync(0);
  else {
    if (!fs.existsSync(file)) { process.stderr.write('csvdoctor: no such file: ' + file + '\n'); return 2; }
    rawBuf = fs.readFileSync(file);
  }
  var raw = decodeBuffer(rawBuf, encMap[encoding]);
  if (raw == null) return failUsage('could not decode the input as ' + encoding);
  if (!raw.trim()) { process.stderr.write('csvdoctor: nothing to read\n'); return 2; }

  var repaired = { changed: false, cells: 0, passes: 0 };
  if (argv.indexOf('--no-repair') === -1) {
    repaired = C.repairMojibake(raw);
    if (repaired.changed) raw = repaired.text;
  }

  var sniffed = C.sniffDelimiter(raw);
  var delimiter;
  if (!delimArg || delimArg === 'auto') delimiter = sniffed.delimiter;
  else if (delimArg === 'tab' || delimArg === '\\t') delimiter = '\t';
  else delimiter = delimArg;

  var parsed = C.parseDelimitedWithErrors(raw, delimiter);
  var result = C.cleanTable(parsed.rows, {
    trim: argv.indexOf('--no-trim') === -1,
    dedupe: argv.indexOf('--no-dedupe') === -1,
    dedupeInsensitive: argv.indexOf('--dedupe-insensitive') !== -1,
    dates: argv.indexOf('--no-dates') === -1,
    numbers: argv.indexOf('--no-numbers') === -1,
    dateOrder: dateOrder,
    parseErrors: parsed.errors
  });
  if (repaired.changed) {
    result.changes.unshift('Repaired double-encoded text (UTF-8 read as Windows-1252) in ' + repaired.cells + ' place(s)' + (repaired.passes > 1 ? ' (' + repaired.passes + ' layers undone)' : ''));
  }

  var dryRun = argv.indexOf('--dry-run') !== -1;
  var outPath = val(argv, '--out');
  var reportPath = val(argv, '--report');
  var outText = null;
  if (outPath) {
    if (format === 'json') {
      outText = JSON.stringify(result.body.map(function (row) {
        var obj = {};
        result.headers.forEach(function (h, i) { obj[h] = row[i]; });
        return obj;
      }), null, 2) + '\n';
    } else {
      outText = C.toDelimited(result.rows, format === 'tsv' ? '\t' : ',', argv.indexOf('--bom') !== -1);
    }
    if (!dryRun) {
      if (outPath === '-') process.stdout.write(outText);
      else fs.writeFileSync(outPath, outText, 'utf8');
    }
  }

  if (reportPath && !dryRun) {
    fs.writeFileSync(reportPath, C.toMarkdownReport(result, {
      file: file || 'stdin', delimiter: delimiter, repaired: repaired.changed,
      passes: repaired.passes, dateOrder: dateOrder, singleColumn: sniffed.singleColumn
    }), 'utf8');
  }

  if (argv.indexOf('--json') !== -1) {
    process.stdout.write(JSON.stringify({
      version: PKG_VERSION,
      file: file || null,
      delimiter: delimiter === '\t' ? 'tab' : delimiter,
      singleColumn: !!sniffed.singleColumn,
      encoding: encoding,
      repaired: repaired.changed,
      repairPasses: repaired.passes,
      stats: result.stats,
      changes: result.changes,
      issues: result.issues,
      columns: result.columns,
      parseErrors: parsed.errors,
      output: dryRun ? null : (outPath || null),
      dryRun: dryRun
    }, null, 2) + '\n');
  } else {
    var lines = [];
    lines.push((file || 'stdin') + '  [' + (delimiter === '\t' ? 'tab' : delimiter) + (sniffed.singleColumn ? ', single column' : '') + ']  ' + result.stats.inputRows + ' rows in, ' + result.stats.outputRows + ' out, ' + result.stats.columns + ' columns');
    result.changes.forEach(function (c) { lines.push('  fixed  ' + c); });
    result.issues.forEach(function (i) { lines.push('  ' + i.severity.toUpperCase().padEnd(5) + '  ' + i.message); });
    if (dryRun) lines.push('  dry run: nothing was written');
    else {
      if (outPath) lines.push('  wrote ' + (outPath === '-' ? 'stdout' : outPath) + ' [' + format + ']');
      if (reportPath) lines.push('  wrote ' + reportPath);
    }
    process.stdout.write(lines.join('\n') + '\n');
  }

  var errors = result.issues.filter(function (i) { return i.severity === 'error'; }).length;
  var warns = result.issues.filter(function (i) { return i.severity === 'warn'; }).length;
  var failed = failOn === 'error' ? errors > 0 : failOn === 'warn' ? errors + warns > 0 : false;
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
