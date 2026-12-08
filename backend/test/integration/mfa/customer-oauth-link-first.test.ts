import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  customerOAuthStartUrl,
  exchangeHandoff,
  oauthBinding,
  sessionOf,
  storefrontBinding,
  type StorefrontBinding,
} from '../../helpers/oauth-binding.js';
import { CustomerAccount, MfaSocialIdentity } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

/**
 * A federated customer sign-in is decided by the stored link between the
 * provider identity (`provider`, `sub`) and an account, never by the e-mail
 * address the provider reports:
 *
 * - a linked identity signs into the account it is linked to, whatever its
 *   e-mail claim says and whether or not the provider marks it verified;
 * - an identity nobody linked, whose e-mail belongs to an existing account, is
 *   refused with `account_link_required` and nothing is written — the holder
 *   signs in with their password and links the provider in account settings;
 * - an identity nobody linked and no account matches creates an account, as
 *   before, only for an e-mail address the provider verified;
 * - an identity its holder unlinked no longer signs in.
 *
 * Both halves of the split-host sign-in are covered: the callback's redirect
 * and the storefront's exchange of the hand-off it leaves.
 */
const EXISTING_EMAIL = 'stub-customer@example.com';
const NEW_EMAIL = 'brand-new-federated@example.com';
const OWN_SESSION = { b2b_session: 'stub-customer-session' };

interface Started {
  state: string;
  cookies: Record<string, string>;
  binding: StorefrontBinding;
}

describe('federated customer sign-in resolves by the stored link first', () => {
  let h: BackendServerHandle;

  async function start(provider: 'google' | 'microsoft' = 'google'): Promise<Started> {
    const binding = storefrontBinding();
    const res = await h.app.inject({ method: 'GET', url: customerOAuthStartUrl(binding, { provider }) });
    expect(res.statusCode, res.body).toBe(302);
    return {
      state: new URL(res.headers['location'] as string).searchParams.get('state')!,
      cookies: oauthBinding(res),
      binding,
    };
  }

  function callback(started: Started, code: string, provider: 'google' | 'microsoft' = 'google') {
    return h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/${provider}/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(started.state)}`,
      cookies: started.cookies,
    });
  }

  /** Sign in end to end; the account the session belongs to, or the refusal's `?error=`. */
  async function signIn(
    code: string,
    provider: 'google' | 'microsoft' = 'google',
  ): Promise<{ accountId: string } | { error: string }> {
    const started = await start(provider);
    const res = await callback(started, code, provider);
    expect(res.statusCode, res.body).toBe(302);
    const location = new URL(res.headers['location'] as string);
    const error = location.searchParams.get('error');
    if (error) return { error };
    const redeemed = await exchangeHandoff(h.app, res, started.binding);
    expect(redeemed.statusCode, redeemed.body).toBe(200);
    const session = sessionOf(redeemed);
    expect(session, 'the exchange set a session').toBeTruthy();
    const me = await h.app.inject({ method: 'GET', url: '/api/v1/me', cookies: { b2b_session: session! } });
    expect(me.statusCode, me.body).toBe(200);
    return { accountId: (me.json().data as { customerAccount: { id: string } }).customerAccount.id };
  }

  async function link(provider: 'google' | 'microsoft', providerSubject: string, email: string): Promise<void> {
    const em = h.em();
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_ID,
      provider,
      providerSubject,
      email,
    });
    await em.flush();
    em.clear();
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of [
      'mfa.storefront.google_enabled',
      'mfa.storefront.microsoft_enabled',
      'customers.allow_registration_without_organization',
    ]) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  // Only the links these tests write: the stub customer's, and the one an
  // account created here receives.
  beforeEach(async () => {
    await h.em().nativeDelete(MfaSocialIdentity, {
      $or: [{ subjectId: TEST_CUSTOMER_ID }, { providerSubject: `sub-${NEW_EMAIL}` }],
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('signs a linked identity into its own account, whatever its e-mail claim says', async () => {
    // The fake provider reports the code as the e-mail and `sub-<code>` as the subject.
    await link('google', 'sub-someone-else@example.com', 'someone-else@example.com');
    expect(await signIn('someone-else@example.com')).toEqual({ accountId: TEST_CUSTOMER_ID });
    // No account was created for the claimed address.
    expect(await h.em().findOne(CustomerAccount, { email: 'someone-else@example.com' })).toBeNull();
  });

  it('signs a linked identity in when the provider does not mark the e-mail verified', async () => {
    // Microsoft's ID tokens commonly carry no `email_verified` claim at all.
    await link('microsoft', 'sub-unverified@example.com', 'unverified@example.com');
    expect(await signIn('unverified@example.com', 'microsoft')).toEqual({ accountId: TEST_CUSTOMER_ID });
  });

  it('refuses an unlinked identity whose e-mail belongs to an existing account, and writes nothing', async () => {
    expect(await signIn(EXISTING_EMAIL)).toEqual({ error: 'account_link_required' });
    expect(await h.em().find(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID })).toHaveLength(0);
    expect(await h.em().find(MfaSocialIdentity, { providerSubject: `sub-${EXISTING_EMAIL}` })).toHaveLength(0);
  });

  it('still refuses an unlinked identity whose e-mail the provider did not verify', async () => {
    expect(await signIn('unverified@example.com')).toEqual({ error: 'email_unverified' });
    expect(await h.em().findOne(CustomerAccount, { email: 'unverified@example.com' })).toBeNull();
  });

  it('creates an account for an unlinked identity with a verified e-mail nobody holds, and links it', async () => {
    const email = NEW_EMAIL;
    const result = await signIn(email);
    expect(result).toHaveProperty('accountId');
    const created = await h.em().findOne(CustomerAccount, { email });
    expect(created).not.toBeNull();
    expect((result as { accountId: string }).accountId).toBe(created!.id);
    const links = await h.em().find(MfaSocialIdentity, { subjectId: created!.id });
    expect(links.map((l) => [l.provider, l.providerSubject])).toEqual([['google', `sub-${email}`]]);
    // A second sign-in goes through the link it wrote.
    expect(await signIn(email)).toEqual({ accountId: created!.id });
  });

  it('no longer signs an identity in once its holder has unlinked it', async () => {
    await link('google', `sub-${EXISTING_EMAIL}`, EXISTING_EMAIL);
    await link('microsoft', 'sub-other-way-in@example.com', 'other-way-in@example.com');
    expect(await signIn(EXISTING_EMAIL)).toEqual({ accountId: TEST_CUSTOMER_ID });

    const unlinked = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/account/mfa/social-links/google',
      cookies: OWN_SESSION,
    });
    expect(unlinked.statusCode, unlinked.body).toBe(200);

    expect(await signIn(EXISTING_EMAIL)).toEqual({ error: 'account_link_required' });
    expect(await h.em().find(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID, provider: 'google' })).toHaveLength(0);
  });
});
