import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';

/**
 * `specs/221-numbered-pagination/` FR-010, FR-013, FR-043 with issue #2680 — a numbered listing's
 * pages, its product count and so its last page hold only the products of the categories the
 * request's channel shows.
 *
 *   root (30 products) ── shown (20) ── (nothing below)
 *                      └─ hidden (40) ── below (10)
 *
 * `restricted` assigns root, shown and below: `hidden` is not assigned, and `below` is hidden with
 * it. `open` assigns nothing, so it shows all four.
 */

const SIZE = 24;
const PRODUCTS = { root: 30, shown: 20, hidden: 40, below: 10 } as const;
type Name = keyof typeof PRODUCTS;
const PARENT: Record<Name, Name | null> = { root: null, shown: 'root', hidden: 'root', below: 'hidden' };
const NAMES = Object.keys(PRODUCTS) as Name[];
const ON_RESTRICTED = PRODUCTS.root + PRODUCTS.shown;
const ON_OPEN = ON_RESTRICTED + PRODUCTS.hidden + PRODUCTS.below;

describe('catalog — numbered pages and their count follow the channel’s categories [integration]', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const slug = (name: string): string => `n2680-${run}-${name}`;
  const ids = Object.fromEntries(NAMES.map((name) => [name, randomUUID()])) as Record<Name, string>;
  const channels = { restricted: randomUUID(), open: randomUUID() };
  type Channel = keyof typeof channels;

  const sql = async (query: string, params: unknown[] = []): Promise<void> => {
    await h.em().getConnection().execute(query, params);
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const name of NAMES) {
      const parent = PARENT[name];
      await sql(
        `insert into categories (id, slug, name, sort_order, is_active, parent_category_id, created_at, updated_at)
         values (?, ?, ?::jsonb, 0, true, ?, now(), now())`,
        [ids[name], slug(name), JSON.stringify({ 'en-US': name }), parent === null ? null : ids[parent]],
      );
    }
    for (const [label, id] of Object.entries(channels)) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency,
                                     active, created_at, updated_at)
         values (?, ?, ?::jsonb, 'en-US', '["en-US"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, slug(label), JSON.stringify({ 'en-US': label })],
      );
      await sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [id, TEST_ORGANIZATION_ID]);
    }
    for (const name of ['root', 'shown', 'below'] as const) await assign(name);
    for (const name of NAMES) {
      for (let i = 0; i < PRODUCTS[name]; i += 1) {
        const id = randomUUID();
        await sql(
          `insert into products (id, sku, slug, type, status, name, visibility, allowed_organization_ids, created_at, updated_at)
           values (?, ?, ?, 'simple', 'active', ?, 'public', '[]'::jsonb, now(), now())`,
          [id, `${slug(name)}-${i}`, `${slug(name)}-${i}`, `${name} ${i}`],
        );
        await sql(`insert into product_categories (product_id, category_id) values (?, ?)`, [id, ids[name]]);
        for (const channel of Object.values(channels)) {
          await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel, id]);
        }
      }
    }
  }, 120_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from products where sku like ?`, [`n2680-${run}-%`]);
    for (const id of Object.values(channels)) await sql(`delete from sales_channels where id = ?`, [id]);
    for (const name of [...NAMES].reverse()) await sql(`delete from categories where id = ?`, [ids[name]]);
    await teardownBackendServer(h);
  });

  async function assign(name: Name): Promise<void> {
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channels.restricted, ids[name]]);
  }

  const get = async (path: string, channel: Channel): Promise<unknown> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/${path}`, headers: { 'x-sales-channel': slug(channel) } });
    expect(res.statusCode, res.body).toBe(200);
    return res.json();
  };
  const count = async (name: Name, channel: Channel): Promise<number | null> =>
    ((await get(`product-count?filter%5Bcategory%5D=${slug(name)}`, channel)) as { totalItems: number | null }).totalItems;
  const page = async (name: Name, channel: Channel, n: number): Promise<{ data: Array<{ sku: string }>; pagination: { hasMore: boolean } }> =>
    (await get(`products?limit=${SIZE}&page=${n}&filter%5Bcategory%5D=${slug(name)}`, channel)) as never;

  /** Which categories' products pages 1 … the last hold, how many there are, and the last page's number. */
  async function walk(name: Name, channel: Channel): Promise<{ skus: Set<string>; lastPage: number }> {
    const skus = new Set<string>();
    for (let n = 1; ; n += 1) {
      const { data, pagination } = await page(name, channel, n);
      for (const row of data) skus.add(row.sku);
      if (!pagination.hasMore) return { skus, lastPage: n };
      expect(data).toHaveLength(SIZE);
    }
  }

  // The pages are walked before anything is counted, then once more with the count cached (FR-043).
  it.each([
    ['restricted', ON_RESTRICTED, ['root', 'shown']],
    ['open', ON_OPEN, NAMES],
  ] as const)('on the %s channel the pages hold %i products, and the count and the last page say the same', async (channel, total, shown) => {
    const before = await walk('root', channel);
    expect(before.skus.size).toBe(total);
    expect([...before.skus].filter((sku) => !shown.some((name) => sku.startsWith(`${slug(name)}-`)))).toEqual([]);

    expect(await count('root', channel)).toBe(total);
    expect(before.lastPage).toBe(Math.ceil(total / SIZE));

    expect(await walk('root', channel)).toEqual(before);
    expect((await page('root', channel, before.lastPage + 1)).data).toEqual([]);
  });

  it.each(['hidden', 'below'] as const)('a category the channel does not show (%s) has no page and counts nothing', async (name) => {
    expect(await count(name, 'restricted')).toBe(0);
    expect((await page(name, 'restricted', 1)).data).toEqual([]);
    expect(await count(name, 'open')).toBe(name === 'below' ? PRODUCTS.below : PRODUCTS.hidden + PRODUCTS.below);
  });

  it('assigning the hidden category moves the count and the last page at once, although a count is cached', async () => {
    expect(await count('root', 'restricted')).toBe(ON_RESTRICTED);
    await assign('hidden');
    try {
      expect(await count('root', 'restricted')).toBe(ON_OPEN);
      expect((await walk('root', 'restricted')).lastPage).toBe(Math.ceil(ON_OPEN / SIZE));
    } finally {
      await sql(`delete from sales_channel_categories where sales_channel_id = ? and category_id = ?`, [channels.restricted, ids.hidden]);
    }
    expect(await count('root', 'restricted')).toBe(ON_RESTRICTED);
  });
});
