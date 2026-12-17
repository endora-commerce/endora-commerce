import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { SALES_CHANNEL_AUDIT_ACTIONS } from '@endora-commerce/contracts';
import { AuditLogEntry, SalesChannel } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — a sales channel's deactivation, activation and deletion are
 * Commands (Constitution XIII). Over HTTP: each write leaves exactly one
 * `sales_channel.lifecycle.changed` entry naming the operator, a repeated
 * deactivation records nothing, and a refused delete records nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CODE = 'c2474-lifecycle';

describe('sales channel lifecycle writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  beforeEach(async () => {
    // This file's own channel only. Nothing shared is wiped: every assertion
    // below reads entries by the id of the channel this test created.
    await h.em().fork().nativeDelete(SalesChannel, { code: CODE });
    await h.salesChannels.cache.invalidateAll();
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, {
      action: SALES_CHANNEL_AUDIT_ACTIONS.LIFECYCLE_CHANGED,
      objectType: 'sales_channel',
      objectId,
    });
  }

  function post(path: string) {
    return h.app.inject({ method: 'POST', url: `/api/v1/admin/sales-channels/${CODE}/${path}`, cookies: ADMIN });
  }

  it('deactivate, activate and delete each record one entry naming the operator', async () => {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/sales-channels',
      cookies: ADMIN,
      payload: {
        code: CODE,
        name: { 'en-US': 'Lifecycle' },
        languages: ['en-US'],
        defaultLanguage: 'en-US',
        currencies: ['PLN'],
        defaultCurrency: 'PLN',
      },
    });
    expect(created.statusCode).toBe(201);
    const id = (created.json() as { id: string }).id;

    expect((await post('deactivate')).statusCode).toBe(200);
    // Already inactive: a no-op success, and no entry.
    expect((await post('deactivate')).statusCode).toBe(200);
    expect((await post('activate')).statusCode).toBe(200);
    const removed = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/sales-channels/${CODE}`,
      cookies: ADMIN,
    });
    expect(removed.statusCode).toBe(204);

    const rows = await entries(id);
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(row.stateBefore ?? null).toBeNull();
    }
    expect(rows.map((r) => r.stateAfter).sort((a, b) => String(a?.['action']).localeCompare(String(b?.['action'])))).toEqual([
      { action: 'activated', channelCode: CODE },
      { action: 'deactivated', channelCode: CODE },
      { action: 'deleted', channelCode: CODE, rebindCount: 0 },
    ]);
    expect(await h.em().fork().count(SalesChannel, { id })).toBe(0);
  });

  it('a refused delete of the system default records nothing', async () => {
    const def = await h.em().fork().findOneOrFail(SalesChannel, { systemDefault: true });
    const before = (await entries(def.id)).length;

    const refused = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/sales-channels/${def.code}`,
      cookies: ADMIN,
    });
    expect(refused.statusCode).toBe(422);

    expect(await entries(def.id)).toHaveLength(before);
    expect(await h.em().fork().count(SalesChannel, { id: def.id })).toBe(1);
  });
});
