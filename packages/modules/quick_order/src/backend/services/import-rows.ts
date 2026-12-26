/**
 * Shared import-row model + CSV parsing for quick-order imports (feature 039).
 *
 * Both the CSV path and the Excel path normalize their input into the same
 * `NormalizedRow[]`, which the import pipeline then validates against the
 * catalog. Keeping the parse step pure (no DB) makes it unit-testable.
 */

export interface NormalizedRow {
  /** 1-based source row number (header is row 1; first data row is row 2). */
  rowNumber: number;
  /** Best-effort raw text of the row, shown when the row is rejected. */
  raw: string;
  sku: string;
  /** Raw quantity cell, validated downstream so the reason can be precise. */
  quantityRaw: string;
  /** Non-sku / non-quantity columns, keyed by (lower-cased) header. */
  attributes: Record<string, string>;
}

export interface ParseOutcome {
  /** False when no usable `sku` + `quantity` header was found. */
  headerOk: boolean;
  rows: NormalizedRow[];
}

/** The cell separators a CSV file may use: a comma, a semicolon, or a tab. */
export type CsvSeparator = ',' | ';' | '\t';

/**
 * Minimal CSV row parser — handles double-quoted fields with embedded
 * separators and escaped quotes (`""`). Sufficient for the quick-order use
 * case; full RFC 4180 escapes are out of scope.
 */
export function parseCsvLine(line: string, separator: CsvSeparator = ','): string[] {
  const cells: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') {
        current += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        current += ch;
      }
    } else if (ch === separator) {
      cells.push(current);
      current = '';
    } else if (ch === '"' && current.length === 0) {
      inQuotes = true;
    } else {
      current += ch;
    }
  }
  cells.push(current);
  return cells;
}

/**
 * Build normalized rows from a header row + the data cell-arrays. Shared by
 * the CSV and Excel parsers so both honour the same column semantics:
 * `sku` + `quantity` are required (order-independent, case-insensitive);
 * every other column becomes a variant attribute value.
 */
export function rowsFromTable(
  header: string[],
  dataRows: Array<{ rowNumber: number; raw: string; cells: string[] }>,
): ParseOutcome {
  const normalizedHeader = header.map((h) => h.trim().toLowerCase());
  const skuIdx = normalizedHeader.indexOf('sku');
  const qtyIdx = normalizedHeader.indexOf('quantity');
  if (skuIdx === -1 || qtyIdx === -1) {
    // No usable header — surface every data row so the pipeline can reject
    // each as `malformed_row` (preserves the line numbers for the UI).
    return {
      headerOk: false,
      rows: dataRows.map(({ rowNumber, raw }) => ({
        rowNumber,
        raw,
        sku: '',
        quantityRaw: '',
        attributes: {},
      })),
    };
  }

  const attributeColumns = normalizedHeader
    .map((name, idx) => ({ name, idx }))
    .filter(({ name, idx }) => idx !== skuIdx && idx !== qtyIdx && name.length > 0);

  const rows: NormalizedRow[] = [];
  for (const { rowNumber, raw, cells } of dataRows) {
    const sku = (cells[skuIdx] ?? '').trim();
    const quantityRaw = (cells[qtyIdx] ?? '').trim();
    const attributes: Record<string, string> = {};
    for (const { name, idx } of attributeColumns) {
      const value = (cells[idx] ?? '').trim();
      if (value.length > 0) attributes[name] = value;
    }
    rows.push({ rowNumber, raw, sku, quantityRaw, attributes });
  }
  return { headerOk: true, rows };
}

/**
 * The separator a file's header row uses (issue #3384): a spreadsheet saved as CSV in a locale
 * whose decimal mark is a comma (Polish among them) separates its cells with semicolons. The
 * header is read with each separator in turn, and the first that yields both required columns
 * wins; a comma when none does, so an unusable header reads as before.
 */
function headerSeparator(headerLine: string): CsvSeparator {
  for (const separator of [',', ';', '\t'] as const) {
    const names = parseCsvLine(headerLine, separator).map((h) => h.trim().toLowerCase());
    if (names.includes('sku') && names.includes('quantity')) return separator;
  }
  return ',';
}

/** Parse a CSV blob into normalized rows. */
export function parseCsvRows(csv: string): ParseOutcome {
  const lines = csv.replace(/\r\n?/g, '\n').split('\n');
  if (lines.length === 0 || !lines[0]?.trim()) {
    return { headerOk: false, rows: [] };
  }
  const separator = headerSeparator(lines[0] ?? '');
  const header = parseCsvLine(lines[0] ?? '', separator);
  const dataRows: Array<{ rowNumber: number; raw: string; cells: string[] }> = [];
  for (let i = 1; i < lines.length; i++) {
    const raw = lines[i] ?? '';
    if (!raw.trim()) continue;
    dataRows.push({ rowNumber: i + 1, raw, cells: parseCsvLine(raw, separator) });
  }
  return rowsFromTable(header, dataRows);
}
