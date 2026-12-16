import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { Currency } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the currency writes are Commands (Constitution XIII), on both
 * admin surfaces: `/api/v1/admin/currencies/*` (this module's) and
 * `/api/v1/admin/dictionary/currencies/*` (`dictionaries`', over
 * `currencyAdminPort`). Over HTTP: each write leaves exactly one audit-log
 * entry, naming the operator, and — the operator being an admin user — the
 * request's address and user agent (`specs/conventions/audit-state.md` §7). A
 * refused write records nothing.
 *
 * The default promotion is not exercised here: exactly one currency is the
 * default for the whole platform, and this file does not move it under the
 * other files of the run. `test/integration/currencies/currency-writes-command.test.ts`
 * promotes one inside a rolled-back transaction instead.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CODES = ['XQA', 'XQB', 'XQC', 'XQD'];

describe('currency writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await h.em().fork().nativeDelete(Currency, { code: { $in: CODES } });
    await teardownBackendServer(h);
  });

  let startedAt: Date;

  beforeEach(async () => {
    // This file's own codes only. Nothing shared is wiped: every assertion
    // below reads audit entries by the code of a currency this test created,
    // written since the test started.
    await h.em().fork().nativeDelete(Currency, { code: { $in: CODES } });
    startedAt = new Date(Date.now() - 1000);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h
      .em()
      .fork()
      .find(
        AuditLogEntry,
        { objectType: 'currency', objectId, actedAt: { $gte: startedAt } },
        { orderBy: { actedAt: 'asc', id: 'asc' } },
      );
  }

  function expectOperator(row: AuditLogEntry | undefined): void {
    expect(row?.actorAdminUserId ?? null).toBe(TEST_ADMIN_ID);
    expect(row?.ipAddress ?? null).not.toBeNull();
    expect(row?.userAgent ?? null).not.toBeNull();
  }

  it('a create, an update and a removal through the dictionary surface each record one entry naming the operator', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/dictionary/currencies',
      cookies: ADMIN,
      payload: { code: 'XQA', label: 'Probe A', symbol: 'A', decimalPlaces: 2 },
    });
    expect(created.statusCode).toBe(201);

    const updated = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/dictionary/currencies/XQA',
      cookies: ADMIN,
      payload: { label: 'Probe A renamed', decimalPlaces: 3 },
    });
    expect(updated.statusCode).toBe(200);

    const removed = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/admin/dictionary/currencies/XQA',
      cookies: ADMIN,
    });
    expect(removed.statusCode).toBe(204);

    const rows = await entries('XQA');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['currency.create', null, { label: 'Probe A' }],
      ['currency.update', null, { label: 'Probe A renamed', isActive: true }],
      ['currency.delete', { label: 'Probe A renamed' }, null],
    ]);
    for (const row of rows) expectOperator(row);
    expect(await h.em().fork().count(Currency, { code: 'XQA' })).toBe(0);
  });

  it('an upsert and a removal through the currencies surface each record one entry naming the operator', async () => {
    const createdByUpsert = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/currencies/XQB',
      cookies: ADMIN,
      payload: { label: 'Probe B', symbol: 'B' },
    });
    expect(createdByUpsert.statusCode).toBe(200);

    const changedByUpsert = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/currencies/XQB',
      cookies: ADMIN,
      payload: { label: 'Probe B changed', symbol: 'B', sortOrder: 7 },
    });
    expect(changedByUpsert.statusCode).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: '/api/v1/admin/currencies/XQB', cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries('XQB');
    expect(rows.map((r) => [r.action, r.stateBefore ?? null, r.stateAfter ?? null])).toEqual([
      ['currency.upsert', null, { label: 'Probe B' }],
      ['currency.upsert', null, { label: 'Probe B changed' }],
      ['currency.delete', { label: 'Probe B changed' }, null],
    ]);
    for (const row of rows) expectOperator(row);
  });

  it('a refused create and a removal of an absent code record nothing', async () => {
    const first = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/dictionary/currencies',
      cookies: ADMIN,
      payload: { code: 'XQC', label: 'Probe C', symbol: 'C', decimalPlaces: 2 },
    });
    expect(first.statusCode).toBe(201);

    const again = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/dictionary/currencies',
      cookies: ADMIN,
      payload: { code: 'XQC', label: 'Probe C again', symbol: 'C', decimalPlaces: 2 },
    });
    expect(again.statusCode).toBe(409);

    const absent = await h.app.inject({ method: 'DELETE', url: '/api/v1/admin/currencies/XQD', cookies: ADMIN });
    expect(absent.statusCode).toBe(204);

    expect((await entries('XQC')).map((r) => r.action)).toEqual(['currency.create']);
    expect(await entries('XQD')).toEqual([]);
  });
});
