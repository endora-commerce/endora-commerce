import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Tax } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the tax rule writes are the `tax.upsert` and `tax.delete`
 * Commands (Constitution XIII). Over HTTP: each write leaves exactly one
 * audit-log entry, naming the operator, and a refused write changes nothing —
 * neither the rule it was about nor the default rule it would have replaced.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CODES = ['c2474_std', 'c2474_gone', 'c2474_default', 'c2474_next'];

describe('tax rule writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    // This file's own rules only. Nothing shared is wiped: every assertion
    // below reads audit entries by the id of a rule this test created, or
    // counts across the write it is about.
    await h.em().fork().nativeDelete(Tax, { code: { $in: CODES } });
  });

  async function entries(action: string, objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { action, objectType: 'tax', objectId });
  }

  function put(code: string, body: Record<string, unknown>) {
    return h.app.inject({ method: 'PUT', url: `/api/v1/admin/taxes/${code}`, cookies: ADMIN, payload: { code, ...body } });
  }

  it('a create and a change each record one `tax.upsert` entry naming the operator', async () => {
    const created = await put('c2474_std', { name: 'Standard', rate: 0.23 });
    expect(created.statusCode).toBe(200);
    const id = created.json().data.id as string;

    const changed = await put('c2474_std', { name: 'Standard', rate: 0.08 });
    expect(changed.statusCode).toBe(200);
    expect(changed.json().data.id).toBe(id);

    const rows = await entries('tax.upsert', id);
    expect(rows).toHaveLength(2);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    expect(rows.map((r) => r.stateAfter).sort((a, b) => String(a?.['rate']).localeCompare(String(b?.['rate'])))).toEqual([
      { code: 'c2474_std', rate: '0.08' },
      { code: 'c2474_std', rate: '0.23' },
    ]);
  });

  it('a removal records one `tax.delete` entry naming the operator', async () => {
    const created = await put('c2474_gone', { name: 'Gone', rate: 0.05 });
    const id = created.json().data.id as string;

    const removed = await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/taxes/${id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries('tax.delete', id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      stateBefore: { code: 'c2474_gone' },
    });
    expect(await h.em().fork().count(Tax, { id })).toBe(0);
  });

  it('a refused default rule leaves the previous default rule the default, and records nothing', async () => {
    const previous = await put('c2474_default', { name: 'Default', rate: 0.23, isDefault: true });
    expect(previous.statusCode).toBe(200);

    const entriesBefore = await h.em().fork().count(AuditLogEntry, { objectType: 'tax' });
    const refused = await put('c2474_next', { name: 'Next', rate: 0.2, isDefault: true, country: 'ZZ' });
    expect(refused.statusCode).toBe(409);
    expect(refused.json().error.code).toMatch(/^DICTIONARY_/);

    const defaults = await h.em().fork().find(Tax, { isDefault: true });
    expect(defaults.map((t) => t.code)).toEqual(['c2474_default']);
    expect(await h.em().fork().count(Tax, { code: 'c2474_next' })).toBe(0);
    expect(await h.em().fork().count(AuditLogEntry, { objectType: 'tax' })).toBe(entriesBefore);
  });
});
