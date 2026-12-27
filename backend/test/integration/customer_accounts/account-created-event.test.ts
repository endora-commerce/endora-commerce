import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CUSTOMER_ACCOUNT_CREATED_EVENT, CustomerAccountCreatedEventV1Schema, type CustomerAccountCreatedEventV1, type OrganizationDetailsPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { registrationBody } from '../../helpers/registry-lookup.js';
import { predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';
import { uniqueNip } from '../../helpers/polish-tax-id.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

/**
 * Issue #2654 — `customer_account.created.v1` is announced once for every
 * account, whichever way it is created, after its commit and never for a refused
 * one. The registration that ends in a join request is held by
 * `organizations/join-request-registration.test.ts`.
 */
const ADMIN = { b2b_session: 'stub-admin-session' };
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const PASSWORD = 'a-very-strong-pass-2654!';

type SocialLogin = { autoCreate(email: string, context: { salesChannelId: string | null }): Promise<{ id: string } | null> };

describe('customer_account.created.v1 (#2654)', () => {
  let h: BackendServerHandle;
  let stopHearing: () => void = () => {};
  const heard: Array<{ event: CustomerAccountCreatedEventV1; committed: Promise<number> }> = [];

  const email = (tag: string) => `s2654-${tag}-${randomUUID().slice(0, 8)}@example.test`;
  const sql = async <T>(query: string, params: unknown[]): Promise<T[]> =>
    (await h.orm.em.fork().getConnection().execute(query, params)) as T[];
  const accountOf = async (address: string) => {
    const rows = await sql<{ id: string; organization_id: string }>(
      'select id, organization_id from customer_accounts where email = ?',
      [address],
    );
    expect(rows).toHaveLength(1);
    return rows[0]!;
  };

  /** The read the documentation names for a subscriber that must tell a private customer from a company. */
  const isPrivate = async (): Promise<boolean | undefined> => {
    const port = (h.container.cradle as unknown as { organizationDetailsPort: OrganizationDetailsPort }).organizationDetailsPort;
    const organizationId = heard[0]!.event.organizationId;
    return (await withSystemScope('test: whose account was created', () => port.findById(organizationId)))?.isPersonal;
  };

  /** Exactly one announcement, of this account and its Organization, heard once the row could be read. */
  async function announcedOnce(address: string): Promise<string> {
    const account = await accountOf(address);
    expect(heard).toHaveLength(1);
    const { event, committed } = heard[0]!;
    expect(CustomerAccountCreatedEventV1Schema.parse(event)).toMatchObject({
      customerAccountId: account.id,
      organizationId: account.organization_id,
    });
    expect(await committed, 'the account was committed when the event was heard').toBe(1);
    return account.id;
  }

  const register = (address: string) =>
    h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: { email: address, password: PASSWORD, firstName: 'Ada', lastName: 'L', acceptedTermsVersion: 'v1' },
    });

  beforeAll(async () => {
    h = await setupBackendServer();
    await new ManifestReconciler(h.em()).apply([customersManifest.settings!]);
    const enabled = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(enabled.statusCode, enabled.body).toBeLessThan(300);
    stopHearing = h.eventBus.on(CUSTOMER_ACCOUNT_CREATED_EVENT, (payload) => {
      const event = payload as unknown as CustomerAccountCreatedEventV1;
      // A connection of its own: it sees only what has committed.
      const committed = sql('select 1 from customer_accounts where id = ?', [event.customerAccountId]).then((rows) => rows.length);
      heard.push({ event, committed });
    });
  });

  beforeEach(() => {
    heard.length = 0;
  });

  afterAll(async () => {
    stopHearing();
    await teardownBackendServer(h);
  });

  it("a customer's own registration, which also gets its default shopping list", async () => {
    const address = email('b2c');
    const res = await register(address);
    expect(res.statusCode, res.body).toBe(201);
    const accountId = await announcedOnce(address);
    expect(await isPrivate()).toBe(true);
    await expect
      .poll(() => sql('select 1 from shopping_lists where customer_account_id = ? and is_default', [accountId]).then((rows) => rows.length))
      .toBe(1);
  });

  it('a first federated sign-in', async () => {
    const address = email('social');
    const social = (h.container.cradle as unknown as { customerSocialLoginPort: SocialLogin }).customerSocialLoginPort;
    const salesChannelId = (await h.salesChannels.resolver.getSystemDefault()).id;
    expect(await social.autoCreate(address, { salesChannelId })).not.toBeNull();
    await announcedOnce(address);
    expect(await isPrivate()).toBe(true);
  });

  it('a business registration', async () => {
    const address = email('b2b');
    const taxId = `PL${uniqueNip()}`;
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/register',
      payload: registrationBody(taxId, { email: address }),
    });
    expect(res.statusCode, res.body).toBe(202);
    await announcedOnce(address);
    expect(await isPrivate()).toBe(false);
  });

  it('an accepted invitation', async () => {
    const address = email('invited');
    const invited = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/mine/invitations',
      cookies: CUSTOMER,
      payload: { email: address },
    });
    expect(invited.statusCode, invited.body).toBe(201);
    const { token } = (await h.app.inject({ method: 'GET', url: '/api/v1/_test/latest-invitation-token' })).json() as { token: string };
    const accepted = await h.app.inject({
      method: 'POST',
      url: '/api/v1/organizations/invitations/accept',
      payload: { token, password: PASSWORD, firstName: 'Ada', lastName: 'L' },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    await announcedOnce(address);
  });

  it('a member an operator creates', async () => {
    const address = email('operator');
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/members`,
      cookies: ADMIN,
      payload: {
        email: address,
        password: PASSWORD,
        firstName: 'Ada',
        lastName: 'L',
        roleId: await predefinedRoleIdOf(h.em(), TEST_ORGANIZATION_ID, 'member'),
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    await announcedOnce(address);
  });

  it('nothing for a refused registration', async () => {
    const address = email('taken');
    expect((await register(address)).statusCode).toBe(201);
    heard.length = 0;
    const again = await register(address);
    expect(again.statusCode, again.body).toBe(409);
    expect(heard).toEqual([]);
  });
});
