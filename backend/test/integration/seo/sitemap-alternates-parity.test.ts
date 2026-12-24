import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { SITEMAP_ORIGIN, readSitemap } from '../../helpers/sitemap.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/217-sitemap-index/` T058 — SC-007 as qualified (review N3): for one product, category, CMS
 * page and blog post in a two-language channel, the sitemap's alternates are the alternates the
 * storefront writes into the page head, read from the same backend answers the storefront reads.
 * With a public redirect rule over the English version of one of them, the sitemap's alternates are
 * the page head's minus that version (with one version left the sitemap writes no alternates, so
 * the channel has a third language). No file of the channel's sitemap names `/search` or an
 * address with a query or a fragment (ruling OQ-13, US2-11).
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
type Alternates = Record<string, string>;

describe('sitemap alternates equal the page-head alternates (217 SC-007)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channel = { id: randomUUID(), code: `alt-${tag}` };
  const productId = randomUUID();
  const categoryId = randomUUID();
  const pageId = randomUUID();
  const postId = randomUUID();
  const slug = { product: `drill-${tag}`, category: `tools-${tag}`, page: `about-${tag}`, post: `post-${tag}`, postEn: `post-en-${tag}` };
  const ruleIds: string[] = [];
  const sql = (text: string, params: unknown[] = []) => h.em().getConnection().execute(text, params);
  const headers = (language: string) => ({ 'x-sales-channel': channel.code, 'accept-language': language });

  /** The sitemap's alternates of the `<url>` whose `<loc>` is `path`, keyed by `hreflang`, without the origin. */
  const sitemapAlternates = (xml: string, path: string): Alternates | undefined => {
    for (const [, body] of xml.matchAll(/<url>([\s\S]*?)<\/url>/gu)) {
      const loc = /<loc>([^<]+)<\/loc>/u.exec(body!)?.[1];
      if (loc !== `${SITEMAP_ORIGIN}${path}`) continue;
      return Object.fromEntries(
        [...body!.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/gu)].map(([, lang, href]) => [lang!, href!.replace(SITEMAP_ORIGIN, '')]),
      );
    }
    return undefined;
  };

  /** What each page's `generateMetadata` writes as `alternates.languages`, from the answer it reads. */
  const headAlternates = {
    product: async (): Promise<Alternates> => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/catalog/products/${productId}`, headers: headers('pl-PL') });
      expect(res.statusCode, res.body).toBe(200);
      const { paths } = (res.json() as { data: { paths: { alternates: { languageCode: string; path: string }[]; xDefault: string | null } } }).data;
      return { ...Object.fromEntries(paths.alternates.map((a) => [a.languageCode, a.path])), ...(paths.xDefault !== null ? { 'x-default': paths.xDefault } : {}) };
    },
    category: async (): Promise<Alternates> => {
      const res = await h.app.inject({
        method: 'GET',
        url: `/api/v1/catalog/categories/resolve/${slug.category}?channel=${channel.code}&language=pl-PL`,
        headers: headers('pl-PL'),
      });
      expect(res.statusCode, res.body).toBe(200);
      const { paths } = (res.json() as { data: { paths: { alternates: { languageCode: string; path: string }[]; xDefault: string } } }).data;
      return { ...Object.fromEntries(paths.alternates.map((a) => [a.languageCode, a.path])), 'x-default': paths.xDefault };
    },
    page: async (): Promise<Alternates> => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/cms/pages/by-slug?slug=${slug.page}&language=pl-PL`, headers: headers('pl-PL') });
      expect(res.statusCode, res.body).toBe(200);
      const alternates = (res.json() as { data: { alternates: { language: string; url: string }[] } }).data.alternates;
      const languages: Alternates = Object.fromEntries(alternates.map((a) => [a.language, a.url]));
      // The default language is unprefixed here, so its URL is the x-default as it stands.
      if (languages['pl-PL'] !== undefined) languages['x-default'] = languages['pl-PL'];
      return languages;
    },
    post: async (): Promise<Alternates> => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/blog/by-slug?slug=${slug.post}`, headers: headers('pl-PL') });
      expect(res.statusCode, res.body).toBe(200);
      const { alternates } = (res.json() as { data: { post: { alternates: { languages: Alternates; xDefault: string | null } } } }).data.post;
      return { ...alternates.languages, ...(alternates.xDefault !== null ? { 'x-default': alternates.xDefault } : {}) };
    },
  };

  /** The Polish address of each entity: the `<url>` the comparison reads. */
  const POLISH = { product: `/p/${slug.product}`, category: `/c/${slug.category}`, page: `/${slug.page}`, post: `/blog/${slug.post}` };

  beforeAll(async () => {
    h = await setupBackendServer();
    // Polish is the default and unprefixed; English is `/en`, German `/de`. A third language keeps
    // two versions of the product after one is redirected: the sitemap writes no alternates for one.
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, prefix_default_language, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"217 alternates"}'::jsonb, 'pl-PL', '["pl-PL","en-US","de-DE"]'::jsonb, false, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Parity drill', null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `ALT-${tag}`.toUpperCase(), slug.product],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, productId]);
    await sql(`insert into categories (id, name, slug, created_at, updated_at) values (?, ?::jsonb, ?, now(), now())`, [
      categoryId,
      JSON.stringify({ 'pl-PL': 'Narzędzia', 'en-US': 'Tools' }),
      slug.category,
    ]);
    await sql(`insert into sales_channel_categories (sales_channel_id, category_id) values (?, ?)`, [channel.id, categoryId]);
    await sql(
      `insert into cms_pages (id, path, status, name, slug, active, content, languages, version, created_at, updated_at)
       values (?, ?, 'published', '217 about', ?, true, '{"languages":{"pl-PL":{"content":[],"root":{}},"en-US":{"content":[],"root":{}}}}'::jsonb, '["pl-PL","en-US"]'::jsonb, 1, now(), now())`,
      [pageId, slug.page, slug.page],
    );
    await sql(`insert into cms_page_sales_channels (sales_channel_id, page_id, slug) values (?, ?, ?)`, [channel.id, pageId, slug.page]);
    await sql(
      `insert into blog_posts (id, name, slug, active, status, published_at, content, version, created_at, updated_at)
       values (?, '{"pl-PL":"Wpis","en-US":"Post"}'::jsonb, ?, true, 'published', now() - interval '1 day', '{}'::jsonb, 1, now(), now())`,
      [postId, slug.post],
    );
    for (const language of ['pl-PL', 'en-US']) await sql(`insert into blog_post_languages (blog_post_id, language) values (?, ?)`, [postId, language]);
    await sql(`insert into blog_post_sales_channels (blog_post_id, sales_channel_id, slug) values (?, ?, ?)`, [postId, channel.id, slug.post]);
    await sql(`insert into blog_url_keys (id, entity_kind, entity_id, language_code, key) values (?, 'post', ?, 'en-US', ?)`, [randomUUID(), postId, slug.postEn]);
  }, 180_000);

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from url_redirect_rules where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from url_redirect_channel_states where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from blog_url_keys where entity_id = ?`, [postId]);
    for (const table of ['blog_post_languages', 'blog_post_sales_channels']) await sql(`delete from ${table} where blog_post_id = ?`, [postId]);
    await sql(`delete from blog_posts where id = ?`, [postId]);
    await sql(`delete from cms_page_sales_channels where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from cms_pages where id = ?`, [pageId]);
    await sql(`delete from sales_channel_categories where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from categories where id = ?`, [categoryId]);
    await sql(`delete from sales_channel_products where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from products where id = ?`, [productId]);
    await sql(`delete from sitemap_file where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from sitemap_channel_state where sales_channel_id = ?`, [channel.id]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await teardownBackendServer(h);
  });

  it('writes the alternates the page head declares, for a product, a category, a CMS page and a blog post', async () => {
    const xml = await readSitemap(h.app, channel.code, { rebuild: true });
    for (const kind of ['product', 'category', 'page', 'post'] as const) {
      const head = await headAlternates[kind]();
      // Polish, English and an x-default at least: the comparison is not vacuous.
      expect(Object.keys(head), kind).toEqual(expect.arrayContaining(['en-US', 'pl-PL', 'x-default']));
      expect(sitemapAlternates(xml, POLISH[kind]), kind).toEqual(head);
    }
  });

  it('names no /search address, no query and no fragment in any file (OQ-13)', async () => {
    const xml = await readSitemap(h.app, channel.code);
    const addresses = [
      ...[...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map(([, loc]) => loc!),
      ...[...xml.matchAll(/<xhtml:link [^>]*href="([^"]+)"/gu)].map(([, href]) => href!),
    ];
    expect(addresses.length).toBeGreaterThan(8);
    for (const address of addresses) {
      const { pathname, search, hash } = new URL(address);
      expect(pathname, address).not.toMatch(/^(?:\/[a-z]{2})?\/search(?:\/|$)/u);
      expect(search, address).toBe('');
      expect(hash, address).toBe('');
      expect(address).not.toMatch(/[?#]/u);
    }
  });

  it('drops the English version a public redirect rule covers, and only that, from the alternates', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/url-redirects/rules',
      cookies: ADMIN,
      payload: {
        salesChannelId: channel.id,
        languageCode: 'en-US',
        matchType: 'exact',
        source: `/p/${slug.product}`,
        target: { kind: 'path', path: `/landing-${tag}` },
        confirmShadowing: true,
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    ruleIds.push((res.json() as { data: { id: string } }).data.id);

    const head = await headAlternates.product();
    const { 'en-US': english, ...withoutEnglish } = head;
    expect(english).toBe(`/en/p/${slug.product}`);
    expect(Object.keys(withoutEnglish).sort()).toEqual(['de-DE', 'pl-PL', 'x-default']);
    await vi.waitFor(async () => {
      const xml = await readSitemap(h.app, channel.code, { rebuild: true });
      expect(sitemapAlternates(xml, POLISH.product)).toEqual(withoutEnglish);
      expect(sitemapAlternates(xml, english!)).toBeUndefined();
    });
    // The others keep both languages.
    const xml = await readSitemap(h.app, channel.code);
    expect(sitemapAlternates(xml, POLISH.category)).toEqual(await headAlternates.category());
  });
});
