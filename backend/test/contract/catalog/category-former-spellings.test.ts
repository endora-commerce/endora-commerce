import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES, categoryFormerSpellingUndoResponseSchema, categoryUrlKeysResponseSchema } from '@endora-commerce/contracts';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import type { CategoryAdminService } from '../../../../packages/modules/catalog/src/backend/services/category-admin.service.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedProductScopesAdmins } from '../../helpers/product-scopes-admins.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Feature 214 (T071; ruling OQ-5, `contracts/admin-api.md` §3a, data-model §6) —
 * `POST …/categories/:id/former-spellings/:renameId/disable` runs `category.former_spelling.disable`:
 * `catalog:write`, 204, the row switched off and never deleted, one audit entry; 404
 * `CATEGORY_NOT_FOUND` for an unknown category and `NOT_FOUND` for another category's row, an
 * already-disabled row or an unknown id; no route creates or edits a row. The Command's revert record
 * is kept in the row (audit-state §4's operation row), and its undo restores the row from it — the
 * audit entry's state is emptied first to prove it is not read — and both announce `category.url_keys.updated.v1`. (That the 308 answers again is the
 * resolve's, PR-2.)
 *
 * FR-030 — `POST …/former-spellings/:renameId/disable/undo` runs `category.former_spelling.disable.undo`
 * behind the same `catalog:write`: 200 with the undo result, the row redirecting again and one entry;
 * 404 `NOT_FOUND` when there is nothing to undo (never disabled, already undone, another category's
 * row, an unknown id); 409 `VERSION_CONFLICT` when the row changed since the disable, writing nothing.
 */
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const READER = { cookies: { b2b_session: 'stub-product-scopes-reader-session' } };
const URL = '/api/v1/admin/catalog/categories';

describe('214 T071 — disabling a former spelling', () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().replace(/-/g, '').slice(0, 8);
  const categories: string[] = [];
  const keyEvents: string[] = [];
  let off: () => void = () => {};

  const sql = <T = unknown>(statement: string, params: unknown[] = []) => h.em().fork().getConnection().execute<T[]>(statement, params);

  async function category(slug: string): Promise<string> {
    const res = await h.app.inject({ method: 'POST', url: URL, ...ADMIN, payload: { name: { 'en-US': slug }, slug } });
    expect(res.statusCode, res.body).toBe(201);
    const id = (res.json().data as { id: string }).id;
    categories.push(id);
    return id;
  }

  async function rename(categoryId: string, oldSlug: string, legacyRedirect = true): Promise<string> {
    const id = randomUUID();
    await sql(
      `insert into "category_upgrade_slug_renames" ("id", "category_id", "old_slug", "new_slug", "reason", "tie", "legacy_redirect", "renamed_at")
       values (?, ?, ?, 'x', 'grammar', false, ?, now())`,
      [id, categoryId, oldSlug, legacyRedirect],
    );
    return id;
  }

  const row = async (id: string) =>
    (await sql<{ legacy_redirect: boolean; legacy_redirect_disabled_at: Date | null; legacy_redirect_revert: unknown }>(
      `select "legacy_redirect", "legacy_redirect_disabled_at", "legacy_redirect_revert" from "category_upgrade_slug_renames" where "id" = ?`,
      [id],
    ))[0];

  const disable = (categoryId: string, renameId: string, who = ADMIN) =>
    h.app.inject({ method: 'POST', url: `${URL}/${categoryId}/former-spellings/${renameId}/disable`, ...who });

  const undo = (categoryId: string, renameId: string, who = ADMIN) =>
    h.app.inject({ method: 'POST', url: `${URL}/${categoryId}/former-spellings/${renameId}/disable/undo`, ...who });

  const auditCount = async (categoryId: string, action: string) =>
    (await h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: categoryId, action })).length;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedProductScopesAdmins(h);
    off = h.eventBus.on('category.url_keys.updated.v1' as never, (payload: unknown) => {
      keyEvents.push((payload as { categoryId: string }).categoryId);
    });
  });

  afterAll(async () => {
    if (!h) return;
    off();
    for (const id of categories) await sql(`delete from "categories" where "id" = ?`, [id]);
    await teardownBackendServer(h);
  });

  it('switches the row off with catalog:write (204), keeps it, records one entry and announces the key event', async () => {
    const id = await category(`t214f-${stamp}-a`);
    const renameId = await rename(id, `T214F_${stamp}_A`);
    expect((await disable(id, renameId, READER)).statusCode).toBe(403);
    expect((await row(renameId))!.legacy_redirect).toBe(true);

    keyEvents.length = 0;
    const res = await disable(id, renameId);
    expect(res.statusCode, res.body).toBe(204);
    const after = (await row(renameId))!;
    expect(after.legacy_redirect).toBe(false);
    expect(after.legacy_redirect_disabled_at).not.toBeNull();
    const entries = await h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: id, action: 'category.former_spelling.disable' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateBefore).toEqual({ renameId, categoryId: id, oldSlug: `T214F_${stamp}_A`, legacyRedirect: true });
    expect(entries[0]!.stateAfter).toMatchObject({ renameId, legacyRedirect: false, disabledAt: expect.any(String) });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(keyEvents).toContain(id);
  });

  it('404s: CATEGORY_NOT_FOUND for an unknown category; NOT_FOUND for another category\'s row, a disabled row or an unknown id', async () => {
    const id = await category(`t214f-${stamp}-b`);
    const other = await category(`t214f-${stamp}-c`);
    const foreign = await rename(other, `T214F_${stamp}_C`);
    const disabled = await rename(id, `T214F_${stamp}_B`, false);
    const unknownCategory = await disable(randomUUID(), foreign);
    expect([unknownCategory.statusCode, unknownCategory.json().error.code]).toEqual([404, ERROR_CODES.CATEGORY_NOT_FOUND]);
    for (const renameId of [foreign, disabled, randomUUID(), 'not-a-uuid']) {
      const res = await disable(id, renameId);
      expect([res.statusCode, res.json().error.code], renameId).toEqual([404, ERROR_CODES.NOT_FOUND]);
    }
    expect((await row(foreign))!.legacy_redirect).toBe(true);
  });

  it('the route keeps the revert record in the row; undo restores from it, not from the audit entry (review of PR #2719, item 3)', async () => {
    const id = await category(`t214f-${stamp}-d`);
    const renameId = await rename(id, `T214F_${stamp}_D`);
    // The route answers 204 and returns nothing: the pre-state must outlive the request in the row.
    expect((await disable(id, renameId)).statusCode).toBe(204);
    const disabled = (await row(renameId))!;
    expect(disabled.legacy_redirect).toBe(false);
    expect(disabled.legacy_redirect_revert).toEqual({
      recordId: renameId,
      before: { legacyRedirect: true, legacyRedirectDisabledAt: null },
      after: { legacyRedirect: false, legacyRedirectDisabledAt: new Date(disabled.legacy_redirect_disabled_at!).toISOString() },
    });
    await sql(`update "audit_log_entries" set "state_before" = null, "state_after" = null where "object_id" = ? and "action" = 'category.former_spelling.disable'`, [id]);

    // The composed service — the Commands the route runs, through the Command Bus.
    const service = h.container.resolve<CategoryAdminService>('categoryAdminService');
    const asAdmin = <T>(fn: () => Promise<T>) => withSystemScopeActingFor(TEST_ADMIN_ID, 'test: 214 former spelling undo', fn);
    keyEvents.length = 0;
    const undone = await asAdmin(() => service.undoDisableFormerSpelling(id, renameId));
    expect(undone).toMatchObject({ reverted: [renameId], conflicts: [], undoStatus: 'reverted' });
    const restored = (await row(renameId))!;
    expect(restored.legacy_redirect).toBe(true);
    expect(restored.legacy_redirect_disabled_at).toBeNull();
    expect(restored.legacy_redirect_revert).toBeNull();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(keyEvents).toContain(id);
  });

  it('FR-030 — the undo route restores the redirect with catalog:write (200), records one entry and announces the key event', async () => {
    const id = await category(`t214f-${stamp}-u`);
    const renameId = await rename(id, `T214F_${stamp}_U`);
    expect((await disable(id, renameId)).statusCode).toBe(204);
    expect((await undo(id, renameId, READER)).statusCode).toBe(403);
    expect((await row(renameId))!.legacy_redirect).toBe(false);

    keyEvents.length = 0;
    const res = await undo(id, renameId);
    expect(res.statusCode, res.body).toBe(200);
    expect(categoryFormerSpellingUndoResponseSchema.parse(res.json())).toEqual({
      data: { undoStatus: 'reverted', reverted: 1, conflicts: [] },
    });
    const restored = (await row(renameId))!;
    expect(restored.legacy_redirect).toBe(true);
    expect(restored.legacy_redirect_disabled_at).toBeNull();
    expect(restored.legacy_redirect_revert).toBeNull();
    const entries = await h.em().fork().find(AuditLogEntry, { objectType: 'category', objectId: id, action: 'category.former_spelling.disable.undo' });
    expect(entries).toHaveLength(1);
    expect(entries[0]!.stateBefore).toMatchObject({ renameId, categoryId: id, legacyRedirect: false, disabledAt: expect.any(String) });
    expect(entries[0]!.stateAfter).toEqual({ renameId, categoryId: id, legacyRedirect: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(keyEvents).toContain(id);

    // Spent: a second undo has nothing to undo, and records nothing.
    const again = await undo(id, renameId);
    expect([again.statusCode, again.json().error.code]).toEqual([404, ERROR_CODES.NOT_FOUND]);
    expect(await auditCount(id, 'category.former_spelling.disable.undo')).toBe(1);
  });

  it('FR-030 — the url-keys read says which switched-off spelling can be undone, and when it was switched off', async () => {
    const id = await category(`t214f-${stamp}-r`);
    const renameId = await rename(id, `T214F_${stamp}_R`);
    const read = async () =>
      categoryUrlKeysResponseSchema.parse((await h.app.inject({ method: 'GET', url: `${URL}/${id}/url-keys`, ...READER })).json()).data.upgradeRenames[0]!;
    expect(await read()).toMatchObject({ legacyRedirect: true, legacyRedirectDisabledAt: null, legacyRedirectUndoable: false });
    expect((await disable(id, renameId)).statusCode).toBe(204);
    expect(await read()).toMatchObject({ legacyRedirect: false, legacyRedirectDisabledAt: expect.any(String), legacyRedirectUndoable: true });
    expect((await undo(id, renameId)).statusCode).toBe(200);
    expect(await read()).toMatchObject({ legacyRedirect: true, legacyRedirectDisabledAt: null, legacyRedirectUndoable: false });
  });

  it('FR-030 — the undo route answers 404 NOT_FOUND when there is nothing to undo, and writes nothing', async () => {
    const id = await category(`t214f-${stamp}-n`);
    const other = await category(`t214f-${stamp}-o`);
    const active = await rename(id, `T214F_${stamp}_N`);
    // Switched off by the upgrade itself, with no disable to undo.
    const upgradeOff = await rename(id, `T214F_${stamp}_M`, false);
    const foreign = await rename(other, `T214F_${stamp}_O`);
    expect((await disable(other, foreign)).statusCode).toBe(204);
    for (const renameId of [active, upgradeOff, foreign, randomUUID(), 'not-a-uuid']) {
      const res = await undo(id, renameId);
      expect([res.statusCode, res.json().error.code], renameId).toEqual([404, ERROR_CODES.NOT_FOUND]);
    }
    const unknownCategory = await undo(randomUUID(), foreign);
    expect([unknownCategory.statusCode, unknownCategory.json().error.code]).toEqual([404, ERROR_CODES.NOT_FOUND]);
    expect((await row(active))!.legacy_redirect).toBe(true);
    expect((await row(upgradeOff))!.legacy_redirect).toBe(false);
    expect((await row(foreign))!.legacy_redirect).toBe(false);
    expect(await auditCount(id, 'category.former_spelling.disable.undo')).toBe(0);
    expect(await auditCount(other, 'category.former_spelling.disable.undo')).toBe(0);
  });

  it('FR-030 — the undo route answers 409 VERSION_CONFLICT for a row changed since the disable, and writes nothing', async () => {
    const id = await category(`t214f-${stamp}-x`);
    const renameId = await rename(id, `T214F_${stamp}_X`);
    expect((await disable(id, renameId)).statusCode).toBe(204);
    await sql(`update "category_upgrade_slug_renames" set "legacy_redirect_disabled_at" = '2030-01-01T00:00:00Z' where "id" = ?`, [renameId]);
    const res = await undo(id, renameId);
    expect([res.statusCode, res.json().error.code]).toEqual([409, ERROR_CODES.VERSION_CONFLICT]);
    const kept = (await row(renameId))!;
    expect(kept.legacy_redirect).toBe(false);
    expect(kept.legacy_redirect_revert).not.toBeNull();
    expect(await auditCount(id, 'category.former_spelling.disable.undo')).toBe(0);
  });

  it('no route creates or edits a record row', async () => {
    const id = await category(`t214f-${stamp}-e`);
    const renameId = await rename(id, `T214F_${stamp}_E`);
    for (const [method, url] of [
      ['POST', `${URL}/${id}/former-spellings`],
      ['PATCH', `${URL}/${id}/former-spellings/${renameId}`],
      ['PUT', `${URL}/${id}/former-spellings/${renameId}`],
      ['DELETE', `${URL}/${id}/former-spellings/${renameId}`],
    ] as const) {
      const res = await h.app.inject({ method, url, ...ADMIN, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(404);
    }
  });
});
