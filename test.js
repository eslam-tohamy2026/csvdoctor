'use strict';
var assert = require('assert');
var fs = require('fs');
var os = require('os');
var path = require('path');
var cp = require('child_process');
var C = require('./app.js');

var tests = [];
function test(name, fn) { tests.push([name, fn]); }

function mojibake(s) {
  // take UTF-8 bytes and read them back as Windows-1252, like a broken export does
  var bytes = Buffer.from(s, 'utf8');
  var map = { 0x80: '\u20AC', 0x82: '\u201A', 0x83: '\u0192', 0x84: '\u201E', 0x85: '\u2026', 0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02C6', 0x89: '\u2030', 0x8A: '\u0160', 0x8B: '\u2039', 0x8C: '\u0152', 0x8E: '\u017D', 0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201C', 0x94: '\u201D', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014', 0x98: '\u02DC', 0x99: '\u2122', 0x9A: '\u0161', 0x9B: '\u203A', 0x9C: '\u0153', 0x9E: '\u017E', 0x9F: '\u0178' };
  var out = '';
  for (var i = 0; i < bytes.length; i++) {
    var b = bytes[i];
    out += b < 0x80 ? String.fromCharCode(b) : (map[b] || String.fromCharCode(b));
  }
  return out;
}

test('repairs Arabic text that was UTF-8 read as Windows-1252', function () {
  var broken = mojibake('أهلا وسهلا');
  assert.notEqual(broken, 'أهلا وسهلا');
  var fixed = C.repairMojibake(broken);
  assert.equal(fixed.changed, true);
  assert.equal(fixed.text, 'أهلا وسهلا');
});

test('leaves clean text alone', function () {
  var r = C.repairMojibake('name,email\nAhmed,ahmed@example.com\n');
  assert.equal(r.changed, false);
  assert.equal(r.text, 'name,email\nAhmed,ahmed@example.com\n');
});

test('sniffs comma, semicolon, tab and pipe', function () {
  assert.equal(C.sniffDelimiter('a,b,c\n1,2,3\n4,5,6\n').delimiter, ',');
  assert.equal(C.sniffDelimiter('a;b;c\n1;2;3\n4;5;6\n').delimiter, ';');
  assert.equal(C.sniffDelimiter('a\tb\tc\n1\t2\t3\n').delimiter, '\t');
  assert.equal(C.sniffDelimiter('a|b|c\n1|2|3\n').delimiter, '|');
});

test('parses quotes, escaped quotes and newlines inside a field', function () {
  var rows = C.parseDelimited('a,"b, with comma","line\nbreak"\n1,"say ""hi""",2\n', ',');
  assert.equal(rows.length, 2);
  assert.equal(rows[0][1], 'b, with comma');
  assert.equal(rows[0][2], 'line\nbreak');
  assert.equal(rows[1][1], 'say "hi"');
});

test('writes quotes back only where they are needed', function () {
  var rows = [['a', 'b,c', 'd"e'], ['1', '2', '3']];
  var out = C.toDelimited(rows, ',');
  assert.ok(out.indexOf('"b,c"') !== -1);
  assert.ok(out.indexOf('"d""e"') !== -1);
  var back = C.parseDelimited(out, ',');
  assert.deepEqual(back, rows);
});

test('converts an Excel date serial', function () {
  assert.equal(C.excelSerialToISO(45292), '2024-01-01');
  assert.equal(C.excelSerialToISO(1), '1899-12-31');
});

test('cleans rows: trims, drops empties, dedupes', function () {
  var rows = [
    ['name', 'city'],
    ['  Ahmed  ', ' cairo '],
    ['', ''],
    ['Ahmed', 'cairo'],
    ['Sara', 'Giza']
  ];
  var r = C.cleanTable(rows, {});
  assert.equal(r.stats.outputRows, 2);
  assert.equal(r.rows[1][0], 'Ahmed');
  assert.ok(r.changes.join(' ').indexOf('duplicate') !== -1);
});

test('converts date serials in a date column and flags junk dates', function () {
  var rows = [['name', 'signup_date'], ['a', '45292'], ['b', 'not a date']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][1], '2024-01-01');
  assert.equal(r.rows[2][1], 'not a date');
  assert.ok(r.issues.some(function (i) { return i.column === 'signup_date' && i.severity === 'warn'; }));
});

test('normalises European numbers', function () {
  var rows = [['item', 'amount'], ['a', '1.234,50'], ['b', '89,90'], ['c', '250,75']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][1], '1234.50');
  assert.equal(r.rows[2][1], '89.90');
  assert.equal(r.rows[3][1], '250.75');
});

test('leaves plain decimal numbers alone', function () {
  var rows = [['item', 'amount'], ['a', '12.00'], ['b', '7.50']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][1], '12.00');
  assert.equal(r.rows[2][1], '7.50');
});

test('flags invalid emails', function () {
  var rows = [['email'], ['a@example.com'], ['b@example'], ['c@example.org']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.issues.filter(function (i) { return i.column === 'email'; }).length, 1);
});

test('renames duplicate and empty headers', function () {
  var rows = [['name', 'name', ''], ['a', 'b', 'c']];
  var r = C.cleanTable(rows, {});
  assert.deepEqual(r.headers, ['name', 'name_2', 'column_3']);
});

test('sample file repairs end to end through the CLI', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvdoctor-'));
  var out = path.join(dir, 'clean.csv');
  var res = cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), path.join(__dirname, 'samples/messy.csv'), '--out', out, '--json'], { encoding: 'utf8' });
  var data = JSON.parse(res);
  assert.equal(data.repaired, true);
  assert.equal(data.delimiter, ';');
  assert.ok(data.changes.join(' ').indexOf('Excel date serial') !== -1);
  var text = fs.readFileSync(out, 'utf8');
  assert.ok(text.indexOf('سارة حسن') !== -1, 'Arabic repaired in the output');
  assert.ok(text.indexOf('2024-01-01') !== -1, 'date serial converted');
  assert.ok(text.indexOf('1234.50') !== -1, 'european number normalised');
});

test('CLI writes JSON rows when asked', function () {
  var dir = fs.mkdtempSync(path.join(os.tmpdir(), 'csvdoctor-'));
  var out = path.join(dir, 'clean.json');
  cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), path.join(__dirname, 'samples/messy.csv'), '--out', out, '--format', 'json'], { stdio: 'pipe' });
  var rows = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(Array.isArray(rows));
  assert.ok(rows[0].email.indexOf('@') !== -1);
});

test('CLI fail-on error returns 1 for the messy sample', function () {
  var status = 0;
  try {
    cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js'), path.join(__dirname, 'samples/messy.csv'), '--fail-on', 'error'], { stdio: 'pipe' });
  } catch (e) { status = e.status; }
  assert.equal(status, 1);
});

test('markdown report lists changes and columns', function () {
  var rows = C.parseDelimited(fs.readFileSync(path.join(__dirname, 'samples/messy.csv'), 'utf8').replace(/^.*$/m, 'x'), ';');
  var r = C.cleanTable([['a', 'b'], ['1', '2']], {});
  var md = C.toMarkdownReport(r, { file: 'x.csv', delimiter: ';', repaired: false });
  assert.ok(md.indexOf('# csvdoctor report') === 0);
  assert.ok(md.indexOf('Column profile') !== -1);
});

var failed = 0;
tests.forEach(function (t) {
  try { t[1](); console.log('  ok  ' + t[0]); }
  catch (e) { failed++; console.log('  FAIL ' + t[0] + '\n       ' + e.message); }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
