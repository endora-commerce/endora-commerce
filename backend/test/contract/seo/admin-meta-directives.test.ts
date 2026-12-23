import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, seoDirectiveStatusSchema, type SeoDirectiveStatus } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';

/**
 * `specs/220-page-robots-canonical/` T012 — `contracts/directives-api.md` §2: the admin SEO routes of a
 * category and a CMS page carry the robots directive and the canonical override.
 *
 * - `PUT` accepts `robots` and `canonical` (a §1 cell) beside the other fields, and refuses a cell
 *   with a §1 problem, an identity target that is the page itself, or one that does not exist, with
 *   `422 SEO_CANONICAL_INVALID` and the reason in `details`;
 * - a product is still refused by both write routes, with or without the new members;
 * - the `GET` gains `override.robots`, `override.canonical` and `directives { robots, canonical,
 *   status }`, one status element per channel that serves the page in the row's language;
 * - both writes take `catalog:write`.
 */
describe('admin SEO directives for categories and CMS pages (220 T012)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const reader = { cookies: { b2b_session: 'stub-product-scopes-reader-session' } };
  const channelId = randomUUID();
  const otherChannelId = randomUUID();
  const categoryId = randomUUID();
  const targetCategoryId = randomUUID();
  const cmsPageId = randomUUID();
  const productId = randomUUID();

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);

  const put = (entityType: string, entityId: string, payload: Record<string, unknown>, as = admin) =>
    h.app.inject({ method: 'PUT', url: `/api/v1/admin/seo/meta/${entityType}/${entityId}`, ...as, payload });
  const get = (entityType: string, entityId: string, query = '') =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/${entityType}/${entityId}${query}`, ...admin });

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    for (const [id, code] of [
      [channelId, `dir-${run}`],
      [otherChannelId, `dir-other-${run}`],
    ] as const) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"220"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, code],
      );
    }
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Drills"}'::jsonb, ?, true, null, now(), now()),
              (?, '{"en-US":"Cordless drills"}'::jsonb, ?, true, null, now(), now())`,
      [categoryId, `dir-drills-${run}`, targetCategoryId, `dir-cordless-${run}`],
    );
    const slug = `dir-about-${run}`;
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords,
         content, languages, version, share_image_asset_id)
       values (?, ?, 'published', '{"en-US":"About"}'::jsonb, '{"en-US":"<p>x</p>"}'::jsonb, now(), null, now(), now(),
         ?, ?, true, null, '{"en-US":"About"}'::jsonb, null, null, '{"schema_version":1,"languages":{}}'::jsonb,
         '["en-US","pl-PL"]'::jsonb, 1, null)`,
      [cmsPageId, slug, `About ${run}`, slug],
    );
    // Served on the suite's first channel only.
    await sql(`insert into cms_page_sales_channels (page_id, sales_channel_id, slug) values (?, ?, ?)`, [cmsPageId, channelId, slug]);
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, visibility, allowed_organization_ids, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Drill', null, 'public', '[]'::jsonb, now(), now())`,
      [productId, `DIR-${run}`, `dir-drill-${run}`],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelId, productId]);
    await h.salesChannels.cache.invalidateAll();
  });

  afterAll(async () => {
    if (!h) return;
    const pages = [categoryId, targetCategoryId, cmsPageId, productId];
    await sql(`delete from seo_meta_overrides where entity_id in (?, ?, ?, ?)`, pages);
    await sql(`delete from cms_page_sales_channels where page_id = ?`, [cmsPageId]);
    await sql(`delete from cms_pages where id = ?`, [cmsPageId]);
    await sql(`delete from sales_channel_products where product_id = ?`, [productId]);
    await sql(`delete from products where id = ?`, [productId]);
    await sql(`delete from categories where id in (?, ?)`, [categoryId, targetCategoryId]);
    await sql(`delete from sales_channels where id in (?, ?)`, [channelId, otherChannelId]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  /** The suite's own channels' elements, by channel. */
  const ownStatus = (status: SeoDirectiveStatus[]) =>
    new Map(status.filter((element) => ([channelId, otherChannelId] as string[]).includes(element.channelId)).map((element) => [element.channelId, element]));

  for (const entity of [
    { type: 'category', id: () => categoryId },
    { type: 'cms_page', id: () => cmsPageId },
  ] as const) {
    describe(entity.type, () => {
      it('saves robots and a path canonical, and reads them back with the status', async () => {
        const saved = await put(entity.type, entity.id(), { locale: 'en-US', robots: 'INDEX, NOFOLLOW', canonical: `/en/c/x-${run}` });
        expect(saved.statusCode, saved.body).toBe(200);
        expect(saved.json().data).toMatchObject({ robots: 'INDEX, NOFOLLOW', canonical: `/en/c/x-${run}` });

        const read = await get(entity.type, entity.id(), '?locale=en-US');
        expect(read.statusCode, read.body).toBe(200);
        const data = read.json().data;
        expect(data.override).toMatchObject({ robots: 'INDEX, NOFOLLOW', canonical: `/en/c/x-${run}` });
        expect(data.directives.robots).toBe('INDEX, NOFOLLOW');
        expect(data.directives.canonical).toBe(`/en/c/x-${run}`);
        const status = (data.directives.status as unknown[]).map((element) => seoDirectiveStatusSchema.parse(element));
        const own = ownStatus(status);
        expect(own.get(channelId)).toEqual({
          channelId,
          channelCode: `dir-${run}`,
          languageCode: 'en-US',
          canonical: { state: 'active', path: `/en/c/x-${run}`, verified: false, target: null },
          excluded: true,
          pageNoindex: false,
          isHome: false,
        });
        if (entity.type === 'cms_page') {
          // Served on the first channel only: the second has no element.
          expect(own.has(otherChannelId)).toBe(false);
        } else {
          // An unassigned channel shows every category (#2680).
          expect(own.get(otherChannelId)?.canonical.state).toBe('active');
        }
      });

      it('saves an identity canonical as its cell, and inherit as null', async () => {
        const target = `category:${targetCategoryId}`;
        const saved = await put(entity.type, entity.id(), { locale: 'pl-PL', canonical: target });
        expect(saved.statusCode, saved.body).toBe(200);
        expect((await get(entity.type, entity.id(), '?locale=pl-PL')).json().data.override.canonical).toBe(target);

        const cleared = await put(entity.type, entity.id(), { locale: 'pl-PL', canonical: null, robots: null });
        expect(cleared.statusCode, cleared.body).toBe(200);
        const read = (await get(entity.type, entity.id(), '?locale=pl-PL')).json().data;
        // The row stays (the upsert rule is unchanged), its directives inherit.
        expect(read.override).toMatchObject({ robots: null, canonical: null });
        expect(read.directives).toMatchObject({ robots: null, canonical: null });
      });

      it.each([
        ['malformed', 'an absolute address', 'https://example.test/x'],
        ['malformed', 'surrounding blanks', ' self'],
        ['unsafe_path', 'a protocol-relative path', '//evil.test/x'],
        ['has_query', 'a query', '/c/x?page=2'],
        ['protected_path', 'an API path', '/api/v1/x'],
        ['too_long', 'a 2 049-character path', `/${'a'.repeat(2048)}`],
        ['target_missing', 'an unknown product', `product:${randomUUID()}`],
        ['target_missing', 'an unknown category', `category:${randomUUID()}`],
        ['target_missing', 'an unknown CMS page', `cms_page:${randomUUID()}`],
      ])('refuses %s (%s) with 422 SEO_CANONICAL_INVALID', async (reason, _label, cell) => {
        const res = await put(entity.type, entity.id(), { locale: 'en-US', canonical: cell });
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error).toMatchObject({ code: ERROR_CODES.SEO_CANONICAL_INVALID, details: { reason } });
      });

      it('refuses an identity target that is the page itself', async () => {
        const res = await put(entity.type, entity.id(), { locale: 'en-US', canonical: `${entity.type}:${entity.id()}` });
        expect(res.statusCode, res.body).toBe(422);
        expect(res.json().error).toMatchObject({ code: ERROR_CODES.SEO_CANONICAL_INVALID, details: { reason: 'target_self' } });
      });

      it('accepts an existing product as target', async () => {
        const res = await put(entity.type, entity.id(), { locale: 'en-US', canonical: `product:${productId}` });
        expect(res.statusCode, res.body).toBe(200);
      });

      it('refuses an unknown robots token as a validation error', async () => {
        const res = await put(entity.type, entity.id(), { locale: 'en-US', robots: 'NONE' });
        expect(res.statusCode, res.body).toBe(400);
      });

      it('takes catalog:write', async () => {
        const res = await put(entity.type, entity.id(), { locale: 'en-US', robots: 'NOINDEX, FOLLOW' }, reader);
        expect(res.statusCode, res.body).toBe(403);
      });
    });
  }

  describe('product', () => {
    it.each([{}, { robots: 'NOINDEX, FOLLOW' }, { canonical: 'self' }])('PUT is still refused (%j)', async (members) => {
      const res = await put('product', productId, { channelId, ...members });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error).toMatchObject({ code: ERROR_CODES.VALIDATION_FAILED, details: { reason: 'product_seo_saved_with_product' } });
    });

    it('DELETE is still refused', async () => {
      const res = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/seo/meta/product/${productId}`, ...admin });
      expect(res.statusCode, res.body).toBe(422);
      expect(res.json().error).toMatchObject({ details: { reason: 'product_seo_saved_with_product' } });
    });
  });
});
