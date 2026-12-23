import {
  ERROR_CODES,
  SEO_META_IMPORT_LIST_MAX,
  SEO_META_SHEET_ROWS_MAX,
  SEO_META_SHEET_VALUE_COLUMNS,
  decodeCsvScopedCell,
  encodeCsvScopedCell,
  type SeoFileColumn,
  type SeoMetaSheetRow,
  type SeoSheetCellOp,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ImportFileError, type AdapterImportReport, type ImportExportAdapter, type ImportExportPorts, type ImportFileIssueDetail } from '../adapter.js';

/** The rows one export call asks the owner for. Each call reads every page's key again, so few large ones. */
const EXPORT_PAGE = 10_000;
/** How many header problems one refusal lists; a header can be the whole file. */
const HEADER_ISSUES_MAX = 20;

const IDENTITY_COLUMNS = ['entity_type', 'id', 'key', 'language'] as const;
const REQUIRED_COLUMNS = ['entity_type', 'language'] as const;

/** A text cell as the owner compares it; a whole-cell token is a word here, since no identity cell takes one. */
function identityText(raw: string | undefined): string {
  const cell = decodeCsvScopedCell((raw ?? '').trim());
  return cell.kind === 'text' ? cell.text : (raw ?? '').trim();
}

const exportText = (text: string | null | undefined): string => (text ? encodeCsvScopedCell({ kind: 'text', text }) : '');

/**
 * The SEO metadata sheet of categories and CMS pages
 * (`specs/216-seo-metadata-import-export/contracts/seo-meta-sheet.md`). The overrides are `seo`'s, read
 * through `seoMetaOverrideReadPort` and written through `seoMetaOverrideCommandPort`; what is here is
 * the file: its header, its cells and the refusal of a cell that asks for something no column takes.
 *
 * **A refused row or cell does not stop the run**: the owner applies the rest and answers what became
 * of every row in `outcomes`.
 *
 * The value columns are {@link SEO_META_SHEET_VALUE_COLUMNS}' rows, so a column added to the table is
 * read, checked and exported here with no other change. A text cell carries the products file's guard
 * and tokens: `INHERIT` removes the value, an empty cell changes nothing.
 */
export function seoMetaAdapter(
  ports: Pick<ImportExportPorts, 'seoMetaOverrides' | 'seoMetaOverrideCommands'>,
  { columns: table = SEO_META_SHEET_VALUE_COLUMNS }: { readonly columns?: readonly SeoFileColumn[] } = {},
): ImportExportAdapter {
  const columns = [...table].sort((a, b) => a.position - b.position);
  const header: readonly string[] = [...IDENTITY_COLUMNS, ...columns.map((column) => column.column)];

  async function exportRows(): Promise<string[][]> {
    const rows: string[][] = [];
    let cursor: string | null = null;
    do {
      const page = await ports.seoMetaOverrides.exportSheetRows(cursor, EXPORT_PAGE);
      for (const row of page.rows) {
        rows.push([row.entityType, row.id, exportText(row.key), exportText(row.language), ...columns.map(({ field }) => exportText(row.values[field]))]);
      }
      cursor = page.next;
    } while (cursor !== null);
    return rows;
  }

  /** The whole file is refused for a column it lacks, does not know or carries twice. */
  function checkHeader(given: readonly string[]): void {
    const issues: Array<{ issue: string; detail: ImportFileIssueDetail }> = [];
    for (const column of REQUIRED_COLUMNS) {
      if (!given.includes(column)) issues.push({ issue: `the column "${column}" is missing`, detail: { code: 'missing_column', column } });
    }
    for (const column of new Set(given)) {
      if (!header.includes(column)) issues.push({ issue: `the file has no column "${column}"`, detail: { code: 'unknown_column', column } });
      else if (given.indexOf(column) !== given.lastIndexOf(column)) issues.push({ issue: `the column "${column}" is there twice`, detail: { code: 'duplicate_column', column } });
    }
    if (issues.length === 0) return;
    const listed = issues.slice(0, HEADER_ISSUES_MAX);
    throw new ImportFileError(
      'SEO metadata',
      listed.map(({ issue }) => issue),
      listed.map(({ detail }) => detail),
    );
  }

  return {
    name: 'seo-meta',
    // `seo` needs the other two: their pages are what a row's id and key name.
    owners: ['seo', 'catalog', 'cms'],
    exportPermission: 'catalog:write',
    importPermission: 'catalog:write',
    exportHeader: header,
    exportByteOrderMark: true,
    guardsOwnCells: true,
    exportRows,
    importHeader: REQUIRED_COLUMNS,
    checksOwnHeader: true,

    async importRows(records, options = {}): Promise<AdapterImportReport> {
      checkHeader(options.header ?? []);
      if (records.length > SEO_META_SHEET_ROWS_MAX) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `An SEO metadata file holds at most ${SEO_META_SHEET_ROWS_MAX} rows.`, [
          { path: 'rows', issue: `the file has ${records.length} rows` },
        ]);
      }

      const local: NonNullable<AdapterImportReport['fieldErrors']> = [];
      const rows = records.map((record, index): SeoMetaSheetRow => {
        const cells: Record<string, SeoSheetCellOp> = {};
        for (const { field, column, nullCell } of columns) {
          const cell = decodeCsvScopedCell(record[column] ?? '');
          if (cell.kind === 'text') cells[field] = { op: 'set', value: cell.text };
          else if (cell.kind === 'inherit') cells[field] = { op: 'inherit' };
          else if (cell.kind === 'empty') {
            if (nullCell === 'empty_value') cells[field] = { op: 'empty' };
            else local.push({ index, column, code: 'not_emptyable' });
          }
        }
        const id = identityText(record['id']);
        const key = identityText(record['key']);
        return {
          entityType: identityText(record['entity_type']),
          ...(id !== '' ? { id } : {}),
          ...(key !== '' ? { key } : {}),
          language: identityText(record['language']),
          cells,
        };
      });

      const report = await ports.seoMetaOverrideCommands.importOverrides(rows, {
        dryRun: options.dryRun === true,
        ...(options.fileName !== undefined ? { fileName: options.fileName } : {}),
      });
      const fieldErrors = [...local, ...report.fieldErrors].sort((a, b) => a.index - b.index);
      const refused = {
        errors: report.truncated?.errors ?? report.errors.length,
        fieldErrors: local.length + (report.truncated?.fieldErrors ?? report.fieldErrors.length),
      };
      const listed = fieldErrors.slice(0, SEO_META_IMPORT_LIST_MAX);
      return {
        imported: report.outcomes.created + report.outcomes.updated + report.outcomes.removed,
        outcomes: { ...report.outcomes },
        importId: report.importId,
        errors: report.errors.map(({ index, code }) => ({ index, reason: code, code })),
        fieldErrors: listed,
        warnings: report.warnings,
        ...(refused.errors > report.errors.length || refused.fieldErrors > listed.length ? { truncated: refused } : {}),
      };
    },
  };
}
