import { z } from 'zod';
import {
  ERROR_CODES,
  URL_REDIRECT_CSV_COLUMNS,
  URL_REDIRECT_IMPORT_ROWS_MAX,
  readCsvCell,
  urlRedirectCsvRowSchema,
  urlRedirectListedOriginSchema,
  type UrlRedirectCsvRow,
  type UrlRedirectExportFilter,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { tooManyRows, type AdapterImportReport, type AdapterReportRow, type ImportExportAdapter, type ImportExportPorts } from '../adapter.js';

/** The rows one export call asks the owner for. */
const EXPORT_PAGE = 1_000;

/** The rule list's filters (`contracts/admin-api.md` §1), as the export takes them from the query string. */
const exportQuerySchema = z
  .object({
    channelId: z.union([z.literal('all'), z.string().uuid()]).optional(),
    languageCode: z.string().min(1).max(16).optional(),
    origin: urlRedirectListedOriginSchema.optional(),
    enabled: z.enum(['true', 'false']).optional(),
  })
  .strip();

/** The sentence a row the column grammar refuses is reported with: the column, never the cell. */
function columnSentence(column: string): string {
  return `The value in the "${column}" column is not one this file format accepts.`;
}

/**
 * URL redirects (`specs/213-url-redirects/contracts/csv-format.md`). The rules are `url_redirects`'
 * — read through `urlRedirectRuleReadPort`, written through `urlRedirectRuleCommandPort` — so what
 * is here is the file's vocabulary: the columns, the cells, and which cell a column refuses.
 *
 * **Unlike the catalogue files, a refused row does not stop the run.** The owner validates every
 * row as a save is validated and applies the rows it accepts (`contracts/csv-format.md`): a row
 * whose cells the column grammar refuses is reported here, by its row number, and the others go
 * to the owner. What a row means — a loop, a hidden entity, a live page under the old address — is
 * the owner's answer, and so is its sentence: the owner words each refusal and warning in the
 * request's language (T081a), beside its stable code.
 *
 * Every cell is read back through `readCsvCell`, so a note the export wrote with an apostrophe in
 * front (a note beginning with `=` is written so a spreadsheet shows it as text) imports as it was
 * stored, and an exported file re-imports unchanged. Entity targets are exported by id; a business
 * key — a SKU, a category slug path or bare Global key — is passed to the owner as written, and
 * resolved there within what the importing administrator may see.
 */
export function urlRedirectsAdapter(ports: ImportExportPorts): ImportExportAdapter {
  async function exportTable(query: Readonly<Record<string, unknown>> = {}): Promise<{ header: string[]; rows: string[][]; omittedNotVisible: number }> {
    const parsed = exportQuerySchema.safeParse(query);
    if (!parsed.success) {
      throw new HttpError(
        400,
        ERROR_CODES.VALIDATION_FAILED,
        'The export filter is not valid.',
        parsed.error.issues.map((issue) => ({ path: issue.path.map(String).join('.'), issue: issue.message })),
      );
    }
    const filter: UrlRedirectExportFilter = {
      ...(parsed.data.channelId !== undefined ? { channelId: parsed.data.channelId } : {}),
      ...(parsed.data.languageCode !== undefined ? { languageCode: parsed.data.languageCode } : {}),
      ...(parsed.data.origin !== undefined ? { origin: parsed.data.origin } : {}),
      ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled === 'true' } : {}),
    };
    const rows: string[][] = [];
    let omittedNotVisible = 0;
    let cursor: string | null = null;
    do {
      const page = await ports.urlRedirectRules.exportRows(filter, cursor, EXPORT_PAGE);
      for (const row of page.rows) rows.push(URL_REDIRECT_CSV_COLUMNS.map((column) => row[column] ?? ''));
      omittedNotVisible += page.omittedNotVisible;
      cursor = page.next;
    } while (cursor !== null);
    return { header: [...URL_REDIRECT_CSV_COLUMNS], rows, omittedNotVisible };
  }

  return {
    name: 'url-redirects',
    owners: ['url_redirects'],
    exportPermission: 'url_redirects:read',
    importPermission: 'url_redirects:write',
    exportHeader: URL_REDIRECT_CSV_COLUMNS,

    async exportRows(): Promise<string[][]> {
      return (await exportTable({})).rows;
    },

    exportTable,

    // Every other column has a default (`contracts/csv-format.md`); a target is required per row.
    importHeader: ['source'],

    async importRows(records, options = {}): Promise<AdapterImportReport> {
      const unknown = (options.header ?? []).filter((column) => !(URL_REDIRECT_CSV_COLUMNS as readonly string[]).includes(column));
      if (unknown.length > 0) {
        throw new HttpError(
          400,
          ERROR_CODES.VALIDATION_FAILED,
          `The file has columns this format does not have: ${unknown.join(', ')}.`,
          unknown.map((column) => ({ path: column, issue: 'this column is not accepted', code: 'unknown_column', column })),
        );
      }
      if (records.length > URL_REDIRECT_IMPORT_ROWS_MAX) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `A URL redirects file holds at most ${URL_REDIRECT_IMPORT_ROWS_MAX} rows.`, [
          tooManyRows(records.length, URL_REDIRECT_IMPORT_ROWS_MAX),
        ]);
      }

      const local: AdapterReportRow[] = [];
      const rows: UrlRedirectCsvRow[] = [];
      /** The record index of each row handed to the owner, so its `line` maps back to the file. */
      const indexOf: number[] = [];
      for (const [index, record] of records.entries()) {
        // An empty cell is an absent one: the column's default applies.
        const cells: Record<string, string> = {};
        for (const [column, raw] of Object.entries(record)) {
          const value = readCsvCell(raw.trim());
          if (value !== '') cells[column] = value;
        }
        const parsed = urlRedirectCsvRowSchema.safeParse(cells);
        if (!parsed.success) {
          const column = String(parsed.error.issues[0]?.path[0] ?? 'source');
          local.push({ index, outcome: 'refused', code: ERROR_CODES.VALIDATION_FAILED, details: { column }, message: columnSentence(column) });
          continue;
        }
        rows.push(parsed.data);
        indexOf.push(index);
      }

      const report =
        rows.length === 0
          ? { created: 0, updated: 0, unchanged: 0, deleted: 0, skipped: 0, refused: 0, rows: [] }
          : await ports.urlRedirectRuleCommands.importRules(rows, {
              dryRun: options.dryRun === true,
              flattenChains: options.flattenChains === true,
              fileName: options.fileName ?? 'url-redirects.csv',
              ...(options.language !== undefined ? { language: options.language } : {}),
            });
      const owned: AdapterReportRow[] = report.rows.map((row) => ({
        index: indexOf[row.line - 1] ?? row.line - 1,
        outcome: row.outcome,
        ...(row.code !== undefined ? { code: row.code } : {}),
        ...(row.details !== undefined ? { details: row.details } : {}),
        ...(row.message !== undefined ? { message: row.message } : {}),
        ...(row.warnings !== undefined ? { warnings: [...row.warnings] } : {}),
        ...(row.warningMessages !== undefined ? { warningMessages: row.warningMessages.map((warning) => ({ ...warning })) } : {}),
      }));
      return {
        imported: report.created + report.updated + report.deleted,
        // A refused row does not stop the run here, so nothing is an `errors` entry: that list
        // means "nothing was applied" to every other entity of the centre.
        errors: [],
        summary: {
          created: report.created,
          updated: report.updated,
          unchanged: report.unchanged,
          deleted: report.deleted,
          skipped: report.skipped,
          refused: report.refused + local.length,
        },
        rows: [...local, ...owned].sort((a, b) => a.index - b.index),
        ...(report.truncated !== undefined ? { rowsTruncated: report.truncated } : {}),
        ...(report.importId !== undefined ? { importId: report.importId } : {}),
      };
    },
  };
}
