import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { effectiveTextSql } from '../../../../packages/modules/catalog/dist/backend/services/effective-value.sql.js';
import { nameOrderedPageSql } from '../../../../packages/modules/catalog/dist/backend/services/name-ordered-page.sql.js';
import { availabilityCondition } from '../../../../packages/modules/catalog/dist/backend/services/product-availability.sql.js';

/**
 * Issue #2851 — `nameOrderedPageSql` answers the ids in the order the statement before it did: the
 * same conditions row by row, ordered by `effectiveTextSql`. That statement is written out here and
 * still serves a name sort combined with a price range. The grid has equal names, empty ones,
 * channel and language overrides, another channel's and another language's rows, one language
 * written in two spellings, and products the listing leaves out.
 */

interface Row {
  id: string;
  name: string;
}

const RUN = randomUUID().slice(0, 8);
const HEADERS = { 'x-sales-channel': 'pl_retail' };
type Override = { language: string | null; value: string | null; other?: boolean };

const GRID: Array<{ name: string; overrides?: Override[]; hidden?: 'archived' | 'elsewhere' | 'inactive here' }> = [
  { name: 'Twin' },
  { name: 'Twin' },
  { name: 'Renamed by the channel', overrides: [{ language: null, value: 'Twin' }] },
  { name: 'Renamed in Polish', overrides: [{ language: 'pl-PL', value: 'Twin' }] },
  { name: 'Both', overrides: [{ language: null, value: 'Zzz channel' }, { language: 'pl-PL', value: 'Aaa Polish' }] },
  { name: 'English only', overrides: [{ language: 'en-US', value: 'Aab English' }] },
  { name: 'Another channel', overrides: [{ language: null, value: 'Aac', other: true }] },
  { name: '' },
  { name: 'No text here', overrides: [{ language: null, value: null }] },
  { name: 'No text in Polish', overrides: [{ language: 'pl-PL', value: null }, { language: null, value: 'Mmm channel' }] },
  { name: 'Empty text', overrides: [{ language: 'pl-PL', value: '' }] },
  { name: 'Two spellings', overrides: [{ language: 'pl-PL', value: 'Spelled' }, { language: 'pl-pl', value: 'Spelled' }] },
  { name: "Quote ' and ? and żółć" },
  { name: 'lower case' },
  { name: 'Lower case' },
  { name: 'Archived', hidden: 'archived' },
  { name: 'Not in the channel', hidden: 'elsewhere' },
  { name: 'Inactive in the channel', hidden: 'inactive here' },
];

describe('#2851 — a page in the name order [integration]', () => {
  let h: BackendServerHandle;
  let channel: SalesChannel;
  const listed: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    channel = await em.findOneOrFail(SalesChannel, { code: 'pl_retail' });
    const other = await em.findOneOrFail(SalesChannel, { id: { $ne: channel.id } });
    for (const [i, product] of GRID.entries()) {
      const id = randomUUID();
      await em.execute(
        `insert into products (id, sku, slug, type, status, name, archived_at, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', ?, ?, now(), now())`,
        [id, `NOP-${RUN}-${i}`, `nop-${RUN}-${i}`, product.name, product.hidden === 'archived' ? new Date() : null],
      );
      await em.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [
        product.hidden === 'elsewhere' ? other.id : channel.id,
        id,
      ]);
      if (product.hidden === 'inactive here') {
        await em.execute(
          `insert into product_channel_scopes (product_id, sales_channel_id, status, created_at, updated_at) values (?, ?, 'inactive', now(), now())`,
          [id, channel.id],
        );
      }
      for (const o of product.overrides ?? []) {
        await em.execute(
          `insert into product_value_overrides (product_id, attribute_key, channel_id, language_code, value) values (?, 'name', ?, ?, ?::jsonb)`,
          [id, o.other ? other.id : channel.id, o.language, JSON.stringify({ v: o.value })],
        );
      }
      if (product.hidden === undefined) listed.push(id);
    }
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  const mine = { sql: (alias: string) => `${alias}.sku like ?`, params: [`NOP-${RUN}-%`] };

  function scopeOf(languageCode: string) {
    return availabilityCondition(
      {
        channelId: channel.id,
        languageCode,
        // The seeded channel stores no list; the request adds its default language.
        channelLanguages: ['pl-PL', 'en-US'],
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
  }

  /** The whole listing as the statement before this one read it. */
  async function before(languageCode: string, direction: 'asc' | 'desc'): Promise<Row[]> {
    const name = effectiveTextSql('name', { channelId: channel.id, languageCode });
    const available = scopeOf(languageCode);
    return h
      .em()
      .execute<Row[]>(
        `select p.id::text as id, ${name.sql('p')} as name from products p where ${available.sql('p')} and ${mine.sql('p')} ` +
          `order by ${name.sql('p')} ${direction}, p.id ${direction}`,
        [...name.params, ...available.params, ...mine.params, ...name.params],
      );
  }

  const cases = (['pl-PL', 'en-US'] as const).flatMap((language) =>
    (['asc', 'desc'] as const).flatMap((direction) =>
      ([false, true] as const).map((asFilter) => ({ language, direction, asFilter })),
    ),
  );

  it.each(cases)('$language $direction, narrowed as a filter: $asFilter — the same rows from every start', async ({ language, direction, asFilter }) => {
    const want = await before(language, direction);
    expect(want.map((row) => row.id).sort()).toEqual([...listed].sort());
    const read = (part: { after?: Row; limit: number }) => {
      const statement = nameOrderedPageSql({
        availability: scopeOf(language),
        narrowing: asFilter ? [] : [mine],
        filters: asFilter ? [mine] : [],
        scope: { channelId: channel.id, languageCode: language },
        direction,
        ...part,
      });
      return h.em().execute<Row[]>(statement.sql, statement.params);
    };
    expect(await read({ limit: 100 })).toEqual(want);
    for (let i = 0; i < want.length; i++) {
      expect(await read({ limit: 3, after: want[i]! }), `after row ${i}`).toEqual(want.slice(i + 1, i + 4));
    }
  });

  interface Page {
    data: Array<{ id: string }>;
    pagination: { cursor: string | null; hasMore: boolean };
  }

  async function listing(query: string): Promise<Page> {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/catalog/products?q=${encodeURIComponent(`NOP-${RUN}-`)}&${query}`,
      headers: HEADERS,
    });
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as Page;
  }

  it.each([['name', 'asc'], ['-name', 'desc']] as const)('sort=%s over HTTP walks the same order', async (sort, direction) => {
    const want = (await before(channel.defaultLanguage, direction)).map((row) => row.id);
    const byCursor: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await listing(`sort=${sort}&limit=4${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`);
      byCursor.push(...page.data.map((p) => p.id));
      cursor = page.pagination.cursor;
    } while (cursor !== null);
    expect(byCursor).toEqual(want);
  });

  it('continues a page loaded before the upgrade: the cursor is the same { name, id } text', async () => {
    const want = await before(channel.defaultLanguage, 'asc');
    // As released versions wrote it: the row's effective name and id, as base64url JSON.
    const issued = Buffer.from(JSON.stringify({ name: want[3]!.name, id: want[3]!.id })).toString('base64url');
    const next = await listing(`sort=name&limit=4&cursor=${issued}`);
    expect(next.data.map((p) => p.id)).toEqual(want.slice(4, 8).map((row) => row.id));
    expect((await listing('sort=name&limit=4')).pagination.cursor).toBe(issued);
  });
});
