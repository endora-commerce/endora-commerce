import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AdminProductVisibilityPort } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import {
  ADMIN,
  call,
  clearConfiguration,
  forgetTestRoles,
  roleWith,
  scopePort,
  type TestRole,
} from '../../integration/product_visibility_rules/fixtures.js';

const ME = '/api/v1/admin/me';
const MODULE = 'product_visibility_rules';

/**
 * Spec 202 T126 (FR-102 server half; research R-25 decision 6) — `GET /api/v1/admin/me` says whether
 * the signed-in administrator's product visibility is restricted, so the Admin UI can disable the
 * actions the server refuses them (creating an API key, starting an impersonation).
 *
 * `productVisibilityRestricted: true` is present only for a role mapped to a category or fail-closed
 * while `product_visibility_rules` is present; otherwise the field is absent and the answer is the
 * one it was before. It names no category. A failure of this one read never fails sign-in — a
 * `ModuleDisabledError` included: the field is omitted and the error logged in full, on the module
 * logger, which names the request (`reqId`).
 */
describe('GET /admin/me — productVisibilityRestricted (spec 202, T126)', () => {
  let h: BackendServerHandle;
  let categoryId: string;
  let categoryName: string;
  let domestic: TestRole;
  let failClosed: TestRole;

  const me = async (cookies: Record<string, string>) => {
    const res = await h.app.inject({ method: 'GET', url: ME, cookies });
    return { status: res.statusCode, raw: res.body, body: res.json() as { data: Record<string, unknown>; error?: { code: string } } };
  };
  /** The answer without the field, to compare with the module on and off. */
  const without = (data: Record<string, unknown>) => {
    const { productVisibilityRestricted: _ignored, ...rest } = data;
    return rest;
  };
  /** Replace the port's scope read for the duration of `work`. */
  const failingScope = async <T>(failure: Error, work: () => Promise<T>): Promise<T> => {
    const port = scopePort(h) as AdminProductVisibilityPort;
    const original = port.resolveScope;
    port.resolveScope = async () => {
      throw failure;
    };
    try {
      return await work();
    } finally {
      port.resolveScope = original;
    }
  };

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearConfiguration(h);
    categoryName = `Domestic 9a-3 ${randomUUID().slice(0, 8)}`;
    const category = await call(h, 'POST', '/categories', {
      payload: { name: categoryName, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    categoryId = category.body.data.id;
    domestic = await roleWith(h, ['integrations:manage', 'customers:impersonate'], 'pvr_me_dom');
    const mapped = await call(h, 'PUT', `/role-mappings/${domestic.roleId}`, { payload: { target: { kind: 'category', categoryId } } });
    expect(mapped.status, JSON.stringify(mapped.body)).toBe(200);
    failClosed = await roleWith(h, ['integrations:manage', 'rfqs:handle'], 'pvr_me_fc');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  it.each([
    ['a role mapped to a category', () => domestic],
    ['a fail-closed role', () => failClosed],
  ])('%s: productVisibilityRestricted is true, naming no category', async (_name, role) => {
    const res = await me(role().cookies);
    expect(res.status, res.raw).toBe(200);
    expect(res.body.data['productVisibilityRestricted']).toBe(true);
    expect(res.raw).not.toContain(categoryName);
    expect(res.raw).not.toContain(categoryId);
  });

  it('absent for the platform administrator, a role mapped to unrestricted and an unmapped role', async () => {
    const unrestricted = await roleWith(h, ['integrations:manage', 'rfqs:handle'], 'pvr_me_unr');
    const mapped = await call(h, 'PUT', `/role-mappings/${unrestricted.roleId}`, { payload: { target: { kind: 'unrestricted' } } });
    expect(mapped.status).toBe(200);
    const plain = await roleWith(h, ['integrations:manage'], 'pvr_me_plain');
    for (const cookies of [ADMIN, unrestricted.cookies, plain.cookies]) {
      const res = await me(cookies);
      expect(res.status, res.raw).toBe(200);
      expect('productVisibilityRestricted' in res.body.data, res.raw).toBe(false);
    }
  });

  it.each(['deactivated', 'platform-unavailable'] as const)(
    'absent with the module off (%s); the rest of the answer is unchanged',
    async (axis) => {
      const on = await me(domestic.cookies);
      const off = await withModuleOff(MODULE, axis, () => me(domestic.cookies));
      expect(off.status, off.raw).toBe(200);
      expect('productVisibilityRestricted' in off.body.data).toBe(false);
      expect(off.body.data).toEqual(without(on.body.data));
    },
  );

  it.each([
    ['a failing scope read', () => new Error('visibility scope unreadable (spec 202 T126)')],
    ['a ModuleDisabledError', () => new ModuleDisabledError(MODULE)],
  ])('%s omits the field, answers 200 and is logged in full', async (_name, makeFailure) => {
    const failure = makeFailure();
    const error = vi.spyOn(h.app.log, 'error');
    try {
      const res = await failingScope(failure, () => me(domestic.cookies));
      expect(res.status, res.raw).toBe(200);
      expect('productVisibilityRestricted' in res.body.data).toBe(false);
      expect(res.body.data['adminUser']).toMatchObject({ id: domestic.adminUserId });
      const logged = error.mock.calls.find(([obj]) => (obj as { err?: unknown }).err === failure);
      expect(logged, 'the failure is logged with the error object').toBeDefined();
      expect(logged![0]).toMatchObject({ adminUserId: domestic.adminUserId, module: 'admin_users' });
      expect((logged![0] as { reqId?: unknown }).reqId, 'the module logger names the request').toEqual(expect.any(String));
      expect(logged![0], 'the request is named once, by the module logger').not.toHaveProperty('requestId');
    } finally {
      error.mockRestore();
    }
  });
});
