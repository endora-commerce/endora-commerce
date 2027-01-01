import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { LinkedInConversionMapping } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — the LinkedIn conversion mapping writes are the
 * `linkedin_ads.conversion_mapping.created`, `.updated` and `.deleted`
 * Commands (Constitution XIII). Over HTTP: each write leaves exactly one
 * audit-log entry, naming the operator, and a refused write changes nothing
 * and records nothing.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/linkedin-ads/conversion-mappings';
const OBJECT_TYPE = 'linkedin_conversion_mapping';

describe('LinkedIn conversion mapping writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own mappings only. Nothing shared is wiped: every assertion
  // below reads audit entries by the id of a mapping this test created.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) {
      await h.em().fork().nativeDelete(LinkedInConversionMapping, { id: { $in: created } });
    }
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType: OBJECT_TYPE, objectId });
  }

  async function create(conversionId: string): Promise<{ id: string; version: number }> {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: ADMIN,
      payload: { triggerAction: 'add_to_cart', conversionId, enabled: true },
    });
    expect(res.statusCode).toBe(201);
    const data = res.json().data as { id: string; version: number };
    created.push(data.id);
    return data;
  }

  it('a create, a change and a removal each record one entry naming the operator', async () => {
    const mapping = await create('247410001');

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
      'linkedin_ads.conversion_mapping.created',
      'linkedin_ads.conversion_mapping.deleted',
      'linkedin_ads.conversion_mapping.updated',
    ]);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (suffix: string) => {
      const row = rows.find((r) => r.action === `linkedin_ads.conversion_mapping.${suffix}`);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('created')).toMatchObject({
      stateBefore: null,
      stateAfter: { triggerAction: 'add_to_cart', conversionId: '247410001' },
    });
    expect(byAction('updated')).toMatchObject({
      stateBefore: { triggerAction: 'add_to_cart', conversionId: '247410001', enabled: true },
      stateAfter: { triggerAction: 'add_to_cart', conversionId: '247410001', enabled: false },
    });
    expect(byAction('deleted')).toMatchObject({
      stateBefore: { triggerAction: 'add_to_cart', conversionId: '247410001' },
      stateAfter: null,
    });
    expect(await h.em().fork().count(LinkedInConversionMapping, { id: mapping.id })).toBe(0);
  });

  it('a stale-version change is refused, leaves the mapping unchanged and records nothing', async () => {
    const mapping = await create('247410002');

    const refused = await h.app.inject({
      method: 'PATCH',
      url: `${URL}/${mapping.id}`,
      cookies: ADMIN,
      payload: { enabled: false, version: mapping.version + 5 },
    });
    expect(refused.statusCode).toBe(409);

    const row = await h.em().fork().findOneOrFail(LinkedInConversionMapping, { id: mapping.id });
    expect(row).toMatchObject({ enabled: true, version: mapping.version });
    expect((await entries(mapping.id)).map((r) => r.action)).toEqual([
      'linkedin_ads.conversion_mapping.created',
    ]);
  });
});
