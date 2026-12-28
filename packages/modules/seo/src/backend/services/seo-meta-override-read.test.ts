import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { SeoMetaOverride } from '../entities/seo-meta-override.entity.js';
import { createSeoMetaOverrideReadPort } from './seo-meta-override-read.js';

/**
 * Spec 216 (`contracts/ports.md` §1; FR-015, FR-064; T040) — `seoMetaOverrideReadPort.listProductOverrides`:
 * every stored product row, in (productId, channelId, languageCode) order with a missing channel or
 * language first, paged by an opaque cursor; own values as `{ own }` / `{ own: { empty: true } }`,
 * keyed by the projection keys of `seoMetaOverrideAuditState`, an inherited key absent, a row holding
 * nothing listed with `values: {}`. Category and CMS page rows are never read.
 *
 * The ordering and the keyset are SQL, held on Postgres by
 * `backend/test/integration/seo/seo-meta-override-read.test.ts`; this file holds what the port makes
 * of what the database answers, with an EntityManager stand-in that records the statements.
 */
function row(input: Partial<SeoMetaOverride> & { id: string; entityId: string }): SeoMetaOverride {
  return Object.assign(new SeoMetaOverride(), {
    entityType: 'product',
    salesChannelId: null,
    locale: null,
    title: null,
    description: null,
    ogTitle: null,
    ogDescription: null,
    ogImageUrl: null,
    ...input,
  });
}

function stand(pages: Array<Array<{ id: string; entity_id: string; channel: string; locale: string }>>, rows: SeoMetaOverride[]) {
  const statements: Array<{ sql: string; params: unknown[] }> = [];
  const finds: unknown[] = [];
  const em = {
    execute: async (sql: string, params: unknown[]) => {
      statements.push({ sql, params });
      return pages.shift() ?? [];
    },
    find: async (_entity: unknown, where: { id: { $in: string[] } }) => {
      finds.push(where);
      // Answered out of order on purpose: the port keeps the keyset's order.
      return rows.filter((r) => where.id.$in.includes(r.id)).reverse();
    },
  } as unknown as EntityManager;
  return { em, statements, finds };
}

const P1 = '00000000-0000-4000-8000-000000000001';
const P2 = '00000000-0000-4000-8000-000000000002';
const CH = '00000000-0000-4000-8000-0000000000c1';

/** `listProductOverrides` asks no other module; `exportSheetRows` is `seo-meta-sheet-export.test.ts`'s. */
const NO_OWNERS = { categories: { findByIds: async () => [] }, pages: { findByIds: async () => [] } };

describe('seoMetaOverrideReadPort.listProductOverrides (216 T040)', () => {
  it('maps own values, empty overrides and a row holding nothing, in the keyset order', async () => {
    const rows = [
      row({ id: 'a', entityId: P1, title: 'Drill', description: '' }),
      row({ id: 'b', entityId: P1, salesChannelId: CH, locale: 'pl-PL', ogImageUrl: '/media/x.jpg' }),
      row({ id: 'c', entityId: P2 }),
    ];
    const { em, statements } = stand(
      [
        [
          { id: 'a', entity_id: P1, channel: '', locale: '' },
          { id: 'b', entity_id: P1, channel: CH, locale: 'pl-PL' },
          { id: 'c', entity_id: P2, channel: '', locale: '' },
        ],
      ],
      rows,
    );
    const port = createSeoMetaOverrideReadPort(() => em, NO_OWNERS);
    const page = await port.listProductOverrides(null, 10);
    expect(page).toEqual({
      rows: [
        { productId: P1, channelId: null, languageCode: null, values: { title: { own: 'Drill' }, description: { own: { empty: true } } } },
        { productId: P1, channelId: CH, languageCode: 'pl-PL', values: { ogImageUrl: { own: '/media/x.jpg' } } },
        { productId: P2, channelId: null, languageCode: null, values: {} },
      ],
      next: null,
    });
    expect(statements).toHaveLength(1);
    expect(statements[0]!.sql).toMatch(/entity_type = 'product'/);
    expect(statements[0]!.params.at(-1)).toBe(11);
  });

  it('answers a cursor when the page is full, and continues after its last row', async () => {
    const rows = [row({ id: 'a', entityId: P1, title: 'x' }), row({ id: 'b', entityId: P2, title: 'y' })];
    const { em, statements } = stand(
      [
        [
          { id: 'a', entity_id: P1, channel: '', locale: '' },
          { id: 'b', entity_id: P2, channel: '', locale: '' },
        ],
        [{ id: 'b', entity_id: P2, channel: '', locale: '' }],
      ],
      rows,
    );
    const port = createSeoMetaOverrideReadPort(() => em, NO_OWNERS);
    const first = await port.listProductOverrides(null, 1);
    expect(first.rows.map((r) => r.productId)).toEqual([P1]);
    expect(first.next).toEqual(expect.any(String));
    const second = await port.listProductOverrides(first.next, 1);
    expect(second).toEqual({ rows: [{ productId: P2, channelId: null, languageCode: null, values: { title: { own: 'y' } } }], next: null });
    expect(statements[1]!.params.slice(0, 4)).toEqual([P1, P1, '', '']);
  });

  it('pages by the (entity_type, entity_id) index: native entity_id order and a lower bound it can seek (216 review)', async () => {
    // Ordering on `entity_id::text` had no index, so each page of 1 000 sorted every product row again —
    // quadratic over an export (measured: 22.6 s for 300 000 rows). The order starts on the indexed
    // column and the keyset carries a plain bound on it, so a page reads about one page of the index.
    const keys = [
      { id: 'a', entity_id: P1, channel: '', locale: '' },
      { id: 'b', entity_id: P2, channel: '', locale: '' },
    ];
    const { em, statements } = stand([keys, keys.slice(1)], [row({ id: 'a', entityId: P1 }), row({ id: 'b', entityId: P2 })]);
    const port = createSeoMetaOverrideReadPort(() => em, NO_OWNERS);
    const first = await port.listProductOverrides(null, 1);
    expect(first.next).toEqual(expect.any(String));
    await port.listProductOverrides(first.next, 1);
    for (const { sql } of statements) {
      // Qualified: a bare `entity_id` in `order by` would name the `::text` output column.
      expect(sql).toMatch(/order by o\.entity_id, /);
    }
    expect(statements[1]!.sql).toMatch(/o\.entity_id >= \?::uuid/);
  });

  it('refuses a limit outside 1 – 1 000 and a cursor it did not write, before touching the database', async () => {
    const { em, statements } = stand([], []);
    const port = createSeoMetaOverrideReadPort(() => em, NO_OWNERS);
    await expect(port.listProductOverrides(null, 0)).rejects.toThrow(/limit/);
    await expect(port.listProductOverrides(null, 1001)).rejects.toThrow(/limit/);
    await expect(port.listProductOverrides('not-a-cursor', 10)).rejects.toThrow(/cursor/);
    expect(statements).toEqual([]);
  });
});
