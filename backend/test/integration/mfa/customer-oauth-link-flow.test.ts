import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { TOTP, Secret } from 'otpauth';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  oauthBinding,
  storefrontBinding,
  type StorefrontBinding,
} from '../../helpers/oauth-binding.js';
import { MfaSocialIdentity } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * A signed-in customer links a Google or Microsoft identity to their account
 * from account settings:
 *
 * 1. `POST /api/v1/account/mfa/social-links/:provider/link` — a fresh proof
 *    that the account holder is present (the account password or a current
 *    second-factor code) answers a single-use link ticket;
 * 2. the storefront sends the browser to the customer OAuth `start` with that
 *    ticket, exactly as for a sign-in (#1279: storefront binding, split hosts);
 * 3. the callback leaves a hand-off of kind `link`, and the storefront's
 *    exchange writes the link — only for the session of the account that asked
 *    for it — and answers `{ status: 'linked' }`.
 *
 * An identity already linked to another account is refused, the ticket works
 * once, and a session opened on the holder's behalf cannot ask for one.
 */
const OWN_SESSION = { b2b_session: 'stub-customer-session' };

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

function sessionCookieOf(setCookie: string | string[] | undefined): string {
  const headers = Array.isArray(setCookie) ? setCookie : [setCookie ?? ''];
  for (const header of headers) {
    const match = /(?:^|\s)b2b_session=([^;]+)/.exec(header);
    if (match?.[1]) return match[1];
  }
  throw new Error('no b2b_session cookie');
}

describe('linking a federated identity from account settings', () => {
  let h: BackendServerHandle;

  function askForTicket(
    body: Record<string, string>,
    cookies: Record<string, string> = OWN_SESSION,
    provider: 'google' | 'microsoft' = 'google',
  ) {
    return h.app.inject({
      method: 'POST',
      url: `/api/v1/account/mfa/social-links/${provider}/link`,
      cookies,
      payload: body,
    });
  }

  async function ticket(provider: 'google' | 'microsoft' = 'google'): Promise<string> {
    const res = await askForTicket({ password: STUB_CUSTOMER_PASSWORD }, OWN_SESSION, provider);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json().data as { ticket: string }).ticket;
  }

  async function startLink(
    linkTicket: string,
    provider: 'google' | 'microsoft' = 'google',
  ): Promise<{ res: Awaited<ReturnType<BackendServerHandle['app']['inject']>>; binding: StorefrontBinding }> {
    const binding = storefrontBinding();
    const query = new URLSearchParams({ next: '/account/security', binding: binding.digest, linkTicket });
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/${provider}/start?${query.toString()}`,
    });
    return { res, binding };
  }

  /** Ticket → start → callback; the callback's reply and the storefront binding. */
  async function linkUpToCallback(code: string, provider: 'google' | 'microsoft' = 'google') {
    const { res: started, binding } = await startLink(await ticket(provider), provider);
    expect(started.statusCode, started.body).toBe(302);
    const state = new URL(started.headers['location'] as string).searchParams.get('state')!;
    const callback = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/${provider}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
      cookies: oauthBinding(started),
    });
    expect(callback.statusCode, callback.body).toBe(302);
    return { callback, binding };
  }

  function exchange(
    callback: Awaited<ReturnType<BackendServerHandle['app']['inject']>>,
    binding: StorefrontBinding,
    cookies?: Record<string, string>,
  ) {
    const location = new URL(callback.headers['location'] as string);
    expect(location.pathname).toBe('/auth/federated/complete');
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/oauth/exchange',
      headers: { 'content-type': 'application/json' },
      payload: { code: location.searchParams.get('code'), binding: binding.secret },
      ...(cookies ? { cookies } : {}),
    });
  }

  const linksOf = (subjectId: string) => h.em().find(MfaSocialIdentity, { subjectId });

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of ['mfa.storefront.google_enabled', 'mfa.storefront.microsoft_enabled', 'mfa.storefront.totp_enabled']) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  // Only the links these tests write: the two stub customers'.
  beforeEach(async () => {
    await h.em().nativeDelete(MfaSocialIdentity, { subjectId: { $in: [TEST_CUSTOMER_ID, TEST_CUSTOMER_RFQ_ID] } });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('links the identity to the signed-in account and records who linked it', async () => {
    const { callback, binding } = await linkUpToCallback('my-google@example.com');
    const res = await exchange(callback, binding, OWN_SESSION);
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json().data).toEqual({
      status: 'linked',
      provider: 'google',
      redirectPath: '/account/security?linked=google',
    });

    const links = await linksOf(TEST_CUSTOMER_ID);
    expect(links.map((l) => [l.provider, l.providerSubject, l.email])).toEqual([
      ['google', 'sub-my-google@example.com', 'my-google@example.com'],
    ]);
    const entry = await withSystemScope('read the link history entry', () =>
      h.em().findOne(AuditLogEntry, { action: 'mfa.social_link', objectId: TEST_CUSTOMER_ID }),
    );
    expect(entry).toMatchObject({ actorCustomerAccountId: TEST_CUSTOMER_ID });
    expect((entry!.stateAfter as { provider?: string } | null)?.provider).toBe('google');
  });

  it('then signs the linked identity into that account', async () => {
    const { callback, binding } = await linkUpToCallback('my-google@example.com');
    expect((await exchange(callback, binding, OWN_SESSION)).statusCode).toBe(200);

    const signInBinding = storefrontBinding();
    const started = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/google/start?${new URLSearchParams({ binding: signInBinding.digest }).toString()}`,
    });
    const state = new URL(started.headers['location'] as string).searchParams.get('state')!;
    const signIn = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent('my-google@example.com')}&state=${encodeURIComponent(state)}`,
      cookies: oauthBinding(started),
    });
    const redeemed = await exchange(signIn, signInBinding);
    expect(redeemed.statusCode, redeemed.body).toBe(200);
    expect(redeemed.json().data).toMatchObject({ status: 'authenticated' });
  });

  it('accepts a current second-factor code as the proof', async () => {
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: OWN_SESSION });
    const { secret } = setup.json().data as { secret: string };
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: OWN_SESSION,
      payload: { code: totp(secret) },
    });
    expect(activate.statusCode, activate.body).toBe(200);
    try {
      const res = await askForTicket({ code: totp(secret, 30_000) });
      expect(res.statusCode, res.body).toBe(200);
      expect(typeof (res.json().data as { ticket: string }).ticket).toBe('string');
    } finally {
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/account/mfa/disable',
        cookies: OWN_SESSION,
        payload: { password: STUB_CUSTOMER_PASSWORD },
      });
    }
  });

  it('refuses a ticket without a fresh proof, or with a wrong one', async () => {
    const none = await askForTicket({});
    expect(none.statusCode, none.body).toBe(400);
    const wrong = await askForTicket({ password: 'not-the-password-at-all' });
    expect(wrong.statusCode, wrong.body).toBe(403);
    expect(wrong.json().error.code).toBe('CURRENT_PASSWORD_INVALID');
    const signedOut = await askForTicket({ password: STUB_CUSTOMER_PASSWORD }, {});
    expect(signedOut.statusCode).toBe(401);
  });

  it('refuses a ticket for a provider the account already has linked', async () => {
    const em = h.em();
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_ID,
      provider: 'google',
      providerSubject: 'sub-already@example.com',
      email: 'already@example.com',
    });
    await em.flush();
    const res = await askForTicket({ password: STUB_CUSTOMER_PASSWORD });
    expect(res.statusCode, res.body).toBe(409);
    expect(res.json().error.code).toBe('MFA_SOCIAL_PROVIDER_ALREADY_LINKED');
  });

  it('refuses a ticket in a session opened on the holder’s behalf', async () => {
    const start = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/impersonate`,
      payload: { customerAccountId: TEST_CUSTOMER_ID },
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(start.statusCode, start.body).toBe(200);
    const onBehalf = { b2b_session: sessionCookieOf(start.headers['set-cookie']) };
    const res = await askForTicket({ password: STUB_CUSTOMER_PASSWORD }, onBehalf);
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json().error.code).toBe('IMPERSONATION_NOT_PERMITTED');
  });

  it('refuses an identity already linked to another account, and changes nothing', async () => {
    const em = h.em();
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_RFQ_ID,
      provider: 'google',
      providerSubject: 'sub-taken@example.com',
      email: 'taken@example.com',
    });
    await em.flush();

    const { callback } = await linkUpToCallback('taken@example.com');
    const location = new URL(callback.headers['location'] as string);
    expect(location.pathname).toMatch(/\/account\/security$/);
    expect(location.searchParams.get('error')).toBe('identity_linked_elsewhere');
    expect(await linksOf(TEST_CUSTOMER_ID)).toHaveLength(0);
    expect((await linksOf(TEST_CUSTOMER_RFQ_ID)).map((l) => l.providerSubject)).toEqual(['sub-taken@example.com']);
  });

  it('writes no link for an exchange that does not carry the asking account’s session', async () => {
    const { callback, binding } = await linkUpToCallback('my-google@example.com');
    const res = await exchange(callback, binding);
    expect(res.statusCode, res.body).toBe(400);
    expect(res.json().error.code).toBe('MFA_FEDERATED_HANDOFF_INVALID');
    expect(await linksOf(TEST_CUSTOMER_ID)).toHaveLength(0);
  });

  it('honours a ticket once', async () => {
    const linkTicket = await ticket();
    const first = await startLink(linkTicket);
    expect(new URL(first.res.headers['location'] as string).hostname).toBe('oauth.test');
    const second = await startLink(linkTicket);
    const location = new URL(second.res.headers['location'] as string);
    expect(location.pathname).toMatch(/\/account\/security$/);
    expect(location.searchParams.get('error')).toBe('sign_in_expired');
  });
});
