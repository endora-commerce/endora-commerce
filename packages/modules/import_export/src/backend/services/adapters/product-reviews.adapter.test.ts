import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_REVIEW_CSV_COLUMNS,
  PRODUCT_REVIEW_IMPORT_ROWS_MAX,
  parseCsv,
  type ProductReviewImportReport,
  type ProductReviewImportRow,
} from '@endora-commerce/contracts';

const present = new Set<string>();

vi.mock('@endora-commerce/platform/kernel', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@endora-commerce/platform/kernel')>();
  return { ...actual, effectiveState: { isPresent: (id: string) => present.has(id) } };
});

const { ImportExportService } = await import('../import-export-service.js');
type Ports = ConstructorParameters<typeof ImportExportService>[0];

/**
 * The *Product reviews* file in the import/export centre (`specs/215-product-reviews/` T087;
 * contracts/import-csv.md): its header, cells, row numbers and size, and when the entity is offered.
 * What a row means is `product_reviews`' own.
 */

const ENTITY = 'product-reviews';
const HEADER = PRODUCT_REVIEW_CSV_COLUMNS.join(',');
const REQUIRED = 'sku,rating,created_at,language,channel,source,external_id';
const review = (overrides: Partial<ProductReviewImportRow> = {}): ProductReviewImportRow => ({
  ...(Object.fromEntries(PRODUCT_REVIEW_CSV_COLUMNS.map((column) => [column, ''])) as ProductReviewImportRow),
  sku: 'A-1',
  rating: '5',
  created_at: '2019-04-02',
  language: 'pl-PL',
  channel: 'web',
  source: 'magento2',
  external_id: '1',
  ...overrides,
});
const LINE = 'A-1,5,2019-04-02,pl-PL,web,magento2,1';

const importBatch = vi.fn();
let stored: ProductReviewImportRow[] = [];
const service = new ImportExportService({
  productReviews: {
    importBatch,
    async *exportRows() {
      yield* stored;
    },
  },
} as unknown as Ports);

beforeEach(() => {
  present.clear();
  for (const id of ['product_reviews', 'catalog']) present.add(id);
  importBatch.mockReset().mockResolvedValue({ imported: 1, skippedDuplicates: 0, errors: [] } satisfies ProductReviewImportReport);
});

describe('the product-reviews entity', () => {
  it('is gated by the module’s own codes and closed to an administrator who sees only some products', () => {
    expect(service.exportPermissionFor(ENTITY)).toBe('product_reviews:read');
    expect(service.importPermissionFor(ENTITY)).toBe('product_reviews:import');
    expect(service.refusedToNarrowedProductScopes(ENTITY)).toBe(true);
  });

  it.each(['product_reviews', 'catalog'])('is not offered while %s is off', (owner) => {
    present.delete(owner);
    expect(service.exportPermissionFor(ENTITY)).toBeUndefined();
  });
});

describe('the file', () => {
  it('reads back exactly the cells an export wrote, a formula guarded in between', async () => {
    stored = [review({ title: '=SUM(A1)', body: '- "dobre",\nale drogie', author_name: '+Ola' })];
    const csv = await service.exportToCsv(ENTITY);
    expect(parseCsv(csv)[0]!.join(',')).toBe(HEADER);
    expect(csv).toContain("'=SUM(A1)");
    await service.importFromCsv(ENTITY, csv, { dryRun: true, language: 'pl' });
    expect(importBatch).toHaveBeenCalledWith(stored, { dryRun: true, language: 'pl' });
  });

  it('needs the required columns only, and hands the others over empty', async () => {
    await service.importFromCsv(ENTITY, `${REQUIRED}\n${LINE}\n`);
    expect(importBatch).toHaveBeenCalledWith([review()], { dryRun: false, language: 'en' });
  });

  it.each(REQUIRED.split(','))('is refused without the column %s', async (column) => {
    const header = REQUIRED.split(',').filter((name) => name !== column).join(',');
    await expect(service.importFromCsv(ENTITY, `${header}\n`)).rejects.toMatchObject({ statusCode: 400 });
    expect(importBatch).not.toHaveBeenCalled();
  });

  it('is refused with a column it does not have, and `verified` with the name to use', async () => {
    await expect(service.importFromCsv(ENTITY, `${REQUIRED},nickname\n${LINE},Ola\n`)).rejects.toThrow(/nickname/);
    await expect(service.importFromCsv(ENTITY, `${REQUIRED},verified\n${LINE},true\n`)).rejects.toThrow(/verified_at_source/);
    expect(importBatch).not.toHaveBeenCalled();
  });

  it('is refused above its row limit', async () => {
    const csv = `${REQUIRED}\n${`${LINE}\n`.repeat(PRODUCT_REVIEW_IMPORT_ROWS_MAX + 1)}`;
    await expect(service.importFromCsv(ENTITY, csv)).rejects.toMatchObject({ statusCode: 400 });
    expect(importBatch).not.toHaveBeenCalled();
  });
});

describe('the report', () => {
  it('counts the new, the known and the refused, and names a refused row by its number in the file', async () => {
    importBatch.mockResolvedValue({ imported: 3, skippedDuplicates: 2, errors: [{ index: 1, code: 'unknown_sku', reason: 'No product.' }] });
    const report = await service.importFromCsv(ENTITY, `${REQUIRED}\n${LINE}\n`);
    expect(report).toEqual({
      imported: 3,
      errors: [],
      summary: { created: 3, updated: 0, unchanged: 2, deleted: 0, skipped: 0, refused: 1 },
      rows: [{ rowNumber: 3, outcome: 'refused', code: 'unknown_sku', message: 'No product.' }],
    });
  });

  it('lists the first 5,000 refused rows and says how many more there are', async () => {
    const errors = Array.from({ length: 5002 }, (_, index) => ({ index, code: 'invalid_rating', reason: 'x' }));
    importBatch.mockResolvedValue({ imported: 0, skippedDuplicates: 0, errors });
    const report = await service.importFromCsv(ENTITY, `${REQUIRED}\n${LINE}\n`);
    expect(report.rows).toHaveLength(5000);
    expect(report).toMatchObject({ rowsTruncated: 2, summary: { refused: 5002 } });
  });
});
