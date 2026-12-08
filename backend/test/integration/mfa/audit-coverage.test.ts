import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TOTP, Secret } from 'otpauth';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  customerOAuthStartUrl,
  exchangeHandoff,
  oauthBinding,
  storefrontBinding,
} from '../../helpers/oauth-binding.js';
import { STUB_CUSTOMER_PASSWORD } from '../../helpers/seed-organizations.js';

/**
 * Feature 042 — audit coverage (FR-031). Exercises the security-relevant MFA
 * flows and asserts each action string is recorded.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ORG_ADMIN = CUSTOMER; // TEST_CUSTOMER holds Administrator
const PLATFORM_ADMIN = { b2b_admin_session: 'stub-admin-session' };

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

describe('MFA — audit coverage', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of [
      'mfa.storefront.totp_enabled',
      'mfa.storefront.google_enabled',
      // Feature 072 (T143a) — `mfa.social_account_created` below is recorded
      // only when an account is actually created, and creating one without an
      // Organization is gated on this setting, which ships **off**. The gate
      // used to be a closure in each composition root: production's read threw
      // (it passed a literal `'default'` where a channel id belongs) and was
      // swallowed, the harness's did not exist. `customer_accounts` owns the
      // policy now, so a suite that wants an auto-create has to allow one.
      'customers.allow_registration_without_organization',
    ]) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, {
        actorAdminUserId: null,
      });
    }
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function actions(): Promise<Set<string>> {
    const rows = await h.em().find(AuditLogEntry, {});
    return new Set(rows.map((r) => r.action));
  }

  it('records the full set of MFA audit actions', async () => {
    // enable → recovery code login → regenerate → org enforce → reset → social
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: CUSTOMER });
    const { secret } = setup.json().data as { secret: string };
    const activate = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      payload: { code: totp(secret) },
    });
    const recoveryCodes = activate.json().data.recoveryCodes as string[];

    // recovery_code_used via a two-step login.
    const login = await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/login',
      payload: { email: 'stub-customer@example.com', password: 'stub-password-change-me-1234' },
    });
    const challengeId = login.json().data.challengeId as string;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/auth/customer/mfa/verify',
      payload: { challengeId, code: recoveryCodes[0] },
    });

    // regenerate (re-auth with a fresh TOTP, next window past the replay guard).
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/recovery-codes/regenerate',
      cookies: CUSTOMER,
      payload: { code: totp(secret, 30_000) },
    });

    // org enforcement.
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/account/organization/mfa-policy',
      cookies: ORG_ADMIN,
      payload: { enforceTotp: true },
    });

    // reset (single).
    await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${TEST_CUSTOMER_ID}/mfa/reset`,
      cookies: PLATFORM_ADMIN,
    });
    // reset (bulk).
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/mfa/reset-bulk',
      cookies: PLATFORM_ADMIN,
      payload: { organizationId: TEST_ORGANIZATION_ID },
    });

    // social account creation (new email auto-creates a standalone customer).
    const start = await h.app.inject({
      method: 'GET',
      url: customerOAuthStartUrl(storefrontBinding()),
    });
    const state = new URL(start.headers['location'] as string).searchParams.get('state')!;
    await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent('audit-social@example.com')}&state=${encodeURIComponent(state)}`,
      // The browser that started the transaction presents its binding cookie.
      cookies: oauthBinding(start),
    });

    const recorded = await actions();
    for (const expected of [
      'mfa.enabled',
      'mfa.recovery_code_used',
      'mfa.recovery_codes_regenerated',
      'mfa.org_enforced',
      'mfa.reset',
      'mfa.reset_bulk',
      'mfa.social_account_created',
    ]) {
      expect(recorded.has(expected), `missing audit action: ${expected}`).toBe(true);
    }
  });

  it('records mfa.disabled and mfa.social_link', async () => {
    // Re-enrol, disable.
    const setup = await h.app.inject({ method: 'POST', url: '/api/v1/account/mfa/setup', cookies: CUSTOMER });
    const { secret } = setup.json().data as { secret: string };
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/activate',
      cookies: CUSTOMER,
      payload: { code: totp(secret) },
    });
    // The case above leaves the organization requiring a second factor, and
    // the last one cannot be switched off while it does (issue #935).
    const lifted = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/account/organization/mfa-policy',
      cookies: ORG_ADMIN,
      payload: { enforceTotp: false },
    });
    expect(lifted.statusCode, lifted.body).toBe(200);
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/disable',
      cookies: CUSTOMER,
      payload: { code: totp(secret, 30_000) },
    });

    // social_link — the customer links Google from account settings.
    const ticket = await h.app.inject({
      method: 'POST',
      url: '/api/v1/account/mfa/social-links/google/link',
      cookies: CUSTOMER,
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
      url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent('stub-customer@example.com')}&state=${encodeURIComponent(state)}`,
      // The browser that started the transaction presents its binding cookie.
      cookies: oauthBinding(start),
    });
    const linked = await exchangeHandoff(h.app, back, binding, { cookies: CUSTOMER });
    expect(linked.statusCode, linked.body).toBe(200);

    const recorded = await actions();
    expect(recorded.has('mfa.disabled')).toBe(true);
    expect(recorded.has('mfa.social_link')).toBe(true);
  });
});
