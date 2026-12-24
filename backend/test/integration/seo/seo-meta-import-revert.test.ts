import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEO_META_CHANGED_EVENT, SEO_PAGE_DIRECTIVES_CHANGED_EVENT, seoMetaImportRevertResponseSchema, type SeoMetaImportRevertResult } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SeoMetaSheetFixture, inherit, set } from '../../helpers/seo-meta-sheet-fixture.js';

/**
 * Spec 216 (FR-031, FR-032, FR-065; `data-model.md` §4) — undoing an import of the SEO metadata
 * sheet: every override goes back to its whole state before the import, one changed since stays as
 * it is and is listed.
 */
describe('seo_meta_override.import.revert', () => {
  let h: BackendServerHandle;
  let f: SeoMetaSheetFixture;
  const admin = { cookies: { b2b_session: 'stub-admin-session' } };

  beforeAll(async () => {
    h = await setupBackendServer();
    f = new SeoMetaSheetFixture(h);
  });
  beforeEach(async () => f.reset());
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await f?.cleanup();
    await teardownBackendServer(h);
  });

  const post = (importId: string) => h.app.inject({ method: 'POST', url: `/api/v1/admin/seo/meta-imports/${importId}/revert`, ...admin });

  async function revert(importId: string): Promise<SeoMetaImportRevertResult> {
    const res = await post(importId);
    expect(res.statusCode, res.body).toBe(200);
    return seoMetaImportRevertResponseSchema.parse(res.json()).data;
  }

  async function expectRefused(importId: string): Promise<void> {
    const res = await post(importId);
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json()).toMatchObject({ error: { code: 'SEO_META_IMPORT_NOT_REVERTIBLE', details: { importId } } });
  }

  it('restores a created, an updated and a removed override, the removed one whole and with its id', async () => {
    const [created, updated, removed] = (await f.categories(3)) as [string, string, string];
    await f.override(updated, { title: 'Old', og_image_url: '/a.png' });
    await f.override(removed, { title: 'Old', description: 'Old text' });
    const before = [await f.overridesOf(updated), await f.overridesOf(removed)];
    const { importId } = await f.import([
      f.row(created, { title: set('New') }),
      f.row(updated, { title: set('New') }),
      f.row(removed, { title: inherit, description: inherit }),
    ]);
    const spy = vi.spyOn(h.container.cradle['eventBus'] as { emit: (name: string, payload: unknown) => void }, 'emit');

    expect(await revert(importId!)).toEqual({ reverted: 3, conflictCount: 0, conflicts: [], undoStatus: 'reverted' });
    expect(await f.overridesOf(created)).toEqual([]);
    expect([await f.overridesOf(updated), await f.overridesOf(removed)]).toEqual(before);
    expect(await f.audit('seo_meta_override.import.revert')).toEqual([
      { object_id: importId, state_before: { importId, undoStatus: 'none' }, state_after: { importId, undoStatus: 'reverted', reverted: 3, conflicts: 0 } },
    ]);
    const announced = spy.mock.calls.filter(([name]) => name === SEO_META_CHANGED_EVENT);
    expect(announced).toHaveLength(1);
    expect((announced[0]![1] as { targets: Array<{ entityId: string }> }).targets.map((t) => t.entityId)).toEqual([created, updated, removed]);
    await expectRefused(importId!);
  });

  it('writes and restores the robots directive and the canonical page, announcing the pages they concern (220)', async () => {
    const [page, target, namer, plain] = (await f.categories(4)) as [string, string, string, string];
    await f.override(page, { title: 'T', robots: 'NOINDEX, FOLLOW', canonical_kind: 'path', canonical_path: '/pl/c/wiertarki' });
    await f.override(namer, { canonical_kind: 'entity', canonical_entity_type: 'category', canonical_entity_id: page });
    const before = await f.overridesOf(page);
    const spy = vi.spyOn(h.container.cradle['eventBus'] as { emit: (name: string, payload: unknown) => void }, 'emit');
    const announced = () => {
      const calls = spy.mock.calls.filter(([name]) => name === SEO_PAGE_DIRECTIVES_CHANGED_EVENT);
      spy.mockClear();
      return calls.map(([, payload]) => (payload as { targets: Array<{ entityId: string }> }).targets.map((t) => t.entityId));
    };

    const { importId, fieldErrors } = await f.import([
      f.row(page, { robots: inherit, canonical: set(`category:${target}`) }),
      f.row(plain, { title: set('New') }),
    ]);
    expect(fieldErrors).toEqual([]);
    expect(await f.overridesOf(page)).toMatchObject([
      { title: 'T', robots: null, canonical_kind: 'entity', canonical_entity_type: 'category', canonical_entity_id: target, canonical_path: null },
    ]);
    // The page and the one naming it; not the page whose title alone changed.
    expect(announced()).toEqual([[page, namer]]);

    expect(await revert(importId!)).toMatchObject({ reverted: 2, conflictCount: 0 });
    expect(await f.overridesOf(page)).toEqual(before);
    expect(announced()).toEqual([[page, namer]]);
  });

  it('keeps a directive the file does not name, restores one removed with its row, and leaves one set since (220)', async () => {
    const [kept, removed, setSince] = (await f.categories(3)) as [string, string, string];
    await f.override(kept, { title: 'T', robots: 'NOINDEX, FOLLOW' });
    await f.override(removed, { robots: 'INDEX, NOFOLLOW' });
    await f.override(setSince, { title: 'T' });
    const before = await f.overridesOf(removed);

    const { importId, outcomes } = await f.import([
      f.row(kept, { title: inherit }),
      f.row(removed, { robots: inherit }),
      f.row(setSince, { title: set('New') }),
    ]);
    expect(outcomes).toEqual({ created: 0, updated: 2, removed: 1, unchanged: 0, refused: 0 });
    expect(await f.overridesOf(kept)).toMatchObject([{ title: null, robots: 'NOINDEX, FOLLOW' }]);
    expect(await f.overridesOf(removed)).toEqual([]);
    await f.sql(`update seo_meta_overrides set robots = 'NOINDEX, NOFOLLOW' where entity_id = ?`, [setSince]);

    expect(await revert(importId!)).toMatchObject({ reverted: 2, conflictCount: 1, conflicts: [{ entityId: setSince, reason: 'changed_since_operation' }] });
    expect(await f.overridesOf(removed)).toEqual(before);
    expect(await f.overridesOf(kept)).toMatchObject([{ title: 'T', robots: 'NOINDEX, FOLLOW' }]);
    expect(await f.overridesOf(setSince)).toMatchObject([{ title: 'New', robots: 'NOINDEX, NOFOLLOW' }]);
  });

  it('reports a page deleted since as missing, counts it as not restored, and leaves its override', async () => {
    const [deleted, kept] = (await f.categories(2)) as [string, string];
    const page = randomUUID();
    await f.sql(
      `insert into cms_pages (id, title, slug, path, created_at, updated_at) values (?, '{"en-US":"P"}'::jsonb, ?, ?, now(), now())`,
      [page, `revert-${page}`, `revert-${page}`],
    );
    const { importId } = await f.import([
      f.row(deleted, { title: set('New') }),
      { ...f.row(page, { title: set('New') }), entityType: 'cms_page' },
      f.row(kept, { title: set('New') }),
    ]);
    // As the admin's delete leaves them: a CMS page's row is gone, a category's is marked. Neither can be restored.
    await f.sql(`delete from cms_pages where id = ?`, [page]);
    await f.sql(`update categories set deleted_at = now() where id = ?`, [deleted]);

    const missing = { language: 'pl-PL', reason: 'missing', key: null };
    const outcome = await revert(importId!);
    expect(outcome).toMatchObject({ reverted: 1, conflictCount: 2, undoStatus: 'partially_reverted' });
    expect(outcome.conflicts).toHaveLength(2);
    expect(outcome.conflicts).toEqual(expect.arrayContaining([
      { ...missing, entityType: 'category', entityId: deleted },
      { ...missing, entityType: 'cms_page', entityId: page },
    ]));
    expect(await f.overridesOf(deleted)).toMatchObject([{ title: 'New' }]);
    expect(await f.overridesOf(page)).toMatchObject([{ title: 'New' }]);
    expect(await f.overridesOf(kept)).toEqual([]);
  });

  it('is final when only pages deleted since were in the way, though it restored nothing', async () => {
    const [deleted, changed] = (await f.categories(2)) as [string, string];
    const only = await f.import([f.row(deleted, { title: set('New') })]);
    const mixed = await f.import([f.row(deleted, { title: set('Newer') }), f.row(changed, { title: set('New') })]);
    await f.sql(`update categories set deleted_at = now() where id = ?`, [deleted]);
    await f.sql(`update seo_meta_overrides set title = 'Later' where entity_id = ?`, [changed]);

    expect(await revert(only.importId!)).toEqual({
      reverted: 0,
      conflictCount: 1,
      conflicts: [{ entityType: 'category', entityId: deleted, key: null, language: 'pl-PL', reason: 'missing' }],
      undoStatus: 'partially_reverted',
    });
    expect((await f.sql(`select id from seo_meta_imports where revertible`)).map((row) => row['id'])).toEqual([mixed.importId]);
    await expectRefused(only.importId!);
    expect(await f.audit('seo_meta_override.import.revert')).toMatchObject([{ object_id: only.importId, state_after: { reverted: 0, conflicts: 1 } }]);
    // The changed one can still be put back, so that undo stays open.
    expect(await revert(mixed.importId!)).toMatchObject({ reverted: 0, conflictCount: 2, undoStatus: 'none' });
  });

  it('leaves an override changed since, whichever value changed, and restores the rest', async () => {
    const [changed, other] = (await f.categories(2)) as [string, string];
    await f.override(changed, { title: 'Old' });
    const { importId } = await f.import([f.row(changed, { title: set('New') }), f.row(other, { title: set('New') })]);
    // A value the import did not touch.
    await f.sql(`update seo_meta_overrides set og_image_url = '/later.png' where entity_id = ?`, [changed]);

    expect(await revert(importId!)).toEqual({
      reverted: 1,
      conflictCount: 1,
      conflicts: [{ entityType: 'category', entityId: changed, key: `sheet-${changed}`, language: 'pl-PL', reason: 'changed_since_operation' }],
      undoStatus: 'partially_reverted',
    });
    expect(await f.overridesOf(changed)).toMatchObject([{ title: 'New', og_image_url: '/later.png' }]);
    expect(await f.overridesOf(other)).toEqual([]);
    await expectRefused(importId!);
  });

  it('an override the import created and somebody removed since is already undone', async () => {
    const [id] = (await f.categories(1)) as [string];
    const { importId } = await f.import([f.row(id, { title: set('New') })]);
    await f.sql(`delete from seo_meta_overrides where entity_id = ?`, [id]);
    expect(await revert(importId!)).toMatchObject({ reverted: 1, conflictCount: 0, undoStatus: 'reverted' });
  });

  it('an override the import removed and somebody created again is a conflict; with nothing restored the undo stays open', async () => {
    const [id] = (await f.categories(1)) as [string];
    await f.override(id, { title: 'Old' });
    const { importId } = await f.import([f.row(id, { title: inherit })]);
    const again = await f.override(id, { title: 'Again' });

    expect(await revert(importId!)).toMatchObject({ reverted: 0, conflictCount: 1, undoStatus: 'none' });
    expect(await f.overridesOf(id)).toMatchObject([{ id: again, title: 'Again' }]);
    expect(await f.sql(`select revertible, undo_status, reverted_at from seo_meta_imports`)).toEqual([{ revertible: true, undo_status: 'none', reverted_at: null }]);
    // It changed nothing, so there is nothing to audit.
    expect(await f.audit('seo_meta_override.import.revert')).toEqual([]);

    await f.sql(`delete from seo_meta_overrides where id = ?`, [again]);
    expect(await revert(importId!)).toMatchObject({ reverted: 1, conflictCount: 0, undoStatus: 'reverted' });
    expect(await f.overridesOf(id)).toMatchObject([{ title: 'Old' }]);
  });

  it('an override created again in another spelling of its language is a conflict, not a second override', async () => {
    const [id, both] = (await f.categories(2)) as [string, string];
    await f.override(id, { title: 'Old' }, 'pl-PL');
    await f.override(both, { title: 'A' }, 'pl-PL');
    await f.override(both, { title: 'B' }, 'pl-pl');
    const { importId } = await f.import([
      f.row(id, { title: inherit }, 'pl-PL'),
      f.row(both, { title: inherit }, 'pl-PL'),
      f.row(both, { title: inherit }, 'pl-pl'),
    ]);
    // With the values it had, too: the page has them, but not the override the import removed.
    const again = await f.override(id, { title: 'Old' }, 'pl-pl');

    expect(await revert(importId!)).toEqual({
      reverted: 2,
      conflictCount: 1,
      conflicts: [{ entityType: 'category', entityId: id, key: `sheet-${id}`, language: 'pl-PL', reason: 'changed_since_operation' }],
      undoStatus: 'partially_reverted',
    });
    expect(await f.overridesOf(id)).toMatchObject([{ id: again, locale: 'pl-pl' }]);
    // Two spellings the import itself removed together come back together.
    expect((await f.overridesOf(both)).map((o) => o.locale).sort()).toEqual(['pl-PL', 'pl-pl']);
  });

  it('keeps imports in the order they ran, whatever the server\'s own clock says', async () => {
    const [id] = (await f.categories(1)) as [string];
    const first = await f.import([f.row(id, { title: set('1') })]);
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2020-01-01T00:00:00Z') });
    let second;
    try {
      second = await f.import([f.row(id, { title: set('2') })]);
    } finally {
      vi.useRealTimers();
    }
    expect((await f.sql(`select id from seo_meta_imports order by created_at`)).map((row) => row['id'])).toEqual([first.importId, second.importId]);
  });

  it('stays open when the only override not in conflict was already back in its state', async () => {
    const [back, edited] = (await f.categories(2)) as [string, string];
    await f.override(back, { title: 'X' });
    await f.override(edited, { title: 'P' });
    const { importId } = await f.import([f.row(back, { title: set('Y') }), f.row(edited, { title: set('Q') })]);
    await f.sql(`update seo_meta_overrides set title = 'X' where entity_id = ?`, [back]);
    await f.sql(`update seo_meta_overrides set title = 'R' where entity_id = ?`, [edited]);
    expect(await revert(importId!)).toMatchObject({ reverted: 1, conflictCount: 1, undoStatus: 'none' });

    await f.sql(`update seo_meta_overrides set title = 'Q' where entity_id = ?`, [edited]);
    expect(await revert(importId!)).toMatchObject({ reverted: 2, conflictCount: 0, undoStatus: 'reverted' });
    expect(await f.overridesOf(edited)).toMatchObject([{ title: 'P' }]);
  });

  it('reads a value an older import did not record as none', async () => {
    const [id] = (await f.categories(1)) as [string];
    await f.override(id, { title: 'Old' });
    const { importId } = await f.import([f.row(id, { title: set('New') })]);
    await f.sql(`update seo_meta_import_items set "before" = "before" - 'ogImageUrl', "after" = "after" - 'ogImageUrl' where import_id = ?`, [importId]);
    expect(await revert(importId!)).toMatchObject({ reverted: 1, undoStatus: 'reverted' });
    expect(await f.overridesOf(id)).toMatchObject([{ title: 'Old', og_image_url: null }]);
  });

  it('undoes 2 500 overrides', async () => {
    const ids = await f.categories(2_500);
    const { importId } = await f.import(ids.map((id) => f.row(id, { title: set('New') })));
    expect(await revert(importId!)).toMatchObject({ reverted: 2_500, undoStatus: 'reverted' });
    expect(await f.sql(`select id from seo_meta_overrides where entity_type = 'category'`)).toEqual([]);
  });

  it('refuses an import that is no longer among the most recent', async () => {
    const [id] = (await f.categories(1)) as [string];
    const { importId } = await f.import([f.row(id, { title: set('New') })]);
    await f.sql(`update seo_meta_imports set revertible = false`);
    await expectRefused(importId!);
    expect(await f.overridesOf(id)).toMatchObject([{ title: 'New' }]);
  });
});
