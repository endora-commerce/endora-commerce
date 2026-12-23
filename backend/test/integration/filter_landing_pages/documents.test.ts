import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `specs/218-filter-landing-pages/` (`contracts/admin-api.md` §2, *The two Page Builder documents*)
 * against the composed server: what a landing page's introduction and footer may hold, and that
 * `assets_library` counts the files they embed as used.
 */

const ADMIN = { b2b_session: 'stub-admin-session' };
const LANDING = '/api/v1/admin/filter-landing-pages';

describe('filter_landing_pages Page Builder documents (218)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const channelId = randomUUID();
  const brand = `flpa_brand_${tag}`;
  const introAsset = randomUUID();
  const footerAsset = randomUUID();
  const unusedAsset = randomUUID();
  let categoryId: string;

  const sql = (query: string, params: unknown[] = []) => h.em().fork().getConnection().execute(query, params);
  const image = (assetId: string) => ({ root: { props: {} }, content: [{ type: 'cms.Image', props: { id: 'i', items: [{ iconAssetId: assetId }] } }] });

  const save = (code: string, documents: Record<string, unknown>) =>
    h.app.inject({
      method: 'POST',
      url: LANDING,
      cookies: ADMIN,
      payload: {
        salesChannelId: channelId,
        categoryId,
        code: `${code}-${tag}`,
        filters: [{ attributeKey: brand, values: ['bosch'] }],
        languages: [{ languageCode: 'pl-PL', slug: `${code}-${tag}`, title: code, heading: code, ...documents }],
      },
    });
  const codeOf = (body: string) => (JSON.parse(body) as { error: { code: string } }).error.code;

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into "sales_channels" ("id", "code", "name", "default_language", "languages", "currencies", "default_currency", "prefix_default_language", "active", "created_at", "updated_at")
       values (?, ?, '{"en-US":"T218A"}'::jsonb, 'pl-PL', '["pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', false, true, now(), now())`,
      [channelId, `t218a-${tag}`],
    );
    for (const id of [introAsset, footerAsset, unusedAsset]) {
      await sql(
        `insert into "assets" ("id", "kind", "filename", "mime_type", "size_bytes", "storage_url", "created_at", "updated_at")
         values (?, 'image', ?, 'image/png', 1024, ?, now(), now())`,
        [id, `${id}.png`, `local:${id}`],
      );
    }
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: ADMIN,
      payload: { key: brand, label: { 'en-US': brand }, labelDefault: brand, type: 'select', isSearchable: false, isFilterable: true, isVariantAxis: false, options: [{ value: 'bosch', labelDefault: 'Bosch', isDefault: false }] },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);
    const category = await h.app.inject({ method: 'POST', url: '/api/v1/admin/catalog/categories', cookies: ADMIN, payload: { name: { 'pl-PL': 'Wiertarki', 'en-US': 'Drills' }, slug: `flpa-${tag}` } });
    expect(category.statusCode, category.body).toBe(201);
    categoryId = (category.json() as { data: { id: string } }).data.id;
  }, 120_000);

  afterAll(async () => {
    await sql(`delete from "filter_landing_pages" where "sales_channel_id" = ?`, [channelId]);
    await sql(`delete from "assets" where "id" in (?, ?, ?)`, [introAsset, footerAsset, unusedAsset]);
    await teardownBackendServer(h);
  });

  it('refuses block CSS that leaves its block, and a missing file, writing nothing', async () => {
    const css = await save('css', { footerContent: { root: { props: {} }, content: [{ type: 'Text', props: { id: 't', customCss: 'color: red; } body { display: none' } }] } });
    expect(css.statusCode, css.body).toBe(422);
    expect(codeOf(css.body)).toBe('PAGE_BUILDER_BLOCK_CSS_INVALID');
    const missing = await save('missing', { introContent: image(randomUUID()) });
    expect(missing.statusCode, missing.body).toBe(404);
    expect(codeOf(missing.body)).toBe('ASSET_NOT_FOUND');
    expect(await sql(`select 1 from "filter_landing_pages" where "sales_channel_id" = ?`, [channelId])).toHaveLength(0);
  });

  it('a file embedded in either document cannot be deleted; another one can', async () => {
    const saved = await save('used', { introContent: image(introAsset), footerContent: image(footerAsset) });
    expect(saved.statusCode, saved.body).toBe(201);
    const pageId = (saved.json() as { data: { id: string } }).data.id;

    const { assetReferenceRegistry } = h.container.cradle as unknown as {
      assetReferenceRegistry: { findReferencesMany(ids: string[]): Promise<Map<string, Array<{ kind: string; entityId: string; label: string }>>> };
    };
    const references = await assetReferenceRegistry.findReferencesMany([introAsset, footerAsset, unusedAsset]);
    for (const id of [introAsset, footerAsset]) {
      expect(references.get(id)).toMatchObject([{ kind: 'filter_landing_page_content', entityId: pageId, label: `Filter landing page "used-${tag}"` }]);
    }
    expect(references.get(unusedAsset)).toEqual([]);

    const remove = (id: string) => h.app.inject({ method: 'DELETE', url: `/api/v1/admin/assets/${id}`, cookies: ADMIN });
    const refused = await remove(introAsset);
    expect(refused.statusCode, refused.body).toBe(409);
    expect(codeOf(refused.body)).toBe('ASSET_REFERENCED');
    const allowed = await remove(unusedAsset);
    expect(allowed.statusCode, allowed.body).toBeLessThan(300);
  });
});
