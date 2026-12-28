import { describe, expect, it } from 'vitest';
import type { BulkImportWarning } from '@endora-commerce/contracts';

import { fieldErrorLabels, importOutcome, warningLabel, warningRowNumber } from './import-report.js';

/**
 * `specs/214-category-url-keys/` — the import screen shows a report's refused cells and its
 * warnings by row number, for every entity. The server hands `fieldErrors` and `errors` over with
 * their `rowNumber` already counted the way a spreadsheet shows it (row 1 is the header, so the
 * first data row is 2), and hands `warnings` over as the owner wrote them, with a **0-based**
 * `index` over the data rows. The screen converts that one, so the same row carries the same
 * number in both lists.
 */

/** Resolves a key to itself, with its parameters, so a label shows which key and values it used. */
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : `${key} ${JSON.stringify(params)}`;

describe('a warning row number', () => {
  it('turns the 0-based data row into the 1-based spreadsheet row that counts the header', () => {
    expect(warningRowNumber({ kind: 'url_key_shadows_redirect', index: 0 })).toBe(2);
    expect(warningRowNumber({ kind: 'url_key_shadows_redirect', index: 4 })).toBe(6);
  });

  it('is absent when the warning names no row, or names one that is not a row index', () => {
    expect(warningRowNumber({ kind: 'unmapped_locale', locale: 'fr_FR' })).toBeUndefined();
    expect(warningRowNumber({ kind: 'url_key_shadows_redirect', index: -1 })).toBeUndefined();
    expect(warningRowNumber({ kind: 'url_key_shadows_redirect', index: 1.5 })).toBeUndefined();
    expect(warningRowNumber({ kind: 'url_key_shadows_redirect', index: '3' } as unknown as BulkImportWarning)).toBeUndefined();
  });
});

describe('a warning sentence', () => {
  it('words a URL key over a redirect source with its row, column, key and rule count', () => {
    const warning: BulkImportWarning = {
      kind: 'url_key_shadows_redirect',
      index: 1,
      column: 'urlKey@retail/en',
      key: 'drills',
      ruleIds: ['r-1', 'r-2'],
    };
    expect(warningLabel(warning, t)).toBe(
      `report.warning.urlKeyShadowsRedirect ${JSON.stringify({ row: 3, column: 'urlKey@retail/en', key: 'drills', rules: 2 })}`,
    );
  });

  it('names the product whose stock counts per variant from now on (issue #3558)', () => {
    expect(warningLabel({ kind: 'stock_counted_per_variant', sku: 'SHIRT-1' }, t)).toBe(
      `report.warning.stockCountedPerVariant ${JSON.stringify({ sku: 'SHIRT-1' })}`,
    );
  });

  it('falls back to the generic sentence when a known kind lacks a field its sentence needs', () => {
    expect(warningLabel({ kind: 'url_key_shadows_redirect', index: 1, column: 'urlKey' }, t)).toBe(
      `report.warning.genericAt ${JSON.stringify({ row: 3, column: 'urlKey', kind: 'url_key_shadows_redirect' })}`,
    );
  });

  it('words an unknown kind generically, by what it names, and ignores fields it does not know', () => {
    const unknown = (warning: Record<string, unknown>): BulkImportWarning => warning as unknown as BulkImportWarning;
    expect(warningLabel(unknown({ kind: 'future_kind', index: 4, somethingNew: { deep: true } }), t)).toBe(
      `report.warning.genericRow ${JSON.stringify({ row: 6, kind: 'future_kind' })}`,
    );
    expect(warningLabel(unknown({ kind: 'future_kind', column: 'name' }), t)).toBe(
      `report.warning.genericColumn ${JSON.stringify({ column: 'name', kind: 'future_kind' })}`,
    );
    expect(warningLabel(unknown({ kind: 'future_kind' }), t)).toBe(`report.warning.generic ${JSON.stringify({ kind: 'future_kind' })}`);
    expect(warningLabel(unknown({}), t)).toBe(`report.warning.generic ${JSON.stringify({ kind: 'undefined' })}`);
  });

  it('keeps the unmapped-locale sentence', () => {
    expect(warningLabel({ kind: 'unmapped_locale', locale: 'fr_FR', sourceChannel: 'b2b', products: 3 }, t)).toBe(
      `products.warning.unmappedLocale ${JSON.stringify({ locale: 'fr_FR', sourceChannel: 'b2b', products: 3 })}`,
    );
  });
});

describe('a refused cell', () => {
  it('labels the category URL key refusals', () => {
    expect(fieldErrorLabels.label(t, 'CATEGORY_URL_KEY_TAKEN')).toBe('fieldError.CATEGORY_URL_KEY_TAKEN');
    expect(fieldErrorLabels.label(t, 'CATEGORY_SLUG_TAKEN')).toBe('fieldError.CATEGORY_SLUG_TAKEN');
    expect(fieldErrorLabels.label(t, 'limit_reached')).toBe('fieldError.limit_reached');
  });

  it('keeps labelling the products refusals', () => {
    expect(fieldErrorLabels.label(t, 'URL_KEY_TAKEN')).toBe('fieldError.URL_KEY_TAKEN');
    expect(fieldErrorLabels.label(t, 'required_empty')).toBe('fieldError.required_empty');
  });

  it('shows a code it has no label for as itself', () => {
    expect(fieldErrorLabels.label(t, 'SOME_FUTURE_CODE')).toBe('SOME_FUTURE_CODE');
  });
});

describe('the outcome of a one-step import', () => {
  it('is rolled back when any row was refused: nothing was imported', () => {
    expect(importOutcome({ imported: 0, errors: [{ rowNumber: 2 }] })).toBe('rolledBack');
  });

  it('is partial when rows were imported but some of their cells were not written', () => {
    expect(importOutcome({ imported: 3, errors: [], fieldErrors: [{ rowNumber: 2, column: 'slug', code: 'CATEGORY_SLUG_TAKEN' }] })).toBe(
      'partial',
    );
  });

  it('names the refused rows when the others were stored, as the stock file does (issue #3558)', () => {
    expect(importOutcome({ imported: 2, errors: [{ index: 1, reason: 'unknown variant_id' }] })).toBe('rowsRefused');
  });

  it('is empty when the file held no data row', () => {
    expect(importOutcome({ imported: 0, errors: [] })).toBe('empty');
    expect(importOutcome({ imported: 0, errors: [], fieldErrors: [] })).toBe('empty');
  });

  it('is imported otherwise, warnings or not', () => {
    expect(importOutcome({ imported: 2, errors: [] })).toBe('imported');
    expect(importOutcome({ imported: 2, errors: [], warnings: [{ kind: 'url_key_shadows_redirect', index: 0 }] })).toBe('imported');
  });
});

/**
 * Spec 216 (FR-004, FR-011, FR-050; T034) — the products file's two SEO warnings and the image URL
 * refusal read as sentences, not as the generic "the import reported a warning". The server answers
 * `seo_display_length.firstRows` as spreadsheet rows already.
 */
describe('the products file SEO warnings (216)', () => {
  const loose = (warning: Record<string, unknown>) => warning as unknown as BulkImportWarning;

  it('words seo_columns_ignored with the columns, the cell count and the profile setting', () => {
    const label = warningLabel(
      loose({ kind: 'seo_columns_ignored', columns: ['seo:title', 'seo:description@pl_b2b'], cells: 12, profileSetting: 'allowSeoColumns' }),
      t,
    );
    expect(label).toBe('report.warning.seoColumnsIgnored {"columns":"seo:title, seo:description@pl_b2b","cells":12}');
  });

  it('words seo_display_length with the column, the limit, the row count and the first rows', () => {
    const label = warningLabel(loose({ kind: 'seo_display_length', column: 'seo:title', limit: 60, rows: 3, firstRows: [2, 7, 9] }), t);
    expect(label).toBe('report.warning.seoDisplayLength {"column":"seo:title","limit":60,"rows":3,"firstRows":"2, 7, 9"}');
  });

  it('words seo_columns_ignored without the profile setting while seo is off (T084, FR-040)', () => {
    const warning = loose({ kind: 'seo_columns_ignored', columns: ['seo:title'], cells: 4, profileSetting: 'allowSeoColumns' });
    expect(warningLabel(warning, t, { seoPresent: false })).toBe('report.warning.seoColumnsIgnoredSeoOff {"columns":"seo:title","cells":4}');
    expect(warningLabel(warning, t, { seoPresent: true })).toBe('report.warning.seoColumnsIgnored {"columns":"seo:title","cells":4}');
  });

  it('labels the unsafe_url refusal', () => {
    expect(fieldErrorLabels.label(t, 'unsafe_url')).toBe('fieldError.unsafe_url');
  });
});
