#!/usr/bin/env node
/* csvdoctor CLI - repairs messy CSV. No dependencies. */
'use strict';
var fs = require('fs');
var path = require('path');
var C = require('./app.js');

var HELP = [
  'csvdoctor - repair messy CSV files',
  '',
  'Usage: node cli.js <file.csv> [options]',
  '       cat data.csv | node cli.js - [options]',
  '',
  'Options:',
  '  --out <file>        write the cleaned file (default: report only)',
  '  --format <csv|tsv|json>  output format (default: csv)',
  '  --delimiter <auto|,|;|tab||>  input delimiter (default: auto)',
  '  --report <file.md>  write a markdown report',
  '  --bom               start the output with a UTF-8 BOM (Excel-friendly)',
  '  --no-repair         leave double-encoded text alone',
  '  --no-trim           keep whitespace',
  '  --no-dedupe         keep duplicate rows',
  '  --no-dates          keep Excel date serials as numbers',
  '  --no-numbers        keep 1.234,56 style numbers',
  '  --json              machine readable summary',
  '  --fail-on <error|warn|none>  exit 1 at this level (default none)',
  '  --help, --version',
  '',
  'Exit codes: 0 ok, 1 issues at the fail level, 2 usage error.'
].join('\n');

function val(argv, name) { var i = argv.indexOf(name); return i === -1 ? null : argv[i + 1]; }

function main(argv) {
  if (!argv.length || argv.indexOf('--help') !== -1 || argv.indexOf('-h') !== -1) {
    process.stdout.write(HELP + '\n');
    return 0;
  }
  if (argv.indexOf('--version') !== -1) { process.stdout.write('csvdoctor 1.0.0\n'); return 0; }

  var takesValue = ['--out', '--format', '--delimiter', '--report', '--fail-on'];
  var positional = [];
  for (var k = 0; k < argv.length; k++) {
    if (takesValue.indexOf(argv[k]) !== -1) { k++; continue; }
    if (argv[k].charAt(0) !== '-') positional.push(argv[k]);
  }
  var file = positional[0];
  var raw;
  if (!file || file === '-') raw = fs.readFileSync(0, 'utf8');
  else {
    if (!fs.existsSync(file)) { process.stderr.write('csvdoctor: no such file: ' + file + '\n'); return 2; }
    raw = fs.readFileSync(file, 'utf8');
  }
  if (!raw.trim()) { process.stderr.write('csvdoctor: nothing to read\n'); return 2; }

  var repaired = { changed: false, cells: 0 };
  if (argv.indexOf('--no-repair') === -1) {
    repaired = C.repairMojibake(raw);
    if (repaired.changed) raw = repaired.text;
  }

  var delimArg = val(argv, '--delimiter');
  var delimiter;
  if (!delimArg || delimArg === 'auto') delimiter = C.sniffDelimiter(raw).delimiter;
  else if (delimArg === 'tab' || delimArg === '\\t') delimiter = '\t';
  else delimiter = delimArg;

  var rows = C.parseDelimited(raw, delimiter);
  var result = C.cleanTable(rows, {
    trim: argv.indexOf('--no-trim') === -1,
    dedupe: argv.indexOf('--no-dedupe') === -1,
    dates: argv.indexOf('--no-dates') === -1,
    numbers: argv.indexOf('--no-numbers') === -1
  });
  if (repaired.changed) result.changes.unshift('Repaired double-encoded text (UTF-8 read as Windows-1252) in ' + repaired.cells + ' place(s)');

  var format = val(argv, '--format') || 'csv';
  var outPath = val(argv, '--out');
  if (outPath) {
    var text;
    if (format === 'json') {
      text = JSON.stringify(result.body.map(function (row) {
        var obj = {};
        result.headers.forEach(function (h, i) { obj[h] = row[i]; });
        return obj;
      }), null, 2) + '\n';
    } else {
      text = C.toDelimited(result.rows, format === 'tsv' ? '\t' : ',', argv.indexOf('--bom') !== -1);
    }
    fs.writeFileSync(outPath, text, 'utf8');
  }

  var reportPath = val(argv, '--report');
  if (reportPath) {
    fs.writeFileSync(reportPath, C.toMarkdownReport(result, {
      file: file || 'stdin', delimiter: delimiter, repaired: repaired.changed
    }), 'utf8');
  }

  if (argv.indexOf('--json') !== -1) {
    process.stdout.write(JSON.stringify({
      file: file || null,
      delimiter: delimiter === '\t' ? 'tab' : delimiter,
      repaired: repaired.changed,
      stats: result.stats,
      changes: result.changes,
      issues: result.issues,
      columns: result.columns,
      output: outPath || null
    }, null, 2) + '\n');
  } else {
    var lines = [];
    lines.push((file || 'stdin') + '  [' + (delimiter === '\t' ? 'tab' : delimiter) + ']  ' + result.stats.inputRows + ' rows in, ' + result.stats.outputRows + ' out, ' + result.stats.columns + ' columns');
    result.changes.forEach(function (c) { lines.push('  fixed  ' + c); });
    result.issues.forEach(function (i) { lines.push('  ' + i.severity.toUpperCase().padEnd(5) + '  ' + i.message); });
    if (outPath) lines.push('  wrote ' + outPath + ' [' + format + ']');
    if (reportPath) lines.push('  wrote ' + reportPath);
    process.stdout.write(lines.join('\n') + '\n');
  }

  var failOn = val(argv, '--fail-on') || 'none';
  var errors = result.issues.filter(function (i) { return i.severity === 'error'; }).length;
  var warns = result.issues.filter(function (i) { return i.severity === 'warn'; }).length;
  var failed = failOn === 'error' ? errors > 0 : failOn === 'warn' ? errors + warns > 0 : false;
  return failed ? 1 : 0;
}

process.exitCode = main(process.argv.slice(2));
