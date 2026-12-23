import { describe, expect, it } from 'vitest';
import type { CatalogCategoryRecord, CmsPageRecord, SeoMetaExportRow } from '@endora-commerce/contracts';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { exportSeoMetaSheetRows, type SeoMetaSheetExportDeps } from './seo-meta-sheet-export.js';

/** Spec 216 (`contracts/seo-meta-sheet.md` §8) — which overrides the sheet's export holds, and in which order. */

const uuid = (n: number) => `21600000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const override = (entityType: 'category' | 'cms_page', entityId: string, locale: string, values: Partial<SeoMetaOverride> = {}) =>
  Object.assign(new SeoMetaOverride(), { entityType, entityId, locale, ...values });

function deps(overrides: readonly SeoMetaOverride[], categories: Record<string, string>, pages: Record<string, string>): SeoMetaSheetExportDeps {
  const records = (owned: Record<string, string>, ids: readonly string[]) => ids.flatMap((id) => (id in owned ? [{ id, slug: owned[id]! }] : []));
  return {
    emFactory: () =>
      ({
        execute: async (_sql: string, [entityType]: [string]) => [...new Set(overrides.filter((o) => o.entityType === entityType).map((o) => o.entityId))].map((id) => ({ entity_id: id })),
        find: async (_entity: unknown, where: { entityId: { $in: string[] } }) => overrides.filter((o) => where.entityId.$in.includes(o.entityId)),
      }) as never,
    categories: {
      findByIds: async (ids, options) => {
        expect(options).toEqual({ liveOnly: true });
        return records(categories, ids) as unknown as CatalogCategoryRecord[];
      },
    },
    pages: { findByIds: async (ids) => records(pages, ids) as unknown as CmsPageRecord[] },
  };
}

const [ZINC, ACID, GONE, ABOUT, ABOUT_2] = [uuid(1), uuid(2), uuid(3), uuid(4), uuid(5)];
const world = () =>
  deps(
    [
      override('cms_page', ABOUT_2, 'pl-PL', { title: 'Second' }),
      override('cms_page', ABOUT, 'pl-PL', { title: 'First' }),
      override('category', ZINC, 'pl-pl', { title: 'lower' }),
      override('category', ZINC, 'pl-PL', { title: 'upper', ogImageUrl: '/a.png', robots: 'NOINDEX, FOLLOW', canonicalKind: 'entity', canonicalEntityType: 'category', canonicalEntityId: ACID }),
      // Holds nothing, and is a row all the same.
      override('category', ACID, 'en-US'),
      override('category', GONE, 'pl-PL', { title: 'deleted' }),
    ],
    { [ZINC]: 'zinc', [ACID]: 'acid' },
    { [ABOUT]: 'about', [ABOUT_2]: 'about' },
  );

const label = (row: SeoMetaExportRow) => `${row.entityType}/${row.key}/${row.id.slice(-1)}/${row.language}`;
const ORDER = ['category/acid/2/en-US', 'category/zinc/1/pl-PL', 'category/zinc/1/pl-pl', 'cms_page/about/4/pl-PL', 'cms_page/about/5/pl-PL'];

describe('exportSeoMetaSheetRows', () => {
  it('answers every override of an existing page, by type, key and language, values as stored', async () => {
    const { rows, next } = await exportSeoMetaSheetRows(world(), null, 100);
    expect(rows.map(label)).toEqual(ORDER);
    expect(next).toBeNull();
    expect(rows[0]!.values).toEqual({ title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null, robots: null, canonical: null });
    expect(rows[1]!.values).toMatchObject({ title: 'upper', ogImageUrl: '/a.png', robots: 'NOINDEX, FOLLOW', canonical: `category:${ACID}` });
  });

  it.each([1, 2, 3, 5])('pages by %i without a gap or a repeat', async (limit) => {
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page = await exportSeoMetaSheetRows(world(), cursor, limit);
      expect(page.rows.length).toBeLessThanOrEqual(limit);
      seen.push(...page.rows.map(label));
      cursor = page.next;
    } while (cursor !== null);
    expect(seen).toEqual(ORDER);
  });
});
