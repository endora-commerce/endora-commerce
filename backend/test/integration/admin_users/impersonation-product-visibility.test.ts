import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { TEST_CUSTOMER_EMPTY_ID, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ADMIN, call, clearConfiguration, forgetTestRoles, roleWith, type TestRole } from '../product_visibility_rules/fixtures.js';

const MODULE = 'product_visibility_rules';
const SENTENCE = {
  en: 'Your role has limited product visibility, so it cannot log in as a customer. Ask an administrator with full product visibility.',
  pl: 'Twoja rola ma ograniczoną widoczność produktów, więc nie może logować się jako klient. Poproś administratora z pełną widocznością produktów.',
} as const;
const DETAILS = { reason: 'product_visibility_restricted', code: 'product_visibility_restricted_impersonation_start' } as const;

type Answer = { status: number; raw: string; body: any; setCookie: string }; // eslint-disable-line @typescript-eslint/no-explicit-any -- the envelope as the route answers it

/**
 * Spec 202 T124 (FR-099, FR-100, P2, D8, D13; US5-3, US5-4, US5-5, US5-13; TM-18) — an administrator
 * whose role is mapped to a product visibility category, or fail-closed, cannot start an
 * impersonation on either route: on the buyer routes the session would act as the customer, with no
 * administrator line check.
 *
 * The refusal is `403 FORBIDDEN` with exactly `{ reason, code }` in `details` and the FR-100
 * sentence in the administrator's language. It comes after the route's permission and before any
 * target lookup, so the answer is byte-identical for an existing, unknown, malformed and deleted
 * customer (P2). No session or shadow cookie is set and the administrator's own session is
 * untouched. Unrestricted administrators, and everybody while the module is off, start as today. A
 * session started before the role was mapped runs on (D8); a new one is refused.
 */
describe('impersonation start — refused for a restricted administrator (spec 202, T124)', () => {
  let h: BackendServerHandle;
  let categoryId: string;
  let categoryName: string;
  let domestic: TestRole;
  let failClosed: TestRole;

  const sql = <T>(query: string, params: unknown[] = []) => h.em().getConnection().execute<T[]>(query, params);
  const answer = (res: { statusCode: number; body: string; headers: Record<string, unknown> }): Answer => ({
    status: res.statusCode,
    raw: res.body,
    body: res.body ? JSON.parse(res.body) : null,
    setCookie: [res.headers['set-cookie'] ?? []].flat().join('\n'),
  });
  const viaCustomer = async (role: { cookies: Record<string, string> }, customerId: string) =>
    answer(
      await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/customers/${customerId}/impersonate`,
        cookies: role.cookies,
        payload: { reason: 'spec 202 T124' },
      }),
    );
  const viaOrganization = async (role: { cookies: Record<string, string> }, organizationId: string, customerAccountId: string) =>
    answer(
      await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${organizationId}/impersonate`,
        cookies: role.cookies,
        payload: { customerAccountId, reason: 'spec 202 T124' },
      }),
    );
  /** The answer without its per-request id, which every envelope carries. */
  const sameAnswer = (a: Answer) => {
    const parsed = JSON.parse(a.raw) as { error: Record<string, unknown> };
    delete parsed.error['requestId'];
    return JSON.stringify({ status: a.status, body: parsed, setCookie: a.setCookie });
  };
  const speaking = async <T>(role: TestRole, language: 'en' | 'pl', work: () => Promise<T>): Promise<T> => {
    await sql(`update "admin_users" set "preferred_language" = ? where "id" = ?`, [language, role.adminUserId]);
    try {
      return await work();
    } finally {
      await sql(`update "admin_users" set "preferred_language" = null where "id" = ?`, [role.adminUserId]);
    }
  };
  const map = async (role: TestRole, target: { kind: 'category'; categoryId: string } | { kind: 'unrestricted' } | null) => {
    const res = await call(h, 'PUT', `/role-mappings/${role.roleId}`, { payload: { target } });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const expectRefused = (a: Answer, language: 'en' | 'pl' = 'en') => {
    expect(a.status, a.raw).toBe(403);
    expect(a.body.error.code).toBe('FORBIDDEN');
    expect(a.body.error.details).toEqual(DETAILS);
    expect(a.body.error.message).toBe(SENTENCE[language]);
    expect(a.setCookie).toBe('');
    expect(a.raw).not.toContain(categoryName);
    expect(a.raw).not.toContain(categoryId);
  };
  const expectStarted = (a: Answer) => {
    expect(a.status, a.raw).toBe(200);
    expect(a.setCookie).toContain('admin_shadow_session=');
  };
  const cookieOf = (a: Answer, name: string) => {
    const m = new RegExp(`${name}=([^;]+)`).exec(a.setCookie);
    if (!m) throw new Error(`no ${name} cookie in: ${a.setCookie}`);
    return decodeURIComponent(m[1]!);
  };
  const startCount = async () =>
    (await sql<{ n: number }>(`select count(*)::int as n from "audit_log_entries" where "action" = 'impersonation.start'`))[0]!.n;

  beforeAll(async () => {
    h = await setupBackendServer();
    await clearConfiguration(h);
    categoryName = `Domestic 9a-3 ${randomUUID().slice(0, 8)}`;
    const category = await call(h, 'POST', '/categories', {
      payload: { name: categoryName, conditions: [{ currencyCode: 'EUR', threshold: 'gt_zero' }] },
    });
    expect(category.status, JSON.stringify(category.body)).toBe(201);
    categoryId = category.body.data.id;
    domestic = await roleWith(h, ['customers:impersonate', 'customers:read'], 'pvr_imp_dom');
    await map(domestic, { kind: 'category', categoryId });
    failClosed = await roleWith(h, ['customers:impersonate', 'customers:read', 'rfqs:handle'], 'pvr_imp_fc');
  }, 5 * 60_000);

  afterAll(async () => {
    if (h) {
      await clearConfiguration(h);
      forgetTestRoles();
      await teardownBackendServer(h);
    }
  });

  describe('refused (US5-3)', () => {
    it.each([
      ['a role mapped to a category', () => domestic],
      ['a fail-closed role', () => failClosed],
    ])('%s: both routes answer 403 FORBIDDEN with the reason, start nothing, set no cookie', async (_name, role) => {
      const before = await startCount();
      expectRefused(await viaCustomer(role(), TEST_CUSTOMER_ID));
      expectRefused(await viaOrganization(role(), TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID));
      expect(await startCount()).toBe(before);
      const me = await h.app.inject({ method: 'GET', url: '/api/v1/admin/me', cookies: role().cookies });
      expect(me.statusCode, me.body).toBe(200);
    });

    it('answers in the administrator’s language (FR-100, P1)', async () => {
      expectRefused(await speaking(domestic, 'pl', () => viaCustomer(domestic, TEST_CUSTOMER_ID)), 'pl');
      expectRefused(await speaking(failClosed, 'pl', () => viaOrganization(failClosed, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID)), 'pl');
    });

    it('customers route: the same answer for an existing, unknown, malformed and deleted customer (P2)', async () => {
      const existing = await viaCustomer(domestic, TEST_CUSTOMER_ID);
      expectRefused(existing);
      const unknown = await viaCustomer(domestic, randomUUID());
      const malformed = await viaCustomer(domestic, 'not-a-uuid');
      await sql(`update "customer_accounts" set "deleted_at" = now() where "id" = ?`, [TEST_CUSTOMER_EMPTY_ID]);
      let deleted: Answer;
      try {
        deleted = await viaCustomer(domestic, TEST_CUSTOMER_EMPTY_ID);
      } finally {
        await sql(`update "customer_accounts" set "deleted_at" = null where "id" = ?`, [TEST_CUSTOMER_EMPTY_ID]);
      }
      for (const other of [unknown, malformed, deleted]) expect(sameAnswer(other)).toBe(sameAnswer(existing));
    });

    it('organisations route: the same answer for an existing and an unknown organisation / customer pair (P2)', async () => {
      const existing = await viaOrganization(domestic, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID);
      expectRefused(existing);
      const unknown = await viaOrganization(domestic, randomUUID(), randomUUID());
      const mismatched = await viaOrganization(domestic, randomUUID(), TEST_CUSTOMER_ID);
      for (const other of [unknown, mismatched]) expect(sameAnswer(other)).toBe(sameAnswer(existing));
    });
  });

  describe('unrestricted administrators start as today (US5-4, regression pins)', () => {
    it('the platform administrator', async () => {
      expectStarted(await viaCustomer({ cookies: ADMIN }, TEST_CUSTOMER_ID));
      expectStarted(await viaOrganization({ cookies: ADMIN }, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID));
    });

    it.each([
      ['a role holding a self-lifting permission', ['customers:impersonate', 'customers:read', 'rfqs:handle', 'admin_users:manage'], null],
      ['a role mapped to unrestricted', ['customers:impersonate', 'customers:read', 'rfqs:handle'], 'unrestricted'],
      ['an unmapped role without rfqs:handle', ['customers:impersonate', 'customers:read'], null],
    ] as const)('%s', async (_name, permissions, mapping) => {
      const role = await roleWith(h, permissions, 'pvr_imp_ok');
      if (mapping === 'unrestricted') await map(role, { kind: 'unrestricted' });
      expectStarted(await viaCustomer(role, TEST_CUSTOMER_ID));
      expectStarted(await viaOrganization(role, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID));
    });
  });

  describe('module off (US5-5, regression pins)', () => {
    it.each(['deactivated', 'platform-unavailable'] as const)('%s: the domestic and fail-closed roles start', async (axis) => {
      await withModuleOff(MODULE, axis, async () => {
        expectStarted(await viaCustomer(domestic, TEST_CUSTOMER_ID));
        expectStarted(await viaOrganization(failClosed, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID));
      });
    });
  });

  it('a session started before the role was mapped runs on; a new start is refused (US5-13, D8)', async () => {
    const role = await roleWith(h, ['customers:impersonate', 'customers:read'], 'pvr_imp_d8');
    const started = await viaCustomer(role, TEST_CUSTOMER_ID);
    expectStarted(started);
    const impersonation = cookieOf(started, 'b2b_session');
    await map(role, { kind: 'category', categoryId });

    const cart = await h.app.inject({ method: 'GET', url: '/api/v1/cart', cookies: { b2b_session: impersonation } });
    expect(cart.statusCode, cart.body).toBe(200);
    expectRefused(await viaCustomer(role, TEST_CUSTOMER_ID));
    expectRefused(await viaOrganization(role, TEST_ORGANIZATION_ID, TEST_CUSTOMER_ID));
    await map(role, null);
  });
});
