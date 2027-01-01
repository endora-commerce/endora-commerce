import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { MetaCustomEventMapping } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the Meta custom event mapping writes are the
 * `meta_ads.custom_event.created`, `.updated` and `.deleted` Commands
 * (Constitution XIII). Over HTTP: each write leaves exactly one audit-log
 * entry, naming the operator, and a refused write changes nothing and records
 * nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/meta-ads/custom-events';
const OBJECT_TYPE = 'meta_custom_event_mapping';

describe('Meta custom event mapping writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own mappings only. Nothing shared is wiped: every assertion
  // below reads audit entries by the id of a mapping this test created.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) {
      await h.em().fork().nativeDelete(MetaCustomEventMapping, { id: { $in: created } });
    }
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
      payload: { triggerAction: 'add_to_cart', eventName, enabled: true },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as { id: string; version: number };
    created.push(data.id);
    return data;
  }

  it('a create, a change and a removal each record one entry naming the operator', async () => {
    const mapping = await create('C2474MetaWrite');

    const changed = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${mapping.id}`,
      cookies: ADMIN,
      payload: { enabled: false, version: mapping.version },
    });
    expect(changed.statusCode).toBe(200);

    const removed = await h.app.inject({ method: 'DELETE', url: `${URL}/${mapping.id}`, cookies: ADMIN });
    expect(removed.statusCode).toBe(204);

    const rows = await entries(mapping.id);
    expect(rows.map((r) => r.action).sort()).toEqual([
      'meta_ads.custom_event.created',
      'meta_ads.custom_event.deleted',
      'meta_ads.custom_event.updated',
    ]);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (suffix: string) => {
      const row = rows.find((r) => r.action === `meta_ads.custom_event.${suffix}`);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('created')).toMatchObject({
      stateBefore: null,
      stateAfter: { triggerAction: 'add_to_cart', eventName: 'C2474MetaWrite' },
    });
    expect(byAction('updated')).toMatchObject({
      stateBefore: { triggerAction: 'add_to_cart', eventName: 'C2474MetaWrite', enabled: true },
      stateAfter: { triggerAction: 'add_to_cart', eventName: 'C2474MetaWrite', enabled: false },
    });
    expect(byAction('deleted')).toMatchObject({
      stateBefore: { triggerAction: 'add_to_cart', eventName: 'C2474MetaWrite' },
      stateAfter: null,
    });
    expect(await h.em().fork().count(MetaCustomEventMapping, { id: mapping.id })).toBe(0);
  });

  it('a stale-version change is refused, leaves the mapping unchanged and records nothing', async () => {
    const mapping = await create('C2474MetaStale');

    const refused = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${mapping.id}`,
      cookies: ADMIN,
      payload: { enabled: false, version: mapping.version + 5 },
    });
    expect(refused.statusCode).toBe(409);

    const row = await h.em().fork().findOneOrFail(MetaCustomEventMapping, { id: mapping.id });
    expect(row).toMatchObject({ enabled: true, version: mapping.version });
    expect((await entries(mapping.id)).map((r) => r.action)).toEqual(['meta_ads.custom_event.created']);
  });
});
