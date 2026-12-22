import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  urlRedirectBulkResponseSchema,
  urlRedirectOperationListResponseSchema,
  urlRedirectOperationUndoResponseSchema,
  type AddressClass,
  type UrlAddressSource,
} from '@endora-commerce/contracts';
import { AuditLogEntry, hashPassword, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { AdminUser } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * `specs/213-url-redirects/` T119 (owner ruling OD-1; `contracts/admin-api.md` §2a) — the bulk
 * deletions and their undo over HTTP:
 *
 * - `GET /operations` under `url_redirects:read`: newest first, a cursor, rows past their expiry
 *   hidden, and never a revert state in any row;
 * - `POST /operations/:id/undo` under `url_redirects:write`, refused with `401`/`403` before anything
 *   is read; its answer and its conflicts as the schemas state them — a conflict names a rule by its
 *   source only, never a target label, whatever the caller may see;
 * - `POST /rules/bulk` answers the operation a delete recorded, and `null` for enable and disable;
 * - the bulk delete and the undo are recorded under the operation's id.
 *
 * No permission code is added: `permission-inventory.test.ts` stays green as it is.
 */

/** `stub-settings-viewer-session` — given `url_redirects:read` and nothing else below. */
const READER_ID = '00000000-0000-4000-8000-0000000000d1';
const ADMIN = { b2b_session: 'stub-admin-session' };
const READER = { b2b_session: 'stub-settings-viewer-session' };
const BASE = '/api/v1/admin/url-redirects';
const TEST_ENTITY_TYPE = 'url_redirects_undo_page';
const HIDDEN_ENTITY = randomUUID();

describe('url_redirects bulk deletions API (213 T119, OD-1)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  const tag = randomUUID().slice(0, 8);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
    const role = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/admin-roles/url_redirects_undo_reader',
      cookies: ADMIN,
      payload: { code: 'url_redirects_undo_reader', name: 'URL redirects undo reader', permissions: ['url_redirects:read'] },
    });
    expect(role.statusCode, role.body).toBe(200);
    const roleId = (role.json() as { data: { id: string } }).data.id;
    const em = h.em();
    const reader = await em.findOne(AdminUser, { id: READER_ID });
    if (reader === null) {
      em.create(AdminUser, {
        id: READER_ID,
        email: 'url-redirects-undo-reader@example.com',
        passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
        firstName: 'Redirects',
        lastName: 'Reader',
        adminRoleId: roleId,
        status: 'active',
      });
    } else {
      reader.adminRoleId = roleId;
    }
    await em.flush();

    // An entity nobody may see: a conflict over a rule pointing at it still names the rule by its source only.
    const source: UrlAddressSource = {
      entityType: TEST_ENTITY_TYPE,
      changeEvents: [],
      tracksMoves: false,
      compileAddresses: async (_channel, ids) => new Map(ids.map((id) => [id, { visibility: 'public' as const, paths: new Map([['en', `/page-${id.slice(0, 8)}`]]) }])),
      visibleAddress: async () => null,
      classifyPaths: async () => new Map<string, AddressClass>(),
      resolveKeys: async () => new Map(),
      visibleToAdmin: async (ids) => new Set(ids.filter((id) => id !== HIDDEN_ENTITY)),
      missing: async () => new Set(),
      formerAddresses: async () => ({ items: [], next: null }),
      labels: async (ids) => new Map(ids.map((id) => [id, `Label ${id}`])),
    };
    h.container.resolve<{ register(s: UrlAddressSource, m: string): void }>('urlAddressSourceRegistry').register(source, 'catalog');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const create = async (source: string, target: Record<string, unknown> = { kind: 'path', path: `/to-${tag}` }): Promise<string> => {
    const res = await h.app.inject({
      method: 'POST',
      url: `${BASE}/rules`,
      cookies: ADMIN,
      payload: { salesChannelId: channelId, languageCode: null, matchType: 'exact', source, target },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };

  const bulk = (ids: string[], action: 'enable' | 'disable' | 'delete') =>
    h.app.inject({ method: 'POST', url: `${BASE}/rules/bulk`, cookies: ADMIN, payload: { ids, action } });

  const deleteInBulk = async (ids: string[]): Promise<string> => {
    const res = await bulk(ids, 'delete');
    expect(res.statusCode, res.body).toBe(200);
    const data = urlRedirectBulkResponseSchema.parse(res.json().data);
    expect(data.affected).toBe(ids.length);
    expect(data.operationId).not.toBeNull();
    return data.operationId as string;
  };

  it('refuses an anonymous caller with 401, and a reader\'s undo with 403, before reading anything', async () => {
    const anonymousList = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=junk` });
    expect(anonymousList.statusCode).toBe(401);
    const anonymousUndo = await h.app.inject({ method: 'POST', url: `${BASE}/operations/not-a-uuid/undo`, payload: { junk: true } });
    expect(anonymousUndo.statusCode).toBe(401);
    const readerUndo = await h.app.inject({ method: 'POST', url: `${BASE}/operations/not-a-uuid/undo`, cookies: READER, payload: { junk: true } });
    expect(readerUndo.statusCode).toBe(403);
    const readerList = await h.app.inject({ method: 'GET', url: `${BASE}/operations`, cookies: READER });
    expect(readerList.statusCode, readerList.body).toBe(200);
  });

  it('answers the operation a bulk delete recorded, and null for enable and disable', async () => {
    const id = await create(`/bulk-answer-${tag}`);
    const disabled = await bulk([id], 'disable');
    expect(urlRedirectBulkResponseSchema.parse(disabled.json().data)).toEqual({ affected: 1, operationId: null });
    const enabled = await bulk([id], 'enable');
    expect(urlRedirectBulkResponseSchema.parse(enabled.json().data)).toEqual({ affected: 1, operationId: null });
    const operationId = await deleteInBulk([id]);
    const entry = await h.em().fork().findOne(AuditLogEntry, { action: 'url_redirect.bulk_update', objectId: operationId });
    expect(entry).not.toBeNull();
  });

  it('lists the bulk deletions newest first, behind a cursor, without a revert state and without expired rows', async () => {
    const first = await deleteInBulk([await create(`/list-1-${tag}`)]);
    const second = await deleteInBulk([await create(`/list-2-${tag}`), await create(`/list-3-${tag}`)]);
    const expired = await deleteInBulk([await create(`/list-4-${tag}`)]);
    await h.em().getConnection().execute(`update url_redirect_operations set expires_at = now() - interval '1 minute' where id = ?`, [expired]);

    const page = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=200`, cookies: READER });
    expect(page.statusCode, page.body).toBe(200);
    expect(page.body).not.toMatch(/revert_?[sS]tate/);
    const listed = urlRedirectOperationListResponseSchema.parse(page.json());
    const ids = listed.data.map((row) => row.id);
    expect(ids).not.toContain(expired);
    expect(ids.indexOf(second)).toBeLessThan(ids.indexOf(first));
    expect(listed.data.find((row) => row.id === second)).toMatchObject({
      kind: 'bulk_delete',
      ruleCount: 2,
      requestedByAdminUserId: expect.any(String),
      undoStatus: 'none',
      undoneAt: null,
      lastConflicts: null,
    });
    const created = listed.data.map((row) => Date.parse(row.createdAt));
    expect(created).toEqual([...created].sort((a, b) => b - a));

    const one = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=1`, cookies: READER });
    const firstPage = urlRedirectOperationListResponseSchema.parse(one.json());
    expect(firstPage.data).toHaveLength(1);
    expect(firstPage.nextCursor).not.toBeNull();
    const two = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=1&cursor=${encodeURIComponent(firstPage.nextCursor as string)}`, cookies: READER });
    const secondPage = urlRedirectOperationListResponseSchema.parse(two.json());
    expect(secondPage.data[0]?.id).not.toBe(firstPage.data[0]?.id);
    expect(Date.parse(secondPage.data[0]?.createdAt as string)).toBeLessThanOrEqual(Date.parse(firstPage.data[0]?.createdAt as string));
  });

  it('undoes a bulk delete, records it under the operation\'s id and refuses a second undo', async () => {
    const ids = [await create(`/undo-1-${tag}`), await create(`/undo-2-${tag}`)];
    const operationId = await deleteInBulk(ids);
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect(urlRedirectOperationUndoResponseSchema.parse(res.json().data)).toEqual({ operationId, undoStatus: 'reverted', restored: 2, conflicts: [] });
    for (const id of ids) {
      const rule = await h.app.inject({ method: 'GET', url: `${BASE}/rules/${id}`, cookies: ADMIN });
      expect(rule.statusCode, rule.body).toBe(200);
      expect(rule.json().data).toMatchObject({ id, version: 2 });
    }
    const entries = await h.em().fork().find(AuditLogEntry, { action: 'url_redirect.operation.undo', objectId: operationId });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ objectType: 'url_redirect_operation' });

    const again = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: ADMIN });
    expect(again.statusCode).toBe(409);
    expect(again.json().error.code).toBe('URL_REDIRECT_OPERATION_ALREADY_UNDONE');
  });

  it('answers 404 URL_REDIRECT_OPERATION_NOT_FOUND for an unknown or malformed id', async () => {
    for (const id of [randomUUID(), 'not-a-uuid']) {
      const res = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${id}/undo`, cookies: ADMIN });
      expect(res.statusCode, id).toBe(404);
      expect(res.json().error.code).toBe('URL_REDIRECT_OPERATION_NOT_FOUND');
    }
  });

  it('names a conflicting rule by its source only — no target label, though its entity is hidden', async () => {
    const hidden = await create(`/Hidden-${tag}`, { kind: 'entity', entityType: TEST_ENTITY_TYPE, entityId: HIDDEN_ENTITY });
    const fine = await create(`/fine-${tag}`);
    const operationId = await deleteInBulk([hidden, fine]);
    const holder = await create(`/Hidden-${tag}`);
    const res = await h.app.inject({ method: 'POST', url: `${BASE}/operations/${operationId}/undo`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const answer = urlRedirectOperationUndoResponseSchema.parse(res.json().data);
    expect(answer).toMatchObject({ undoStatus: 'partially_reverted', restored: 1 });
    expect(res.json().data.conflicts).toEqual([{ ruleId: hidden, sourceDisplay: `/Hidden-${tag}`, reason: 'source_taken', details: { ruleId: holder } }]);
    expect(res.body).not.toContain('Label ');
    expect(res.body).not.toContain(HIDDEN_ENTITY);

    const listed = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=200`, cookies: READER });
    const row = urlRedirectOperationListResponseSchema.parse(listed.json()).data.find((entry) => entry.id === operationId);
    expect(row).toMatchObject({ undoStatus: 'partially_reverted', lastConflicts: [{ ruleId: hidden, sourceDisplay: `/Hidden-${tag}`, reason: 'source_taken' }] });
    expect(listed.body).not.toContain(HIDDEN_ENTITY);
  });

  it('names the administrator who deleted, and still names one deleted since', async () => {
    // 213 T160: the name beside the id, read through admin_users' port, deleted administrators included.
    const ruleId = await create(`/named-${tag}`);
    const deleted = await bulk([ruleId], 'delete');
    expect(deleted.statusCode, deleted.body).toBe(200);
    const operationId = urlRedirectBulkResponseSchema.parse(deleted.json().data).operationId as string;
    const rowOf = async (): Promise<{ requestedByAdminUserId: string | null; requestedByName: string | null }> => {
      const listed = await h.app.inject({ method: 'GET', url: `${BASE}/operations?limit=200`, cookies: READER });
      expect(listed.statusCode, listed.body).toBe(200);
      const row = urlRedirectOperationListResponseSchema.parse(listed.json()).data.find((entry) => entry.id === operationId);
      expect(row).toBeDefined();
      return row as { requestedByAdminUserId: string | null; requestedByName: string | null };
    };

    const own = await rowOf();
    expect(own.requestedByAdminUserId).not.toBeNull();
    const actor = await h.em().fork().findOneOrFail(AdminUser, { id: own.requestedByAdminUserId as string });
    const full = `${actor.firstName ?? ''} ${actor.lastName ?? ''}`.trim();
    expect(own.requestedByName).toBe(full.length > 0 ? full : actor.email);

    // The service answer carries the name; the bulk delete's Command result and audit state carry ids only.
    const recorded = JSON.stringify([
      deleted.json().data,
      (await h.em().fork().find(AuditLogEntry, { objectId: { $in: [operationId, ruleId] } })).map((entry) => [entry.stateBefore ?? null, entry.stateAfter ?? null]),
    ]);
    expect(recorded).toContain(operationId);
    for (const value of [full, actor.email].filter((v) => v.length > 0)) expect(recorded).not.toContain(value);

    // Another administrator, deleted after the bulk delete: still named.
    const departedId = randomUUID();
    const em = h.em();
    em.create(AdminUser, {
      id: departedId,
      email: `url-redirects-departed-${tag}@example.com`,
      passwordHash: await hashPassword(STUB_CUSTOMER_PASSWORD),
      firstName: 'Departed',
      lastName: `Admin ${tag}`,
      adminRoleId: null,
      status: 'active',
    });
    await em.flush();
    const sql = (text: string, params: unknown[]) => h.em().getConnection().execute(text, params);
    await sql(`update url_redirect_operations set requested_by_admin_user_id = ? where id = ?`, [departedId, operationId]);
    await sql(`update admin_users set deleted_at = now() where id = ?`, [departedId]);
    expect(await rowOf()).toEqual(expect.objectContaining({ requestedByAdminUserId: departedId, requestedByName: `Departed Admin ${tag}` }));

    // An id admin_users does not know keeps the id and answers no name.
    const unknown = randomUUID();
    await sql(`update url_redirect_operations set requested_by_admin_user_id = ? where id = ?`, [unknown, operationId]);
    expect(await rowOf()).toEqual(expect.objectContaining({ requestedByAdminUserId: unknown, requestedByName: null }));
  });
});
