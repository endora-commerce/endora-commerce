import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SEO_META_STOREFRONT_CACHE_TAGS, storefrontSeoMetaResponseSchema } from '@endora-commerce/contracts';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';

/**
 * Issue #2688 — the storefront takes a category's or CMS page's page head from `seo`'s overrides,
 * through `GET /api/v1/storefront/seo/meta/:entityType/:entityId`:
 *
 * - each field is the override in force at the page's language, the value the admin editor shows
 *   as *resolved* there, or `null` when no override holds it (the page keeps its own value);
 * - the language is `?language=` when named, else the request's `Accept-Language` matched against
 *   the sales channel's languages;
 * - only a page a shopper can open on the request's sales channel is described (PR #2710 review,
 *   Constitution XII): a CMS page published and active **and** served on that channel, a category
 *   live and active under live, active ancestors. Anything else — a page served only on another
 *   channel, a published but inactive page, a category under an inactive parent — is `404`, as is
 *   a product, whose metadata reaches its page through `catalog`;
 * - a named language the channel does not serve is `404`, never taken as given;
 * - an admin save or delete of an override drops the storefront's cached read of that entity,
 *   by `SEO_META_STOREFRONT_CACHE_TAGS.entity` — the signal a bulk import reuses.
 *
 * `fetch` is the seam the revalidator crosses; the harness serves requests through `app.inject`,
 * which never touches it.
 */

const STOREFRONT = 'http://storefront.test:3010';
const REVALIDATE_URL = `${STOREFRONT}/api/revalidate`;

describe('storefront SEO overrides for categories and CMS pages (#2688)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  let channel: SalesChannel;
  let otherChannel: SalesChannel;
  let categoryId: string;
  let inactiveCategoryId: string;
  /** Active itself, under `inactiveCategoryId`. */
  let hiddenChildCategoryId: string;
  let cmsPageId: string;
  let draftPageId: string;
  /** Published and active, served only on `otherChannel`. */
  let otherChannelPageId: string;
  /** Published, served on `channel`, but inactive. */
  let inactivePageId: string;
  let posted: string[] = [];
  const realFetch = globalThis.fetch;
  const originalEnv = { url: process.env['STOREFRONT_BASE_URL'], secret: process.env['REVALIDATE_SECRET'] };

  async function sql(query: string, params: unknown[] = []): Promise<unknown> {
    return h.em().getConnection().execute(query, params);
  }

  async function insertPage(
    id: string,
    status: 'published' | 'draft',
    on: SalesChannel,
    active = true,
  ): Promise<void> {
    const now = new Date();
    const slug = `sf-seo-${id.slice(0, 8)}-${run}`;
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords,
         content, languages, version, share_image_asset_id)
       values (?, ?, ?, ?::jsonb, ?::jsonb, ?, null, ?, ?, ?, ?, ?, null,
         ?::jsonb, null, null, ?::jsonb, ?::jsonb, 1, null)`,
      [
        id,
        slug,
        status,
        JSON.stringify({ 'en-US': 'About' }),
        JSON.stringify({ 'en-US': '<p>Body</p>' }),
        status === 'published' ? now : null,
        now,
        now,
        `About ${run}`,
        slug,
        active,
        JSON.stringify({ 'en-US': 'About us' }),
        JSON.stringify({ schema_version: 1, languages: {} }),
        JSON.stringify(['en-US', 'pl-PL']),
      ],
    );
    await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [
      id,
      on.id,
      slug,
    ]);
  }

  function makeChannel(code: string): SalesChannel {
    return h.em().create(SalesChannel, {
      code,
      name: { 'en-US': code },
      languages: ['en-US', 'pl-PL'],
      defaultLanguage: 'en-US',
      currencies: ['PLN'],
      defaultCurrency: 'PLN',
      active: true,
      systemDefault: false,
      status: 'active',
    });
  }

  const read = (entityType: string, entityId: string, query = '', headers: Record<string, string> = {}) =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/meta/${entityType}/${entityId}${query}`,
      headers: { 'x-sales-channel': channel.code, ...headers },
    });

  const put = (entityType: string, entityId: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/seo/meta/${entityType}/${entityId}`, ...admin, payload });

  beforeAll(async () => {
    // Before the harness composes: the revalidator reads these when it is first resolved.
    process.env['STOREFRONT_BASE_URL'] = STOREFRONT;
    process.env['REVALIDATE_SECRET'] = 'sekret';
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      if (String(input) !== REVALIDATE_URL) return realFetch(input as never, init);
      expect((init?.headers as Record<string, string>)['x-revalidate-secret']).toBe('sekret');
      posted.push(...(JSON.parse(String(init?.body)) as { tags: string[] }).tags);
      return new Response(JSON.stringify({ revalidated: true }), { status: 200 });
    });

    h = await setupBackendServer();
    // A channel of this suite's own, serving English and Polish, and a second one standing for a
    // closed B2B channel whose pages the first must not describe.
    channel = makeChannel(`sf-seo-${run}`);
    otherChannel = makeChannel(`sf-seo-b2b-${run}`);
    await h.em().persist([channel, otherChannel]).flush();
    categoryId = randomUUID();
    inactiveCategoryId = randomUUID();
    hiddenChildCategoryId = randomUUID();
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Valves"}'::jsonb, ?, true, null, now(), now()),
              (?, '{"en-US":"Hidden"}'::jsonb, ?, false, null, now(), now()),
              (?, '{"en-US":"Hidden child"}'::jsonb, ?, true, ?, now(), now())`,
      [
        categoryId,
        `sf-seo-${run}`,
        inactiveCategoryId,
        `sf-seo-hidden-${run}`,
        hiddenChildCategoryId,
        `sf-seo-hidden-child-${run}`,
        inactiveCategoryId,
      ],
    );
    cmsPageId = randomUUID();
    draftPageId = randomUUID();
    otherChannelPageId = randomUUID();
    inactivePageId = randomUUID();
    await insertPage(cmsPageId, 'published', channel);
    await insertPage(draftPageId, 'draft', channel);
    await insertPage(otherChannelPageId, 'published', otherChannel);
    await insertPage(inactivePageId, 'published', channel, false);
  });

  afterEach(() => {
    posted = [];
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    if (originalEnv.url === undefined) delete process.env['STOREFRONT_BASE_URL'];
    else process.env['STOREFRONT_BASE_URL'] = originalEnv.url;
    if (originalEnv.secret === undefined) delete process.env['REVALIDATE_SECRET'];
    else process.env['REVALIDATE_SECRET'] = originalEnv.secret;
    if (h) {
      const pages = [cmsPageId, draftPageId, otherChannelPageId, inactivePageId];
      const categories = [hiddenChildCategoryId, categoryId, inactiveCategoryId];
      await sql(`delete from seo_meta_overrides where entity_id in (?, ?, ?, ?, ?, ?, ?)`, [...pages, ...categories]);
      await sql(`delete from cms_page_sales_channels where page_id in (?, ?, ?, ?)`, pages);
      await sql(`delete from cms_pages where id in (?, ?, ?, ?)`, pages);
      await sql(`delete from categories where id = ?`, [hiddenChildCategoryId]);
      await sql(`delete from categories where id in (?, ?)`, [categoryId, inactiveCategoryId]);
      await sql(`delete from sales_channels where id in (?, ?)`, [channel.id, otherChannel.id]);
      await teardownBackendServer(h);
    }
  });

  for (const entity of [
    { type: 'category', id: () => categoryId },
    { type: 'cms_page', id: () => cmsPageId },
  ] as const) {
    describe(entity.type, () => {
      it('answers no override, field by field, before one is saved', async () => {
        const res = await read(entity.type, entity.id(), '?language=pl-PL');
        expect(res.statusCode, res.body).toBe(200);
        expect(storefrontSeoMetaResponseSchema.parse(res.json()).data).toEqual({
          entityType: entity.type,
          entityId: entity.id(),
          language: 'pl-PL',
          title: null,
          description: null,
          ogTitle: null,
          ogDescription: null,
          ogImageUrl: null,
        });
      });

      it('a saved override drops the cached read and is answered at its language, as the admin resolves it', async () => {
        const saved = await put(entity.type, entity.id(), {
          locale: 'pl-PL',
          title: 'Tytuł SEO',
          description: 'Opis SEO',
          ogTitle: 'Tytuł OG',
          ogDescription: 'Opis OG',
          ogImageUrl: '/media/og.png',
        });
        expect(saved.statusCode, saved.body).toBe(200);
        await vi.waitFor(() => expect(posted).toContain(SEO_META_STOREFRONT_CACHE_TAGS.entity(entity.type, entity.id())));

        const res = await read(entity.type, entity.id(), '?language=pl-pl');
        expect(res.statusCode, res.body).toBe(200);
        expect(res.json().data).toMatchObject({
          title: 'Tytuł SEO',
          description: 'Opis SEO',
          ogTitle: 'Tytuł OG',
          ogDescription: 'Opis OG',
          ogImageUrl: '/media/og.png',
        });

        const resolved = await h.app.inject({
          method: 'GET',
          url: `/api/v1/admin/seo/meta/${entity.type}/${entity.id()}?locale=pl-PL`,
          ...admin,
        });
        const adminMeta = resolved.json().data.resolved;
        expect(res.json().data).toMatchObject({
          title: adminMeta.title,
          description: adminMeta.description,
          ogTitle: adminMeta.openGraph.title,
          ogDescription: adminMeta.openGraph.description,
          ogImageUrl: adminMeta.openGraph.image,
        });
      });

      it('another language has no override', async () => {
        const res = await read(entity.type, entity.id(), '?language=en-US');
        expect(res.json().data).toMatchObject({ language: 'en-US', title: null, ogImageUrl: null });
      });

      it('a field emptied in the admin is no override: the page keeps its own', async () => {
        expect((await put(entity.type, entity.id(), { locale: 'pl-PL', description: null })).statusCode).toBe(200);
        const res = await read(entity.type, entity.id(), '?language=pl-PL');
        expect(res.json().data).toMatchObject({ title: 'Tytuł SEO', description: null });
      });

      it('a deleted override drops the cached read and is no longer answered', async () => {
        const res = await h.app.inject({
          method: 'DELETE',
          url: `/api/v1/admin/seo/meta/${entity.type}/${entity.id()}?locale=pl-PL`,
          ...admin,
        });
        expect(res.statusCode, res.body).toBe(204);
        await vi.waitFor(() => expect(posted).toContain(SEO_META_STOREFRONT_CACHE_TAGS.entity(entity.type, entity.id())));
        expect((await read(entity.type, entity.id(), '?language=pl-PL')).json().data.title).toBeNull();
      });
    });
  }

  it("takes the language from Accept-Language, matched against the channel's languages, when none is named", async () => {
    const language = channel.defaultLanguage;
    expect((await put('category', categoryId, { locale: language, title: 'Default language title' })).statusCode).toBe(200);
    const res = await read('category', categoryId, '', { 'accept-language': language.toLowerCase() });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ language, title: 'Default language title' });
  });

  it('a delete that found nothing announces nothing', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/seo/meta/cms_page/${cmsPageId}?locale=de-DE`,
      ...admin,
    });
    expect(res.statusCode).toBe(204);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(posted).toEqual([]);
  });

  it('describes only a page a shopper can open, and never a product', async () => {
    expect((await read('category', inactiveCategoryId, '?language=en-US')).statusCode).toBe(404);
    expect((await read('cms_page', draftPageId, '?language=en-US')).statusCode).toBe(404);
    expect((await read('cms_page', inactivePageId, '?language=en-US')).statusCode).toBe(404);
    expect((await read('category', randomUUID(), '?language=en-US')).statusCode).toBe(404);
    expect((await read('category', 'not-a-uuid', '?language=en-US')).statusCode).toBe(404);
    expect((await read('product', randomUUID(), '?language=en-US')).statusCode).toBe(404);
  });

  // PR #2710 review, item 1 (Constitution XII) — the page exists, is published and active and has
  // an override, but the request's channel does not serve it.
  it('does not describe a page served only on another sales channel', async () => {
    expect((await put('cms_page', otherChannelPageId, { locale: 'pl-PL', title: 'B2B only' })).statusCode).toBe(200);
    const elsewhere = await read('cms_page', otherChannelPageId, '?language=pl-PL');
    expect(elsewhere.statusCode, elsewhere.body).toBe(404);
    expect(elsewhere.body).not.toContain('B2B only');
    const own = await read('cms_page', otherChannelPageId, '?language=pl-PL', { 'x-sales-channel': otherChannel.code });
    expect(own.statusCode, own.body).toBe(200);
    expect(own.json().data.title).toBe('B2B only');
  });

  it('does not describe a published page that is inactive, even with an override', async () => {
    expect((await put('cms_page', inactivePageId, { locale: 'pl-PL', title: 'Hidden page' })).statusCode).toBe(200);
    const res = await read('cms_page', inactivePageId, '?language=pl-PL');
    expect(res.statusCode, res.body).toBe(404);
    expect(res.body).not.toContain('Hidden page');
  });

  // Item 2 — the storefront hides a category's whole branch below an inactive one.
  it('does not describe an active category under an inactive parent', async () => {
    expect((await put('category', hiddenChildCategoryId, { locale: 'pl-PL', title: 'Hidden child' })).statusCode).toBe(200);
    const res = await read('category', hiddenChildCategoryId, '?language=pl-PL');
    expect(res.statusCode, res.body).toBe(404);
    expect(res.body).not.toContain('Hidden child');
  });

  // Item 3 — a named language resolves against the channel's languages.
  it("resolves a named language to the channel's spelling, and refuses one the channel does not serve", async () => {
    const base = await read('category', categoryId, '?language=pl');
    expect(base.statusCode, base.body).toBe(200);
    expect(base.json().data.language).toBe('pl-PL');
    expect((await read('category', categoryId, '?language=de-DE')).statusCode).toBe(404);
    expect((await read('cms_page', cmsPageId, '?language=xx-YY')).statusCode).toBe(404);
  });
});
