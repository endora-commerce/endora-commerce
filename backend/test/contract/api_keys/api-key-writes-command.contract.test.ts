import { createHash } from 'node:crypto';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ApiKey } from '../../helpers/package-entities.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';

/**
 * Issue #2474 — issuing and revoking an API key are the `api_key.create` and
 * `api_key.revoke` Commands (Constitution XIII). Over HTTP: each write leaves
 * exactly one audit-log entry, naming the operator, with the state it recorded
 * before the change — never the bearer token or its hash — and a refused write
 * records nothing. Authenticating with the key records nothing either.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const URL = '/api/v1/admin/api-keys';
const OBJECT_TYPE = 'api_key';

describe('API key writes run as Commands (#2474)', () => {
  let h: BackendServerHandle;
  // This file's own keys only. Nothing shared is wiped: every assertion below
  // reads audit entries by the id of a key this test issued.
  const created: string[] = [];

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    if (created.length > 0) await h.em().fork().nativeDelete(ApiKey, { id: { $in: created } });
    await teardownBackendServer(h);
  });

  async function entries(objectId: string): Promise<AuditLogEntry[]> {
    return h.em().fork().find(AuditLogEntry, { objectType: OBJECT_TYPE, objectId });
  }

  async function issue(name: string): Promise<{ id: string; bearerToken: string }> {
    const res = await h.app.inject({
      method: 'POST',
      url: URL,
      cookies: ADMIN,
      payload: { name, scopes: ['catalog:read'] },
    });
    expect(res.statusCode, res.body).toBe(201);
    const data = res.json().data as { apiKey: { id: string }; bearerToken: string };
    created.push(data.apiKey.id);
    return { id: data.apiKey.id, bearerToken: data.bearerToken };
  }

  it('an issue and a revoke each record one entry naming the operator, without key material', async () => {
    const key = await issue('c2474 api key write');

    const revoked = await h.app.inject({ method: 'DELETE', url: `${URL}/${key.id}`, cookies: ADMIN });
    expect(revoked.statusCode).toBe(204);

    const rows = await entries(key.id);
    expect(rows.map((r) => r.action).sort()).toEqual(['api_key.create', 'api_key.revoke']);
    for (const row of rows) expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
    // A NULL state column is loaded as `undefined`, so a missing state is read as `null`.
    const byAction = (action: string) => {
      const row = rows.find((r) => r.action === action);
      return { stateBefore: row?.stateBefore ?? null, stateAfter: row?.stateAfter ?? null };
    };
    expect(byAction('api_key.create')).toEqual({
      stateBefore: null,
      stateAfter: { name: 'c2474 api key write', scopes: ['catalog:read'], binding: null, expiresAt: null },
    });
    expect(byAction('api_key.revoke')).toEqual({
      stateBefore: { name: 'c2474 api key write' },
      stateAfter: null,
    });
    const recorded = JSON.stringify(rows.map((r) => [r.stateBefore, r.stateAfter]));
    expect(recorded).not.toContain(key.bearerToken);
    expect(recorded).not.toContain(createHash('sha256').update(key.bearerToken, 'utf8').digest('hex'));
    const stored = await h.em().fork().findOneOrFail(ApiKey, { id: key.id });
    expect(stored.status).toBe('revoked');
  });

  it('authenticating with a key records nothing', async () => {
    const key = await issue('c2474 api key in use');

    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/external/catalog/products',
      headers: { authorization: `Bearer ${key.bearerToken}` },
    });
    expect(res.statusCode, res.body).toBe(200);

    const stored = await h.em().fork().findOneOrFail(ApiKey, { id: key.id });
    expect(stored.lastUsedAt).toBeInstanceOf(Date);
    expect((await entries(key.id)).map((r) => r.action)).toEqual(['api_key.create']);
  });

  it('revoking a key that does not exist answers 404 and records nothing', async () => {
    const id = '00000000-0000-4000-8000-00000c247401';
    const res = await h.app.inject({ method: 'DELETE', url: `${URL}/${id}`, cookies: ADMIN });
    expect(res.statusCode).toBe(404);
    expect(await entries(id)).toEqual([]);
  });
});
