import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { expectModuleAbsent, withModuleOff } from '../../helpers/off-state.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * `filter_landing_pages` off-state — Constitution XVII, `specs/218-filter-landing-pages/` T017
 * (the API half; FR-050, FR-052).
 *
 * With the module off on either axis (operator deactivation through `filter_landing_pages.enabled`,
 * or platform-unavailable) every admin route it owns answers `503 MODULE_DISABLED` and the presence
 * projection reports it absent; its landing pages are untouched, and switching it back on serves
 * them again unchanged.
 *
 * No `settingWrite` probe: the module's one setting is its activation control, which the
 * activation endpoint's own contract covers (ruling OQ-2 (b) keeps the robots setting in `seo`).
 * The two storefront reads (T021) are on the list too: while off they answer `503 MODULE_DISABLED`,
 * which the reference storefront reads as "no landing pages" (FR-050).
 */
describe('filter_landing_pages off-state (218 T017)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };
  const BASE = '/api/v1/admin/filter-landing-pages';
  const tag = randomUUID().slice(0, 8);
  let pageId: string;
  let categoryId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    const channel = await h.em().findOneOrFail(SalesChannel, { systemDefault: true });
    const category = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/categories',
      cookies: admin,
      payload: { name: { 'en-US': `Off ${tag}` }, slug: `flp-off-${tag}` },
    });
    expect(category.statusCode, category.body).toBe(201);
    categoryId = (category.json() as { data: { id: string } }).data.id;
    const brand = `flp_off_${tag}`;
    const attribute = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/catalog/attributes',
      cookies: admin,
      payload: {
        key: brand,
        label: { 'en-US': brand },
        labelDefault: brand,
        type: 'select',
        isSearchable: false,
        isFilterable: true,
        isVariantAxis: false,
        options: [{ value: 'bosch', labelDefault: 'Bosch', isDefault: false }],
      },
    });
    expect(attribute.statusCode, attribute.body).toBe(201);
    const created = await h.app.inject({
      method: 'POST',
      url: BASE,
      cookies: admin,
      payload: {
        salesChannelId: channel.id,
        categoryId,
        code: `off-${tag}`,
        filters: [{ attributeKey: brand, values: ['bosch'] }],
        languages: [{ languageCode: channel.defaultLanguage, slug: `off-${tag}`, title: 'Off', heading: 'Off' }],
      },
    });
    expect(created.statusCode, created.body).toBe(201);
    pageId = (created.json() as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('is absent from every surface while off, on both axes, and restored after', async () => {
    await expectModuleAbsent(h, 'filter_landing_pages', {
      routes: [
        { url: BASE, cookies: admin },
        { url: `${BASE}/sales-channels`, cookies: admin },
        { url: `${BASE}/categories`, cookies: admin },
        { url: `${BASE}/${pageId}`, cookies: admin },
        { url: `${BASE}/filterable-attributes`, cookies: admin },
        { method: 'POST', url: `${BASE}/validate`, cookies: admin, payload: { junk: true } },
        { method: 'POST', url: BASE, cookies: admin, payload: { junk: true } },
        { method: 'PUT', url: `${BASE}/${pageId}`, cookies: admin, payload: { junk: true } },
        { method: 'DELETE', url: `${BASE}/${randomUUID()}`, cookies: admin },
        { url: `/api/v1/storefront/filter-landing-pages/categories/${categoryId}` },
        { url: `/api/v1/storefront/filter-landing-pages/resolve?categoryId=${categoryId}&slug=off-${tag}` },
      ],
      adminPresence: { cookies: admin },
    });
  });

  it('leaves the landing pages untouched while off, and serves them unchanged once back', async () => {
    const before = await h.app.inject({ method: 'GET', url: `${BASE}/${pageId}`, cookies: admin });
    expect(before.statusCode, before.body).toBe(200);
    await withModuleOff('filter_landing_pages', 'deactivated', async () => {
      const res = await h.app.inject({ method: 'GET', url: `${BASE}/${pageId}`, cookies: admin });
      expect(res.statusCode).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('MODULE_DISABLED');
      const rows = (await h.em().fork().getConnection().execute(`select count(*)::text as n from "filter_landing_page_languages" where "filter_landing_page_id" = ?`, [
        pageId,
      ])) as Array<{ n: string }>;
      expect(rows[0]!.n).toBe('1');
    });
    const after = await h.app.inject({ method: 'GET', url: `${BASE}/${pageId}`, cookies: admin });
    expect(after.statusCode, after.body).toBe(200);
    expect(after.json()).toEqual(before.json());
    // The storefront serves it again too.
    const served = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/filter-landing-pages/resolve?categoryId=${categoryId}&slug=off-${tag}` });
    expect(served.statusCode, served.body).toBe(200);
    expect((served.json() as { data: { kind: string; id: string } }).data).toMatchObject({ kind: 'landing', id: pageId });
  });
});
