import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOTP, Secret } from 'otpauth';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  TEST_ADMIN_ID,
  TEST_CUSTOMER_ID,
  TEST_CUSTOMER_RFQ_ID,
  TEST_ORGANIZATION_ID,
} from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Issue #2474 — the two-step verification enrolment writes run as Commands, so
 * each write records exactly one audit-log entry, about the account, written
 * by the Command Bus:
 *
 * - `mfa.setup`, `mfa.enabled`, `mfa.recovery_codes_regenerated` and
 *   `mfa.disabled` on the account (`customer_account` / `admin_user`), from the
 *   account settings and from the enrolment a sign-in requires;
 * - `mfa.reset` on the customer account, one per account reset, and
 *   `mfa.reset_bulk` once per bulk reset.
 *
 * The second entry the enrolment service wrote by hand about `mfa_enrolment`
 * (`mfa.setup`, `mfa.activate`, `mfa.disable`, `mfa.regenerate_recovery_codes`,
 * `mfa.reset`) is gone. A customer's entry records neither the IP address nor
 * the user agent; an administrator's records both (`audit-state.md` §7).
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ORG_ADMIN = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_admin_session: 'stub-admin-session' };
const RFQ_EMAIL = 'stub-customer-rfq@example.com';
const USER_AGENT = 'S2474-AGENT/1.0';
const OPERATOR_ADDRESS = '198.51.100.74';

function totp(secret: string, offsetMs = 0): string {
  return new TOTP({
    issuer: 'B2B Platform',
    label: 'verify',
    algorithm: 'SHA1',
    digits: 6,
    period: 30,
    secret: Secret.fromBase32(secret),
  }).generate({ timestamp: Date.now() + offsetMs });
}

interface Row {
  action: string;
  objectType: string;
  objectId: string;
  actorAdminUserId: string | null;
  actorCustomerAccountId: string | null;
  ipAddress: string | null;
  userAgent: string | null;
  stateBefore: unknown;
  stateAfter: unknown;
}

describe('two-step verification enrolment writes record one entry each, through the Command Bus (#2474)', () => {
  let h: BackendServerHandle;
  let address = 0;
  // A remote address per customer request, so the authentication throttle never decides a case.
  const customerAddress = (): string => `203.0.113.${(address += 1)}`;

  const allEntryIds = () =>
    withSystemScope('read the audit-log ids', async () =>
      (await h.em().find(AuditLogEntry, {}, { fields: ['id'] })).map((row) => row.id),
    );

  /** Every `mfa.*` entry written by `work`, in the order written. */
  async function entriesOf(work: () => Promise<void>): Promise<Row[]> {
    const seen = new Set(await allEntryIds());
    await work();
    return withSystemScope('read the new audit-log entries', async () =>
      (await h.em().find(AuditLogEntry, { action: { $like: 'mfa.%' } }, { orderBy: { actedAt: 'asc' } }))
        .filter((row) => !seen.has(row.id))
        .map((row) => ({
          action: row.action,
          objectType: row.objectType,
          objectId: row.objectId,
          actorAdminUserId: row.actorAdminUserId ?? null,
          actorCustomerAccountId: row.actorCustomerAccountId ?? null,
          ipAddress: row.ipAddress ?? null,
          userAgent: row.userAgent ?? null,
          stateBefore: row.stateBefore ?? null,
          stateAfter: row.stateAfter ?? null,
        })),
    );
  }

  const summary = (rows: Row[]) => rows.map((row) => [row.action, row.objectType, row.objectId]);

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of ['mfa.storefront.totp_enabled', 'mfa.admin.totp_enabled']) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('a customer’s setup, activation, new recovery codes and disabling record one entry each, with no network details', async () => {
    let secret = '';
    const rows = await entriesOf(async () => {
      const setup = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/setup',
        cookies: CUSTOMER,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: customerAddress(),
      });
      expect(setup.statusCode, setup.body).toBe(200);
      secret = (setup.json().data as { secret: string }).secret;
      const activate = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/activate',
        cookies: CUSTOMER,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: customerAddress(),
        payload: { code: totp(secret) },
      });
      expect(activate.statusCode, activate.body).toBe(200);
      const regenerate = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/recovery-codes/regenerate',
        cookies: CUSTOMER,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: customerAddress(),
        payload: { code: totp(secret, 30_000) },
      });
      expect(regenerate.statusCode, regenerate.body).toBe(200);
      const disable = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/disable',
        cookies: CUSTOMER,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: customerAddress(),
        payload: { password: STUB_CUSTOMER_PASSWORD },
      });
      expect(disable.statusCode, disable.body).toBe(200);
    });

    expect(summary(rows)).toEqual([
      ['mfa.setup', 'customer_account', TEST_CUSTOMER_ID],
      ['mfa.enabled', 'customer_account', TEST_CUSTOMER_ID],
      ['mfa.recovery_codes_regenerated', 'customer_account', TEST_CUSTOMER_ID],
      ['mfa.disabled', 'customer_account', TEST_CUSTOMER_ID],
    ]);
    for (const row of rows) {
      expect(row.actorCustomerAccountId).toBe(TEST_CUSTOMER_ID);
      expect(row.ipAddress).toBeNull();
      expect(row.userAgent).toBeNull();
      expect(row.stateBefore).toBeNull();
      expect(row.stateAfter).toBeNull();
    }
  });

  it('a wrong confirmation code records nothing', async () => {
    const rows = await entriesOf(async () => {
      const setup = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/setup',
        cookies: CUSTOMER,
        remoteAddress: customerAddress(),
      });
      expect(setup.statusCode, setup.body).toBe(200);
      const activate = await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/activate',
        cookies: CUSTOMER,
        remoteAddress: customerAddress(),
        payload: { code: '000000' },
      });
      expect(activate.statusCode, activate.body).toBe(403);
    });
    expect(summary(rows)).toEqual([['mfa.setup', 'customer_account', TEST_CUSTOMER_ID]]);
  });

  it('an administrator’s own setup and activation record one entry each, with the IP address and user agent', async () => {
    const rows = await entriesOf(async () => {
      const setup = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/account/mfa/setup',
        cookies: ADMIN,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: OPERATOR_ADDRESS,
      });
      expect(setup.statusCode, setup.body).toBe(200);
      const { secret } = setup.json().data as { secret: string };
      const activate = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/account/mfa/activate',
        cookies: ADMIN,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: OPERATOR_ADDRESS,
        payload: { code: totp(secret) },
      });
      expect(activate.statusCode, activate.body).toBe(200);
    });

    expect(summary(rows)).toEqual([
      ['mfa.setup', 'admin_user', TEST_ADMIN_ID],
      ['mfa.enabled', 'admin_user', TEST_ADMIN_ID],
    ]);
    for (const row of rows) {
      expect(row.actorAdminUserId).toBe(TEST_ADMIN_ID);
      expect(row.ipAddress).toBe(OPERATOR_ADDRESS);
      expect(row.userAgent).toBe(USER_AGENT);
    }
  });

  it('an administrator’s reset of a customer records one mfa.reset entry, with the IP address and user agent', async () => {
    const setup = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/setup',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
    });
    const { secret } = setup.json().data as { secret: string };
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
      payload: { code: totp(secret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);

    const rows = await entriesOf(async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/mfa/reset`,
        cookies: ADMIN,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: OPERATOR_ADDRESS,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.affected).toBe(true);
    });

    expect(summary(rows)).toEqual([['mfa.reset', 'customer_account', TEST_CUSTOMER_ID]]);
    expect(rows[0]).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      ipAddress: OPERATOR_ADDRESS,
      userAgent: USER_AGENT,
      stateAfter: { affected: true },
    });
  });

  it('a reset that removes nothing still records its mfa.reset entry, as before', async () => {
    const rows = await entriesOf(async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/mfa/reset`,
        cookies: ADMIN,
        remoteAddress: OPERATOR_ADDRESS,
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.affected).toBe(false);
    });
    expect(summary(rows)).toEqual([['mfa.reset', 'customer_account', TEST_CUSTOMER_ID]]);
    expect(rows[0]?.stateAfter).toEqual({ affected: false });
  });

  it('a bulk reset records one mfa.reset per account reset and one mfa.reset_bulk', async () => {
    const setup = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/setup',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
    });
    const { secret } = setup.json().data as { secret: string };
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
      payload: { code: totp(secret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);

    const rows = await entriesOf(async () => {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/mfa/reset-bulk',
        cookies: ADMIN,
        headers: { 'user-agent': USER_AGENT },
        remoteAddress: OPERATOR_ADDRESS,
        payload: { customerIds: [TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID] },
      });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data).toEqual({ requested: 2, affected: 1, skipped: 1 });
    });

    expect(summary(rows)).toEqual([
      ['mfa.reset', 'customer_account', TEST_CUSTOMER_ID],
      ['mfa.reset_bulk', 'customer_account', 'selection'],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID, ipAddress: OPERATOR_ADDRESS, userAgent: USER_AGENT });
    }
    expect(rows[0]?.stateAfter).toEqual({ affected: true });
    expect(rows[1]?.stateAfter).toEqual({ requested: 2, affected: 1, skipped: 1 });
  });

  it('the enrolment a sign-in requires records mfa.setup and mfa.enabled on the customer account', async () => {
    const policy = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/mfa-policy`,
      cookies: ADMIN,
      payload: { enforceTotp: true },
    });
    expect(policy.statusCode, policy.body).toBe(200);
    try {
      const rows = await entriesOf(async () => {
        const login = await h.app.inject({
          method: 'POST',
          url: '/api/v1/auth/customer/login',
          remoteAddress: customerAddress(),
          payload: { email: RFQ_EMAIL, password: STUB_CUSTOMER_PASSWORD },
        });
        expect(login.statusCode, login.body).toBe(200);
        const setupTicket = (login.json().data as { setupTicket?: string }).setupTicket;
        expect(setupTicket).toBeTruthy();
        const begin = await h.app.inject({
          method: 'POST',
          url: '/api/v1/auth/customer/mfa/setup-ticket/begin',
          headers: { 'user-agent': USER_AGENT },
          remoteAddress: customerAddress(),
          payload: { setupTicket },
        });
        expect(begin.statusCode, begin.body).toBe(200);
        const { secret } = begin.json().data as { secret: string };
        const complete = await h.app.inject({
          method: 'POST',
          url: '/api/v1/auth/customer/mfa/setup-ticket/complete',
          headers: { 'user-agent': USER_AGENT },
          remoteAddress: customerAddress(),
          payload: { setupTicket, code: totp(secret) },
        });
        expect(complete.statusCode, complete.body).toBe(200);
      });

      expect(summary(rows)).toEqual([
        ['mfa.setup', 'customer_account', TEST_CUSTOMER_RFQ_ID],
        ['mfa.enabled', 'customer_account', TEST_CUSTOMER_RFQ_ID],
      ]);
      for (const row of rows) {
        expect(row.ipAddress).toBeNull();
        expect(row.userAgent).toBeNull();
      }
    } finally {
      await h.app.inject({
        method: 'PUT',
        url: '/api/v1/account/organization/mfa-policy',
        cookies: ORG_ADMIN,
        payload: { enforceTotp: false },
      });
    }
  });
});
