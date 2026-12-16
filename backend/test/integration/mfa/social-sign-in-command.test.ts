import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { TEST_ADMIN_ID } from '../../helpers/test-actors.js';
import { customerOAuthStartUrl, oauthBinding, storefrontBinding } from '../../helpers/oauth-binding.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';

/**
 * Issue #2474 — the link a federated sign-in writes runs as a Command, and the
 * Command Bus records its one entry:
 *
 * - an administrator's sign-in records `mfa.social_linked` on the admin user,
 *   every time, now with the IP address and the user agent of the request;
 * - a sign-in that creates a customer account records
 *   `mfa.social_account_created` on that account, with names only and no
 *   network details, beside `customer_accounts`' own
 *   `customer_account.register_social` entry for the account it created.
 */
const ADMIN_EMAIL = 'platform-admin@example.com';
const USER_AGENT = 'S2474-AGENT/1.0';
const OPERATOR_ADDRESS = '198.51.100.75';
const CUSTOMER_ADDRESS = '203.0.113.75';

describe('federated sign-in records its link through the Command Bus (#2474)', () => {
  let h: BackendServerHandle;

  const entries = (where: Record<string, unknown>) =>
    withSystemScope('read the sign-in entries', async () =>
      h.em().find(AuditLogEntry, where, { orderBy: { actedAt: 'asc' } }),
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    for (const code of [
      'mfa.admin.microsoft_enabled',
      'mfa.storefront.google_enabled',
      'customers.allow_registration_without_organization',
    ]) {
      await h.settings.adminService.setValueForAllChannels(code, true, null, { actorAdminUserId: null });
    }
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function adminSignIn(): Promise<void> {
    const start = await h.app.inject({ method: 'GET', url: '/api/v1/auth/admin/oauth/microsoft/start' });
    expect(start.statusCode).toBe(302);
    const state = new URL(start.headers['location'] as string).searchParams.get('state')!;
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/admin/oauth/microsoft/callback?code=${encodeURIComponent(ADMIN_EMAIL)}&state=${encodeURIComponent(state)}`,
      cookies: oauthBinding(start),
      headers: { 'user-agent': USER_AGENT },
      remoteAddress: OPERATOR_ADDRESS,
    });
    expect(res.statusCode).toBe(302);
    expect(res.cookies.find((c) => c.name === 'b2b_admin_session')?.value, res.headers['location'] as string).toBeTruthy();
  }

  it('an administrator’s federated sign-in records mfa.social_linked each time, with the IP address and user agent', async () => {
    await adminSignIn();
    await adminSignIn();

    const rows = await entries({ action: 'mfa.social_linked', objectId: TEST_ADMIN_ID });
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row.objectType).toBe('admin_user');
      expect(row.ipAddress ?? null).toBe(OPERATOR_ADDRESS);
      expect(row.userAgent ?? null).toBe(USER_AGENT);
      expect(row.stateAfter).toMatchObject({ provider: 'microsoft', changedFields: expect.arrayContaining(['lastUsedAt']) });
    }
  });

  it('a sign-in that creates a customer account records mfa.social_account_created, names only, with no network details', async () => {
    const email = 'social-2474@example.com';
    const start = await h.app.inject({ method: 'GET', url: customerOAuthStartUrl(storefrontBinding()) });
    const state = new URL(start.headers['location'] as string).searchParams.get('state')!;
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/auth/customer/oauth/google/callback?code=${encodeURIComponent(email)}&state=${encodeURIComponent(state)}`,
      cookies: oauthBinding(start),
      headers: { 'user-agent': USER_AGENT },
      remoteAddress: CUSTOMER_ADDRESS,
    });
    expect(res.statusCode).toBe(302);
    const created = await withSystemScope('read the created account', async () =>
      h.em().findOne(CustomerAccount, { email }),
    );
    expect(created).not.toBeNull();

    const rows = await entries({ objectId: created!.id });
    expect(rows.map((row) => [row.action, row.objectType])).toEqual([
      ['customer_account.register_social', 'customer_account'],
      ['mfa.social_account_created', 'customer_account'],
    ]);
    const entry = rows[1]!;
    expect(entry.ipAddress ?? null).toBeNull();
    expect(entry.userAgent ?? null).toBeNull();
    expect(Object.keys(entry.stateAfter ?? {}).sort()).toEqual(['changedFields', 'id', 'linkedAt', 'provider']);
    expect(JSON.stringify(entry.stateAfter)).not.toContain(email);
  });
});
