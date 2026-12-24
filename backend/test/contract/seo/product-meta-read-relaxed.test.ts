import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminRole, AdminUser } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ADMIN_COOKIES } from '../../helpers/test-actors.js';

/**
 * Feature 174 (`specs/174-product-editor-scope-switcher/` T120; FR-093, `contracts/seo-ports.md` §4,
 * research R9, R21):
 *
 * - `GET /api/v1/admin/seo/meta/product/:id` is a static route on `catalog:read`, at G, C and C×L,
 *   and wins over the parametric route; a language without a channel, a channel the product is not
 *   sold in, or a language the channel does not offer is `422`;
 * - issue #2926: the category read opens with `catalog:read` too, and the CMS-page read with
 *   `catalog:read` and `cms.read` together (its derived values are the page's own texts); saving and
 *   removing stay on `catalog:write`;
 * - the generic `PUT` / `DELETE …/seo/meta/product/:id` is refused `422 VALIDATION_FAILED`:
 *   product SEO is written only through catalog's save (one audit path, FR-094).
 */
describe('174 — the product SEO read on catalog:read [contract]', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const READER = `stub-seo-catalog-reader-${run}`;
  const CONTENT_READER = `stub-seo-content-reader-${run}`;
  const CMS_ONLY = `stub-seo-cms-only-${run}`;
  const WRITER = `stub-seo-catalog-writer-${run}`;
  const ADMIN = { b2b_session: 'stub-admin-session' };
  const cmsPageId = randomUUID();
  const productId = randomUUID();
  const channelId = randomUUID();
  const otherChannelId = randomUUID();
  let categoryId = '';
  const reader = { b2b_session: READER };
  const url = (query = '') => `/api/v1/admin/seo/meta/product/${productId}${query}`;

  async function sql<T = unknown[]>(query: string, params: unknown[] = []): Promise<T> {
    return h.em().getConnection().execute(query, params) as Promise<T>;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    const em = h.em();
    for (const [cookie, code, permissions] of [
      [READER, 'reader', ['catalog:read']],
      [CONTENT_READER, 'content', ['catalog:read', 'cms.read']],
      [CMS_ONLY, 'cms', ['cms.read']],
      [WRITER, 'writer', ['catalog:read', 'catalog:write']],
    ] as const) {
      const role = em.create(AdminRole, { code: `seo_${code}_${run}`, name: `seo ${code} ${run}`, permissions: [...permissions] });
      await em.persist(role).flush();
      const admin = em.create(AdminUser, {
        email: `seo-${code}-${run}@seo.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: 'Seo',
        lastName: 'Reader',
      });
      await em.persist(admin).flush();
      ADMIN_COOKIES[cookie] = { adminUserId: admin.id };
    }
    // A draft: its texts are what `cms.read` guards.
    await sql(
      `insert into cms_pages
        (id, path, status, title, body, published_at, archived_at, created_at, updated_at,
         name, slug, active, description, meta_title, meta_description, meta_keywords,
         content, languages, version, share_image_asset_id)
       values (?, ?, 'draft', '{"en-US":"Unannounced"}'::jsonb, '{"en-US":"<p>x</p>"}'::jsonb, null, null, now(), now(),
         ?, ?, true, null, '{"en-US":"Unannounced"}'::jsonb, null, null, '{"schema_version":1,"languages":{}}'::jsonb,
         '["en-US"]'::jsonb, 1, null)`,
      [cmsPageId, `seo-draft-${run}`, `Seo draft ${run}`, `seo-draft-${run}`],
    );

    for (const [id, code] of [
      [channelId, `sc170r-${run}`],
      [otherChannelId, `sc170o-${run}`],
    ] as const) {
      await sql(
        `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
         values (?, ?, '{"en-US":"174 seo read"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
        [id, code],
      );
    }
    await sql(
      `insert into products (id, sku, slug, type, status, name, description, created_at, updated_at)
       values (?, ?, ?, 'simple', 'active', 'Seo read', 'Derived description', now(), now())`,
      [productId, `SEO170R-${run}`, `seo-read-${run}`],
    );
    await sql(`insert into sales_channel_products (sales_channel_id, product_id) values (?, ?)`, [channelId, productId]);
    await sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, locale, sales_channel_id, title, created_at, updated_at)
       values (?, 'product', ?, null, null, 'Global SEO title', now(), now()),
              (?, 'product', ?, 'pl-PL', ?, 'Tytul C x L', now(), now())`,
      [randomUUID(), productId, randomUUID(), productId, channelId],
    );
    const [category] = await sql<Array<{ id: string }>>(`select id from categories where deleted_at is null and is_active limit 1`);
    categoryId = category!.id;
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id = ?`, [productId]);
    await sql(`delete from cms_pages where id = ?`, [cmsPageId]);
    await sql(`delete from sales_channel_products where product_id = ?`, [productId]);
    await sql(`delete from products where id = ?`, [productId]);
    await sql(`delete from sales_channels where id in (?, ?)`, [channelId, otherChannelId]);
    await teardownBackendServer(h);
  });

  it('answers a catalog:read admin at Global, Channel and Channel x language', async () => {
    const global = await h.app.inject({ method: 'GET', url: url(), cookies: reader });
    expect(global.statusCode, global.body).toBe(200);
    const g = (global.json() as { data: { scoped: Record<string, { effective: unknown; source: string }> } }).data;
    expect(g.scoped['title']).toMatchObject({ source: 'set' });

    const channel = await h.app.inject({ method: 'GET', url: url(`?channelId=${channelId}`), cookies: reader });
    expect(channel.statusCode, channel.body).toBe(200);
    const c = (channel.json() as { data: { scoped: Record<string, { source: string }> } }).data;
    expect(c.scoped['title']).toMatchObject({ source: 'inherited_global' });

    const cl = await h.app.inject({ method: 'GET', url: url(`?channelId=${channelId}&languageCode=pl-PL`), cookies: reader });
    expect(cl.statusCode, cl.body).toBe(200);
    const body = (cl.json() as { data: { scoped: Record<string, { source: string }>; resolved: { title: string } } }).data;
    expect(body.scoped['title']).toMatchObject({ source: 'set' });
    expect(body.resolved.title).toBe('Tytul C x L');
  });

  it.each([
    ['a language without a channel', '?languageCode=pl-PL'],
    ['a channel the product is not sold in', `?channelId=${otherChannelId}`],
    ['a language the channel does not offer', `?channelId=${channelId}&languageCode=de-DE`],
  ])('refuses %s with 422', async (_name, query) => {
    const res = await h.app.inject({ method: 'GET', url: url(query), cookies: reader });
    expect(res.statusCode, res.body).toBe(422);
  });

  const status = async (method: 'GET' | 'PUT' | 'DELETE', entityType: string, entityId: string, cookie: string): Promise<number> => {
    const res = await h.app.inject({
      method,
      url: `/api/v1/admin/seo/meta/${entityType}/${entityId}?locale=en-US`,
      cookies: { b2b_session: cookie },
      ...(method === 'PUT' ? { payload: { title: 'Refused' } } : {}),
    });
    return res.statusCode;
  };

  it('opens the category read with catalog:read (#2926)', async () => {
    expect(await status('GET', 'category', categoryId, READER)).toBe(200);
    expect(await status('GET', 'category', categoryId, WRITER)).toBe(200);
    expect(await status('GET', 'category', categoryId, CMS_ONLY)).toBe(403);
  });

  it('opens the CMS page read with catalog:read only beside cms.read (#2926)', async () => {
    const refused = await h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/cms_page/${cmsPageId}`, cookies: reader });
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.body).not.toContain('Unannounced');
    expect(await status('GET', 'cms_page', cmsPageId, CONTENT_READER)).toBe(200);
    expect(await status('GET', 'cms_page', cmsPageId, CMS_ONLY)).toBe(403);
    // As before: whoever edits it on the SEO screen reads it there.
    expect(await status('GET', 'cms_page', cmsPageId, WRITER)).toBe(200);
  });

  it.each(['PUT', 'DELETE'] as const)('keeps %s on catalog:write (#2926)', async (method) => {
    expect(await status(method, 'category', categoryId, CONTENT_READER)).toBe(403);
    expect(await status(method, 'cms_page', cmsPageId, CONTENT_READER)).toBe(403);
  });

  it('refuses the generic product PUT and DELETE with 422 VALIDATION_FAILED and writes nothing', async () => {
    const before = await sql(`select id, title from seo_meta_overrides where entity_id = ? order by id`, [productId]);
    const put = await h.app.inject({ method: 'PUT', url: url(), cookies: ADMIN, payload: { title: 'Bypass' } });
    expect(put.statusCode, put.body).toBe(422);
    expect(put.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    const del = await h.app.inject({ method: 'DELETE', url: url(), cookies: ADMIN });
    expect(del.statusCode, del.body).toBe(422);
    expect(del.json()).toMatchObject({ error: { code: 'VALIDATION_FAILED' } });
    expect(await sql(`select id, title from seo_meta_overrides where entity_id = ? order by id`, [productId])).toEqual(before);
  });
});
