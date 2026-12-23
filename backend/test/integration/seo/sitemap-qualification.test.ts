import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SITEMAP_ORIGIN, readSitemap, sitemapPaths, withSitemapOrigin } from '../../helpers/sitemap.js';

/**
 * `specs/217-sitemap-index/` T028 (US2, SC-005) — a sitemap lists a page when, and only when, an
 * anonymous visitor may open it. Each page here has one reason to be left out: it is not listed, it
 * is once the reason is gone, and every address listed answers an anonymous request.
 */

const ORG = randomUUID();
const DAY = 86_400_000;

describe('what a sitemap lists (217 T028)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `smq-${tag}` };
  const headers = { 'x-sales-channel': channel.code };
  const s = (name: string) => `${name}-${tag}`;
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const insert = async (table: string, row: Record<string, unknown>) => {
    const keys = Object.keys(row);
    await sql(`insert into ${table} (${keys.join(', ')}) values (${keys.map(() => '?').join(', ')})`, Object.values(row));
  };
  const dates = () => ({ created_at: new Date(), updated_at: new Date() });
  const content = (languages: string[]) => JSON.stringify({ languages: Object.fromEntries(languages.map((l) => [l, { content: [], root: {} }])) });

  const product = async (name: string, over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    await insert('products', {
      id, sku: s(`SMQ-${name}`).toUpperCase(), slug: s(name), type: 'simple', status: 'active', name, visibility: 'public',
      allowed_organization_ids: '[]', ...dates(), ...over,
    });
    await insert('sales_channel_products', { sales_channel_id: channel.id, product_id: id });
    return id;
  };
  const category = async (name: string, over: Record<string, unknown> = {}, member = true) => {
    const id = randomUUID();
    await insert('categories', { id, name: JSON.stringify({ 'en-US': name }), slug: s(name), ...dates(), ...over });
    if (member) await insert('sales_channel_categories', { sales_channel_id: channel.id, category_id: id });
    return id;
  };
  const page = async (name: string, over: Record<string, unknown> = {}) => {
    const id = randomUUID();
    const languages = ['en-US', 'pl-PL'];
    await insert('cms_pages', {
      id, path: s(name), status: 'published', name, slug: s(name), active: true, version: 1, languages: JSON.stringify(languages),
      content: content(languages), ...dates(), ...over,
    });
    await insert('cms_page_sales_channels', { page_id: id, sales_channel_id: channel.id, slug: s(name) });
    return id;
  };
  const listed = async (): Promise<string[]> => sitemapPaths(await readSitemap(h.app, channel.code)).sort();
  const both = (path: string) => [`/en${path}`, `/pl${path}`];

  beforeAll(async () => {
    h = await setupBackendServer();
    await insert('sales_channels', {
      id: channel.id, code: channel.code, name: '{"en-US":"217 qualification"}', default_language: 'en-US', languages: '["en-US","pl-PL"]',
      currencies: '["PLN"]', default_currency: 'PLN', active: true, ...dates(),
    });
  });
  afterAll(async () => {
    if (!h) return;
    await teardownBackendServer(h);
  });

  it('lists each page once its one reason to be left out is gone, and nothing before', async () => {
    const restricted = await product('restricted', { visibility: 'organization_restricted', allowed_organization_ids: JSON.stringify([ORG]) });
    const early = await product('early', { publish_from: new Date(Date.now() + DAY) });
    const archived = await product('archived', { archived_at: new Date() });
    const english = await product('english');
    await insert('product_channel_language_scopes', { product_id: english, sales_channel_id: channel.id, language_code: 'pl-PL', status: 'inactive', ...dates() });
    await category('open');
    const inactive = await category('inactive', { is_active: false });
    const parent = await category('parent', { is_active: false });
    await category('child', { parent_category_id: parent });
    const outside = await category('outside', {}, false);
    await page('about');
    const draft = await page('draft', { status: 'draft' });
    const off = await page('off', { active: false });

    // The blog index stands on every channel with blog routing (T045).
    const base = [`/en/p/${s('english')}`, ...both(`/c/${s('open')}`), ...both(`/${s('about')}`), ...both('/blog')];
    expect(await listed()).toEqual([...base].sort());

    const returns: Array<[string, () => Promise<unknown>, string[]]> = [
      ['restricted product', () => sql(`update products set visibility = 'public', allowed_organization_ids = '[]' where id = ?`, [restricted]), both(`/p/${s('restricted')}`)],
      ['product before its window', () => sql(`update products set publish_from = null where id = ?`, [early]), both(`/p/${s('early')}`)],
      ['archived product', () => sql(`update products set archived_at = null where id = ?`, [archived]), both(`/p/${s('archived')}`)],
      ['product off in one language', () => sql(`delete from product_channel_language_scopes where product_id = ?`, [english]), [`/pl/p/${s('english')}`]],
      ['inactive category', () => sql(`update categories set is_active = true where id = ?`, [inactive]), both(`/c/${s('inactive')}`)],
      ['category under an inactive parent', () => sql(`update categories set is_active = true where id = ?`, [parent]), [...both(`/c/${s('parent')}`), ...both(`/c/${s('child')}`)]],
      ['category of no channel', () => insert('sales_channel_categories', { sales_channel_id: channel.id, category_id: outside }), both(`/c/${s('outside')}`)],
      ['draft page', () => sql(`update cms_pages set status = 'published' where id = ?`, [draft]), both(`/${s('draft')}`)],
      ['inactive page', () => sql(`update cms_pages set active = true where id = ?`, [off]), both(`/${s('off')}`)],
    ];
    const expected = [...base];
    for (const [reason, remove, paths] of returns) {
      await remove();
      expected.push(...paths);
      expect(await listed(), reason).toEqual([...expected].sort());
    }

    // Every address listed is one an anonymous visitor opens.
    for (const path of await listed()) {
      const [, prefix, ...rest] = path.split('/');
      const language = prefix === 'en' ? 'en-US' : 'pl-PL';
      const [kind, key] = rest.length === 2 ? rest : ['page', rest[0]];
      const url =
        kind === 'page' && key === 'blog'
          ? `/api/v1/blog/by-channel?language=${language}`
          : kind === 'p'
          ? `/api/v1/catalog/products/resolve/${key}`
          : kind === 'c'
            ? `/api/v1/catalog/categories/resolve/${key}?language=${language}`
            : `/api/v1/cms/pages/by-slug?slug=${key}&language=${language}`;
      const res = await h.app.inject({ method: 'GET', url, headers: { ...headers, 'accept-language': language } });
      expect(res.statusCode, `${path}: ${res.body}`).toBe(200);
      expect((res.json() as { data: unknown }).data, path).toBeTruthy();
    }
  });

  it('leaves the home page to the storefront, and a redirected fixed page out', async () => {
    await page('home');
    expect(await listed()).toContain(`/en/${s('home')}`);
    await h.settings.adminService.setValueForSubset('homepage_cms_page_slug', [channel.code], s('home'), null, {
      kind: 'system',
      id: null,
    } as never);
    expect(await listed()).not.toContain(`/en/${s('home')}`);

    const pages = () =>
      withSitemapOrigin(async () => {
        const res = await h.app.inject({ method: 'GET', url: '/api/v1/storefront/seo/sitemap/pages?path=/&path=/kontakt', headers });
        expect(res.statusCode, res.body).toBe(200);
        expect(res.body).toContain(`hreflang="x-default" href="${SITEMAP_ORIGIN}/"`);
        return sitemapPaths(res.body);
      });
    expect(await pages()).toEqual(['/en', '/pl', '/en/kontakt', '/pl/kontakt']);
    const rule = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { salesChannelId: channel.id, languageCode: null, matchType: 'exact', source: '/pl/kontakt', target: { kind: 'path', path: '/pl' }, confirmShadowing: true },
    });
    expect(rule.statusCode, rule.body).toBe(201);
    await expect.poll(pages).toEqual(['/en', '/pl', '/en/kontakt']);
  });
});
