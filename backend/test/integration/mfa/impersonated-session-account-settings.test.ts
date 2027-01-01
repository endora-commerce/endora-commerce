import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { CustomerAccount, MfaSocialIdentity } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * A session an administrator opened on a customer's behalf can act for the
 * customer, but it cannot change how the customer signs in: two-step
 * verification (setup, activation, disabling, new recovery codes), the linked
 * sign-in identities, the organization's two-step requirement and the account
 * password stay with the account holder. Each is refused with
 * `403 IMPERSONATION_NOT_PERMITTED`, before anything is written, while the
 * customer's own session is still served.
 */
const OWN_SESSION = { b2b_session: 'stub-customer-session' };
const REFUSAL = 'IMPERSONATION_NOT_PERMITTED';
const REFUSAL_SENTENCE_EN =
  'Only the account holder can change this. It cannot be changed from a session opened on their behalf.';
const REFUSAL_SENTENCE_PL =
  'Tę zmianę może wprowadzić tylko właściciel konta. Nie można jej wprowadzić w sesji otwartej w jego imieniu.';

function sessionCookieOf(setCookie: string | string[] | undefined): string {
  const headers = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
  for (const header of headers) {
    const match = /(?:^|\s)b2b_session=([^;]+)/.exec(header);
    if (match?.[1]) return match[1];
  }
  throw new Error('no b2b_session cookie on the impersonation start reply');
}

describe('account sign-in settings are refused in a session opened on the customer’s behalf', () => {
  let h: BackendServerHandle;
  let onBehalf: { b2b_session: string };

  async function historyActions(): Promise<string[]> {
    return withSystemScope('read the history of the test customer', async () =>
      (
        await h.em().find(AuditLogEntry, {
          action: {
            $in: [
              'mfa.setup',
              'mfa.enabled',
              'mfa.disabled',
              'mfa.recovery_codes_regenerated',
              'mfa.social_unlink',
              'mfa.org_enforced',
              'customer_account.change_password',
            ],
          },
        })
      ).map((row) => row.action),
    );
  }

  async function passwordHashOfTestCustomer(): Promise<string> {
    const row = await withSystemScope('read the test customer’s stored password', async () =>
      h.em().findOneOrFail(CustomerAccount, { id: TEST_CUSTOMER_ID }),
    );
    return row.passwordHash;
  }

  function expectRefused(res: { statusCode: number; body: string; json: () => unknown }): void {
    expect(res.statusCode, res.body).toBe(403);
    const body = res.json() as { error: { code: string; message: string } };
    expect(body.error.code).toBe(REFUSAL);
    expect(body.error.message).toBe(REFUSAL_SENTENCE_EN);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels('mfa.storefront.totp_enabled', true, null, {
      actorAdminUserId: null,
    });
    const start = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
      payload: { customerAccountId: TEST_CUSTOMER_ID },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(start.statusCode, start.body).toBe(200);
    onBehalf = { b2b_session: sessionCookieOf(start.headers['set-cookie']) };
  });

  beforeEach(async () => {
    const em = h.em();
    await em.nativeDelete(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID });
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_ID,
      provider: 'google',
      providerSubject: 'google-sub-on-behalf',
      email: 'stub-customer@example.com',
    });
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_ID,
      provider: 'microsoft',
      providerSubject: 'microsoft-sub-on-behalf',
      email: 'stub-customer@example.com',
    });
    await em.flush();
    em.clear();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('refuses asking for the verification e-mail again (#3174)', async () => {
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/me/email-verification/resend', cookies: onBehalf });
    expect(res.statusCode, res.body).toBe(403);
    expect((res.json() as { error: { code: string } }).error.code).toBe(REFUSAL);
  });

  it('refuses starting two-step verification setup', async () => {
    const before = await historyActions();
    const res = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: onBehalf });
    expectRefused(res);
    expect(await historyActions()).toEqual(before);
  });

  it('refuses activating two-step verification', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: onBehalf,
      payload: { code: '123456' },
    });
    expectRefused(res);
  });

  it('refuses disabling two-step verification', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/disable',
      cookies: onBehalf,
      payload: { password: STUB_CUSTOMER_PASSWORD },
    });
    expectRefused(res);
  });

  it('refuses issuing new recovery codes', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/recovery-codes/regenerate',
      cookies: onBehalf,
      payload: { code: '123456' },
    });
    expectRefused(res);
  });

  it('refuses removing a linked sign-in identity, and the link stays', async () => {
    const res = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/account/mfa/social-links/google',
      cookies: onBehalf,
    });
    expectRefused(res);
    const links = await h.em().find(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID });
    expect(links.map((l) => l.provider).sort()).toEqual(['google', 'microsoft']);
  });

  it('refuses changing the organization’s two-step requirement', async () => {
    const before = await historyActions();
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/account/organization/mfa-policy',
      cookies: onBehalf,
      payload: { enforceTotp: true },
    });
    expectRefused(res);
    expect(await historyActions()).toEqual(before);
  });

  it('refuses changing the account password, and the password stays', async () => {
    const before = await historyActions();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/password',
      cookies: onBehalf,
      payload: { currentPassword: STUB_CUSTOMER_PASSWORD, newPassword: 'a-password-chosen-for-them-1' },
    });
    expectRefused(res);
    expect(await historyActions()).toEqual(before);
  });

  it('refuses changing the password through the customer self-service route, and the password stays', async () => {
    const before = await historyActions();
    const hashBefore = await passwordHashOfTestCustomer();
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/customer/change-password',
      cookies: onBehalf,
      payload: { currentPassword: STUB_CUSTOMER_PASSWORD, newPassword: 'a-password-chosen-for-them-1' },
    });
    expectRefused(res);
    expect(await historyActions()).toEqual(before);
    expect(await passwordHashOfTestCustomer()).toBe(hashBefore);
  });

  it('words the refusal in the language the reply is answered in', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/setup',
      cookies: onBehalf,
      headers: { 'accept-language': 'pl' },
    });
    expect(res.statusCode, res.body).toBe(403);
    expect((res.json() as { error: { message: string } }).error.message).toBe(REFUSAL_SENTENCE_PL);
  });

  it('still serves the account holder’s own session', async () => {
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: OWN_SESSION });
    expect(setup.statusCode, setup.body).toBe(200);
    const unlink = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/account/mfa/social-links/google',
      cookies: OWN_SESSION,
    });
    expect(unlink.statusCode, unlink.body).toBe(200);
  });

  it('still lets the account holder’s own session change the password through the self-service route', async () => {
    const hashBefore = await passwordHashOfTestCustomer();
    const changed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/customer/change-password',
      cookies: OWN_SESSION,
      payload: { currentPassword: STUB_CUSTOMER_PASSWORD, newPassword: 'the-holders-own-choice-1' },
    });
    expect(changed.statusCode, changed.body).toBe(204);
    expect(await passwordHashOfTestCustomer()).not.toBe(hashBefore);
    // Put the fixture password back for whatever runs after this file.
    const restored = await h.app.inject({
      method: 'POST',
      url: '/api/v1/me/customer/change-password',
      cookies: OWN_SESSION,
      payload: { currentPassword: 'the-holders-own-choice-1', newPassword: STUB_CUSTOMER_PASSWORD },
    });
    expect(restored.statusCode, restored.body).toBe(204);
  });
});
