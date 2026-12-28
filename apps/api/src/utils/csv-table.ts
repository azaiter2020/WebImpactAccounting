/**
 * A CSV file read as a table: a header naming the columns (by their names or aliases, in any order),
 * then one record per row. Used by the importers (journals, customers and suppliers, items), which
 * report problems by file line with a code (`<prefix>_header`, …) and details for any language.
 */

/** Splits CSV text into records (RFC 4180: quoted fields may hold commas, quotes as "" and line breaks). */
export function parseCsvRecords(text: string): string[][] {
  const records: string[][] = [];
  let field = '';
  let record: string[] = [];
  let quoted = false;
  // A byte order mark (Excel writes one) is not part of the first column's name.
  const input = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  for (let i = 0; i < input.length; i++) {
    const c = input[i]!;
    if (quoted) {
      if (c === '"' && input[i + 1] === '"') { field += '"'; i++; }
      else if (c === '"') quoted = false;
      else field += c;
    } else if (c === '"' && field === '') {
      quoted = true;
    } else if (c === ',') {
      record.push(field); field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && input[i + 1] === '\n') i++;
      record.push(field); field = '';
      records.push(record); record = [];
    } else {
      field += c;
    }
  }
  if (field !== '' || record.length > 0) { record.push(field); records.push(record); }
  // Blank lines carry nothing.
  return records.filter((r) => r.some((f) => f.trim() !== ''));
}

export type CsvProblem = { line: number; code: string; message: string; details?: Record<string, string | number> };

export type CsvRow = {
  /** Its line in the file: the header is line 1. */
  line: number;
  /** The trimmed value of a column, '' when absent. */
  get: (column: string) => string;
};

/**
 * The rows of the file, or the problem that stops all of them: no rows, an unknown, missing or
 * repeated column, too many rows. Rows with more fields than the header are left out with a problem.
 */
export function readCsvTable(text: string, options: {
  prefix: string; columns: readonly string[]; required: readonly string[]; aliases?: Record<string, string>; maxRows: number;
}): { rows: CsvRow[]; problems: CsvProblem[] } {
  const { prefix, columns, required, aliases = {}, maxRows } = options;
  const records = parseCsvRecords(text);
  if (records.length < 2) return { rows: [], problems: [{ line: 1, code: `${prefix}_empty`, message: 'The file has no rows' }] };
  const header = records[0]!.map((h) => { const key = h.trim().toLowerCase().replace(/[\s-]+/g, '_'); return aliases[key] ?? key; });
  const unknown = header.filter((h) => !columns.includes(h));
  const missing = required.filter((c) => !header.includes(c));
  const repeated = [...new Set(header.filter((h, i) => header.indexOf(h) !== i))];
  if (unknown.length > 0 || missing.length > 0 || repeated.length > 0) {
    return {
      rows: [],
      problems: [{
        line: 1, code: `${prefix}_header`,
        message: `The header has${unknown.length ? ` unknown columns ${unknown.join(', ')}` : ''}${missing.length ? ` missing columns ${missing.join(', ')}` : ''}${repeated.length ? ` repeated columns ${repeated.join(', ')}` : ''}. Columns: ${columns.join(', ')}`,
        details: { unknown: [...unknown, ...repeated].join(', ') || '—', missing: missing.join(', ') || '—', columns: columns.join(', ') },
      }],
    };
  }
  if (records.length - 1 > maxRows) {
    return { rows: [], problems: [{ line: 1, code: `${prefix}_too_many`, message: `At most ${maxRows} rows per file; this one has ${records.length - 1}`, details: { max: maxRows, count: records.length - 1 } }] };
  }
  const rows: CsvRow[] = [];
  const problems: CsvProblem[] = [];
  records.slice(1).forEach((record, index) => {
    const line = index + 2;
    if (record.length > header.length) {
      problems.push({ line, code: `${prefix}_fields`, message: `${record.length} fields, but the header has ${header.length}`, details: { count: record.length, expected: header.length } });
      return;
    }
    rows.push({ line, get: (column) => (header.includes(column) ? unguarded((record[header.indexOf(column)] ?? '').trim()) : '') });
  });
  return { rows, problems };
}

/** A number as written in a spreadsheet: thousands separators, spaces and Arabic separators taken out. */
export const plainNumber = (value: string) => value.replace(/[\s,\u066c]/g, '').replace(/\u066b/g, '.');

/**
 * A value a spreadsheet would read as a formula (starting =, +, -, @) is written after an apostrophe,
 * so opening an export runs nothing; reading the file takes the apostrophe off again.
 */
const guarded = (value: string) => (/^[=+\-@\t\r]/.test(value) ? `'${value}` : value);
export const unguarded = (value: string) => (/^'[=+\-@]/.test(value) ? value.slice(1) : value);

const csvField = (value: string) => {
  const safe = guarded(value);
  return /[",\r\n]/.test(safe) || /^\s|\s$/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
};

/** Rows as CSV text: the header, then one line per row (values in column order; null is empty). */
export function toCsv(columns: readonly string[], rows: Array<Array<string | number | null | undefined>>): string {
  const lines = [columns.join(','), ...rows.map((r) => r.map((v) => csvField(v === null || v === undefined ? '' : String(v))).join(','))];
  return `${lines.join('\r\n')}\r\n`;
}
