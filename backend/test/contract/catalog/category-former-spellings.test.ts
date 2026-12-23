import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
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
