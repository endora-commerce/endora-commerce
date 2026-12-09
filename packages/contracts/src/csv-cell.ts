/**
 * One cell of a delimited text file a person may open in a spreadsheet — the one rule every
 * CSV writer in the platform applies, on the server and in the Admin UI alike.
 *
 * A spreadsheet reads a cell starting with `=`, `+`, `-`, `@`, a tab or a carriage return as a
 * formula. Such a cell is written with a leading apostrophe, which the spreadsheet shows as
 * text and does not display; {@link readCsvCell} drops it again where a file is imported.
 */

const FORMULA_LEAD = /^[=+\-@\t\r]/;

/** A number and nothing else: a sign, digits, one decimal point or comma, digits. */
const PLAIN_NUMBER = /^[+-]?\d+(?:[.,]\d+)?$/;

/** The cell with an apostrophe before a leading `=`, `+`, `-`, `@`, tab or carriage return. */
export function neutraliseSpreadsheetCell(value: string): string {
  return FORMULA_LEAD.test(value) ? `'${value}` : value;
}

export interface CsvCellOptions {
  /** The field separator the cell is quoted for; `,` when absent. */
  readonly separator?: string;
  /**
   * The column holds numbers. A plain number (`-12.50`, `+5,00`) is then written as it is, so
   * a spreadsheet still reads a negative amount as a number; anything else is still prefixed.
   */
  readonly numeric?: boolean;
}

/**
 * One CSV cell: prefixed where a spreadsheet would read it as a formula, then quoted (RFC 4180)
 * when it holds the separator, a quote or a line break. A missing value is an empty cell.
 */
export function csvCell(value: string | null | undefined, options: CsvCellOptions = {}): string {
  const text = value ?? '';
  const separator = options.separator ?? ',';
  const safe = options.numeric === true && PLAIN_NUMBER.test(text) ? text : neutraliseSpreadsheetCell(text);
  return safe.includes(separator) || /["\r\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/**
 * The cell an import reads: the apostrophe {@link csvCell} put before a formula lead is dropped,
 * so a file exported and imported unchanged changes nothing. Any other cell is as it was.
 */
export function readCsvCell(value: string): string {
  return value.startsWith("'") && FORMULA_LEAD.test(value.slice(1)) ? value.slice(1) : value;
}
