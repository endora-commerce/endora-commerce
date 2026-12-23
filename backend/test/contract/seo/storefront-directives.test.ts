import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, storefrontPageDirectivesResponseSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { setChannelAnonymousAccess } from '../../helpers/sales-channel-access.js';

/**
 * `specs/220-page-robots-canonical/` T014 — `contracts/directives-api.md` §4:
 * `GET /api/v1/storefront/seo/directives/:entityType/:entityId`.
 *
 * - the answer is the page's directives on the request's channel at its language: the robots pair,
 *   the active canonical override's address and the excluded language versions;
 * - `404` for a language the channel does not serve, for a page the channel does not serve (each
 *   type), and for a page whose owner module is absent; `503 MODULE_DISABLED` while `seo` is off;
 * - channel isolation (Principle XII): a target the request's channel does not serve is never named,
 *   though another channel serves it.
 */
describe('storefront page directives (220 T014)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const retail = { id: randomUUID(), code: `sfd-${run}` };
  const b2b = { id: randomUUID(), code: `sfd-b2b-${run}` };
  const categoryId = randomUUID();
  const inactiveCategoryId = randomUUID();
  const retailProductId = randomUUID();
  const b2bProductId = randomUUID();
  const cmsPageId = randomUUID();
  const retailSlug = `sfd-drill-${run}`;

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const read = (channel: { code: string }, entityType: string, entityId: string, query = '') =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/directives/${entityType}/${entityId}${query}`,
      headers: { 'x-sales-channel': channel.code },
    });
  const put = (entityType: string, entityId: string, payload: Record<string, unknown>) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/seo/meta/${entityType}/${entityId}`, ...admin, payload });

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const channel of [retail, b2b]) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, prefix_default_language, created_at, updated_at)
         values (?, ?, '{"en-US":"220"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, true, now(), now())`,
        [channel.id, channel.code],
      );
    }
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Drills"}'::jsonb, ?, true, null, now(), now()),
              (?, '{"en-US":"Hidden"}'::jsonb, ?, false, null, now(), now())`,
      [categoryId, `sfd-drills-${run}`, inactiveCategoryId, `sfd-hidden-${run}`],
    );
    for (const [id, slug, channel] of [
      [retailProductId, retailSlug, retail],
      [b2bProductId, `sfd-b2b-drill-${run}`, b2b],
    ] as const) {
      await sql(
        `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
         values (?, ?, ?, 'simple', 'active', 'Drill', null, 'public', '[]'::jsonb, now(), now())`,
        [id, `SFD-${id.slice(0, 8)}`, slug],
      );
      await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channel.id, id]);
    }
    const pageSlug = `sfd-about-${run}`;
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords,
         content, languages, version, share_image_asset_id)
       values (?, ?, 'published', '{"en-US":"About"}'::jsonb, '{"en-US":"<p>x</p>"}'::jsonb, now(), null, now(), now(),
         ?, ?, true, null, '{"en-US":"About"}'::jsonb, null, null, '{"schema_version":1,"languages":{}}'::jsonb,
         '["en-US","pl-PL"]'::jsonb, 1, null)`,
      [cmsPageId, pageSlug, `About ${run}`, pageSlug],
    );
    await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [cmsPageId, retail.id, pageSlug]);
    await h.salesChannels.cache.invalidateAll();

    // The category: Polish kept out of search, English canonicalised to the retail product.
    for (const [locale, members] of [
      ['pl-PL', { robots: 'NOINDEX, FOLLOW' }],
      ['en-US', { robots: 'INDEX, NOFOLLOW', canonical: `product:${retailProductId}` }],
    ] as const) {
      const saved = await put('category', categoryId, { locale, ...members });
      expect(saved.statusCode, saved.body).toBe(200);
    }
  });

  afterAll(async () => {
    if (!h) return;
    const ids = [categoryId, inactiveCategoryId, retailProductId, b2bProductId, cmsPageId];
    await sql(`delete from seo_meta_overrides where entity_id in (?, ?, ?, ?, ?)`, ids);
    await sql(`delete from cms_page_sales_channels where page_id = ?`, [cmsPageId]);
    await sql(`delete from cms_pages where id = ?`, [cmsPageId]);
    await sql(`delete from sales_channel_products where product_id in (?, ?)`, [retailProductId, b2bProductId]);
    await sql(`delete from products where id in (?, ?)`, [retailProductId, b2bProductId]);
    await sql(`delete from categories where id in (?, ?)`, [categoryId, inactiveCategoryId]);
    await sql(`delete from sales_channels where id in (?, ?)`, [retail.id, b2b.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  it("answers the page's directives on the request's channel at its language", async () => {
    const res = await read(retail, 'category', categoryId, '?language=en-US');
    expect(res.statusCode, res.body).toBe(200);
    expect(storefrontPageDirectivesResponseSchema.parse(res.json()).data).toEqual({
      entityType: 'category',
      entityId: categoryId,
      language: 'en-US',
      defaultLanguage: 'en-US',
      robots: { index: true, follow: false },
      canonicalPath: `/en/p/${retailSlug}`,
      excludedLanguages: ['en-US', 'pl-PL'],
    });
    const polish = storefrontPageDirectivesResponseSchema.parse((await read(retail, 'category', categoryId, '?language=pl-PL')).json()).data;
    expect(polish).toMatchObject({ language: 'pl-PL', robots: { index: false, follow: true }, canonicalPath: null });
  });

  it('never names a target the request channel does not serve (Principle XII)', async () => {
    const res = await read(b2b, 'category', categoryId, '?language=en-US');
    expect(res.statusCode, res.body).toBe(200);
    const data = storefrontPageDirectivesResponseSchema.parse(res.json()).data;
    expect(data.canonicalPath).toBeNull();
    expect(data.excludedLanguages).toEqual(['pl-PL']);
    expect(res.body).not.toContain(retailSlug);
  });

  it('answers a page with nothing stored with no directive', async () => {
    const res = await read(retail, 'product', retailProductId, '?language=pl-PL');
    expect(res.statusCode, res.body).toBe(200);
    expect(storefrontPageDirectivesResponseSchema.parse(res.json()).data).toMatchObject({
      robots: null,
      canonicalPath: null,
      excludedLanguages: [],
    });
    expect((await read(retail, 'cms_page', cmsPageId, '?language=en-US')).statusCode).toBe(200);
  });

  it.each([
    ['a language the channel does not serve', () => read(retail, 'category', categoryId, '?language=de-DE')],
    ['a product not on the channel', () => read(retail, 'product', b2bProductId)],
    ['a category not reachable', () => read(retail, 'category', inactiveCategoryId)],
    ['a CMS page not served on the channel', () => read(b2b, 'cms_page', cmsPageId)],
    ['an unknown page', () => read(retail, 'product', randomUUID())],
    ['an id that is no uuid', () => read(retail, 'product', 'not-a-uuid')],
    ['an unknown entity type', () => read(retail, 'landing_page', randomUUID())],
  ])('404 for %s', async (_label, call) => {
    const res = await call();
    expect(res.statusCode, res.body).toBe(404);
    expect(res.json().error.code).toBe(ERROR_CODES.NOT_FOUND);
  });

  it('404 for a product allowed to one organisation only', async () => {
    const restrict = (organizationIds: string[]) =>
      sql(`update products set allowed_organization_ids = ?::jsonb where id = ?`, [JSON.stringify(organizationIds), retailProductId]);
    await restrict([randomUUID()]);
    try {
      const res = await read(retail, 'product', retailProductId, '?language=en-US');
      expect(res.statusCode, res.body).toBe(404);
      // Nor is it named as another page's canonical target.
      const category = await read(retail, 'category', categoryId, '?language=en-US');
      expect(storefrontPageDirectivesResponseSchema.parse(category.json()).data.canonicalPath).toBeNull();
      expect(category.body).not.toContain(retailSlug);
    } finally {
      await restrict([]);
    }
    expect((await read(retail, 'product', retailProductId, '?language=en-US')).statusCode).toBe(200);
  });

  it('404 for a CMS page while cms is off, 200 again once it is back', async () => {
    await withModuleOff('cms', 'deactivated', async () => {
      const res = await read(retail, 'cms_page', cmsPageId, '?language=en-US');
      expect(res.statusCode, res.body).toBe(404);
    });
    expect((await read(retail, 'cms_page', cmsPageId, '?language=en-US')).statusCode).toBe(200);
  });

  // As the meta read does: a closed store's pages, and the addresses their overrides name, are not public.
  it("keeps the channel's access rule: a closed channel refuses an anonymous read", async () => {
    await setChannelAnonymousAccess(h, retail.code, false);
    try {
      const res = await read(retail, 'category', categoryId, '?language=en-US');
      expect(res.json().error?.code, res.body).toBe(ERROR_CODES.SALES_CHANNEL_SIGN_IN_REQUIRED);
    } finally {
      await setChannelAnonymousAccess(h, retail.code, true);
    }
  });

  it('503 MODULE_DISABLED while seo is off', async () => {
    await withModuleOff('seo', 'deactivated', async () => {
      const res = await read(retail, 'category', categoryId, '?language=en-US');
      expect(res.statusCode, res.body).toBe(503);
      expect(res.json().error.code).toBe(ERROR_CODES.MODULE_DISABLED);
    });
  });
});
