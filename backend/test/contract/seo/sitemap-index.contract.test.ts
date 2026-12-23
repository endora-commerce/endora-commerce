import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { sitemapChannelListResponseSchema, sitemapManifestResponseSchema, type SitemapManifest } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { withModuleOff } from '../../helpers/off-state.js';
import { createMinimumProduct, minimumFixtureRun, type MinimumProductFixture } from '../../helpers/order-minimum-fixture.js';
import { clearProductScopes, setChannelStatus, setGlobalWindow } from '../../helpers/product-scope-fixture.js';
import { SITEMAP_ORIGIN, readSitemap } from '../../helpers/sitemap.js';
import { setChannelAnonymousAccess } from '../../helpers/sales-channel-access.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/contracts/storefront-sitemap-api.md` §1 – §3 and the admin routes (T023).
 * The harness has no queue, so a sitemap is built by the request that finds it missing or stale;
 * the queued half of the answers (`pending`) is `integration/seo/sitemap-build.test.ts`'s.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const RETAIL = 'pl_retail';
const MANIFEST = '/api/v1/storefront/seo/sitemap';
const LEGACY = '/api/v1/catalog/sitemap.xml';

describe('the sitemap API (217)', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  const products = {} as Record<'channelOff' | 'channelOn' | 'ended' | 'plain' | 'restricted', MinimumProductFixture>;
  const headers = { 'x-sales-channel': RETAIL };
  const get = (url: string, extra: Record<string, string> = {}) => h.app.inject({ method: 'GET', url, headers: { ...headers, ...extra } });
  const admin = (method: 'GET' | 'POST', path: string) => h.app.inject({ method, url: `/api/v1/admin/seo/sitemap${path}`, cookies: ADMIN, headers });
  const manifest = async (query = '', extra: Record<string, string> = {}): Promise<SitemapManifest> => {
    const res = await get(`${MANIFEST}${query}`, extra);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return sitemapManifestResponseSchema.parse(res.json()).data;
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    const channel = await em.findOneOrFail(SalesChannel, { code: RETAIL });
    for (const label of ['channelOff', 'channelOn', 'ended', 'plain', 'restricted'] as const) {
      products[label] = await createMinimumProduct(em, { sku: `S217-${label}-${RUN}`, nameEn: label, namePl: label, channelIds: [channel.id] });
    }
    await setChannelStatus(em, products.channelOff.id, [channel.id], 'inactive');
    await em.getConnection().execute(`update products set status = 'inactive' where id = ?`, [products.channelOn.id]);
    await setChannelStatus(em, products.channelOn.id, [channel.id], 'active');
    await setGlobalWindow(em, products.ended.id, { from: null, until: new Date(Date.now() - 1000) });
    // Issue #227 — public, and yet an allow-list restricts it to one organisation.
    await em.getConnection().execute(`update products set allowed_organization_ids = ?::jsonb where id = ?`, [JSON.stringify([randomUUID()]), products.restricted.id]);
  });
  afterAll(async () => {
    if (!h) return;
    await clearProductScopes(h.em(), Object.values(products).map((product) => product.id));
    await teardownBackendServer(h);
  });
  beforeEach(() => {
    vi.stubEnv('STOREFRONT_BASE_URL', SITEMAP_ORIGIN);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('answers the files of the served sitemap, by type code then part', async () => {
    const answer = await manifest();
    expect(answer).toMatchObject({ state: 'ready', hostCheck: 'unchecked', pagesUrlCount: 0, origin: SITEMAP_ORIGIN, indexUrl: `${SITEMAP_ORIGIN}/sitemap.xml` });
    expect(answer.reason).toBeUndefined();
    const names = answer.files.map((file) => file.name);
    expect(names).toEqual([...names].sort());
    expect(names).toEqual(expect.arrayContaining(['sitemap-categories-1.xml', 'sitemap-products-1.xml']));
    for (const file of answer.files) expect(file.url).toBe(`${SITEMAP_ORIGIN}/${file.name}`);
  });

  it('lists what an anonymous visitor may open on the channel now, and nothing else (163 T049, issue #227)', async () => {
    const xml = await readSitemap(h.app, RETAIL);
    const slug = (product: MinimumProductFixture) => `/p/${product.sku.toLowerCase()}<`;
    expect(xml).toMatch(/http:\/\/test\.local\/[a-z]{2,3}\/c\/widgets</);
    expect(xml).toContain(slug(products.plain));
    expect(xml).toContain(slug(products.channelOn));
    for (const product of [products.channelOff, products.ended, products.restricted]) expect(xml).not.toContain(slug(product));
    expect(xml).not.toContain('lang=');
  });

  it('serves a file under a strong ETag that a cache asks about every time, and 404 for any other name', async () => {
    const [file] = (await manifest()).files;
    const url = `${MANIFEST}/files/${file!.name}`;
    const res = await get(url);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, no-cache');
    expect(res.headers['content-encoding']).toBeUndefined();
    expect(res.headers['etag']).toMatch(/^"[0-9a-f]{64}"$/);
    expect(new Date(res.headers['last-modified'] as string).getTime()).toBe(Math.floor(Date.parse(file!.lastModified) / 1000) * 1000);
    expect(res.body.match(/<url>/g)).toHaveLength(file!.urlCount);
    for (const known of [res.headers['etag'] as string, `"other", W/${res.headers['etag'] as string}`, '*']) {
      const cached = await get(url, { 'if-none-match': known });
      expect(cached.statusCode, known).toBe(304);
      expect(cached.body).toBe('');
    }
    expect((await get(url, { 'if-none-match': '"other"' })).statusCode).toBe(200);
    for (const name of ['sitemap-products-9999.xml', 'sitemap-pages.xml', 'sitemap-widgets-1.xml', 'sitemap-products-01.xml', 'robots.txt', '..%2Fx']) {
      expect((await get(`${MANIFEST}/files/${name}`)).statusCode, name).toBe(404);
    }
  });

  it('renders the storefront’s fixed pages once per language, and counts the same ones in the manifest', async () => {
    const query = '?path=/&path=/catalog&path=/';
    const res = await get(`${MANIFEST}/pages${query}`);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.headers['cache-control']).toBe('public, no-cache');
    expect(res.headers['last-modified']).toBeUndefined();
    expect(res.body).not.toContain('<lastmod>');
    const urls = res.body.match(/<url>/g)!.length;
    expect((await manifest(query)).pagesUrlCount).toBe(urls);
    expect((await get(`${MANIFEST}/pages${query}`, { 'if-none-match': res.headers['etag'] as string })).statusCode).toBe(304);

    expect((await get(`${MANIFEST}/pages`)).statusCode, 'nothing to list').toBe(404);
    const tooMany = Array.from({ length: 33 }, (_, i) => `path=/p${i}`).join('&');
    for (const bad of ['?path=kontakt', '?path=/Kontakt', `?path=${encodeURIComponent('/search?q=x')}`, '?path=//evil.example', `?${tooMany}`]) {
      expect((await get(`${MANIFEST}/pages${bad}`)).statusCode, bad).toBe(400);
      expect((await get(`${MANIFEST}${bad}`)).statusCode, bad).toBe(400);
    }
  });

  it('answers an index at the address that used to hold the whole sitemap', async () => {
    const res = await get(LEGACY);
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/xml; charset=utf-8');
    expect(res.headers['cache-control']).toBe('public, max-age=300');
    expect(res.body).toContain('<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect([...res.body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual((await manifest()).files.map((file) => file.url));
  });

  it.each(['closed', 'noindex', 'origin_unconfigured'] as const)('advertises no sitemap on a channel that is %s', async (reason) => {
    const robots = '/api/v1/admin/settings/seo.default_robots';
    await manifest(); // built while it was open: the files exist
    try {
      if (reason === 'closed') await setChannelAnonymousAccess(h, RETAIL, false);
      if (reason === 'origin_unconfigured') vi.stubEnv('STOREFRONT_BASE_URL', '');
      if (reason === 'noindex') {
        const set = await h.app.inject({ method: 'PUT', url: `${robots}/value`, cookies: ADMIN, payload: { scope: 'subset', salesChannelCodes: [RETAIL], value: 'NOINDEX, FOLLOW' } });
        expect(set.statusCode, set.body).toBe(200);
      }
      expect(await manifest('?path=/')).toMatchObject({ state: 'none', reason, files: [], pagesUrlCount: 0 });
      for (const url of [LEGACY, `${MANIFEST}/files/sitemap-products-1.xml`, `${MANIFEST}/pages?path=/`]) expect((await get(url)).statusCode, url).toBe(404);
      const row = sitemapChannelListResponseSchema.parse((await admin('GET', '')).json()).data.find((status) => status.salesChannelCode === RETAIL);
      expect(row?.advertised).toBe(reason);
    } finally {
      await setChannelAnonymousAccess(h, RETAIL, true);
      await h.app.inject({ method: 'DELETE', url: `${robots}/values?salesChannelCodes=${RETAIL}`, cookies: ADMIN });
    }
  });

  it('compares the host the storefront was asked on, and tells the operator about another one', async () => {
    const host = (value: string) => manifest('', { 'x-sitemap-request-host': value }).then((answer) => answer.hostCheck);
    const check = async () => (await admin('GET', `/${RETAIL}/status`)).json() as { data: { hostCheck: Record<string, unknown> } };
    expect(await host('TEST.local:80')).toBe('ok');
    expect((await check()).data.hostCheck).toMatchObject({ state: 'ok', configuredHost: 'test.local', seenHost: null });
    expect(await host('internal:3000')).toBe('mismatch');
    expect((await check()).data.hostCheck).toMatchObject({ state: 'mismatch', seenHost: 'internal:3000' });
    // Only compared: the answer still names the configured origin.
    expect(await manifest('', { 'x-sitemap-request-host': '<script>' })).toMatchObject({ hostCheck: 'mismatch', origin: SITEMAP_ORIGIN });
  });

  it('withholds the files of a module that is off, without losing them', async () => {
    const type = 'categories';
    const files = () => h.em().fork().execute(`select type, content_hash from sitemap_file where url_count > 0 order by type, part`);
    await manifest();
    const before = await files();
    const service = h.container.resolve('seoSitemapServe') as { deps: { isPresent: (id: string) => boolean } };
    const isPresent = service.deps.isPresent;
    service.deps.isPresent = (id) => id !== 'catalog' && isPresent(id);
    try {
      expect((await manifest()).files.map((file) => file.type)).not.toContain(type);
      expect((await get(`${MANIFEST}/files/sitemap-${type}-1.xml`)).statusCode).toBe(404);
    } finally {
      service.deps.isPresent = isPresent;
    }
    expect(await files()).toEqual(before);
    expect((await manifest()).files.map((file) => file.type)).toContain(type);
    await withModuleOff('url_redirects', 'deactivated', async () => expect((await manifest()).state).toBe('ready'));
  });

  it('follows the channel’s language prefixes and URL keys (163 T112, FR-074; 167 FR-031)', async () => {
    const run = randomUUID().slice(0, 8);
    const conn = h.em().getConnection();
    const channelId = randomUUID();
    const code = `sm163-${run}`;
    const productId = randomUUID();
    await conn.execute(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"163 sitemap"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channelId, code],
    );
    await conn.execute(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Sitemap drill', null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `SM163-${run}`, `drill-${run}`],
    );
    await conn.execute(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelId, productId]);
    try {
      const keys = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/catalog/products/${productId}/url-keys`,
        cookies: ADMIN,
        payload: { channelKeys: [{ channelId, languageCode: 'pl-PL', key: `wiertarka-${run}` }] },
      });
      expect(keys.statusCode, keys.body).toBe(200);
      const prefixed = await readSitemap(h.app, code);
      expect(prefixed).toContain(`<loc>${SITEMAP_ORIGIN}/en/p/drill-${run}</loc>`);
      expect(prefixed).toContain(`<loc>${SITEMAP_ORIGIN}/pl/p/wiertarka-${run}</loc>`);
      expect(prefixed).not.toContain(`/pl/p/drill-${run}`);

      // Setting off: the default language is unprefixed, every other language keeps its prefix.
      await conn.execute(`update sales_channels set prefix_default_language = false where id = ?`, [channelId]);
      await h.salesChannels.cache.invalidateAll();
      const unprefixed = await readSitemap(h.app, code);
      expect(unprefixed).toContain(`<loc>${SITEMAP_ORIGIN}/p/drill-${run}</loc>`);
      expect(unprefixed).toContain(`<loc>${SITEMAP_ORIGIN}/pl/p/wiertarka-${run}</loc>`);
      expect(unprefixed).not.toContain(`${SITEMAP_ORIGIN}/en/`);
    } finally {
      await conn.execute(`delete from sales_channel_products where product_id = ?`, [productId]);
      await conn.execute(`delete from products where id = ?`, [productId]);
      await conn.execute(`delete from sales_channels where id = ?`, [channelId]);
    }
  });

  it('gives the admin each channel’s sitemap, a rebuild and the index', async () => {
    const rebuilt = await admin('POST', `/${RETAIL}/regenerate`);
    expect(rebuilt.statusCode, rebuilt.body).toBe(200);
    const { data } = rebuilt.json() as { data: Record<string, unknown> };
    expect(data).toMatchObject({ salesChannelCode: RETAIL, state: 'built' });
    const rows = sitemapChannelListResponseSchema.parse((await admin('GET', '')).json()).data;
    const row = rows.find((status) => status.salesChannelCode === RETAIL)!;
    expect(row).toMatchObject({ state: 'built', advertised: 'yes', storefrontUrlSource: 'env', failureCode: null, missingSource: null, generatedAt: data['generatedAt'], urlCount: data['urlCount'], byteSize: data['byteSize'] });
    expect(row.urlCount).toBeGreaterThan(0);
    expect(row.fileCount).toBeGreaterThan(1);
    // Every channel is at the one address of the deployment.
    expect(row.sharedHostWith.length).toBe(rows.length - 1);
    expect(((await admin('GET', `/${RETAIL}/status`)).json() as { data: unknown }).data).toMatchObject({ salesChannelCode: RETAIL, urlCount: row.urlCount });

    const inline = await admin('GET', `/${RETAIL}/xml`);
    expect(inline.headers['content-disposition']).toBe('inline');
    expect(inline.body).toContain('<sitemapindex');
    expect((await admin('GET', `/${RETAIL}/xml?download=1`)).headers['content-disposition']).toBe(`attachment; filename="sitemap-${RETAIL}.xml"`);
    for (const [method, path] of [['GET', 'status'], ['GET', 'xml'], ['POST', 'regenerate']] as const) {
      expect((await admin(method, `/no-such-channel/${path}`)).statusCode, path).toBe(404);
    }
  });
});
