# Changelog

## 2.0.0 — 2026-11-28

A correctness release: every change below fixes a case where 1.0.0 either
changed a value it should not have, or stayed silent about damage it could
see. The CLI flags, library functions and report format from 1.0.0 still
work; two behaviours changed on purpose (see "Changed").

### Fixed

- **Excel serials 1–59 were a day early.** Serial 1 is 1 January 1900 in
  Excel, not 31 December 1899 — the old epoch ignored the Lotus 1-2-3 leap
  year bug. Serials below 61 now convert correctly, and serial 60 (Excel's
  29 February 1900, a day that never existed) is kept literally and flagged
  instead of silently becoming 28 February.
- **Fractional serials lost their time.** `45292.5` used to round to
  `2024-01-02`; it now becomes `2024-01-01T12:00:00`.
- **Four-digit serials were ignored.** A column of `3652` (1909) was left
  as a number; serials of any length now convert in date columns.
- **Mixed genuine and broken text killed the whole repair.** One real `€`
  or `é` anywhere in the file made the strict whole-file decode fail, so
  nothing was repaired. Repair now falls back to decoding each run of
  non-ASCII characters on its own, so `café` and `€5` survive while the
  broken Arabic next to them is fixed.
- **Text mangled twice stayed broken.** Repair now undoes up to three
  layers of double-encoding.
- **A quote in the middle of a field deleted the quote.** `say "hi"` came
  out as `say hi`. Quotes are now only syntax at the start of a field.
- **Lone carriage returns glued the file into one row.** Old Mac (`\r`)
  line endings are now row breaks.
- **An unterminated quote swallowed the rest of the file silently.** It is
  now reported as an error with its row number, in the UI, the JSON output
  and the report — and `--fail-on error` catches it.
- **Plain decimals were mistaken for Excel serials.** In a non-date
  column, `12.00` used to become `1900-01-12`. Serials are now only
  trusted in non-date columns when they are integers in the modern range
  (1980–2100).
- **False "invalid email" on the notes column.** The old check fired on
  any `@` character, including the words "no @ in email". An `@` now only
  counts inside a word, and columns that are only half email-like are
  checked too (previously they were never checked at all).
- **Empty input reported "-1 rows out".** Output rows are clamped at zero.

### Added

- **Slash dates:** `01/02/2024` columns are normalised to ISO. The order
  is auto-detected when the data proves it (a first part over 12 means
  day-first); ambiguous columns are left alone with a warning, and
  `--date-order dmy|mdy` (or the picker in the web app) settles them.
- **US thousands separators:** `1,234.56` becomes `1234.56`, and a leading
  `$`, `€`, `£` or `¥` is stripped from consistently-priced columns.
- **Bare thousands in a proven European column:** `2.500` becomes `2500`
  once the column has proved it is European.
- **Ragged rows are reported** with row numbers and expected field counts,
  instead of silently padded.
- **Junk in numeric columns is flagged** (`abc` among amounts).
- **Case-only duplicates are reported**, and `--dedupe-insensitive` (plus
  a checkbox in the web app) merges them.
- **Column profiles gained min / max / mean** for numeric columns, in the
  report, the JSON output and a new profile table in the web app.
- **CLI:** `--encoding utf8|windows-1252|latin1` (a CP1252 file can now be
  read directly), `--date-order`, `--dedupe-insensitive`, `--dry-run`,
  `--out -` (write to stdout). Unknown options and bad values for
  `--format`, `--delimiter`, `--fail-on`, `--date-order` and `--encoding`
  now exit 2 with a message instead of being silently ignored.
- **Web app:** file-encoding picker (files are decoded with it, not
  assumed UTF-8), date-order picker, case-insensitive dedupe checkbox,
  column profile table.
- **package.json** (the project finally has one: `npm test`, `npx csvdoctor`),
  and this changelog.

### Changed

- `excelSerialToISO(1)` now returns `1900-01-01` (was `1899-12-31`); `60`
  returns `1900-02-29` (was `1900-02-28`). Both old values were wrong —
  see "Fixed".
- The single-column sniff result now carries `singleColumn: true` so the
  CLI and report say "single column" instead of pretending the delimiter
  is a comma.
- `repairMojibake()` returns an extra `passes` field (how many encoding
  layers were undone).
- Tests grew from 16 to 55.

## 1.0.0 — 2026-11-28

- First release: double-encoded text repair, delimiter sniffing,
  RFC 4180 parsing, Excel date serials, European numbers, dedupe, header
  repair, email checks, empty row/column removal, CSV/TSV/JSON export,
  markdown reports, zero-dependency CLI and one-page offline web app.
