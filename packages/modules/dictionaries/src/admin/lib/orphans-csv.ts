import { csvCell, type DictionaryOrphanRow } from '@endora-commerce/contracts';

const COLUMNS = ['dictionary', 'consumer', 'tableName', 'columnName', 'code', 'count'] as const;

/** The orphaned codes as CSV for the clipboard, every cell spreadsheet-safe (`csvCell`). */
export function orphansCsv(rows: readonly DictionaryOrphanRow[]): string {
  return [
    COLUMNS.join(','),
    ...rows.map((row) =>
      [
        csvCell(row.dictionary),
        csvCell(row.consumer),
        csvCell(row.tableName),
        csvCell(row.columnName),
        csvCell(row.code),
        csvCell(String(row.count), { numeric: true }),
      ].join(','),
    ),
  ].join('\n');
}
