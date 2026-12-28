import { csvCell } from './csv-cell.js';

/**
 * Minimal RFC 4180 CSV codec (Constitution Principle IV — no new dep).
 *
 * Shared since spec 206 WP-9: `import_export` and `_i18n`'s translations CSV
 * both read and write files through it. It lived in `import_export`'s
 * services until then; a second module reaching into that module's internals
 * would have broken Principle I, and a copy would have been a second codec to
 * keep in step.
 *
 * Handles quoted fields containing commas, double-quotes, and newlines, a
 * leading BOM, and — on request (`delimiter: ';'`, since #2456) — the
 * semicolon a spreadsheet set to Polish writes, which `delimiterOf` reads from
 * the header row (#3006). Trades feature breadth for
 * zero dependencies; if another real-world variant appears in traffic, that
 * is the trigger to revisit and either extend this codec or adopt a vetted
 * library with a written justification per Principle IV.
 */

export interface ParseCsvOptions {
  /** The field separator; `,` when absent. A file saved by a spreadsheet set to Polish uses `;`. */
  readonly delimiter?: ',' | ';';
}

/**
 * The separator of a file, read from its header row: a semicolon when that row has semicolons and
 * no comma — no column name holds either, so the header settles it — else a comma. A leading byte
 * order mark is skipped, and the row ends at the first line break of any kind.
 *
 * Moved here from `_i18n`'s translations CSV for issue #3006, so every import reads a file saved by
 * a spreadsheet set to Polish (`;`) the same way. The rule does not read quotes: a semicolon header
 * holding a quoted comma answers a comma.
 */
export function delimiterOf(csv: string): ',' | ';' {
  const text = csv.charCodeAt(0) === 0xfeff ? csv.slice(1) : csv;
  const header = text.split(/\r?\n|\r/, 1)[0] ?? '';
  return !header.includes(',') && header.includes(';') ? ';' : ',';
}

export function parseCsv(input: string, options: ParseCsvOptions = {}): string[][] {
  const delimiter = options.delimiter ?? ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  // Strip a leading UTF-8 BOM if Excel emitted one.
  const text = input.charCodeAt(0) === 0xfeff ? input.slice(1) : input;
  for (let i = 0; i < text.length; i++) {
    const c = text[i]!;
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += c;
      }
      continue;
    }
    if (c === '"' && field.length === 0) {
      inQuotes = true;
    } else if (c === delimiter) {
      row.push(field);
      field = '';
    } else if (c === '\r') {
      // Swallow — the trailing \n closes the row.
    } else if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += c;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

export interface SerializeCsvOptions {
  /**
   * Prefix a cell a spreadsheet would read as a formula (`csvCell`); on unless the cells already
   * carry a guard of their own grammar — the products file's (FR-118), which its import undoes.
   */
  readonly neutralise?: boolean;
}

/** U+FEFF; at the start of a UTF-8 file it tells a spreadsheet not to read the letters in the system's code page. */
const BYTE_ORDER_MARK = '\uFEFF';

/**
 * The start of a CSV file for a person to download: `text` — the whole file, or the first part of a
 * streamed one — after a UTF-8 byte order mark (issue #3046). `parseCsv` and `delimiterOf` read past
 * it. Not for a file a program fetches, such as a product feed: that reader may take the mark for a
 * part of the first column's name.
 */
export function csvDownload(text: string): string {
  return BYTE_ORDER_MARK + text;
}

/** The rows as a file to download, {@link csvDownload}'s byte order mark first. */
export function serializeCsv(rows: ReadonlyArray<ReadonlyArray<string>>, options: SerializeCsvOptions = {}): string {
  const cell = options.neutralise === false ? serializeField : (value: string) => csvCell(value);
  return csvDownload(rows.map((r) => r.map(cell).join(',')).join('\n') + '\n');
}

function serializeField(value: string): string {
  if (
    value.includes('"') ||
    value.includes(',') ||
    value.includes('\n') ||
    value.includes('\r')
  ) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

/**
 * Converts a parsed CSV (header row + data rows) into an array of
 * string-keyed records. Throws on duplicate header keys.
 */
export function rowsToRecords(rows: string[][]): Array<Record<string, string>> {
  if (rows.length === 0) return [];
  const header = rows[0]!.map((h) => h.trim());
  const seen = new Set<string>();
  for (const h of header) {
    if (seen.has(h)) {
      throw new Error(`duplicate header column: "${h}"`);
    }
    seen.add(h);
  }
  return rows.slice(1).map((row) => {
    const out: Record<string, string> = {};
    header.forEach((key, i) => {
      out[key] = row[i] ?? '';
    });
    return out;
  });
}
