import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff, type OffStateAxis } from '../../helpers/off-state.js';

/**
 * `specs/220-page-robots-canonical/` T021 (FR-050, SC-006 backend half) — Constitution XVII for the
 * page directives. With `seo` off, on either axis, the storefront read of a page's directives and the
 * admin read and write of them answer `503 MODULE_DISABLED` — the storefront then renders every page
 * without a page-level directive or override — and the stored directives are untouched. Back on, every
 * answer is the one given before.
 */
describe('page directives while seo is off (220 T021)', () => {
  let h: BackendServerHandle;
  const run = randomUUID().slice(0, 8);
  const admin = { b2b_session: 'stub-admin-session' };
  const channel = { id: randomUUID(), code: `pdo-${run}` };
  const categoryId = randomUUID();
  const targetId = randomUUID();

  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);
  const storefront = () =>
    h.app.inject({
      method: 'GET',
      url: `/api/v1/storefront/seo/directives/category/${categoryId}?language=en-US`,
      headers: { 'x-sales-channel': channel.code },
    });
  const adminRead = () =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/seo/meta/category/${categoryId}?locale=en-US`, cookies: admin });
  const adminWrite = () =>
    h.app.inject({
      method: 'PUT',
      url: `/api/v1/admin/seo/meta/category/${categoryId}`,
      cookies: admin,
      payload: { locale: 'en-US', robots: 'INDEX, FOLLOW', canonical: null },
    });
  const stored = async () =>
    sql(
      `select locale, robots, canonical_kind, canonical_entity_type, canonical_entity_id::text, canonical_path
         from seo_meta_overrides where entity_id = ? order by locale`,
      [categoryId],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    await sql(
      `insert into sales_channels (id, code, name, default_language, languages, currencies, default_currency, active, created_at, updated_at)
       values (?, ?, '{"en-US":"220"}'::jsonb, 'en-US', '["en-US","pl-PL"]'::jsonb, '["PLN"]'::jsonb, 'PLN', true, now(), now())`,
      [channel.id, channel.code],
    );
    await sql(
      `insert into categories (id, name, slug, is_active, parent_category_id, created_at, updated_at)
       values (?, '{"en-US":"Drills"}'::jsonb, ?, true, null, now(), now()),
              (?, '{"en-US":"Cordless"}'::jsonb, ?, true, null, now(), now())`,
      [categoryId, `pdo-drills-${run}`, targetId, `pdo-cordless-${run}`],
    );
    await h.salesChannels.cache.invalidateAll();
    for (const [locale, members] of [
      ['en-US', { robots: 'INDEX, NOFOLLOW', canonical: `category:${targetId}` }],
      ['pl-PL', { robots: 'NOINDEX, FOLLOW' }],
    ] as const) {
      const saved = await h.app.inject({
        method: 'PUT',
        url: `/api/v1/admin/seo/meta/category/${categoryId}`,
        cookies: admin,
        payload: { locale, ...members },
      });
      expect(saved.statusCode, saved.body).toBe(200);
    }
  });

  afterAll(async () => {
    if (!h) return;
    await sql(`delete from seo_meta_overrides where entity_id in (?, ?)`, [categoryId, targetId]);
    await sql(`delete from categories where id in (?, ?)`, [categoryId, targetId]);
    await sql(`delete from sales_channels where id = ?`, [channel.id]);
    await h.salesChannels.cache.invalidateAll();
    await teardownBackendServer(h);
  });

  it.each<OffStateAxis>(['deactivated', 'platform-unavailable'])(
    'off (%s): every directive route is 503, nothing stored changes; on: the same answers as before',
    async (axis) => {
      const before = { storefront: await storefront(), admin: await adminRead(), rows: await stored() };
      expect(before.storefront.statusCode, before.storefront.body).toBe(200);
      expect(before.storefront.json().data.canonicalPath).toBe(`/en/c/pdo-cordless-${run}`);
      expect(before.admin.statusCode, before.admin.body).toBe(200);

      await withModuleOff('seo', axis, async () => {
        for (const res of [await storefront(), await adminRead(), await adminWrite()]) {
          expect(res.statusCode, res.body).toBe(503);
          expect(res.json().error.code).toBe(ERROR_CODES.MODULE_DISABLED);
        }
        // Off is non-destructive: the refused write wrote nothing, and nothing was removed.
        expect(await stored()).toEqual(before.rows);
      });

      const after = { storefront: await storefront(), admin: await adminRead(), rows: await stored() };
      expect(after.rows).toEqual(before.rows);
      expect(after.storefront.statusCode).toBe(200);
      expect(after.storefront.json()).toEqual(before.storefront.json());
      expect(after.admin.json()).toEqual(before.admin.json());
    },
  );
});
