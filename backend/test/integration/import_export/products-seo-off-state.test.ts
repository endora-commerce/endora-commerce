import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { createImportProfile } from '../../helpers/import-profile.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { scopedValuesFixture, type ScopedValuesFixture } from '../../helpers/scoped-values-fixture.js';

/**
 * Spec 216 (FR-040 – FR-042, SC-006; `contracts/products-csv-seo.md` §3, §6; T047) — the products file
 * while `seo` is off, on both axes: the export carries no SEO column and `columns=seo` answers `400`;
 * an import with SEO columns through a profile without the opt-in answers `200` with
 * `seo_columns_ignored`, through an opted-in profile `400`. Switched back on, the export is the file
 * it was before.
 */
describe('216 — the products file while seo is off (T047)', () => {
  let h: BackendServerHandle;
  let fx: ScopedValuesFixture;
  let product: string;
  let sku: string;
  let opted: string;
  let plain: string;
  const override = randomUUID();
  const ADMIN = { b2b_session: 'stub-admin-session' };

  const exportFile = (columns?: string) =>
    h.app.inject({ method: 'GET', url: `/api/v1/admin/export/products.csv${columns ? `?columns=${columns}` : ''}`, cookies: ADMIN });
  const importFile = (profileId: string, csv: string) =>
    h.app.inject({ method: 'POST', url: `/api/v1/admin/import/products?profileId=${profileId}&dryRun=true`, cookies: ADMIN, headers: { 'content-type': 'text/csv' }, payload: csv });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = scopedValuesFixture(() => h);
    const channel = await fx.channel(['pl-PL']);
    product = await fx.product({ channels: [channel] });
    sku = (await fx.sql<{ sku: string }>(`select sku from products where id = ?`, [product]))[0]!.sku;
    await fx.sql(
      `insert into seo_meta_overrides (id, entity_type, entity_id, title, created_at, updated_at) values (?, 'product', ?, 'Stored title', now(), now())`,
      [override, product],
    );
    opted = await createImportProfile(h, { allowSeoColumns: true });
    plain = await createImportProfile(h);
  });

  afterAll(async () => {
    if (h) {
      await fx.sql(`delete from seo_meta_overrides where id = ?`, [override]);
      await fx.sql(`delete from import_profiles where id in (?, ?)`, [opted, plain]);
      await fx.cleanup();
      await teardownBackendServer(h);
    }
  });

  for (const axis of ['deactivated', 'platform-unavailable'] as const) {
    it(`offers no SEO column and refuses the opted-in SEO file while seo is ${axis}, and restores the export after`, async () => {
      const before = await exportFile('all');
      expect(before.statusCode).toBe(200);
      expect(before.body.split('\n')[0]).toContain('seo:title');
      await withModuleOff('seo', axis, async () => {
        const off = await exportFile('all');
        expect(off.statusCode, off.body.slice(0, 200)).toBe(200);
        expect(off.body).not.toContain('seo:');
        const seoOnly = await exportFile('seo');
        expect(seoOnly.statusCode, seoOnly.body).toBe(400);
        expect(seoOnly.json().error.code).toBe('VALIDATION_FAILED');

        const ignored = await importFile(plain, `sku,seo:title\n${sku},Changed\n`);
        expect(ignored.statusCode, ignored.body).toBe(200);
        expect(ignored.json().data.warnings).toEqual([{ kind: 'seo_columns_ignored', columns: ['seo:title'], cells: 1, profileSetting: 'allowSeoColumns' }]);
        const refused = await importFile(opted, `sku,seo:title\n${sku},Changed\n`);
        expect(refused.statusCode, refused.body).toBe(400);
        expect(refused.json().error.details).toEqual([
          { path: 'header', issue: 'seo:title: SEO is switched off; remove the column or use a profile that does not allow SEO columns', code: 'seo_switched_off', column: 'seo:title' },
        ]);
      });
      const after = await exportFile('all');
      expect(after.body).toBe(before.body);
    });
  }
});
