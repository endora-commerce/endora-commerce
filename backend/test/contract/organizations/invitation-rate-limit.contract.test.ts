import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { OTHER_TEST_CUSTOMER_ID, OTHER_TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { dropOrganizationRoleCache } from './organization-role-fixtures.js';

/**
 * An organization may create at most 30 invitations an hour, counted per
 * organization: the 31st is the platform's `429 RATE_LIMITED`, with
 * `Retry-After`, and another organization's administrator is unaffected.
 *
 * The count is in Redis, not the host's per-client limiter, so it holds on a
 * harness that leaves that limiter off. Two processes sharing it:
 * `test/integration/organizations/invitation-limit-shared.test.ts`.
 */

const INVITATIONS = '/api/v1/organizations/mine/invitations';
const LIMIT = 30;

describe('POST /api/v1/organizations/mine/invitations — per-organization limit', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
    await seedOtherTestCustomer(h.em());
    // The other organization's buyer becomes its administrator, so it may invite.
    await h.em().execute(`update "customer_accounts" set "organization_role_id" = ? where "id" = ?`, [
      await predefinedRoleIdOf(h.em(), OTHER_TEST_ORGANIZATION_ID, 'administrator'),
      OTHER_TEST_CUSTOMER_ID,
    ]);
    dropOrganizationRoleCache(h, OTHER_TEST_ORGANIZATION_ID);
  }, 120_000);

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const invite = (session: string) =>
    h.app.inject({
      method: 'POST',
      url: INVITATIONS,
      payload: { email: `limit-${randomUUID().slice(0, 12)}@example.com` },
      cookies: { b2b_session: session },
    });

  it(`refuses the ${LIMIT + 1}st invitation of one organization within the hour; another organization is unaffected`, async () => {
    const statuses: number[] = [];
    for (let i = 0; i < LIMIT; i += 1) statuses.push((await invite('stub-customer-session')).statusCode);
    expect(statuses).toEqual(Array(LIMIT).fill(201));

    const refused = await invite('stub-customer-session');
    expect(refused.statusCode).toBe(429);
    expect((refused.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.RATE_LIMITED);
    expect(refused.headers['retry-after']).toBeDefined();

    const other = await invite('stub-customer-session-other-org');
    expect(other.statusCode, other.body).toBe(201);
  });
});
