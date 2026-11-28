# csvdoctor

**Messy spreadsheets, cleaned in the browser.**

[![csvdoctor](docs/screenshot.png)](https://eslam-tohamy2026.github.io/csvdoctor/)

- **Live demo:** https://eslam-tohamy2026.github.io/csvdoctor/ (add `#demo` to load a deliberately broken file)
- **Offline by design:** one HTML page, no network calls (`connect-src 'none'`), no fonts, no analytics, no dependencies
- **Also a CLI:** zero-dependency Node, same repairs, same report

Every CSV that arrives from a client, a form export or an old system fails in the same five ways: the Arabic came out as `Ø£Ù‡Ù„Ø§`, the delimiter is a semicolon, the dates are Excel serial numbers, the amounts use `1.234,56`, and there are duplicate rows nobody noticed. csvdoctor fixes all five and tells you what it changed.

## What it repairs

| Problem | What it does |
| --- | --- |
| **Double-encoded text** | UTF-8 that was read as Windows-1252 (`Ø³Ø§Ø±Ø©` becomes `سارة`). Round-trips through the exact bytes, and only keeps the result if it actually reduces the damage |
| **Wrong delimiter** | Sniffs `,` `;` tab and `|` by field-count consistency, per file |
| **Excel date serials** | `45292` becomes `2024-01-01` in date-looking columns, and values that still are not dates get flagged |
| **European numbers** | `1.234,50` becomes `1234.50` when the column is mostly written that way, with a note when a column mixes styles |
| **Duplicates** | Exact duplicate rows after trimming, first one kept |
| **Whitespace** | Trims every cell and collapses runs of spaces |
| **Headers** | Fills empty names, de-duplicates repeated ones |
| **Emails** | Flags invalid addresses instead of silently exporting them |
| **Empty rows and columns** | Dropped |

Everything it does not fix it reports: column types, fill rates, distinct counts, and issues by severity.

## Exports

Clean **CSV** (properly quoted, CRLF), **TSV**, **JSON**, and a **markdown report** with the changes, the column profile and the issues.

## The CLI

```bash
node cli.js messy.csv --out clean.csv --report report.md
node cli.js messy.csv --format json --out clean.json
node cli.js messy.csv --delimiter ';' --json
cat messy.csv | node cli.js - --out clean.csv
node cli.js messy.csv --fail-on error      # CI gate
```

| Flag | Meaning |
| --- | --- |
| `--out <file>` | write the cleaned data |
| `--format <csv\|tsv\|json>` | output format |
| `--delimiter <auto\|,\|;\|tab\||>` | input delimiter |
| `--report <file.md>` | markdown report |
| `--bom` | UTF-8 BOM at the start, for Excel |
| `--no-repair`, `--no-trim`, `--no-dedupe`, `--no-dates`, `--no-numbers` | switch a repair off |
| `--json` | machine readable summary |
| `--fail-on <error\|warn\|none>` | exit code 1 at that level |

## Use it as a library

```js
const C = require('./app.js');
const fixed = C.repairMojibake(text);            // { text, changed, cells }
const delim = C.sniffDelimiter(fixed.text);      // { delimiter, columns, consistency }
const rows  = C.parseDelimited(fixed.text, delim.delimiter);
const clean = C.cleanTable(rows, { dedupe: true });
C.toDelimited(clean.rows, ',');
```

## Tests

```bash
node test.js
```

16 tests: mojibake round trip on Arabic, clean text left alone, delimiter sniffing for all four, RFC 4180 quoting and embedded newlines, Excel serials, European numbers, dedupe, header repair, invalid emails, and the CLI end to end on the sample file.

## Limits, said plainly

- It fixes the damage it can prove: text is only re-decoded when the round trip reduces the mojibake markers. Other encodings (Shift-JIS, KOI8) are not attempted.
- European number conversion is column-level and conservative. A column that genuinely mixes `12.34` and `12,34` gets a warning instead of a guess.
- Dates are normalised to ISO only when the column looks like dates. Other date formats are flagged, not rewritten.
- It reads the whole file into memory. Files over a few hundred MB belong in a script, not a browser tab.

## License

MIT.
