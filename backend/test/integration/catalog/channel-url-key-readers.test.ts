import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  parseCsv,
  serializeCsv,
  type CatalogProductUrlKeyReadPort,
  type ProductDetail,
  type ProductKeyResolution,
  type ProductUrlKeysResponse,
  type ScopeOverviewResponse,
} from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { SearchIndexer } from '../../../../packages/modules/search/src/backend/services/search-indexer.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN, scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';
import { searchIndexerNeighbourPorts } from '../../helpers/search-indexer-ports.js';
import { SITEMAP_ORIGIN, readSitemap } from '../../helpers/sitemap.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * A URL key set for a whole sales channel is the product's address in every language of that channel
 * (`docs/docs/modules/catalog/url-keys-and-redirects.md`): Channel × language key → Channel key →
 * Global key, in every reader. The key was saved, reserved and redirected to, while the readers went
 * on answering the Global key: the ORM loads a NULL `language_code` as `undefined` and they looked
 * for `null`. So every case here goes through HTTP, each request with an entity manager of its own;
 * a row still held by the manager that wrote it does carry `null`.
 */
const MEILI_URL = process.env['MEILISEARCH_URL'] ?? 'http://localhost:7700';
const MEILI_KEY = process.env['MEILISEARCH_API_KEY'] ?? 'devMasterKeyChangeMe';
const ENV = { CATALOG_SEARCH_BACKEND: 'meilisearch', MEILISEARCH_URL: MEILI_URL, MEILISEARCH_API_KEY: MEILI_KEY };

describe('a URL key set for a whole sales channel, in every reader', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let channel: string;
  let code: string;
  const envBefore = Object.fromEntries(Object.keys(ENV).map((name) => [name, process.env[name]]));
  const key = (base: string) => `${base}-${fx.run}`;

  const read = async <T>(url: string, language = 'pl-PL'): Promise<{ status: number; headers: Record<string, unknown>; data: T }> => {
    const res = await h.app.inject({
      method: 'GET',
      url,
      headers: { 'x-sales-channel': code, 'accept-language': language },
      cookies: { b2b_session: 'stub-customer-session' },
    });
    return { status: res.statusCode, headers: res.headers, data: (res.json() as { data: T }).data };
  };
  const resolve = async (slug: string, language = 'pl-PL') =>
    (await read<ProductKeyResolution | undefined>(`/api/v1/catalog/products/resolve/${encodeURIComponent(slug)}`, language)).data;
  /** The keys a visitor passes from an address to the product, the last one being the page's own. */
  const walk = async (slug: string, language = 'pl-PL'): Promise<string[]> => {
    const passed = [slug];
    for (let step = 0; step < 5; step += 1) {
      const answer = await resolve(passed.at(-1)!, language);
      if (answer === undefined) return [...passed, 'not found'];
      if (answer.kind === 'product') return passed;
      expect(answer.permanent).toBe(true);
      passed.push(answer.key);
    }
    return [...passed, 'loop'];
  };
  const slugOf = async (id: string) => (await fx.sql<{ slug: string }>(`select slug from products where id = ?`, [id]))[0]!.slug;
  const keyedProduct = async (base: string): Promise<{ id: string; global: string; own: string }> => {
    const id = await fx.product({ channels: [channel], name: `Keyed ${base} ${fx.run}` });
    const global = await slugOf(id);
    await fx.save(id, { channelId: channel }, { urlKey: key(base) });
    return { id, global, own: key(base) };
  };

  beforeAll(async () => {
    Object.assign(process.env, ENV);
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    channel = await fx.channel(['pl-PL', 'en-US']);
    code = (await fx.sql<{ code: string }>(`select code from sales_channels where id = ?`, [channel]))[0]!.code;
    await fx.sql(`update sales_channels set active = true, currencies = '["PLN"]'::jsonb where id = ?`, [channel]);
    await fx.sql(`insert into sales_channel_organizations (sales_channel_id, organization_id) values (?, ?)`, [channel, TEST_ORGANIZATION_ID]);
  }, 60_000);

  afterAll(async () => {
    for (const [name, value] of Object.entries(envBefore)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    if (!h) return;
    for (const table of ['sales_channel_organizations', 'sitemap_file', 'sitemap_channel_state']) {
      await fx.sql(`delete from ${table} where sales_channel_id = ?`, [channel]);
    }
    await fx.cleanup();
    await teardownBackendServer(h);
  });

  it('the product page: its key, its canonical and its hreflang, in every language of the channel', async () => {
    const p = await keyedProduct('page');
    for (const [language, prefix] of [['pl-PL', '/pl'], ['en-US', '/en']] as const) {
      const { data } = await read<ProductDetail>(`/api/v1/catalog/products/${p.id}`, language);
      expect(data.slug).toBe(p.own);
      expect(data.paths).toEqual({
        canonical: `${prefix}/p/${p.own}`,
        alternates: [
          { languageCode: 'pl-PL', path: `/pl/p/${p.own}` },
          { languageCode: 'en-US', path: `/en/p/${p.own}` },
        ],
        xDefault: `/p/${p.own}`,
      });
    }
  });

  it('a key of one language goes before the channel key there, and nowhere else', async () => {
    const p = await keyedProduct('narrow');
    await fx.save(p.id, { channelId: channel, languageCode: 'en-US' }, { urlKey: key('narrow-en') });
    expect((await read<ProductDetail>(`/api/v1/catalog/products/${p.id}`, 'pl-PL')).data.slug).toBe(p.own);
    expect((await read<ProductDetail>(`/api/v1/catalog/products/${p.id}`, 'en-US')).data.slug).toBe(key('narrow-en'));
    const port = h.container.resolve<CatalogProductUrlKeyReadPort>('catalogProductUrlKeyReadPort');
    expect([...(await port.effectiveKeys([p.id], channel)).get(p.id)!]).toEqual([['pl-PL', p.own], ['en-US', key('narrow-en')]]);
  });

  it('resolve: the channel key opens the product, the global key it replaced leads to it in one step', async () => {
    const p = await keyedProduct('resolve');
    for (const language of ['pl-PL', 'en-US']) {
      expect(await walk(p.own, language)).toEqual([p.own]);
      expect(await walk(p.global, language)).toEqual([p.global, p.own]);
    }
  });

  it('every earlier address of a renamed product leads to the channel key in one step, and back when it is removed', async () => {
    const id = await fx.product({ channels: [channel] });
    const first = await slugOf(id);
    await fx.save(id, {}, { urlKey: key('second') });
    await fx.save(id, { channelId: channel }, { urlKey: key('third') });
    await fx.save(id, { channelId: channel }, { urlKey: key('fourth') });
    for (const former of [first, key('second'), key('third')]) {
      expect(await walk(former)).toEqual([former, key('fourth')]);
      expect(await walk(former, 'en-US')).toEqual([former, key('fourth')]);
    }
    // A Global key changed under a channel key moves nothing on the channel.
    await fx.save(id, {}, { urlKey: key('fifth') });
    expect(await walk(first)).toEqual([first, key('fourth')]);
    expect(await walk(key('fourth'))).toEqual([key('fourth')]);
    await fx.save(id, { channelId: channel }, { urlKey: { inherit: true } });
    for (const former of [first, key('second'), key('third'), key('fourth')]) {
      expect(await walk(former)).toEqual([former, key('fifth')]);
    }
  });

  it('with seo off the channel key opens the product, and the global key it replaced is not found', async () => {
    const p = await keyedProduct('seo-off');
    await withModuleOff('seo', 'deactivated', async () => {
      expect(await walk(p.own)).toEqual([p.own]);
      expect(await walk(p.global)).toEqual([p.global, 'not found']);
    });
  });

  it('a channel key replaced in one language leads to the key there, temporarily, with seo on and off', async () => {
    const p = await keyedProduct('covered');
    await fx.save(p.id, { channelId: channel, languageCode: 'en-US' }, { urlKey: key('covered-en') });
    const leads = async (): Promise<void> => {
      const { data } = await read<Record<string, unknown>>(`/api/v1/catalog/products/resolve/${p.own}`, 'en-US');
      expect(data).toMatchObject({ kind: 'redirect', key: key('covered-en'), permanent: false });
    };
    await leads();
    await withModuleOff('seo', 'deactivated', leads);
  });

  it('the editor shows the saved key as the channel’s own, and as inherited from it in each language', async () => {
    const p = await keyedProduct('editor');
    expect((await fx.read(p.id, { channelId: channel })).fields.urlKey).toMatchObject({
      value: p.own,
      source: 'set',
      inheritedValue: { value: p.global, level: 'G' },
    });
    expect((await fx.read(p.id, { channelId: channel, languageCode: 'pl-PL' })).fields.urlKey).toMatchObject({
      value: p.own,
      source: 'inherited_channel',
    });
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products/${p.id}/url-keys`, ...ADMIN });
    expect((res.json() as ProductUrlKeysResponse)
      .data.effective.filter((e) => e.channelId === channel)
      .map((e) => [e.languageCode, e.key, e.source])).toEqual([
      ['pl-PL', p.own, 'channel'],
      ['en-US', p.own, 'channel'],
    ]);
  });

  it('the scope overview counts the key as an override in use, not as one that no longer applies', async () => {
    const p = await keyedProduct('overview');
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/catalog/products/${p.id}/scope-overview`, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const { data } = res.json() as ScopeOverviewResponse;
    expect(data.orphans).toEqual([]);
    expect(data.channelRows.find((row) => row.channelId === channel)!.overriddenFields).toContain('urlKey');
  });

  it('completeness: a product without a global key is not missing one where the channel has its own', async () => {
    const p = await keyedProduct('complete');
    await fx.sql(`update products set slug = '' where id = ?`, [p.id]);
    try {
      const { completeness } = await fx.read(p.id, { channelId: channel });
      expect(JSON.stringify(completeness)).not.toContain('urlKey');
    } finally {
      await fx.sql(`update products set slug = ? where id = ?`, [p.global, p.id]);
    }
  });

  it('the sitemap lists the address the page declares, with the same alternates', async () => {
    const p = await keyedProduct('sitemap');
    const xml = await readSitemap(h.app, code, { rebuild: true });
    expect(xml).toContain(`<loc>${SITEMAP_ORIGIN}/pl/p/${p.own}</loc>`);
    expect(xml).toContain(`<loc>${SITEMAP_ORIGIN}/en/p/${p.own}</loc>`);
    expect(xml).not.toContain(`/p/${p.global}<`);
    const { paths } = (await read<ProductDetail>(`/api/v1/catalog/products/${p.id}`)).data;
    for (const { languageCode, path } of paths.alternates) {
      expect(xml).toContain(`hreflang="${languageCode}" href="${SITEMAP_ORIGIN}${path}"`);
    }
  });

  it('the list links by the key from the database and from a search index built before it was set', async () => {
    const id = await fx.product({ channels: [channel], name: `On the list ${fx.run}` });
    const indexer = new SearchIndexer({
      meilisearchHost: MEILI_URL,
      meilisearchApiKey: MEILI_KEY,
      attributeRead: h.catalogAttributeRead,
      ...searchIndexerNeighbourPorts(h),
    });
    await indexer.reindexChannel(h.em(), await h.em().fork().findOneOrFail(SalesChannel, { id: channel }));
    await fx.save(id, { channelId: channel }, { urlKey: key('listed') });
    type Card = { id: string; slug: string };
    const listed = async (): Promise<{ backend: unknown; slug: string | undefined }> => {
      const { headers, data } = await read<Card[]>('/api/v1/catalog/products?limit=50');
      return { backend: headers['x-search-backend'], slug: data.find((card) => card.id === id)?.slug };
    };
    await expect.poll(listed, { timeout: 10_000 }).toEqual({ backend: 'meilisearch', slug: key('listed') });
    process.env['CATALOG_SEARCH_BACKEND'] = 'postgres';
    try {
      expect((await listed()).slug).toBe(key('listed'));
    } finally {
      process.env['CATALOG_SEARCH_BACKEND'] = 'meilisearch';
    }
  }, 30_000);

  it('the CSV export writes the key in the channel’s column and the import reads it back, unchanged and changed', async () => {
    const p = await keyedProduct('csv');
    const sku = (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [p.id]))[0]!.sku;
    const column = `urlKey@${code}`;
    const exported = async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/products.csv', ...ADMIN });
      const [header, ...rows] = parseCsv(res.body);
      return { header: header!, row: rows.find((row) => row.includes(sku))! };
    };
    const profileId = await createImportProfile(h);
    const importRow = async (header: string[], row: string[]) => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/import/products?profileId=${profileId}`,
        ...ADMIN,
        headers: { 'content-type': 'text/csv' },
        payload: serializeCsv([header, row]),
      });
      expect(res.statusCode, res.body).toBe(200);
      const report = (res.json() as { data: { errors: unknown[]; fieldErrors?: unknown[] } }).data;
      expect([report.errors, report.fieldErrors ?? []]).toEqual([[], []]);
    };
    const version = async () => (await fx.read(p.id, { channelId: channel })).version;

    const { header, row } = await exported();
    expect(row[header.indexOf(column)]).toBe(p.own);
    const before = await version();
    await importRow(header, row);
    expect(await version()).toBe(before);
    await importRow(header, row.map((cell, at) => (at === header.indexOf(column) ? key('csv-2') : cell)));
    expect(await walk(p.own)).toEqual([p.own, key('csv-2')]);
    expect((await exported()).row[header.indexOf(column)]).toBe(key('csv-2'));
  });

  it('a category’s channel key, by comparison: resolved, and named by the tree', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      ...ADMIN,
      payload: { name: { 'en-US': key('Category') }, slug: key('category') },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    try {
      await fx.sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel, id]);
      const put = await h.app.inject({
        method: 'PATCH',
        url: `/api/v1/admin/catalog/categories/${id}`,
        ...ADMIN,
        payload: { channelUrlKeys: [{ channelId: channel, languageCode: null, key: key('category-own') }] },
      });
      expect(put.statusCode, put.body).toBe(200);
      for (const language of ['pl-PL', 'en-US']) {
        const tree = (await read<Array<{ id: string; urlKey: string }>>('/api/v1/catalog/categories', language)).data;
        expect(tree.find((node) => node.id === id)?.urlKey).toBe(key('category-own'));
        for (const [asked, kind] of [['category-own', 'category'], ['category', 'redirect']] as const) {
          const answer = await read<{ kind: string }>(`/api/v1/catalog/categories/resolve/${key(asked)}?channel=${code}&language=${language}`, language);
          expect(answer.data.kind, asked).toBe(kind);
        }
      }
    } finally {
      await fx.sql(`delete from categories where id = ?`, [id]);
    }
  });
});
