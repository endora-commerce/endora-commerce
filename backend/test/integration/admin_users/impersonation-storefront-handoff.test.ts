import { createHash } from 'node:crypto';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedTwoChannelBasket, type TwoChannelBasket } from '../../helpers/two-channel-basket-fixture.js';
import { forgetTestRoles, roleWith, setRolePermissions, type TestRole } from '../product_visibility_rules/fixtures.js';

/**
 * Issue #3912 — a support session reaches the storefront when the API is served
 * from another host.
 *
 * A start sets `b2b_session` and `admin_shadow_session` on the API host, where a
 * storefront on its own host never reads them. So both starts — the customer
 * page's and the organization member's — also answer `storefrontHandoff`, a
 * single-use link to the start channel's configured storefront. The storefront
 * redeems the code server-to-server and gets the **same** session's cookie for
 * its own host. Both ends end that one session: the storefront's with its own
 * cookie alone (`restored: false`), the admin's with the two API-host cookies
 * (`restored: true`), as before.
 *
 * Writes are this file's own: the two channels and the roles carry a random
 * suffix, and the storefront URL set on channel A is cleared afterwards.
 */

const SPLIT_STOREFRONT = 'https://shop.split-3912.test';
const EXCHANGE = '/api/v1/auth/impersonation/exchange';
const END = '/api/v1/admin/impersonation/end';

function cookieOf(res: LightMyRequestResponse, name: string): string | undefined {
  return res.cookies.find((c) => c.name === name && c.value !== '')?.value;
}

function codeOf(res: LightMyRequestResponse): string {
  const url = new URL((res.json() as { data: { storefrontHandoff: { url: string } } }).data.storefrontHandoff.url);
  return url.searchParams.get('code')!;
}

describe('impersonation hand-off to the storefront (#3912)', () => {
  let h: BackendServerHandle;
  let fx: TwoChannelBasket;
  let operator: TestRole;

  const viaCustomer = (role: TestRole, channelCode?: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/impersonate`,
      cookies: role.cookies,
      ...(channelCode ? { headers: { 'x-sales-channel': channelCode } } : {}),
      payload: { reason: 'issue 3912' },
    });
  const viaOrganization = (role: TestRole, channelCode?: string) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
      cookies: role.cookies,
      ...(channelCode ? { headers: { 'x-sales-channel': channelCode } } : {}),
      payload: { customerAccountId: TEST_CUSTOMER_ID, reason: 'issue 3912' },
    });
  const exchange = (code: string, channelCode?: string) =>
    h.app.inject({
      method: 'POST',
      url: EXCHANGE,
      ...(channelCode ? { headers: { 'x-sales-channel': channelCode } } : {}),
      payload: { code },
    });
  const me = (session: string, channelCode?: string) =>
    h.app.inject({
      method: 'GET',
      url: '/api/v1/me',
      cookies: { b2b_session: session },
      ...(channelCode ? { headers: { 'x-sales-channel': channelCode } } : {}),
    });
  const endCount = () => h.em().count(AuditLogEntry, { action: 'impersonation.end' });

  beforeAll(async () => {
    h = await setupBackendServer();
    fx = await seedTwoChannelBasket(h, 'imp3912');
    await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [fx.a.code], SPLIT_STOREFRONT, null, {
      actorAdminUserId: null,
    });
    operator = await roleWith(h, ['customers:impersonate', 'customers:read'], 'imp3912');
  }, 120_000);

  afterAll(async () => {
    if (!h) return;
    await h.settings.adminService.setValueForSubset('sales_channels.storefront_url', [fx.a.code], '', null, {
      actorAdminUserId: null,
    });
    forgetTestRoles();
    await teardownBackendServer(h);
  });

  describe('split hosts', () => {
    it.each([
      ['the customer page', viaCustomer],
      ['the organization member', viaOrganization],
    ] as const)('a start from %s links to the channel’s storefront, whose exchange gets the same session', async (_n, start) => {
      const started = await start(operator, fx.a.code);
      expect(started.statusCode, started.body).toBe(200);
      const handoff = (started.json() as { data: { storefrontHandoff: { url: string; expiresAt: string } } }).data
        .storefrontHandoff;
      const url = new URL(handoff.url);
      expect(url.origin).toBe(SPLIT_STOREFRONT);
      expect(url.pathname).toBe('/auth/impersonation/complete');
      expect(url.searchParams.get('code')).toMatch(/^[A-Za-z0-9_-]{43}$/);
      // Whom the link is for, so the storefront never reuses another customer's session for it.
      expect(url.searchParams.get('customer')).toBe(TEST_CUSTOMER_ID);
      expect(Date.parse(handoff.expiresAt)).toBeGreaterThan(Date.now());
      // The API-host cookies are still set, for the admin's own end.
      const apiHostSession = cookieOf(started, 'b2b_session');
      expect(apiHostSession).toBeTruthy();
      expect(cookieOf(started, 'admin_shadow_session')).toBeTruthy();

      const redeemed = await exchange(codeOf(started), fx.a.code);
      expect(redeemed.statusCode, redeemed.body).toBe(200);
      expect(redeemed.json()).toEqual({ data: { redirectPath: '/account' } });
      const storefrontSession = cookieOf(redeemed, 'b2b_session');
      expect(storefrontSession).toBe(apiHostSession);

      const account = await me(storefrontSession!, fx.a.code);
      expect(account.statusCode, account.body).toBe(200);
      expect(account.json().data.impersonation).not.toBeNull();
    });

    it('the exchange answers the code’s session, whoever is signed in where it is made', async () => {
      const code = async () => codeOf(await viaCustomer(operator, fx.a.code));
      for (const cookies of [{ b2b_session: 'stub-customer-session-other-org' }, { b2b_session: 'stub-admin-session' }]) {
        const redeemed = await h.app.inject({
          method: 'POST',
          url: EXCHANGE,
          cookies,
          headers: { 'x-sales-channel': fx.a.code },
          payload: { code: await code() },
        });
        expect(redeemed.statusCode, redeemed.body).toBe(200);
        const account = await me(cookieOf(redeemed, 'b2b_session')!, fx.a.code);
        expect(account.statusCode, account.body).toBe(200);
        expect(account.json().data.impersonation).not.toBeNull();
      }
    });

    it('the storefront’s end, with its own cookie alone, ends the session and audits it', async () => {
      const started = await viaCustomer(operator, fx.a.code);
      const redeemed = await exchange(codeOf(started), fx.a.code);
      const storefrontSession = cookieOf(redeemed, 'b2b_session')!;
      const before = await endCount();

      const ended = await h.app.inject({ method: 'POST', url: END, cookies: { b2b_session: storefrontSession } });
      expect(ended.statusCode, ended.body).toBe(200);
      expect(ended.json()).toEqual({ data: { restored: false } });
      expect(await endCount()).toBe(before + 1);
      expect(ended.cookies.some((c) => c.name === 'b2b_admin_session')).toBe(false);
      expect((await me(storefrontSession, fx.a.code)).statusCode).toBe(401);

      // The admin's end on the API host then finds nothing to end.
      const again = await h.app.inject({
        method: 'POST',
        url: END,
        cookies: { b2b_session: cookieOf(started, 'b2b_session')!, admin_shadow_session: cookieOf(started, 'admin_shadow_session')! },
      });
      expect(again.statusCode).toBe(401);
      expect(await endCount()).toBe(before + 1);
    });

    it('the code is refused on a second use', async () => {
      const code = codeOf(await viaCustomer(operator, fx.a.code));
      expect((await exchange(code, fx.a.code)).statusCode).toBe(200);
      const again = await exchange(code, fx.a.code);
      expect(again.statusCode).toBe(400);
      expect(again.json().error.code).toBe('IMPERSONATION_HANDOFF_INVALID');
      expect(cookieOf(again, 'b2b_session')).toBeUndefined();
    });

    it('the code is refused after expiry', async () => {
      const code = codeOf(await viaCustomer(operator, fx.a.code));
      const key = `admin_users:impersonation:handoff:${createHash('sha256').update(code).digest('hex')}`;
      expect(await h.redis.exists(key)).toBe(1);
      await h.redis.pexpire(key, 1);
      await new Promise((resolve) => setTimeout(resolve, 20));
      const res = await exchange(code, fx.a.code);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('IMPERSONATION_HANDOFF_INVALID');
    });

    it('the code is refused on another channel’s storefront, and is spent by the attempt', async () => {
      const code = codeOf(await viaCustomer(operator, fx.a.code));
      const elsewhere = await exchange(code, fx.b.code);
      expect(elsewhere.statusCode).toBe(400);
      expect(elsewhere.json().error.code).toBe('IMPERSONATION_HANDOFF_INVALID');
      expect(cookieOf(elsewhere, 'b2b_session')).toBeUndefined();
      expect((await exchange(code, fx.a.code)).statusCode).toBe(400);
    });

    it('the code is refused once the administrator lost the permission', async () => {
      const losing = await roleWith(h, ['customers:impersonate', 'customers:read'], 'imp3912lose');
      const code = codeOf(await viaCustomer(losing, fx.a.code));
      await setRolePermissions(h, losing.roleId, ['customers:read']);
      const res = await exchange(code, fx.a.code);
      expect(res.statusCode).toBe(400);
      expect(res.json().error.code).toBe('IMPERSONATION_HANDOFF_INVALID');
      expect(cookieOf(res, 'b2b_session')).toBeUndefined();
    });

    it('a start refused for lack of the permission issues nothing', async () => {
      const reader = await roleWith(h, ['customers:read'], 'imp3912read');
      const res = await viaCustomer(reader, fx.a.code);
      expect(res.statusCode).toBe(403);
      expect(res.body).not.toContain('storefrontHandoff');
    });
  });

  describe('one host', () => {
    async function adminLogin(): Promise<string> {
      const login = await h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/admin/login',
        payload: { email: 'platform-admin@example.com', password: 'stub-password-change-me-1234' },
      });
      expect(login.statusCode, login.body).toBe(200);
      return cookieOf(login, 'b2b_admin_session')!;
    }

    it('links to STOREFRONT_BASE_URL on the default channel; redeemed there, the admin’s end ends it', async () => {
      const adminSession = await adminLogin();
      const started = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/impersonate`,
        cookies: { b2b_admin_session: adminSession },
        payload: {},
      });
      expect(started.statusCode, started.body).toBe(200);
      expect(new URL((started.json() as { data: { storefrontHandoff: { url: string } } }).data.storefrontHandoff.url).origin).toBe(
        'http://localhost:3000',
      );
      // One host: the start's own cookie already works for the storefront.
      const shared = cookieOf(started, 'b2b_session')!;
      expect((await me(shared)).statusCode).toBe(200);
      const redeemed = await exchange(codeOf(started));
      expect(redeemed.statusCode, redeemed.body).toBe(200);
      expect(cookieOf(redeemed, 'b2b_session')).toBe(shared);

      const before = await endCount();
      const ended = await h.app.inject({
        method: 'POST',
        url: END,
        cookies: { b2b_session: shared, admin_shadow_session: cookieOf(started, 'admin_shadow_session')! },
      });
      expect(ended.statusCode, ended.body).toBe(200);
      expect(ended.json()).toEqual({ data: { restored: true } });
      expect(cookieOf(ended, 'b2b_admin_session')).toBe(adminSession);
      expect(await endCount()).toBe(before + 1);
      expect((await me(shared)).statusCode).toBe(401);
    });

    it('the storefront’s end works on one host too', async () => {
      const adminSession = await adminLogin();
      const started = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
        cookies: { b2b_admin_session: adminSession },
        payload: { customerAccountId: TEST_CUSTOMER_ID },
      });
      expect(started.statusCode, started.body).toBe(200);
      const shared = cookieOf(started, 'b2b_session')!;
      const ended = await h.app.inject({ method: 'POST', url: END, cookies: { b2b_session: shared } });
      expect(ended.statusCode, ended.body).toBe(200);
      expect(ended.json()).toEqual({ data: { restored: false } });
      expect((await me(shared)).statusCode).toBe(401);
      // The administrator stays signed in to the Admin UI.
      const adminMe = await h.app.inject({ method: 'GET', url: '/api/v1/admin/me', cookies: { b2b_admin_session: adminSession } });
      expect(adminMe.statusCode).toBe(200);
    });
  });
});
