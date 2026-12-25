import {
  ERROR_CODES,
  LANGUAGE_FALLBACK,
  PRODUCT_REVIEW_CSV_COLUMNS,
  PRODUCT_REVIEW_IMPORT_ROWS_MAX,
  readCsvCell,
  type ProductReviewImportRow,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import { ImportFileError, tooManyRows, type AdapterImportReport, type ImportExportAdapter, type ImportExportPorts } from '../adapter.js';

const ENTITY = 'product-reviews';
/** The most refused rows one report lists; the others are counted, as in a URL redirects report. */
const REPORT_ROWS_MAX = 5_000;

/**
 * Historical product reviews (`specs/215-product-reviews/contracts/import-csv.md`). What is here is the
 * file: its columns, its cells and its size. Every value is `product_reviews`' to judge, through
 * `productReviewImportPort`, and so is the sentence of a refusal. A refused row does not stop the run,
 * and a review imported before counts as unchanged.
 */
export function productReviewsAdapter(ports: ImportExportPorts): ImportExportAdapter {
  return {
    name: ENTITY,
    // `catalog` answers which product a SKU names.
    owners: ['product_reviews', 'catalog'],
    exportPermission: 'product_reviews:read',
    importPermission: 'product_reviews:import',
    refusedToNarrowedProductScopes: true,
    exportHeader: PRODUCT_REVIEW_CSV_COLUMNS,

    async exportRows(): Promise<string[][]> {
      const rows: string[][] = [];
      for await (const row of ports.productReviews.exportRows()) rows.push(PRODUCT_REVIEW_CSV_COLUMNS.map((column) => row[column]));
      return rows;
    },

    importHeader: ['sku', 'rating', 'created_at', 'language', 'channel', 'source', 'external_id'],
    refusedHeader: [
      {
        column: 'verified',
        code: ERROR_CODES.VALIDATION_FAILED,
        message: 'The "verified" column is not accepted. Use "verified_at_source" for a purchase the previous shop verified.',
        issueCode: 'verified_not_accepted',
      },
    ],

    async importRows(records, options = {}): Promise<AdapterImportReport> {
      const unknown = (options.header ?? []).filter((column) => !(PRODUCT_REVIEW_CSV_COLUMNS as readonly string[]).includes(column));
      if (unknown.length > 0) {
        throw new ImportFileError(
          ENTITY,
          unknown.map((column) => `the column "${column}" is not accepted`),
          unknown.map((column) => ({ code: 'unknown_column', column })),
        );
      }
      if (records.length > PRODUCT_REVIEW_IMPORT_ROWS_MAX) {
        throw new HttpError(400, ERROR_CODES.VALIDATION_FAILED, `A product reviews file holds at most ${PRODUCT_REVIEW_IMPORT_ROWS_MAX} rows.`, [
          tooManyRows(records.length, PRODUCT_REVIEW_IMPORT_ROWS_MAX),
        ]);
      }
      const rows = records.map(
        (record) => Object.fromEntries(PRODUCT_REVIEW_CSV_COLUMNS.map((column) => [column, readCsvCell(record[column] ?? '')])) as ProductReviewImportRow,
      );
      const report = await ports.productReviews.importBatch(rows, {
        dryRun: options.dryRun === true,
        language: options.language ?? LANGUAGE_FALLBACK,
      });
      const refused = report.errors.length;
      return {
        imported: report.imported,
        // `errors` means "nothing was applied" to the entities that stop at one (`url-redirects.adapter.ts`).
        errors: [],
        summary: { created: report.imported, updated: 0, unchanged: report.skippedDuplicates, deleted: 0, skipped: 0, refused },
        rows: report.errors
          .slice(0, REPORT_ROWS_MAX)
          .map(({ index, code, reason }) => ({ index, outcome: 'refused' as const, code, message: reason })),
        ...(refused > REPORT_ROWS_MAX ? { rowsTruncated: refused - REPORT_ROWS_MAX } : {}),
      };
    },
  };
}
