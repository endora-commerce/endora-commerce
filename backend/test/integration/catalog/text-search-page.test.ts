import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { assignCategoriesToRestrictedChannels } from '../../helpers/category-channel-assignment.js';
import { effectiveTextSql } from '../../../../packages/modules/catalog/dist/backend/services/effective-value.sql.js';
import { availabilityCondition } from '../../../../packages/modules/catalog/dist/backend/services/product-availability.sql.js';

/**
 * Issue #3552 — a listing with a text search, answered by Postgres in the default order. The page's
 * products are found first and the channel is joined to them; the rows and their order are those of
 * the statement before it, which is written out here. The statement runs under the listing's time
 * limit, and a request that reaches it is refused: never an empty page, never the end of a list.
 */

interface Page {
  data: Array<{ id: string }>;
  pagination: { cursor: string | null; hasMore: boolean };
}

const RUN = randomUUID().slice(0, 8);
const RETAIL = { 'x-sales-channel': 'pl_retail' };
const OLD = '2030-01-01T00:00:00.000Z';
const NEW = '2030-06-01T00:00:00.000Z';
type Spec = {
  name: string;
  /** Seconds after the first product; several share one. */
  at: number;
  names?: Array<{ language: string | null; value: string; other?: boolean }>;
  category?: 'one' | 'two';
  hidden?: 'archived' | 'elsewhere' | 'inactive here' | 'inactive';
  updated?: string;
};

const GRID: Spec[] = [
  { name: `Drill ${RUN}`, at: 1, category: 'one' },
  { name: `drill ${RUN} lower`, at: 1, category: 'one' },
  { name: `DRILL ${RUN} UPPER`, at: 1, category: 'two', updated: OLD },
  { name: 'Named by the channel', at: 2, names: [{ language: null, value: `Drill ${RUN}` }], category: 'one' },
  { name: 'Named in Polish', at: 2, names: [{ language: 'pl-PL', value: `Drill ${RUN}` }] },
  { name: 'Named in English', at: 3, names: [{ language: 'en-US', value: `Drill ${RUN}` }], category: 'one' },
  { name: 'Named elsewhere', at: 3, names: [{ language: null, value: `Drill ${RUN}`, other: true }] },
  { name: `Drill ${RUN} renamed away`, at: 4, names: [{ language: null, value: 'Saw' }], category: 'one' },
  { name: `Drill ${RUN} two spellings`, at: 4, names: [{ language: 'pl-PL', value: `Drill ${RUN}` }, { language: 'pl-pl', value: `Drill ${RUN}` }] },
  { name: `Drill ${RUN} archived`, at: 5, hidden: 'archived', category: 'one' },
  { name: `Drill ${RUN} not in the channel`, at: 5, hidden: 'elsewhere', category: 'one' },
  { name: `Drill ${RUN} inactive in the channel`, at: 5, hidden: 'inactive here', category: 'one' },
  { name: `Drill ${RUN} inactive`, at: 5, hidden: 'inactive' },
  { name: `Drill ${RUN} last`, at: 6, category: 'one', updated: OLD },
  { name: 'Another product', at: 7, category: 'one' },
];

describe('#3552 — a text search in the default order [integration]', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  let external: Record<string, string>;
  const categories = { one: '', two: '' };
  const slug = (key: 'one' | 'two') => `tsp-${RUN}-${key}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channel = await em.findOneOrFail(SalesChannel, { code: 'pl_retail' });
    const other = await em.findOneOrFail(SalesChannel, { id: { $ne: channel.id } });
    for (const key of ['one', 'two'] as const) {
      categories[key] = randomUUID();
      await em.execute(`insert into categories (id, slug, name, created_at, updated_at) values (?, ?, ?, now(), now())`, [
        categories[key],
        slug(key),
        JSON.stringify({ 'pl-PL': slug(key) }),
      ]);
    }
    await assignCategoriesToRestrictedChannels(em, Object.values(categories));
    for (const [i, spec] of GRID.entries()) {
      const id = randomUUID();
      await em.execute(
        `insert into products (id, sku, slug, type, status, name, archived_at, created_at, updated_at)
         values (?, ?, ?, 'simple', ?, ?, ?, ?, ?)`,
        [
          id,
          `TSP-${RUN}-${i}`,
          `tsp-${RUN}-${i}`,
          spec.hidden === 'inactive' ? 'inactive' : 'active',
          spec.name,
          spec.hidden === 'archived' ? new Date() : null,
          new Date(Date.UTC(2030, 0, 1, 0, 0, spec.at)),
          spec.updated ?? NEW,
        ],
      );
      await em.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
        spec.hidden === 'elsewhere' ? other.id : channel.id,
        id,
      ]);
      if (spec.hidden === 'inactive here') {
        await em.execute(
          `insert into product_channel_scopes (product_id, sales_channel_id, status, created_at, updated_at) values (?, ?, 'inactive', now(), now())`,
          [id, channel.id],
        );
      }
      if (spec.category) {
        await em.execute(`insert into product_categories (product_id, category_id) values (?, ?)`, [id, categories[spec.category]]);
      }
      for (const n of spec.names ?? []) {
        await em.execute(
          `insert into product_value_overrides (product_id, attribute_key, channel_id, language_code, value) values (?, 'name', ?, ?, ?::jsonb)`,
          [id, n.other ? other.id : channel.id, n.language, JSON.stringify({ v: n.value })],
        );
      }
    }
    const key = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: `Text search ${RUN}`, scopes: ['catalog:read'] },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(key.statusCode, key.body).toBe(201);
    external = { ...RETAIL, authorization: `Bearer ${(key.json() as { data: { bearerToken: string } }).data.bearerToken}` };
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  /** The whole listing as the statement before this one read it. */
  async function before(q: string, narrow: { category?: 'one' | 'two'; changedSince?: string }): Promise<string[]> {
    const name = effectiveTextSql('name', { channelId: channel.id, languageCode: channel.defaultLanguage });
    const available = availabilityCondition(
      {
        channelId: channel.id,
        languageCode: channel.defaultLanguage,
        channelLanguages: [channel.defaultLanguage],
        audience: { authenticated: false, organizationId: null },
        now: new Date(),
      },
      {
        entityIdsInChannelSubquery: () => ({
          sql: `select product_id from sales_channel_products where sales_channel_id = ?`,
          params: [channel.id],
        }),
      } as never,
    );
    const rows = await h.em().execute<Array<{ id: string }>>(
      `select p.id::text as id from products p where ${available.sql('p')} and (p.sku ilike ? or ${name.sql('p')} ilike ?)` +
        (narrow.category ? ` and exists (select 1 from product_categories pc where pc.product_id = p.id and pc.category_id = ?)` : '') +
        (narrow.changedSince ? ` and p.updated_at > ?` : '') +
        ` order by p.created_at desc, p.id desc`,
      [
        ...available.params,
        `%${q}%`,
        ...name.params,
        `%${q}%`,
        ...(narrow.category ? [categories[narrow.category]] : []),
        ...(narrow.changedSince ? [narrow.changedSince] : []),
      ],
    );
    return rows.map((row) => row.id);
  }

  async function read(url: string, headers: Record<string, string>) {
    const res = await h.app.inject({ method: 'GET', url, headers });
    return { status: res.statusCode, body: res.json() as Page & { error?: { code: string } } };
  }

  /** What an export does: pages until there is no cursor, asking again for a page that was refused. */
  async function walk(url: string, headers: Record<string, string>, from: string | null = null) {
    const ids: string[] = [];
    let cursor = from;
    do {
      const page = await read(`${url}&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`, headers);
      expect(page.status).toBe(200);
      ids.push(...page.body.data.map((p) => p.id));
      cursor = page.body.pagination.cursor;
    } while (cursor !== null);
    return ids;
  }

  const drill = `drill ${RUN}`;
  it.each([
    ['the whole channel', drill, {}, 7],
    ['a category', drill, { category: 'one' }, 4],
    ['another category', drill, { category: 'two' }, 1],
    ['changed since', drill, { changedSince: '2030-03-01T00:00:00.000Z' }, 5],
    ['a category, changed since', drill, { category: 'one', changedSince: '2030-03-01T00:00:00.000Z' }, 3],
    ['the SKU', `tsp-${RUN}-1`, {}, null],
    ['no match', `nothing ${RUN}`, { category: 'one' }, 0],
  ] as const)('%s — the same rows in the same order, page by page, on both APIs', async (_label, q, narrow, count) => {
    const want = await before(q, narrow);
    if (count === null) expect(want.length).toBeGreaterThan(1);
    else expect(want).toHaveLength(count);
    const since = 'changedSince' in narrow ? `&changedSince=${encodeURIComponent(narrow.changedSince)}` : '';
    const query = `q=${encodeURIComponent(q)}${since}`;
    const category = 'category' in narrow ? slug(narrow.category) : null;
    expect(await walk(`/api/v1/catalog/products?${query}${category ? `&filter%5Bcategory%5D=${category}` : ''}`, RETAIL)).toEqual(want);
    expect(await walk(`/api/v1/external/catalog/products?${query}${category ? `&categorySlug=${category}` : ''}`, external)).toEqual(want);
  });

  it('continues a page loaded before the upgrade: the cursor is the same { createdAt, id } text', async () => {
    const want = await before(drill, {});
    const url = `/api/v1/catalog/products?q=${encodeURIComponent(drill)}`;
    const [row] = await h.em().execute<Array<{ at: Date }>>(`select created_at as at from products where id = ?`, [want[1]]);
    // As released versions wrote it.
    const issued = Buffer.from(JSON.stringify({ createdAt: new Date(row!.at).toISOString(), id: want[1] })).toString('base64url');
    expect((await read(`${url}&limit=2`, RETAIL)).body.pagination.cursor).toBe(issued);
    expect(await walk(url, RETAIL, issued)).toEqual(want.slice(2));
  });

  describe('the 5 s statement time limit', () => {
    /** Runs `during` while the listing's statement waits for a lock, which counts against the limit. */
    async function whileHeldUp(during: () => Promise<void>): Promise<void> {
      const blocker = new Client({ connectionString: process.env['DATABASE_URL'] });
      await blocker.connect();
      try {
        await blocker.query('begin');
        await blocker.query('lock table product_channel_language_scopes in access exclusive mode');
        await during();
      } finally {
        await blocker.query('rollback').catch(() => undefined);
        await blocker.end();
      }
    }

    it.each([
      ['the shop', () => `/api/v1/catalog/products?q=${encodeURIComponent(drill)}`, () => RETAIL],
      ['the shop, sorted by name', () => `/api/v1/catalog/products?sort=name&q=${encodeURIComponent(drill)}`, () => RETAIL],
      ['an integration', () => `/api/v1/external/catalog/products?q=${encodeURIComponent(drill)}`, () => external],
    ] as const)('%s — refuses the page instead of ending the list, and the same cursor goes on after it', async (_label, url, headers) => {
      const all = await walk(url(), headers());
      const first = await read(`${url()}&limit=2`, headers());
      const cursor = first.body.pagination.cursor!;
      await whileHeldUp(async () => {
        const started = Date.now();
        const refused = await read(`${url()}&limit=2&cursor=${encodeURIComponent(cursor)}`, headers());
        expect(refused.status).toBe(500);
        expect(refused.body.error?.code).toBe('INTERNAL');
        expect(refused.body).not.toHaveProperty('data');
        expect(refused.body).not.toHaveProperty('pagination');
        expect(Date.now() - started).toBeGreaterThanOrEqual(4_500);
        expect(Date.now() - started).toBeLessThan(15_000);
      });
      expect([...first.body.data.map((p) => p.id), ...(await walk(url(), headers(), cursor))]).toEqual(all);
    }, 30_000);
  });
});
