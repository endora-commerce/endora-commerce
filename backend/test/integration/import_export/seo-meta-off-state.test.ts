import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { SeoMetaSheetFixture, set } from '../../helpers/seo-meta-sheet-fixture.js';

/**
 * Spec 216 (SC-006; T077) — the SEO metadata sheet while `seo` is off, on both axes: the centre does
 * not know the entity, the list and undo of its imports answer `503`, and nothing stored changes. Back
 * on, an import made before is undone.
 */
describe('216 — the SEO metadata sheet while seo is off (T077)', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
    await f.reset();
  });
  afterAll(async () => {
    await f?.cleanup();
    await teardownBackendServer(h);
  });

  const offered = async (): Promise<string[]> =>
    (await h.app.inject({ method: 'GET', url: '/api/v1/admin/import-export/entities', ...admin })).json().data.entities.map((entity: { name: string }) => entity.name);
  const post = () =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/import/seo-meta', headers: { 'content-type': 'text/csv' }, payload: 'entity_type,language\n', ...admin });

  for (const axis of ['deactivated', 'platform-unavailable'] as const) {
    it(`withdraws the entity and keeps every row while seo is ${axis}`, async () => {
      const [id] = (await f.categories(1)) as [string];
      await f.override(id, { title: 'Before' });
      const { importId } = await f.import([f.row(id, { title: set('After') })]);
      const stored = async () => [await f.overridesOf(id), await f.items(importId!), await f.sql(`select * from seo_meta_imports where id = ?`, [importId])];
      const before = await stored();
      expect(await offered()).toContain('seo-meta');

      await withModuleOff('seo', axis, async () => {
        const names = await offered();
        expect(names).not.toContain('seo-meta');
        expect(names).toContain('products');
        expect((await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/seo-meta.csv', ...admin })).statusCode).toBe(404);
        expect((await post()).statusCode).toBe(404);
        for (const [method, url] of [['GET', ''], ['POST', `/${importId}/revert`]] as const) {
          const res = await h.app.inject({ method, url: `/api/v1/admin/seo/meta-imports${url}`, ...admin });
          expect(res.statusCode, res.body).toBe(503);
          expect(res.json().error.code).toBe('MODULE_DISABLED');
        }
        expect(await stored()).toEqual(before);
      });

      const undone = await h.app.inject({ method: 'POST', url: `/api/v1/admin/seo/meta-imports/${importId}/revert`, ...admin });
      expect(undone.statusCode, undone.body).toBe(200);
      expect((await f.overridesOf(id)).map((row) => row.title)).toEqual(['Before']);
      expect((await post()).statusCode).toBe(200);
    });
  }
});
