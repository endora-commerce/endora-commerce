import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { call, clearConfiguration, forgetTestRoles, roleWith, type TestRole } from '../product_visibility_rules/fixtures.js';

/**
 * QA probe for spec 202 T122/T123 (FR-098, FR-100): which answer does a restricted administrator
 * get for an invalid body? The route's zod body schema runs before the service refusal, so a
 * malformed body answers the validation error (never the refusal); a well-formed body answers the
 * refusal. Either way no key is created and no token is returned.
 */
describe('API key create — invalid versus valid body for a restricted administrator (QA 202 3d-1)', () => {
  let h: BackendServerHandle;
  let domestic: TestRole;
  let unrestricted: TestRole;
  const sql = <T>(q: string, p: unknown[] = []) => h.em().getConnection().execute<T[]>(q, p);
  const post = (cookies: Record<string, string>, payload: unknown) =>
    h.app.inject({ method: 'POST', url: '/api/v1/admin/api-keys', cookies, payload: payload as object });
  const count = async () =>
    (await sql<{ n: number }>(`select count(*)::int as n from "api_keys" where "name" like 'qa202-%'`))[0]!.n;

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearConfiguration(h);
    const category = await call(h, 'POST', '/categories', {
      payload: { name: `QA ${randomUUID().slice(0, 8)}`, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status).toBe(201);
    domestic = await roleWith(h, ['integrations:manage', 'catalog:read'], 'qa202_key_dom');
    const m = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, {
      payload: { target: { kind: 'category', categoryId: category.body.data.id } },
    });
    expect(m.status).toBe(200);
    unrestricted = await roleWith(h, ['integrations:manage', 'catalog:read'], 'qa202_key_unr');
    const u = await call(h, 'PUT', `/role-mappings/${unrestricted.roleId}`, { payload: { target: { kind: 'unrestricted' } } });
    expect(u.status).toBe(200);
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await sql(`delete from "api_keys" where "name" like 'qa202-%'`);
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  it('restricted + valid body: 403 refusal; restricted + invalid body: validation error, never a key', async () => {
    const before = await count();
    const valid = await post(domestic.cookies, { name: 'qa202-a', scopes: ['catalog:read'] });
    expect(valid.statusCode).toBe(403);
    expect(valid.json().error.details).toEqual({
      reason: 'product_visibility_restricted',
      code: 'product_visibility_restricted_api_key_create',
    });
    for (const bad of [{}, { name: '', scopes: [] }, { name: 'qa202-b', scopes: 'nope' }, { name: 'qa202-c', scopes: ['catalog:read'], expiresAt: 'not-a-date' }]) {
      const res = await post(domestic.cookies, bad);
      expect(res.statusCode, res.body).toBeGreaterThanOrEqual(400);
      expect(res.statusCode).toBeLessThan(500);
      expect(res.body).not.toContain('bearerToken');
    }
    expect(await count()).toBe(before);
  });

  it('unrestricted + invalid body answers the same validation status as restricted (no extra oracle)', async () => {
    for (const bad of [{}, { name: 'qa202-d', scopes: 'nope' }]) {
      const r = await post(domestic.cookies, bad);
      const u = await post(unrestricted.cookies, bad);
      expect(r.statusCode).toBe(u.statusCode);
      expect(r.json().error.code).toBe(u.json().error.code);
    }
  });

  it('unrestricted + valid body creates (201) while restricted is refused (control)', async () => {
    const u = await post(unrestricted.cookies, { name: 'qa202-ok', scopes: ['catalog:read'] });
    expect(u.statusCode, u.body).toBe(201);
  });
});
