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
 * The history entries the two-step verification screens record — enabled,
 * new recovery codes, disabled — name the account holder who acted, on the
 * storefront and in the Admin UI alike, as every other entry written from a
 * signed-in request does.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_admin_session: 'stub-admin-session' };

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

describe('two-step verification history entries name the acting account holder', () => {
  let h: BackendServerHandle;

  const entry = (action: string) =>
    withSystemScope('read one history entry', async () =>
      h.em().findOne(AuditLogEntry, { action }, { orderBy: { actedAt: 'desc' } }),
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of ['mfa.storefront.totp_enabled', 'mfa.admin.totp_enabled']) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('records the customer as the actor of enabling, new recovery codes and disabling', async () => {
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: CUSTOMER });
    expect(setup.statusCode, setup.body).toBe(200);
    const { secret } = setup.json().data as { secret: string };

    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      payload: { code: totp(secret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    expect(await entry('mfa.enabled')).toMatchObject({
      objectId: TEST_CUSTOMER_ID,
      actorCustomerAccountId: TEST_CUSTOMER_ID,
    });

    const regenerate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/recovery-codes/regenerate',
      cookies: CUSTOMER,
      payload: { code: totp(secret, 30_000) },
    });
    expect(regenerate.statusCode, regenerate.body).toBe(200);
    expect(await entry('mfa.recovery_codes_regenerated')).toMatchObject({
      objectId: TEST_CUSTOMER_ID,
      actorCustomerAccountId: TEST_CUSTOMER_ID,
    });

    const disable = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/disable',
      cookies: CUSTOMER,
      payload: { password: STUB_CUSTOMER_PASSWORD },
    });
    expect(disable.statusCode, disable.body).toBe(200);
    expect(await entry('mfa.disabled')).toMatchObject({
      objectId: TEST_CUSTOMER_ID,
      actorCustomerAccountId: TEST_CUSTOMER_ID,
    });
  });

  it('records the administrator as the actor of enabling their own two-step verification', async () => {
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/admin/account/mfa/setup', cookies: ADMIN });
    expect(setup.statusCode, setup.body).toBe(200);
    const { secret } = setup.json().data as { secret: string };
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/account/mfa/activate',
      cookies: ADMIN,
      payload: { code: totp(secret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    expect(await entry('mfa.enabled')).toMatchObject({
      objectId: TEST_ADMIN_ID,
      actorAdminUserId: TEST_ADMIN_ID,
    });
  });
});
