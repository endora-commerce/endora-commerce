import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { PriceBookReads } from './price-book-reads.js';
import type { PriceBookScope } from './price-book-scope.js';

/**
 * Issue #2598 — a price book's line labels follow the admin's language, any
 * enabled one, not only `en` and `pl`: a German administrator reads the German
 * attribute label and category name, and a language the record has no text in
 * falls back to English.
 */
const BOOK_ID = '00000000-0000-4000-8000-000000000001';
const CATEGORY_ID = '00000000-0000-4000-8000-000000000002';

const scope: PriceBookScope = { all: true, constraint: { kind: 'all' } as PriceBookScope['constraint'], inScope: () => true };

function reads(): PriceBookReads {
  const em = {
    execute: async (sql: string): Promise<unknown[]> => {
      if (sql.includes('"audience_kind"')) return [{ audience_kind: 'everyone', is_system: false, member_org_ids: [] }];
      if (sql.includes('select distinct e."category_id"')) {
        return [
          { category_id: null, attribute_key: 'colour', attribute_value: null },
          { category_id: CATEGORY_ID, attribute_key: null, attribute_value: null },
        ];
      }
      return [];
    },
  } as unknown as EntityManager;
  return new PriceBookReads({
    emFactory: () => em,
    catalogProductRead: {
      findByIds: async () => [],
      listVariantsByProductIds: async () => [],
      pageProductsByAdminName: async () => ({ ids: [], total: 0 }),
    },
    catalogCategoryRead: {
      listAll: async () =>
        [{ id: CATEGORY_ID, slug: 'tools', name: { en: 'Tools', pl: 'Narzędzia', de: 'Werkzeug' }, parentCategoryId: null, deletedAt: null }] as never,
    },
    catalogAttributeRead: {
      listAll: async () =>
        [{ key: 'colour', label: { en: 'Colour', pl: 'Kolor', de: 'Farbe' }, labelDefault: 'Colour', options: [], isActive: true }] as never,
    },
  });
}

async function labelsIn(language: string): Promise<string[]> {
  const answer = await reads().lines(
    BOOK_ID,
    { page: 1, pageSize: 50, kind: ['attribute', 'category'] } as never,
    scope,
    language,
    { kind: 'system' } as never,
  );
  return answer.data.map((line) => line.labels.attributeLabel ?? line.labels.categoryPath ?? '').sort();
}

describe('PriceBookReads.lines — line labels in the admin language (#2598)', () => {
  it('labels a German administrator\'s lines in German', async () => {
    expect(await labelsIn('de')).toEqual(['Farbe', 'Werkzeug']);
  });

  it('keeps Polish and English as they were', async () => {
    expect(await labelsIn('pl')).toEqual(['Kolor', 'Narzędzia']);
    expect(await labelsIn('en')).toEqual(['Colour', 'Tools']);
  });

  it('falls back to English for a language the records hold no text in', async () => {
    expect(await labelsIn('fr')).toEqual(['Colour', 'Tools']);
  });
});
