import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seoMetaImportListResponseSchema } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureAdminWithRole } from '../../helpers/admin-search-fixtures.js';
import { SeoMetaSheetFixture, set } from '../../helpers/seo-meta-sheet-fixture.js';

/**
 * Spec 216 (`contracts/admin-api.md` §2; FR-030 – FR-032) — the recent imports of the SEO metadata
 * sheet and the undo of one, over HTTP. What an undo restores is in
 * `backend/test/integration/seo/seo-meta-import-revert.test.ts`.
 */
describe('/api/v1/admin/seo/meta-imports', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };
  const URL = '/api/v1/admin/seo/meta-imports';

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
    await f.reset();
  });
  afterAll(async () => {
    await f?.cleanup();
    await teardownBackendServer(h);
  });

  const list = async () => {
    const res = await h.app.inject({ method: 'GET', url: URL, ...admin });
    expect(res.statusCode, res.body).toBe(200);
    return seoMetaImportListResponseSchema.parse(res.json()).data;
  };

  it('asks for an administrator', async () => {
    expect((await h.app.inject({ method: 'GET', url: URL })).statusCode).toBe(401);
    expect((await h.app.inject({ method: 'POST', url: `${URL}/${randomUUID()}/revert` })).statusCode).toBe(401);
  });

  it('asks for catalog:write', async () => {
    await ensureAdminWithRole(h, '00000000-0000-4000-8000-0000000000d1', 'seo_imports_none', ['catalog:read']);
    const reader = { cookies: { b2b_session: 'stub-settings-viewer-session' } };
    expect((await h.app.inject({ method: 'GET', url: URL, ...reader })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url: `${URL}/${randomUUID()}/revert`, ...reader })).statusCode).toBe(403);
  });

  it('lists the 20 most recent imports, newest first, with who imported', async () => {
    const [id] = (await f.categories(1)) as [string];
    const imports: string[] = [];
    for (let i = 0; i < 21; i += 1) {
      imports.unshift((await f.import([f.row(id, { title: set(`T${i}`) })], { fileName: `seo-${i}.csv` })).importId!);
    }
    const [who] = (await f.sql<{ id: string }>(`select id from admin_users limit 1`)) as [{ id: string }];
    expect(who).toBeDefined();
    await f.sql(`update seo_meta_imports set actor_admin_user_id = ? where id = ?`, [who.id, imports[0]]);
    await f.sql(`update seo_meta_imports set actor_admin_user_id = ? where id = ?`, [randomUUID(), imports[1]]);

    const rows = await list();
    expect(rows.map((row) => row.id)).toEqual(imports.slice(0, 20));
    expect(rows[0]).toMatchObject({
      fileName: 'seo-20.csv',
      counts: { created: 0, updated: 1, removed: 0, unchanged: 0, refused: 0 },
      revertible: true,
      undoStatus: 'none',
      revertedAt: null,
    });
    expect(rows[0]!.importedByName).toBeTruthy();
    expect(rows[1]).toMatchObject({ importedByName: null });
    expect(rows[2]).toMatchObject({ importedByAdminUserId: null, importedByName: null });

    const undo = await h.app.inject({ method: 'POST', url: `${URL}/${imports[0]}/revert`, ...admin });
    expect(undo.statusCode, undo.body).toBe(200);
    expect(undo.json()).toEqual({ data: { reverted: 1, conflictCount: 0, conflicts: [], undoStatus: 'reverted' } });
    expect((await list())[0]).toMatchObject({ revertible: false, undoStatus: 'reverted', revertedAt: expect.any(String) });

    const again = async (preferredLanguage: 'pl' | null) => {
      const saved = await h.app.inject({ method: 'PATCH', url: '/api/v1/admin/me/preferred-language', ...admin, payload: { preferredLanguage } });
      expect(saved.statusCode, saved.body).toBe(200);
      const res = await h.app.inject({ method: 'POST', url: `${URL}/${imports[0]}/revert`, ...admin });
      expect(res.statusCode).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: 'SEO_META_IMPORT_NOT_REVERTIBLE', details: { importId: imports[0] } } });
      return (res.json() as { error: { message: string } }).error.message;
    };
    expect(await again('pl')).toContain('został już cofnięty');
    expect(await again(null)).toContain('already undone');
  });

  it('answers 404 for an import that does not exist, a malformed id included', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await h.app.inject({ method: 'POST', url: `${URL}/${id}/revert`, ...admin });
      expect(res.statusCode, res.body).toBe(404);
      expect(res.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    }
  });
});
