import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOTP, Secret } from 'otpauth';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID, TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Issue #2502 — a history entry caused by a customer records no IP address: the
 * second step locked, a recovery code used, and the customer's own changes on
 * the two-step verification screen. An entry caused by an administrator — a
 * reset, single or bulk, and their own changes in the Admin UI — keeps the
 * operator's address.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_admin_session: 'stub-admin-session' };
const CUSTOMER_EMAIL = 'stub-customer@example.com';
const OPERATOR_ADDRESS = '198.51.100.23';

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

describe('two-step verification history entries and the IP address', () => {
  let h: BackendServerHandle;
  // A remote address per customer request, so the authentication throttle never decides a case.
  let address = 0;
  const customerAddress = (): string => `203.0.113.${(address += 1)}`;
  let secret = '';
  let recoveryCodes: string[] = [];

  const entry = (action: string, objectId: string) =>
    withSystemScope('read one history entry', async () =>
      h.em().findOne(AuditLogEntry, { action, objectId }, { orderBy: { actedAt: 'desc' } }),
    );

  async function enrolCustomer(): Promise<{ secret: string; recoveryCodes: string[] }> {
    const setup = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/setup',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
    });
    expect(setup.statusCode, setup.body).toBe(200);
    const enrolled = (setup.json().data as { secret: string }).secret;
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
      payload: { code: totp(enrolled) },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    return { secret: enrolled, recoveryCodes: activate.json().data.recoveryCodes as string[] };
  }

  async function beginCustomerLogin(): Promise<string> {
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      remoteAddress: customerAddress(),
      payload: { email: CUSTOMER_EMAIL, password: STUB_CUSTOMER_PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
    return login.json().data.challengeId as string;
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of ['mfa.storefront.totp_enabled', 'mfa.admin.totp_enabled']) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('records no IP address when a customer switches two-step verification on', async () => {
    ({ secret, recoveryCodes } = await enrolCustomer());
    const row = await entry('mfa.enabled', TEST_CUSTOMER_ID);
    expect(row).not.toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
  });

  it('records no IP address when a customer generates new recovery codes', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/recovery-codes/regenerate',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
      payload: { code: totp(secret, 30_000) },
    });
    expect(res.statusCode, res.body).toBe(200);
    recoveryCodes = res.json().data.recoveryCodes as string[];
    const row = await entry('mfa.recovery_codes_regenerated', TEST_CUSTOMER_ID);
    expect(row).not.toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
  });

  it('records no IP address when a customer signs in with a recovery code', async () => {
    const challengeId = await beginCustomerLogin();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/mfa/verify',
      remoteAddress: customerAddress(),
      payload: { challengeId, code: recoveryCodes[0] },
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await entry('mfa.recovery_code_used', TEST_CUSTOMER_ID);
    expect(row).not.toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
  });

  it('records no IP address when a customer’s second step is locked', async () => {
    const challengeId = await beginCustomerLogin();
    let locked = false;
    for (let attempt = 0; attempt < 20 && !locked; attempt += 1) {
      const res = await h.app.inject({
        method: 'POST',
        url: '/api/v1/auth/customer/mfa/verify',
        remoteAddress: customerAddress(),
        payload: { challengeId, code: '000000' },
      });
      locked = res.statusCode === 429;
    }
    expect(locked).toBe(true);
    const row = await entry('mfa.second_step_locked', TEST_CUSTOMER_ID);
    expect(row).not.toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
  });

  it('records no IP address when a customer switches two-step verification off', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/disable',
      cookies: CUSTOMER,
      remoteAddress: customerAddress(),
      payload: { password: STUB_CUSTOMER_PASSWORD },
    });
    expect(res.statusCode, res.body).toBe(200);
    const row = await entry('mfa.disabled', TEST_CUSTOMER_ID);
    expect(row).not.toBeNull();
    expect(row!.ipAddress ?? null).toBeNull();
  });

  it('records the operator’s IP address on an administrator’s single reset', async () => {
    await enrolCustomer();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/mfa/reset`,
      cookies: ADMIN,
      remoteAddress: OPERATOR_ADDRESS,
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data.affected).toBe(true);
    const row = await entry('mfa.reset', TEST_CUSTOMER_ID);
    expect(row).toMatchObject({ actorAdminUserId: TEST_ADMIN_ID, ipAddress: OPERATOR_ADDRESS });
  });

  it('records the operator’s IP address on an administrator’s bulk reset', async () => {
    await enrolCustomer();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/mfa/reset-bulk',
      cookies: ADMIN,
      remoteAddress: OPERATOR_ADDRESS,
      payload: { customerIds: [TEST_CUSTOMER_ID] },
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ requested: 1, affected: 1 });
    expect(await entry('mfa.reset', TEST_CUSTOMER_ID)).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      ipAddress: OPERATOR_ADDRESS,
    });
    expect(await entry('mfa.reset_bulk', 'selection')).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      ipAddress: OPERATOR_ADDRESS,
    });
  });

  it('records the administrator’s IP address when they switch their own two-step verification on', async () => {
    const setup = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/account/mfa/setup',
      cookies: ADMIN,
      remoteAddress: OPERATOR_ADDRESS,
    });
    expect(setup.statusCode, setup.body).toBe(200);
    const adminSecret = (setup.json().data as { secret: string }).secret;
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/account/mfa/activate',
      cookies: ADMIN,
      remoteAddress: OPERATOR_ADDRESS,
      payload: { code: totp(adminSecret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    expect(await entry('mfa.enabled', TEST_ADMIN_ID)).toMatchObject({
      actorAdminUserId: TEST_ADMIN_ID,
      ipAddress: OPERATOR_ADDRESS,
    });
  });
});
