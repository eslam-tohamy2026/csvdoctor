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

function tmpdir() { return fs.mkdtempSync(path.join(os.tmpdir(), 'csvdoctor-')); }
function cli(args, opts) {
  return cp.execFileSync(process.execPath, [path.join(__dirname, 'cli.js')].concat(args), Object.assign({ encoding: 'utf8' }, opts || {}));
}
function cliStatus(args) {
  try { cli(args, { stdio: 'pipe' }); return 0; }
  catch (e) { return e.status; }
}

/* --- v1 behaviour, kept --- */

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
  assert.equal(C.excelSerialToISO(1), '1900-01-01');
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
  var dir = tmpdir();
  var out = path.join(dir, 'clean.csv');
  var res = cli([path.join(__dirname, 'samples/messy.csv'), '--out', out, '--json']);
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
  var dir = tmpdir();
  var out = path.join(dir, 'clean.json');
  cli([path.join(__dirname, 'samples/messy.csv'), '--out', out, '--format', 'json'], { stdio: 'pipe' });
  var rows = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.ok(Array.isArray(rows));
  assert.ok(rows[0].email.indexOf('@') !== -1);
});

test('CLI fail-on error returns 1 for the messy sample', function () {
  var status = cliStatus([path.join(__dirname, 'samples/messy.csv'), '--fail-on', 'error']);
  assert.equal(status, 1);
});

test('markdown report lists changes and columns', function () {
  var r = C.cleanTable([['a', 'b'], ['1', '2']], {});
  var md = C.toMarkdownReport(r, { file: 'x.csv', delimiter: ';', repaired: false });
  assert.ok(md.indexOf('# csvdoctor report') === 0);
  assert.ok(md.indexOf('Column profile') !== -1);
});

/* --- v2: Excel serials --- */

test('Excel serials 1-59 are one day later than the naive epoch (Lotus bug)', function () {
  assert.equal(C.excelSerialToISO(1), '1900-01-01');
  assert.equal(C.excelSerialToISO(59), '1900-02-28');
  assert.equal(C.excelSerialToISO(61), '1900-03-01');
  assert.equal(C.excelSerialToISO(0), '1899-12-31');
});

test('Excel serial 60 is the phantom 29 February 1900, kept literally', function () {
  assert.equal(C.excelSerialToISO(60), '1900-02-29');
  var r = C.cleanTable([['signup_date'], ['60'], ['61']], {});
  assert.equal(r.rows[1][0], '1900-02-29');
  assert.ok(r.issues.some(function (i) { return i.message.indexOf('never existed') !== -1; }));
});

test('fractional Excel serials keep the time of day', function () {
  assert.equal(C.excelSerialToISO(45292.5), '2024-01-01T12:00:00');
  assert.equal(C.excelSerialToISO(45292.25), '2024-01-01T06:00:00');
  assert.equal(C.excelSerialToISO(45292), '2024-01-01');
});

test('Excel serials outside Excel\'s range are rejected', function () {
  assert.equal(C.excelSerialToISO(-1), null);
  assert.equal(C.excelSerialToISO(2958466), null);
  assert.equal(C.excelSerialToISO('not a number'), null);
  assert.equal(C.excelSerialToISO(2958465), '9999-12-31');
});

test('four-digit serials convert too', function () {
  var r = C.cleanTable([['signup_date'], ['3652'], ['3653']], {});
  assert.equal(r.rows[1][0], C.excelSerialToISO(3652));
  assert.equal(r.rows[2][0], C.excelSerialToISO(3653));
});

/* --- v2: mojibake --- */

test('repairs broken text on a line that also has genuine accented text', function () {
  var broken = 'price €5, café ' + mojibake('سارة') + ', ok';
  var fixed = C.repairMojibake(broken);
  assert.equal(fixed.changed, true);
  assert.ok(fixed.text.indexOf('سارة') !== -1);
  assert.ok(fixed.text.indexOf('€5') !== -1, 'genuine euro sign survives');
  assert.ok(fixed.text.indexOf('café') !== -1, 'genuine accent survives');
});

test('undoes text that was mangled twice', function () {
  var twice = mojibake(mojibake('سارة'));
  assert.notEqual(twice, mojibake('سارة'));
  var fixed = C.repairMojibake(twice);
  assert.equal(fixed.text, 'سارة');
  assert.equal(fixed.passes, 2);
});

test('leaves genuine curly quotes and euro signs alone', function () {
  var text = '“quoted” — €5, café';
  var r = C.repairMojibake(text);
  assert.equal(r.changed, false);
  assert.equal(r.text, text);
});

/* --- v2: parser --- */

test('lone carriage returns end rows (old Mac line endings)', function () {
  var rows = C.parseDelimited('a,b\r1,2\r3,4\r', ',');
  assert.deepEqual(rows, [['a', 'b'], ['1', '2'], ['3', '4']]);
});

test('a quote in the middle of a field is data, not syntax', function () {
  var rows = C.parseDelimited('a,b\nsay "hi",2\n', ',');
  assert.equal(rows[1][0], 'say "hi"');
});

test('an unterminated quote is reported with its row number', function () {
  var parsed = C.parseDelimitedWithErrors('a,b\n"unterminated,2\n3,4\n', ',');
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.errors[0].row, 2);
  assert.ok(parsed.errors[0].type.indexOf('Unterminated') !== -1);
});

test('a clean file parses with no errors', function () {
  var parsed = C.parseDelimitedWithErrors('a,b\n1,2\n', ',');
  assert.deepEqual(parsed.errors, []);
  assert.deepEqual(parsed.rows, [['a', 'b'], ['1', '2']]);
});

test('a single-column file says so instead of pretending the delimiter is a comma', function () {
  var s = C.sniffDelimiter('name\nAhmed\nSara\n');
  assert.equal(s.singleColumn, true);
  assert.equal(s.columns, 1);
});

/* --- v2: slash dates --- */

test('day-first slash dates are detected and normalised', function () {
  var rows = [['signup_date'], ['13/02/2024'], ['14/03/2024']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '2024-02-13');
  assert.equal(r.rows[2][0], '2024-03-14');
});

test('month-first slash dates are detected and normalised', function () {
  var rows = [['signup_date'], ['02/13/2024'], ['03/14/2024']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '2024-02-13');
  assert.equal(r.rows[2][0], '2024-03-14');
});

test('ambiguous slash dates are left alone with a warning', function () {
  var rows = [['signup_date'], ['01/02/2024'], ['03/04/2024']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '01/02/2024');
  assert.ok(r.issues.some(function (i) { return i.message.indexOf('cannot be told apart') !== -1; }));
});

test('an explicit date order converts ambiguous slash dates', function () {
  var rows = [['signup_date'], ['01/02/2024'], ['03/04/2024']];
  var r = C.cleanTable(rows, { dateOrder: 'mdy' });
  assert.equal(r.rows[1][0], '2024-01-02');
  assert.equal(r.rows[2][0], '2024-03-04');
});

test('a column mixing day-first and month-first dates is flagged, not guessed', function () {
  var rows = [['signup_date'], ['13/02/2024'], ['02/13/2024']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '13/02/2024');
  assert.ok(r.issues.some(function (i) { return i.message.indexOf('two date orders') !== -1; }));
});

test('detectDateOrder distinguishes dmy, mdy, ambiguous and mixed', function () {
  assert.equal(C.detectDateOrder(['13/02/2024', '14/03/2024']), 'dmy');
  assert.equal(C.detectDateOrder(['02/13/2024']), 'mdy');
  assert.equal(C.detectDateOrder(['01/02/2024']), 'ambiguous');
  assert.equal(C.detectDateOrder(['13/02/2024', '02/13/2024']), 'mixed');
  assert.equal(C.detectDateOrder(['not a date']), 'none');
});

/* --- v2: numbers --- */

test('US thousands separators are normalised', function () {
  var rows = [['amount'], ['1,234.56'], ['2,345.67'], ['99.00']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '1234.56');
  assert.equal(r.rows[2][0], '2345.67');
  assert.equal(r.rows[3][0], '99.00');
});

test('currency symbols are stripped from a consistently-priced column', function () {
  var rows = [['amount'], ['$1,234.56'], ['$99.00'], ['$7.50']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '1234.56');
  assert.equal(r.rows[2][0], '99.00');
  assert.ok(r.changes.join(' ').indexOf('currency symbol') !== -1);
});

test('bare thousands in a proven European column convert too', function () {
  var rows = [['amount'], ['1.234,50'], ['2.500'], ['89,90']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[2][0], '2500');
});

test('a column mixing US and European numbers is flagged, not guessed', function () {
  var rows = [['amount'], ['1,234.56'], ['2.500,00'], ['99.00']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.rows[1][0], '1,234.56');
  assert.equal(r.rows[2][0], '2.500,00');
  assert.ok(r.issues.some(function (i) { return i.column === 'amount' && i.message.indexOf('mixes European') !== -1; }));
});

test('junk in a mostly-numeric column is flagged', function () {
  var rows = [['amount'], ['12.00'], ['7.50'], ['abc'], ['9.99']];
  var r = C.cleanTable(rows, {});
  assert.ok(r.issues.some(function (i) { return i.column === 'amount' && i.message.indexOf('abc') !== -1; }));
});

/* --- v2: rows, emails, profiles --- */

test('ragged rows are reported with row numbers instead of silently padded', function () {
  var rows = [['a', 'b'], ['1'], ['1', '2', '3'], ['4', '5']];
  var r = C.cleanTable(rows, {});
  assert.ok(r.issues.some(function (i) { return i.message.indexOf('row 2 has 1') !== -1 && i.message.indexOf('row 3 has 3') !== -1 && i.message.indexOf('expected 2 field(s)') !== -1; }));
  assert.equal(r.rows[1][1], '');
});

test('invalid emails are flagged even when only half the column is email-like', function () {
  var rows = [['email'], ['a@x.com'], ['bad'], ['b@x.com'], ['also bad']];
  var r = C.cleanTable(rows, {});
  var found = r.issues.filter(function (i) { return i.column === 'email' && i.severity === 'error'; });
  assert.equal(found.length, 1);
  assert.ok(found[0].message.indexOf('2 invalid') !== -1);
});

test('rows differing only by case are reported, and merge with case-insensitive dedupe', function () {
  var rows = [['city'], ['cairo'], ['CAIRO'], ['Giza']];
  var plain = C.cleanTable(rows, {});
  assert.equal(plain.stats.outputRows, 3);
  assert.ok(plain.issues.some(function (i) { return i.message.indexOf('letter case') !== -1; }));
  var merged = C.cleanTable(rows, { dedupeInsensitive: true });
  assert.equal(merged.stats.outputRows, 2);
  assert.ok(merged.changes.join(' ').indexOf('letter case') !== -1);
});

test('numeric columns get min, max and mean in the profile', function () {
  var rows = [['amount'], ['10.00'], ['20.00'], ['30.00']];
  var r = C.cleanTable(rows, {});
  assert.equal(r.columns[0].min, 10);
  assert.equal(r.columns[0].max, 30);
  assert.equal(r.columns[0].mean, 20);
  var md = C.toMarkdownReport(r, {});
  assert.ok(md.indexOf('Mean') !== -1);
});

test('empty input does not crash and reports zero rows out', function () {
  var r = C.cleanTable([], {});
  assert.deepEqual(r.rows, []);
  assert.equal(r.stats.outputRows, 0);
  assert.equal(r.stats.columns, 0);
});

test('a header-only file reports zero rows out', function () {
  var r = C.cleanTable([['a', 'b']], {});
  assert.equal(r.stats.outputRows, 0);
});

test('parse errors surface as error issues in the result', function () {
  var parsed = C.parseDelimitedWithErrors('a,b\n"oops,2\n', ',');
  var r = C.cleanTable(parsed.rows, { parseErrors: parsed.errors });
  assert.ok(r.issues.some(function (i) { return i.severity === 'error' && i.message.indexOf('never closed') !== -1; }));
});

/* --- v2: CLI --- */

test('CLI --version reports 2.0.0', function () {
  var out = cli(['--version']);
  assert.ok(out.indexOf('2.0.0') !== -1);
});

test('CLI rejects an unknown --format with exit code 2', function () {
  assert.equal(cliStatus([path.join(__dirname, 'samples/messy.csv'), '--format', 'xml']), 2);
});

test('CLI rejects an unknown option with exit code 2', function () {
  assert.equal(cliStatus([path.join(__dirname, 'samples/messy.csv'), '--frobnicate']), 2);
});

test('CLI --dry-run writes nothing', function () {
  var dir = tmpdir();
  var out = path.join(dir, 'clean.csv');
  var report = path.join(dir, 'report.md');
  var res = cli([path.join(__dirname, 'samples/messy.csv'), '--out', out, '--report', report, '--dry-run']);
  assert.ok(res.indexOf('dry run') !== -1);
  assert.equal(fs.existsSync(out), false);
  assert.equal(fs.existsSync(report), false);
});

test('CLI --out - writes cleaned data to stdout', function () {
  var res = cli([path.join(__dirname, 'samples/messy.csv'), '--out', '-', '--format', 'csv'], { stdio: 'pipe' });
  assert.ok(res.indexOf('سارة حسن') !== -1);
});

test('CLI --dedupe-insensitive merges case-only duplicates', function () {
  var dir = tmpdir();
  var file = path.join(dir, 'cities.csv');
  fs.writeFileSync(file, 'city\ncairo\nCAIRO\nGiza\n', 'utf8');
  var out = path.join(dir, 'clean.csv');
  cli([file, '--out', out, '--dedupe-insensitive'], { stdio: 'pipe' });
  var text = fs.readFileSync(out, 'utf8');
  assert.ok(text.indexOf('Giza') !== -1);
  assert.equal(text.split('\n').filter(function (l) { return l.trim(); }).length, 3); // header + 2 rows
});

test('CLI --encoding windows-1252 reads a CP1252 file directly', function () {
  var dir = tmpdir();
  var file = path.join(dir, 'cp1252.csv');
  // "café,sara" in Windows-1252 bytes: é is a single 0xE9 byte
  fs.writeFileSync(file, Buffer.from('name\ncaf\xe9\n', 'latin1'));
  var out = path.join(dir, 'clean.csv');
  cli([file, '--out', out, '--encoding', 'windows-1252'], { stdio: 'pipe' });
  assert.ok(fs.readFileSync(out, 'utf8').indexOf('café') !== -1);
});

test('CLI --date-order mdy converts ambiguous slash dates', function () {
  var dir = tmpdir();
  var file = path.join(dir, 'dates.csv');
  fs.writeFileSync(file, 'signup_date\n01/02/2024\n03/04/2024\n', 'utf8');
  var out = path.join(dir, 'clean.csv');
  cli([file, '--out', out, '--date-order', 'mdy'], { stdio: 'pipe' });
  var text = fs.readFileSync(out, 'utf8');
  assert.ok(text.indexOf('2024-01-02') !== -1);
  assert.ok(text.indexOf('2024-03-04') !== -1);
});

test('CLI --json includes parse errors and the version', function () {
  var dir = tmpdir();
  var file = path.join(dir, 'broken.csv');
  fs.writeFileSync(file, 'a,b\n"oops,2\n', 'utf8');
  var res = cli([file, '--json'], { stdio: 'pipe' });
  var data = JSON.parse(res);
  assert.equal(data.version, '2.0.0');
  assert.equal(data.parseErrors.length, 1);
});

var failed = 0;
tests.forEach(function (t) {
  try { t[1](); console.log('  ok  ' + t[0]); }
  catch (e) { failed++; console.log('  FAIL ' + t[0] + '\n       ' + e.message); }
});
console.log('\n' + (tests.length - failed) + '/' + tests.length + ' passed');
process.exitCode = failed ? 1 : 0;
