import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { GaCustomEvent } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the GA custom event writes are the
 * `google_analytics.custom_event.created`, `.updated` and `.deleted` Commands
 * (Constitution XIII). Over HTTP: each write leaves exactly one audit-log
 * entry, naming the operator, and a refused write changes nothing and records
 * nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/google-analytics/custom-events';
const OBJECT_TYPE = 'ga_custom_event';

describe('GA custom event writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own events only. Nothing shared is wiped: every assertion
  // below reads audit entries by the id of an event this test created.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) await h.em().fork().nativeDelete(GaCustomEvent, { id: { $in: created } });
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType: OBJECT_TYPE, objectId });
  }

  async function create(eventName: string): Promise<{ id: string; version: number }> {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: ADMIN,
      payload: { eventName, triggerAction: 'add_to_cart', enabled: true, fields: [] },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as { id: string; version: number };
    created.push(data.id);
    return data;
  }

  it('a create, a change and a removal each record one entry naming the operator', async () => {
    const event = await create('c2474_ga_write');

    const changed = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${event.id}`,
      cookies: ADMIN,
      payload: { enabled: false, version: event.version },
    });
    expect(changed.statusCode).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: `${URL}/${event.id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries(event.id);
    expect(rows.map((r) => r.action).sort()).toEqual([
      'google_analytics.custom_event.created',
      'google_analytics.custom_event.deleted',
      'google_analytics.custom_event.updated',
    ]);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (suffix: string) => {
      const row = rows.find((r) => r.action === `google_analytics.custom_event.${suffix}`);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('created')).toMatchObject({
      stateBefore: null,
      stateAfter: { eventName: 'c2474_ga_write', triggerAction: 'add_to_cart' },
    });
    expect(byAction('updated')).toMatchObject({
      stateBefore: { eventName: 'c2474_ga_write', triggerAction: 'add_to_cart', enabled: true },
      stateAfter: { eventName: 'c2474_ga_write', triggerAction: 'add_to_cart', enabled: false },
    });
    expect(byAction('deleted')).toMatchObject({
      stateBefore: { eventName: 'c2474_ga_write', triggerAction: 'add_to_cart' },
      stateAfter: null,
    });
    expect(await h.em().fork().count(GaCustomEvent, { id: event.id })).toBe(0);
  });

  it('a stale-version change is refused, leaves the event unchanged and records nothing', async () => {
    const event = await create('c2474_ga_stale');

    const refused = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${event.id}`,
      cookies: ADMIN,
      payload: { enabled: false, version: event.version + 5 },
    });
    expect(refused.statusCode).toBe(409);

    const row = await h.em().fork().findOneOrFail(GaCustomEvent, { id: event.id });
    expect(row).toMatchObject({ enabled: true, version: event.version });
    expect((await entries(event.id)).map((r) => r.action)).toEqual(['google_analytics.custom_event.created']);
  });
});
