import { describe, expect, expectTypeOf, it } from 'vitest';
import { ERROR_CODES } from './errors.js';
import {
  PRODUCTS_EXPORT_COLUMNS_MAX,
  createImportProfileRequestSchema,
  importExportImportReportSchema,
  importExportTooManyColumnsDetailsSchema,
  productsExportQuerySchema,
  importProfileSchema,
  updateImportProfileRequestSchema,
  type BulkImportReport,
  type BulkImportWarning,
  type ImportExportImportReport,
} from './import-export.js';

const PROFILE = {
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Magento migration',
  entity: 'products',
  sourceLanguageForGlobal: null,
  localeMapping: [],
  createdAt: '2026-12-23T00:00:00.000Z',
  updatedAt: '2026-12-23T00:00:00.000Z',
} as const;

/**
 * Spec 216 (FR-010, `data-model.md` §5; T003) — an import profile carries **Allow SEO metadata
 * columns**: required on the read, `false` when a create leaves it out, and settable alone on an
 * update (which never resets it when absent).
 */
describe('216 — importProfileSchema.allowSeoColumns', () => {
  it('is a required boolean on the read', () => {
    expect(importProfileSchema.safeParse({ ...PROFILE, allowSeoColumns: true }).success).toBe(true);
    expect(importProfileSchema.safeParse(PROFILE).success).toBe(false);
    expect(importProfileSchema.safeParse({ ...PROFILE, allowSeoColumns: 'yes' }).success).toBe(false);
  });

  it('defaults to false on a create', () => {
    const body = { name: 'PIM nightly', entity: 'products', sourceLanguageForGlobal: null, localeMapping: [] };
    expect(createImportProfileRequestSchema.parse(body).allowSeoColumns).toBe(false);
    expect(createImportProfileRequestSchema.parse({ ...body, allowSeoColumns: true }).allowSeoColumns).toBe(true);
  });

  it('is accepted alone on an update, and absent stays absent', () => {
    expect(updateImportProfileRequestSchema.parse({ allowSeoColumns: true })).toEqual({ allowSeoColumns: true });
    expect(updateImportProfileRequestSchema.parse({ name: 'x' })).toEqual({ name: 'x' });
    expect(updateImportProfileRequestSchema.safeParse({ allowSeoColumns: 1 }).success).toBe(false);
  });
});

/**
 * Spec 216 (`contracts/ports.md` §5; T005) — the import/export centre's own report, what `POST
 * /api/v1/admin/import/:entity` answers: today's fields, and the products file's two SEO warnings.
 * The sheet-only members arrive with the sheet; `BulkImportReport` (the owner port's answer) gains no
 * SEO warning kind.
 */
describe('216 — importExportImportReportSchema (products members)', () => {
  const today = {
    imported: 2,
    dryRun: true,
    errors: [{ rowNumber: 3, reason: 'unknown sku: X', code: 'X' }],
    fieldErrors: [{ rowNumber: 2, column: 'seo:title', code: 'too_long' }],
    cellCounts: [{ column: 'seo:description@pl_b2b', null: 3, inherit: 12 }],
    truncated: { errors: 1, fieldErrors: 1 },
  };

  it("validates today's report fields", () => {
    expect(importExportImportReportSchema.safeParse(today).success).toBe(true);
    expect(importExportImportReportSchema.safeParse({ imported: 0, errors: [] }).success).toBe(true);
  });

  it('validates the products warnings: unmapped_locale, seo_columns_ignored, seo_display_length', () => {
    const report = {
      ...today,
      warnings: [
        { kind: 'unmapped_locale', locale: 'de_DE', sourceChannel: null, products: 4 },
        { kind: 'seo_columns_ignored', columns: ['seo:title', 'seo:description@pl_b2b'], cells: 1830, profileSetting: 'allowSeoColumns' },
        { kind: 'seo_display_length', column: 'seo:title@pl_retail/pl-PL', limit: 60, rows: 412, firstRows: [2, 7, 9] },
      ],
    };
    expect(importExportImportReportSchema.safeParse(report).success).toBe(true);
  });

  it('refuses a malformed SEO warning and more than 20 first rows', () => {
    const ignored = { kind: 'seo_columns_ignored', columns: ['seo:title'], cells: 1, profileSetting: 'somethingElse' };
    expect(importExportImportReportSchema.safeParse({ ...today, warnings: [ignored] }).success).toBe(false);
    const tooMany = { kind: 'seo_display_length', column: 'seo:title', limit: 60, rows: 21, firstRows: Array.from({ length: 21 }, (_, i) => i + 2) };
    expect(importExportImportReportSchema.safeParse({ ...today, warnings: [tooMany] }).success).toBe(false);
  });

  it('carries the SEO metadata sheet\'s outcomes, its import id or null, and its two warnings', () => {
    const sheet = {
      imported: 6,
      dryRun: true,
      outcomes: { created: 1, updated: 2, removed: 3, unchanged: 4, refused: 5 },
      importId: null,
      errors: [{ rowNumber: 14, reason: 'not_found', code: 'not_found' }],
      warnings: [
        { kind: 'language_not_offered', language: 'de-DE', rows: 12 },
        { kind: 'key_differs', rowNumber: 40 },
      ],
    };
    expect(importExportImportReportSchema.parse(sheet)).toEqual(sheet);
    expect(importExportImportReportSchema.safeParse({ ...sheet, warnings: [{ kind: 'key_differs', rowNumber: 1 }] }).success).toBe(false);
  });

  it('leaves BulkImportReport.warnings without any SEO kind', () => {
    expectTypeOf<NonNullable<BulkImportReport['warnings']>>().toEqualTypeOf<BulkImportWarning[]>();
    expectTypeOf<Extract<BulkImportWarning['kind'], `seo_${string}`>>().toEqualTypeOf<never>();
    expectTypeOf<ImportExportImportReport['imported']>().toEqualTypeOf<number>();
  });
});

describe('216 — productsExportQuerySchema and the width limit', () => {
  it('takes all, catalog or seo, defaults to none and ignores other parameters', () => {
    for (const columns of ['all', 'catalog', 'seo'] as const) expect(productsExportQuerySchema.parse({ columns })).toEqual({ columns });
    expect(productsExportQuerySchema.parse({})).toEqual({});
    expect(productsExportQuerySchema.parse({ other: 'x' })).toEqual({});
    expect(productsExportQuerySchema.safeParse({ columns: 'everything' }).success).toBe(false);
  });

  it('limits the file at 500 columns, refused with IMPORT_EXPORT_TOO_MANY_COLUMNS { columns, limit }', () => {
    expect(PRODUCTS_EXPORT_COLUMNS_MAX).toBe(500);
    expect(ERROR_CODES.IMPORT_EXPORT_TOO_MANY_COLUMNS).toBe('IMPORT_EXPORT_TOO_MANY_COLUMNS');
    expect(importExportTooManyColumnsDetailsSchema.parse({ columns: 501, limit: 500 })).toEqual({ columns: 501, limit: 500 });
  });
});
