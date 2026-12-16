import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterEach, afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Language } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the language writes are `language.*` Commands (Constitution
 * XIII). Over HTTP, through both admin surfaces that write the table — the
 * dictionary screen (`/api/v1/admin/dictionary/languages*`) and the legacy
 * `PUT /api/v1/admin/languages/:code` — each write leaves exactly one audit-log
 * entry about the language it wrote, naming the operator, with the request's
 * IP address and user agent (`specs/conventions/audit-state.md` §7), and a
 * refused write records nothing.
 *
 * Every code here is this file's own; the original default language is put
 * back after each case, and entries are read only from the moment the case
 * started, so nothing shared is wiped.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const USER_AGENT = 'language-writes-command-test';
const CODES = ['xq-XQ', 'xr-XR', 'xs-XS'];

describe('language writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  let originalDefaultCode: string;
  let startedAt: Date;

  beforeAll(async () => {
    h = await setupBackendServer();
    const def = await h.em().fork().findOne(Language, { isDefault: true });
    if (!def) throw new Error('precondition: no default language seeded');
    originalDefaultCode = def.code;
  });

  beforeEach(() => {
    startedAt = new Date();
  });

  afterEach(async () => {
    const conn = h.em().getConnection();
    await conn.execute('update languages set is_default = false where code in (?)', [CODES]);
    await conn.execute('update languages set is_default = true where code = ?', [originalDefaultCode]);
    await h.em().fork().nativeDelete(Language, { code: { $in: CODES } });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(
      AuditLogEntry,
      { objectType: 'language', objectId, actedAt: { $gte: startedAt } },
      { orderBy: { actedAt: 'asc' } },
    );
  }

  function call(method: 'POST' | 'PUT' | 'DELETE', url: string, payload?: Record<string, unknown>) {
    return h.app.inject({
      method,
      url,
      cookies: ADMIN,
      headers: { 'user-agent': USER_AGENT },
      ...(payload ? { payload } : {}),
    });
  }

  function expectOperatorEntry(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).toBe(USER_AGENT);
  }

  it('the legacy upsert records one `language.upsert` entry per write, naming the operator', async () => {
    const created = await call('PUT', '/api/v1/admin/languages/xq-XQ', { label: 'Probe Q' });
    expect(created.statusCode).toBe(200);
    const changed = await call('PUT', '/api/v1/admin/languages/xq-XQ', { label: 'Probe Q2', sortOrder: 7 });
    expect(changed.statusCode).toBe(200);

    const rows = await entries('xq-XQ');
    expect(rows.map((r) => r.action)).toEqual(['language.upsert', 'language.upsert']);
    expect(rows.map((r) => r.stateBefore ?? null)).toEqual([null, null]);
    expect(rows.map((r) => r.stateAfter)).toEqual([{ label: 'Probe Q' }, { label: 'Probe Q2' }]);
    for (const row of rows) expectOperatorEntry(row);
  });

  it('a create, an update and a delete on the dictionary screen each record one entry', async () => {
    const created = await call('POST', '/api/v1/admin/dictionary/languages', {
      code: 'xr-XR',
      label: 'Probe R',
      nativeLabel: 'Probe R native',
    });
    expect(created.statusCode).toBe(201);
    const updated = await call('PUT', '/api/v1/admin/dictionary/languages/xr-XR', {
      label: 'Probe R2',
      isActive: false,
    });
    expect(updated.statusCode).toBe(200);
    const removed = await call('DELETE', '/api/v1/admin/dictionary/languages/xr-XR');
    expect(removed.statusCode).toBe(204);

    const rows = await entries('xr-XR');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['language.create', null, { label: 'Probe R' }],
      ['language.update', null, { label: 'Probe R2', isActive: false }],
      ['language.delete', { label: 'Probe R2' }, null],
    ]);
    for (const row of rows) expectOperatorEntry(row);
    expect(await h.em().fork().count(Language, { code: 'xr-XR' })).toBe(0);
  });

  it('a new default records one `language.set_default` entry about it, and none about the language it replaced', async () => {
    expect((await call('PUT', '/api/v1/admin/languages/xs-XS', { label: 'Probe S' })).statusCode).toBe(200);
    startedAt = new Date();

    const promoted = await call('POST', '/api/v1/admin/dictionary/languages/xs-XS/default');
    expect(promoted.statusCode).toBe(200);
    expect(promoted.json().data.isDefault).toBe(true);

    const defaults = await h.em().fork().find(Language, { isDefault: true });
    expect(defaults.map((l) => l.code)).toEqual(['xs-XS']);

    const rows = await entries('xs-XS');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['language.set_default', null, { isDefault: true }],
    ]);
    expectOperatorEntry(rows[0]);
    expect(await entries(originalDefaultCode)).toEqual([]);
  });

  it('a refused write changes nothing and records nothing', async () => {
    const refusedRemove = await call('DELETE', `/api/v1/admin/languages/${originalDefaultCode}`);
    expect(refusedRemove.statusCode).toBe(409);
    const refusedDeactivate = await call('PUT', `/api/v1/admin/dictionary/languages/${originalDefaultCode}`, {
      isActive: false,
    });
    expect(refusedDeactivate.statusCode).toBe(409);

    expect(await h.em().fork().count(Language, { code: originalDefaultCode, isDefault: true, isActive: true })).toBe(1);
    expect(await entries(originalDefaultCode)).toEqual([]);
  });
});
