import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type CustomerAccountCommandPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * The current password a signed-in customer types on the account screens —
 * to change the password, or to switch two-step verification off — is
 * checked against the same attempt limit as the sign-in form: one budget per
 * account, 50 wrong passwords from a device that has never signed in, after
 * which every check, right or wrong, waits with `429
 * CUSTOMER_AUTHENTICATION_THROTTLED` and `Retry-After`.
 */

const PASSWORD = 'customer-correct-pass-123!';
const WRONG = 'customer-wrong-pass-456!';
const THROTTLED = 'CUSTOMER_AUTHENTICATION_THROTTLED';
const ACCOUNT_THRESHOLD = 50;

describe('current-password checks on the account screens share the sign-in attempt limit', () => {
  let h: BackendServerHandle;
  let sequence = 0;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /** A buyer with a password, signed in: their session cookie. */
  async function signedInBuyer(): Promise<{ email: string; session: { b2b_session: string } }> {
    sequence += 1;
    const email = `attempt-limit-${sequence}-${process.pid}@example.test`;
    const members = (
      h.container.cradle as unknown as { customerAccountCommandPort: CustomerAccountCommandPort }
    ).customerAccountCommandPort;
    await members.create({
      organizationId: TEST_ORGANIZATION_ID,
      email,
      password: PASSWORD,
      firstName: 'Attempt',
      lastName: `Limit ${sequence}`,
      organizationRoleId: await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member'),
    });
    await h.em().flush();
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email, password: PASSWORD },
    });
    expect(login.statusCode, login.body).toBe(200);
    const cookie = login.cookies.find((c) => c.name === 'b2b_session');
    expect(cookie, 'the sign-in set a session').toBeDefined();
    return { email, session: { b2b_session: cookie!.value } };
  }

  function expectThrottled(res: { statusCode: number; body: string; headers: Record<string, unknown>; json: () => unknown }): void {
    expect(res.statusCode, res.body).toBe(429);
    expect((res.json() as { error: { code: string } }).error.code).toBe(THROTTLED);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  }

  it('limits wrong current passwords on the password change', async () => {
    const { session } = await signedInBuyer();
    const change = (currentPassword: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/me/password',
        cookies: session,
        payload: { currentPassword, newPassword: 'a-brand-new-password-789!' },
      });

    for (let i = 0; i < ACCOUNT_THRESHOLD; i += 1) {
      const res = await change(WRONG);
      expect(res.statusCode, res.body).toBe(401);
    }
    expectThrottled(await change(WRONG));
    // While the wait runs, the right password is not looked at either.
    expectThrottled(await change(PASSWORD));
  }, 120_000);

  it('limits wrong passwords given to switch two-step verification off', async () => {
    const { session } = await signedInBuyer();
    const disable = (password: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/disable',
        cookies: session,
        payload: { password },
      });

    for (let i = 0; i < ACCOUNT_THRESHOLD; i += 1) {
      const res = await disable(WRONG);
      expect(res.statusCode, res.body).toBe(403);
    }
    expectThrottled(await disable(WRONG));
    expectThrottled(await disable(PASSWORD));
  }, 120_000);

  it('counts the account screens and the sign-in form against one budget', async () => {
    const { email, session } = await signedInBuyer();
    for (let i = 0; i < ACCOUNT_THRESHOLD; i += 1) {
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/me/password',
        cookies: session,
        payload: { currentPassword: WRONG, newPassword: 'a-brand-new-password-789!' },
      });
    }
    const signIn = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email, password: PASSWORD },
    });
    expectThrottled(signIn);
  }, 120_000);
});
