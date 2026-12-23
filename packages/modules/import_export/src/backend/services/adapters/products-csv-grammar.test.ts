import { describe, expect, it } from 'vitest';
import { SEO_PRODUCT_FILE_COLUMNS, type SeoFileColumn } from '@endora-commerce/contracts';
import { parseProductsHeader, type ProductsColumn, type ProductsHeaderContext } from './products-csv-grammar.js';

/**
 * Spec 216 (FR-001, FR-060; `contracts/products-csv-seo.md` §1, §1a; T018) — the products file's SEO
 * columns are the families of `SEO_PRODUCT_FILE_COLUMNS`, at every scope of the existing grammar and
 * as source-locale columns, read as guarded text. Anything else spelled `seo:<x>` (`seo:keywords`),
 * and a bare `keywords`, is not a column. The families come from the table, never from a list of five: an
 * injected test-only row parses with no other change.
 */
const RETAIL = '00000000-0000-4000-8000-0000000000a2';
const B2B = '00000000-0000-4000-8000-0000000000a3';

const ctx = (seoColumns?: readonly SeoFileColumn[]): ProductsHeaderContext => ({
  channels: [
    { id: RETAIL, code: 'pl_retail', languages: ['pl-PL', 'en-US'] },
    { id: B2B, code: 'magento_de', languages: ['de-DE'] },
  ],
  attributes: new Map(),
  ...(seoColumns ? { seoColumns } : {}),
});

function parsed(header: string[], seoColumns?: readonly SeoFileColumn[]): ProductsColumn[] {
  const result = parseProductsHeader(['sku', ...header], ctx(seoColumns));
  if (!result.ok) throw new Error(result.errors.join('; '));
  return result.columns.slice(1);
}

function errors(header: string[], seoColumns?: readonly SeoFileColumn[]): string[] {
  const result = parseProductsHeader(['sku', ...header], ctx(seoColumns));
  return result.ok ? [] : result.errors;
}

describe('products grammar — SEO columns (216 T018)', () => {
  it('parses every SEO family at Global, Channel, Channel x language and as locale columns, as guarded text', () => {
    const columns = parsed([
      'seo:title',
      'seo:description@pl_retail',
      'seo:title@pl_retail/pl-PL',
      'seo:ogImageUrl[pl_PL]',
      'seo:description[pl_PL|magento_de]',
      'seo:ogTitle',
      'seo:ogDescription@pl_retail/en-US',
    ]);
    expect(columns.map((c) => c.kind)).toEqual(['scoped', 'scoped', 'scoped', 'locale', 'locale', 'scoped', 'scoped']);
    for (const column of columns) {
      if (column.kind !== 'scoped' && column.kind !== 'locale') throw new Error('not a value column');
      expect(column.info).toMatchObject({ text: true, guarded: true, valueType: 'text' });
      expect(column.info.seo?.column).toBe(column.info.field);
    }
    expect(columns[2]).toMatchObject({ scope: { level: 'channel_language', channelId: RETAIL, languageCode: 'pl-PL' } });
    expect(columns[4]).toMatchObject({ locale: 'pl_PL', sourceChannel: 'magento_de' });
  });

  it('refuses seo:keywords and keywords as not columns of the products file', () => {
    const refused = errors(['seo:keywords', 'keywords']);
    expect(refused).toHaveLength(2);
    for (const error of refused) expect(error).toMatch(/not a column of the products file/);
  });

  it('refuses an unknown channel and a language the channel does not offer', () => {
    expect(errors(['seo:title@unknown'])).toEqual(['seo:title@unknown: unknown sales channel "unknown"']);
    expect(errors(['seo:title@magento_de/pl-PL'])).toEqual([
      'seo:title@magento_de/pl-PL: the channel "magento_de" does not offer the language "pl-PL"',
    ]);
  });

  it('refuses two headers naming one column after normalisation', () => {
    expect(errors(['seo:title@PL_RETAIL/pl-pl', 'seo:title@pl_retail/pl-PL'])).toEqual([
      'seo:title@pl_retail/pl-PL: names the same column as "seo:title@PL_RETAIL/pl-pl"',
    ]);
  });

  it('takes its SEO families from the table: a test-only row parses at every scope with no other change', () => {
    const table: readonly SeoFileColumn[] = [
      ...SEO_PRODUCT_FILE_COLUMNS,
      { field: 'testOnly', column: 'seo:testOnly', position: 6, nullCell: 'not_emptyable' },
    ];
    const columns = parsed(['seo:testOnly', 'seo:testOnly@pl_retail', 'seo:testOnly@pl_retail/pl-PL', 'seo:testOnly[pl_PL]'], table);
    expect(columns.map((c) => c.kind)).toEqual(['scoped', 'scoped', 'scoped', 'locale']);
    for (const column of columns) {
      if (column.kind !== 'scoped' && column.kind !== 'locale') throw new Error('not a value column');
      expect(column.info).toMatchObject({ field: 'seo:testOnly', text: true, guarded: true });
      expect(column.info.spec).toMatchObject({ levels: ['G', 'C', 'CL'], required: false, emptyable: false });
    }
    // With the shipped table the same header is refused: the table, not the grammar, says what exists.
    expect(errors(['seo:testOnly'])).toEqual(['seo:testOnly: not a column of the products file']);
  });

  it('takes NULL where the row is empty_value: every column but the two page directives', () => {
    for (const column of parsed(SEO_PRODUCT_FILE_COLUMNS.map((row) => row.column))) {
      if (column.kind !== 'scoped') throw new Error('not scoped');
      expect(column.info.spec.emptyable, column.info.field).toBe(!['seo:robots', 'seo:canonical'].includes(column.info.field));
    }
  });
});
