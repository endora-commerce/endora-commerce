import { randomUUID } from 'node:crypto';
import { Secret, TOTP } from 'otpauth';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CustomerPasswordResetPort } from '@endora-commerce/contracts';
import { customerOAuthStartUrl, exchangeHandoff, oauthBinding, storefrontBinding } from '../../helpers/oauth-binding.js';
import { OTHER_TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #3397 — the routes that act for whoever a token, a password or a new
 * account names, not for whoever is signed in where the request is made. A
 * browser may hold the session of another customer: each request below carries
 * one, and gets the answer it gets without it.
 */
const FOREIGN = { b2b_session: 'stub-customer-session-other-org' };
const PASSWORD = 'foreign-session-Password-1!';
const SETTINGS = ['mfa.storefront.google_enabled', 'mfa.storefront.totp_enabled', 'customers.allow_registration_without_organization'];

describe("a request with another customer's session (#3397)", () => {
  let h: BackendServerHandle;
  const stamp = randomUUID().slice(0, 8);
  let seq = 0;
  const address = () => `foreign-${stamp}-${(seq += 1)}@example.test`;
  const post = (url: string, payload: object, cookies: Record<string, string> = FOREIGN) =>
    h.app.inject({ method: 'POST', url, payload, cookies });
  const setAll = async (value: boolean): Promise<void> => {
    for (const code of SETTINGS) await h.settings.adminService.setValueForAllChannels(code, value, null, { actorAdminUserId: null });
  };
  const probe = async (path: string): Promise<string> =>
    ((await h.app.inject({ method: 'GET', url: `/api/v1/_test/${path}` })).json() as { token: string }).token;
  const accountOf = async (email: string): Promise<{ id: string; organization_id: string; email_verified_at: Date | null }> => {
    const rows = (await h.em().getConnection().execute(`select id, organization_id, email_verified_at from customer_accounts where email = ?`, [email])) as Array<{
      id: string;
      organization_id: string;
      email_verified_at: Date | null;
    }>;
    return rows[0]!;
  };

  /** Registers a company; its first user has not verified the address. */
  async function company(cookies: Record<string, string>): Promise<string> {
    const email = address();
    const taxId = uniqueNip();
    const res = await post(
      '/api/v1/organizations/register',
      {
        organization: { name: `Foreign ${stamp}`, taxId, registeredAddress: { street: 'ul. Obca 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' } },
        firstUser: { email, password: PASSWORD, firstName: 'Fir', lastName: 'St' },
        acceptedTermsVersion: '1.0.0',
      },
      cookies,
    );
    expect(res.statusCode, res.body).toBe(202);
    return email;
  }

  async function person(cookies: Record<string, string> = {}): Promise<{ email: string; session: string }> {
    const email = address();
    const res = await post('/api/v1/customers/register', { email, password: PASSWORD, firstName: 'Per', lastName: 'Son', acceptedTermsVersion: '1.0.0' }, cookies);
    expect(res.statusCode, res.body).toBe(201);
    return { email, session: res.cookies.find((cookie) => cookie.name === 'b2b_session')!.value };
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em().fork());
    await setAll(true);
  }, 90_000);
  afterAll(async () => {
    await setAll(false);
    await teardownBackendServer(h);
  });

  it('registers a company', async () => {
    expect(await accountOf(await company(FOREIGN))).toBeDefined();
  });

  it('registers a person', async () => {
    expect(await accountOf((await person(FOREIGN)).email)).toBeDefined();
  });

  it('verifies an e-mail address', async () => {
    const email = await company({});
    const res = await post('/api/v1/auth/email-verification/verify', { token: await probe('latest-verification-token') });
    expect(res.statusCode, res.body).toBe(200);
    expect((await accountOf(email)).email_verified_at).not.toBeNull();
  });

  it('sets a new password from a reset link, and verifies the address', async () => {
    const email = await company({});
    const { rawToken } = await h.container.resolve<CustomerPasswordResetPort>('passwordResetService').issueResetToken(email);
    const res = await post('/api/v1/auth/password-reset/confirm', { token: rawToken, newPassword: `${PASSWORD}2` });
    expect(res.statusCode, res.body).toBe(200);
    expect((await accountOf(email)).email_verified_at).not.toBeNull();
  });

  it.each(['body', 'path'])('accepts an invitation (the token in the %s)', async (form) => {
    const email = address();
    const invited = await post('/api/v1/organizations/mine/invitations', { email }, { b2b_session: 'stub-customer-session' });
    expect(invited.statusCode, invited.body).toBe(201);
    const token = await probe('latest-invitation-token');
    const profile = { password: PASSWORD, firstName: 'Inv', lastName: 'Itee' };
    const res =
      form === 'body'
        ? await post('/api/v1/organizations/invitations/accept', { token, ...profile })
        : await post(`/api/v1/organizations/invitations/${token}/accept`, profile);
    expect(res.statusCode, res.body).toBe(200);
  });

  it('says that an invitation can be redeemed', async () => {
    const invited = await post('/api/v1/organizations/mine/invitations', { email: address() }, { b2b_session: 'stub-customer-session' });
    expect(invited.statusCode, invited.body).toBe(201);
    const res = await post('/api/v1/organizations/invitations/inspect', { token: await probe('latest-invitation-token') });
    expect(res.json()).toEqual({ data: { usable: true } });
  });

  it('signs in with a password', async () => {
    const { email } = await person();
    const res = await post('/api/v1/auth/customer/login', { email, password: PASSWORD });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ status: 'authenticated', customerAccount: { email } });
  });

  it('signs in with the second factor', async () => {
    const { email, session } = await person();
    const own = { b2b_session: session };
    const setup = await post('/api/v1/account/mfa/setup', {}, own);
    expect(setup.statusCode, setup.body).toBe(200);
    const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(setup.json().data.secret) });
    const activated = await post('/api/v1/account/mfa/activate', { code: totp.generate() }, own);
    expect(activated.statusCode, activated.body).toBe(200);

    const challenge = await post('/api/v1/auth/customer/login', { email, password: PASSWORD }, {});
    expect(challenge.json().data, challenge.body).toMatchObject({ status: 'mfaRequired' });
    const res = await post('/api/v1/auth/customer/mfa/verify', {
      challengeId: challenge.json().data.challengeId,
      code: activated.json().data.recoveryCodes[0],
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toMatchObject({ status: 'authenticated' });
  });

  it('signs in while setting up a second factor that is required', async () => {
    const { email } = await person();
    const { organization_id: organizationId } = await accountOf(email);
    const enforced = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${organizationId}/mfa-policy`,
      cookies: { b2b_session: 'stub-admin-session' },
      payload: { enforceTotp: true },
    });
    expect(enforced.statusCode, enforced.body).toBe(200);

    const login = await post('/api/v1/auth/customer/login', { email, password: PASSWORD }, {});
    expect(login.json().data, login.body).toMatchObject({ status: 'mfaSetupRequired' });
    const { setupTicket } = login.json().data as { setupTicket: string };
    const begin = await post('/api/v1/auth/customer/mfa/setup-ticket/begin', { setupTicket });
    expect(begin.statusCode, begin.body).toBe(200);
    const totp = new TOTP({ algorithm: 'SHA1', digits: 6, period: 30, secret: Secret.fromBase32(begin.json().data.secret) });
    const res = await post('/api/v1/auth/customer/mfa/setup-ticket/complete', { setupTicket, code: totp.generate() });
    expect(res.statusCode, res.body).toBe(200);
  });

  it('signs in through a provider, the first time and again', async () => {
    const email = address();
    for (const attempt of ['first', 'again']) {
      const binding = storefrontBinding();
      const start = await h.app.inject({ method: 'GET', url: customerOAuthStartUrl(binding), cookies: FOREIGN });
      const state = new URL(start.headers['location'] as string).searchParams.get('state')!;
      const callback = await h.app.inject({
        method: 'GET',
        url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent(email)}&state=${encodeURIComponent(state)}`,
        cookies: { ...FOREIGN, ...oauthBinding(start) },
      });
      expect(String(callback.headers['location']), attempt).toContain('/auth/federated/complete?code=');
      const res = await exchangeHandoff(h.app, callback, binding, { cookies: FOREIGN });
      expect(res.statusCode, `${attempt}: ${res.body}`).toBe(200);
      expect(res.json().data).toMatchObject({ status: 'authenticated' });
    }
    // Nothing of it is recorded as done by the customer who is signed in there.
    const { id } = await accountOf(email);
    const entries = (await h.em().getConnection().execute(`select action, actor_customer_account_id as actor from audit_log_entries where object_id = ?`, [id])) as Array<{
      action: string;
      actor: string | null;
    }>;
    expect(entries.map((entry) => entry.action)).toContain('customer_account.create');
    expect(entries.map((entry) => entry.actor)).not.toContain(OTHER_TEST_CUSTOMER_ID);
  });
});
