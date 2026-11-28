# csvdoctor

**Messy spreadsheets, cleaned in the browser.**

[![csvdoctor](docs/screenshot.png)](https://eslam-tohamy2026.github.io/csvdoctor/)

- **Live demo:** https://eslam-tohamy2026.github.io/csvdoctor/ (add `#demo` to load a deliberately broken file)
- **Offline by design:** one HTML page, no network calls (`connect-src 'none'`), no fonts, no analytics, no dependencies
- **Also a CLI:** zero-dependency Node, same repairs, same report

Every CSV that arrives from a client, a form export or an old system fails in the same five ways: the Arabic came out as `Ø£Ù‡Ù„Ø§`, the delimiter is a semicolon, the dates are Excel serial numbers, the amounts use `1.234,56`, and there are duplicate rows nobody noticed. csvdoctor fixes all five and tells you what it changed — and it tells you about the damage it cannot fix, instead of guessing.

![csvdoctor cleaning the sample file: the broken Arabic, semicolon delimiter, Excel dates and European numbers are repaired, and the remaining problems are listed](docs/screenshot.png)

## What it repairs

| Problem | What it does |
| --- | --- |
| **Double-encoded text** | UTF-8 that was read as Windows-1252 (`Ø³Ø§Ø±Ø©` becomes `سارة`). Repairs each run of broken characters on its own, so genuine accents (`café`, `€5`) on the same line survive; undoes up to three layers of mangling |
| **Wrong delimiter** | Sniffs `,` `;` tab and `|` by field-count consistency, per file; says so when the file has a single column |
| **Excel date serials** | `45292` becomes `2024-01-01`, `45292.5` becomes `2024-01-01T12:00:00` (the time is kept). Serials 1–59 convert correctly against Excel's leap-year bug, and serial 60 — Excel's 29 February 1900, a day that never existed — is kept literally and flagged |
| **Slash dates** | `13/02/2024` and `02/13/2024` columns are normalised to ISO. The order is auto-detected when the data proves it; ambiguous columns are left alone with a warning instead of a guess, and `--date-order dmy|mdy` settles them |
| **European numbers** | `1.234,50` becomes `1234.50` when the column is mostly written that way, including bare thousands (`2.500` → `2500`); a note when a column mixes styles |
| **US numbers and currency** | `1,234.56` becomes `1234.56`; a leading `$`, `€`, `£` or `¥` is stripped from a consistently-priced column |
| **Duplicates** | Exact duplicate rows after trimming, first one kept; rows differing only by case are reported, and `--dedupe-insensitive` merges them |
| **Whitespace** | Trims every cell and collapses runs of spaces |
| **Headers** | Fills empty names, de-duplicates repeated ones |
| **Emails** | Flags invalid addresses instead of silently exporting them — including columns that are only half email-like |
| **Ragged rows** | Rows with too few or too many fields are reported with their row numbers, not silently padded |
| **Junk in numeric columns** | `abc` among amounts is flagged |
| **Empty rows and columns** | Dropped |
| **Broken structure** | An unterminated quote is reported with its row number; a quote in the middle of a field is kept as data; lone carriage-return line endings are handled |

Everything it does not fix it reports: column types, fill rates, distinct counts, min / max / mean for numbers, and issues by severity.

![Column profile: each column's type, fill rate and distinct count, with min, max and mean for numeric columns](docs/screenshot-profile.png)

## Exports

Clean **CSV** (properly quoted, CRLF), **TSV**, **JSON**, and a **markdown report** with the changes, the column profile and the issues.

## Install

No install needed for the web app — open the demo link above, or download `index.html` and `app.js` and open the page locally. It works from `file://` with no server.

For the CLI you need Node 14 or later:

```bash
git clone https://github.com/eslam-tohamy2026/csvdoctor.git
cd csvdoctor
node cli.js messy.csv --out clean.csv --report report.md
```

Or with npm (no dependencies to install):

```bash
npm test          # runs the 56-test suite
npx csvdoctor messy.csv --out clean.csv
```

## The CLI

```bash
node cli.js messy.csv --out clean.csv --report report.md
node cli.js messy.csv --format json --out clean.json
node cli.js messy.csv --delimiter ';' --json
cat messy.csv | node cli.js - --out clean.csv
node cli.js messy.csv --fail-on error      # CI gate
node cli.js messy.csv --dry-run            # report only, write nothing
node cli.js cp1252.csv --encoding windows-1252 --out clean.csv
node cli.js dates.csv --date-order mdy --out clean.csv
```

| Flag | Meaning |
| --- | --- |
| `--out <file\|->` | write the cleaned data (`-` writes to stdout) |
| `--format <csv\|tsv\|json>` | output format |
| `--delimiter <auto\|,\|;\|tab\||>` | input delimiter |
| `--encoding <utf8\|windows-1252\|latin1>` | input encoding |
| `--date-order <auto\|dmy\|mdy>` | how to read `01/02/2024` |
| `--report <file.md>` | markdown report |
| `--bom` | UTF-8 BOM at the start, for Excel |
| `--no-repair`, `--no-trim`, `--no-dedupe`, `--no-dates`, `--no-numbers` | switch a repair off |
| `--dedupe-insensitive` | dedupe rows that differ only by letter case |
| `--dry-run` | report what would change; write nothing |
| `--json` | machine readable summary |
| `--fail-on <error\|warn\|none>` | exit code 1 at that level |

Unknown options and bad flag values exit 2 with a message instead of being silently ignored.

## Use it as a library

```js
const C = require('./app.js');
const fixed = C.repairMojibake(text);            // { text, changed, cells, passes }
const delim = C.sniffDelimiter(fixed.text);      // { delimiter, columns, consistency, singleColumn }
const parsed = C.parseDelimitedWithErrors(fixed.text, delim.delimiter); // { rows, errors }
const clean = C.cleanTable(parsed.rows, { dedupe: true, parseErrors: parsed.errors });
C.toDelimited(clean.rows, ',');
C.excelSerialToISO(45292.5);                     // '2024-01-01T12:00:00'
C.detectDateOrder(['13/02/2024', '14/03/2024']); // 'dmy'
```

## How it compares

| | csvdoctor | csvkit | OpenRefine | Papa Parse |
| --- | --- | --- | --- | --- |
| Fixes double-encoded text | yes | no | no | no |
| Fixes Excel serials + slash dates | yes | no | dates need manual work | no |
| Fixes European / US numbers | yes | no | no | no |
| Delimiter sniffing | yes | yes | yes | yes |
| Ragged-row and quote-error reporting | yes | yes | yes | yes |
| Column stats (min / max / mean) | yes | yes | yes | no |
| Runs fully offline, zero install | yes (one page) | needs Python | needs Java | library, not an app |
| SQL queries, joins, Excel input | no | yes | yes | no |
| Streaming multi-GB files | no | partial | yes | yes |

csvdoctor is the tool for one job — take a broken export and hand back a clean file with a report of what changed. It does not try to be a data workbench: for SQL, joins or gigabyte files, csvkit or OpenRefine are the right call.

## Tests

```bash
node test.js
```

56 tests: mojibake round trip on Arabic (including mixed genuine/broken lines and triple-encoded text), clean text left alone, delimiter sniffing for all four, RFC 4180 quoting and embedded newlines, mid-field quotes, unterminated quotes, CR-only line endings, Excel serials (including the 1900 leap-year bug, fractional serials and out-of-range values), slash dates in both orders and ambiguous ones, European and US numbers, currency symbols, dedupe (exact and case-insensitive), header repair, invalid emails, ragged rows, junk numbers, column stats, empty input, and the CLI end to end (encoding, date order, dry run, `--out -`, exit codes).

## Limits, said plainly

- It fixes the damage it can prove: text is only re-decoded when the round trip reduces the mojibake markers. Other encodings (Shift-JIS, KOI8) are not attempted.
- European number conversion is column-level and conservative. A column that genuinely mixes `12.34` and `12,34` gets a warning instead of a guess, and an ambiguous `01/02/2024` column is left alone until you say which order it is.
- Dates are normalised to ISO only when the column looks like dates. Other date formats are flagged, not rewritten.
- It reads the whole file into memory. Files over a few hundred MB belong in a script, not a browser tab.

## License

MIT.
