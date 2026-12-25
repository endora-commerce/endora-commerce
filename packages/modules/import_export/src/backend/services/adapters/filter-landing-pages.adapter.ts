import {
  ERROR_CODES,
  FILTER_LANDING_PAGE_CSV_COLUMNS,
  FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX,
  FILTER_LANDING_PAGE_IMPORT_ROWS_MAX,
  filterLandingPageCsvRowSchema,
  filterLandingPageExportFilterSchema,
  readCsvCell,
  type FilterLandingPageCsvRow,
  type FilterLandingPageImportReport,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ImportFileError, tooManyRows, type AdapterImportReport, type AdapterReportRow, type ImportExportAdapter, type ImportExportPorts } from '../adapter.js';

/** The rows one export call asks the owner for. */
const EXPORT_PAGE = 1_000;

/** Columns read exactly as written: surrounding spaces belong to a stored text or filter value. */
const VERBATIM: ReadonlySet<string> = new Set(['filters', 'title', 'metaDescription', 'heading']);
/** Columns where an empty cell says nothing; everywhere else it is the empty value. */
const OPTIONAL: ReadonlySet<string> = new Set(['category', 'filters', 'active', 'position']);

const NOTHING_WRITTEN: FilterLandingPageImportReport = { created: 0, updated: 0, unchanged: 0, refused: 0, warned: 0, rows: [] };

/** A record as the owner's row takes it; keys the file has no column for stay absent. */
function rowOf(record: Readonly<Record<string, string>>): Record<string, string | null> {
  const row: Record<string, string | null> = {};
  for (const [column, raw] of Object.entries(record)) {
    const value = readCsvCell(VERBATIM.has(column) ? raw : raw.trim());
    if (value.trim() === '' && OPTIONAL.has(column)) continue;
    row[column] = value === '' && column === 'metaDescription' ? null : value;
  }
  return row;
}

/**
 * Filter landing pages (`specs/218-filter-landing-pages/contracts/csv-format.md`): one row per
 * landing page and language. The pages are `filter_landing_pages`' — exported through
 * `filterLandingPageReadPort`, imported through `filterLandingPageCommandPort` — so what is here is
 * the file: its columns, its cells and its size. As with URL redirects, a refused row does not stop
 * the run, and the owner words each refusal and warning in the request's language.
 */
export function filterLandingPagesAdapter(ports: ImportExportPorts): ImportExportAdapter {
  async function exportTable(query: Readonly<Record<string, unknown>> = {}): Promise<{ header: string[]; rows: string[][] }> {
    const filter = filterLandingPageExportFilterSchema.safeParse(query);
    if (!filter.success) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'The export filter is not valid.',
        filter.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), issue: issue.message })),
      );
    }
    const rows: string[][] = [];
    let cursor: string | null = null;
    do {
      const page = await ports.filterLandingPages.exportRows(filter.data, cursor, EXPORT_PAGE);
      for (const row of page.rows) rows.push(FILTER_LANDING_PAGE_CSV_COLUMNS.map((column) => String(row[column] ?? '')));
      cursor = page.next;
    } while (cursor !== null);
    return { header: [...FILTER_LANDING_PAGE_CSV_COLUMNS], rows };
  }

  return {
    name: 'filter-landing-pages',
    owners: ['filter_landing_pages'],
    exportPermission: 'filter_landing_pages:read',
    importPermission: 'filter_landing_pages:write',
    exportHeader: FILTER_LANDING_PAGE_CSV_COLUMNS,

    async exportRows(): Promise<string[][]> {
      return (await exportTable()).rows;
    },

    exportTable,

    // `category` and `filters` are needed for a new page only, so a file of edits may leave them out.
    importHeader: ['channel', 'code', 'language', 'slug', 'title', 'heading'],

    async importRows(records, options = {}): Promise<AdapterImportReport> {
      const unknown = (options.header ?? []).filter((column) => !(FILTER_LANDING_PAGE_CSV_COLUMNS as readonly string[]).includes(column));
      if (unknown.length > 0) {
        throw new ImportFileError(
          'filter-landing-pages',
          unknown.map((column) => `the column "${column}" is not accepted`),
          unknown.map((column) => ({ code: 'unknown_column', column })),
        );
      }
      if (records.length > FILTER_LANDING_PAGE_IMPORT_ROWS_MAX) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `A filter landing pages file holds at most ${FILTER_LANDING_PAGE_IMPORT_ROWS_MAX} rows.`,
          [tooManyRows(records.length, FILTER_LANDING_PAGE_IMPORT_ROWS_MAX)],
        );
      }

      const local: AdapterReportRow[] = [];
      const rows: FilterLandingPageCsvRow[] = [];
      /** The record index of each row handed to the owner, so its `line` maps back to the file. */
      const indexOf: number[] = [];
      for (const [index, record] of records.entries()) {
        const parsed = filterLandingPageCsvRowSchema.safeParse(rowOf(record));
        if (!parsed.success) {
          const column = String(parsed.error.issues[0]?.path[0] ?? '');
          local.push({
            index,
            outcome: 'refused',
            code: ERROR_CODES.VALIDATION_FAILED,
            details: { column },
            message: `The value in the "${column}" column is not one this file format accepts.`,
          });
          continue;
        }
        rows.push(parsed.data);
        indexOf.push(index);
      }

      const report =
        rows.length === 0
          ? NOTHING_WRITTEN
          : await ports.filterLandingPageCommands.importRows(rows, {
              dryRun: options.dryRun === true,
              fileName: options.fileName ?? 'filter-landing-pages.csv',
              ...(options.language !== undefined ? { language: options.language } : {}),
            });
      const owned = report.rows.map(({ line, warnings, details, ...row }): AdapterReportRow => ({
        ...row,
        index: indexOf[line - 1]!,
        // The owner counts the rows it was handed; the file's own numbering is known here.
        ...(details !== undefined
          ? { details: row.code === 'duplicate_row' ? { rowNumber: indexOf[Number(details['line']) - 1]! + 2 } : details }
          : {}),
        ...(warnings !== undefined ? { warnings: warnings.map(({ code }) => code), warningMessages: warnings.map((warning) => ({ ...warning })) } : {}),
      }));
      // One list for both, with the owner's order of worth: refused, then warned, then the rest.
      const rank = (row: AdapterReportRow): number => (row.outcome === 'refused' ? 0 : row.warnings !== undefined ? 1 : row.outcome === 'unchanged' ? 3 : 2);
      const found = [...local, ...owned].sort((a, b) => rank(a) - rank(b) || a.index - b.index);
      const listed = found.slice(0, FILTER_LANDING_PAGE_IMPORT_REPORT_ROWS_MAX);
      const leftOut = (report.truncated ?? 0) + found.length - listed.length;
      return {
        imported: report.created + report.updated,
        // A refused row does not stop the run, so nothing is an `errors` entry (`url-redirects.adapter.ts`).
        errors: [],
        summary: {
          created: report.created,
          updated: report.updated,
          unchanged: report.unchanged,
          deleted: 0,
          skipped: 0,
          refused: report.refused + local.length,
        },
        rows: listed.sort((a, b) => a.index - b.index),
        ...(leftOut > 0 ? { rowsTruncated: leftOut } : {}),
        ...(report.importId !== undefined ? { importId: report.importId } : {}),
      };
    },
  };
}
