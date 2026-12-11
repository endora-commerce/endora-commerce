import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { customerOAuthStartUrl, exchangeHandoff, oauthBinding, storefrontBinding } from '../../helpers/oauth-binding.js';
import { MfaSocialIdentity } from '../../helpers/package-entities.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';

/**
 * Issue #470 (D-288, `specs/conventions/audit-state.md` §5) — the platform-wide
 * audit screen, `GET /api/v1/admin/audit-log`, is read under `audit_log:read`
 * without Organization reach. A customer's social sign-in link is about a
 * customer account, a tenant-scoped record, so its `mfa.social_link` and
 * `mfa.social_unlink` entries name the provider and the fields written, never
 * the e-mail address the provider reported. The rows read are the ones this
 * test's own link and unlink produced, found by the customer account's id and
 * the time the test started.
 */
describe('social sign-in link entries in the platform audit log (#470)', () => {
  let h: BackendServerHandle;
  const tag = randomUUID().slice(0, 8);
  const linkedEmail = `s470-${tag}@example.test`;
  const otherEmail = `s470-other-${tag}@example.test`;
  const ADMIN_COOKIE = { b2b_session: 'stub-admin-session' };
  const CUSTOMER_COOKIE = { b2b_session: 'stub-customer-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
    await h.settings.adminService.setValueForAllChannels('mfa.storefront.google_enabled', true, null, {
      actorAdminUserId: null,
    });
    await h.em().nativeDelete(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID });
  });

  afterAll(async () => {
    if (h) await h.em().nativeDelete(MfaSocialIdentity, { subjectId: TEST_CUSTOMER_ID });
    await teardownBackendServer(h);
  });

  async function entries(action: string, since: Date) {
    const read = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/audit-log?filter[action]=${action}&filter[objectId]=${TEST_CUSTOMER_ID}`,
      cookies: ADMIN_COOKIE,
    });
    expect(read.statusCode, read.body).toBe(200);
    const rows = (read.json() as {
      data: Array<{ objectType: string; actedAt: string; stateBefore: unknown; stateAfter: unknown }>;
    }).data;
    return rows.filter((row) => new Date(row.actedAt) >= since);
  }

  function expectNoEmail(rows: Array<{ stateBefore: unknown; stateAfter: unknown }>): void {
    const recorded = JSON.stringify(rows.map((row) => [row.stateBefore, row.stateAfter])).toLowerCase();
    for (const sentinel of [linkedEmail, otherEmail, `s470-${tag}`]) expect(recorded, sentinel).not.toContain(sentinel);
  }

  it('a customer link and unlink leave no e-mail address in GET /admin/audit-log', async () => {
    const since = new Date(Date.now() - 1000);

    // The holder links Google from account settings, through the real flow.
    const ticket = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/social-links/google/link',
      cookies: CUSTOMER_COOKIE,
      payload: { password: STUB_CUSTOMER_PASSWORD },
    });
    expect(ticket.statusCode, ticket.body).toBe(200);
    const binding = storefrontBinding();
    const start = await h.app.inject({
      method: 'GET',
      url: `${customerOAuthStartUrl(binding, { next: '/account/security' })}&linkTicket=${(ticket.json().data as { ticket: string }).ticket}`,
    });
    const state = new URL(start.headers['location'] as string).searchParams.get('state')!;
    const back = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent(linkedEmail)}&state=${encodeURIComponent(state)}`,
      cookies: oauthBinding(start),
    });
    const exchanged = await exchangeHandoff(h.app, back, binding, { cookies: CUSTOMER_COOKIE });
    expect(exchanged.statusCode, exchanged.body).toBe(200);

    // A second link, so the Google one can be removed whatever the password state.
    const em = h.em();
    em.create(MfaSocialIdentity, {
      subjectType: 'customer',
      subjectId: TEST_CUSTOMER_ID,
      provider: 'microsoft',
      providerSubject: `sub-${otherEmail}`,
      email: otherEmail,
    });
    await em.flush();
    const unlinked = await h.app.inject({
      method: 'DELETE',
      url: '/api/v1/account/mfa/social-links/google',
      cookies: CUSTOMER_COOKIE,
    });
    expect(unlinked.statusCode, unlinked.body).toBe(200);

    const linked = await entries('mfa.social_link', since);
    const removed = await entries('mfa.social_unlink', since);
    expect(linked).toHaveLength(1);
    expect(removed).toHaveLength(1);
    expectNoEmail([...linked, ...removed]);
    expect(linked[0]).toMatchObject({
      objectType: 'customer_account',
      stateAfter: { provider: 'google', changedFields: ['email', 'provider', 'providerSubject'] },
    });
    expect(removed[0]).toMatchObject({
      objectType: 'customer_account',
      stateBefore: { provider: 'google', changedFields: ['email', 'provider', 'providerSubject'] },
      stateAfter: null,
    });
  });
});
