import { ERROR_CODES } from '@endora-commerce/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ManifestReconciler } from '../../../src/kernel/settings/manifest-reconciler.js';
import { manifest as customersManifest } from '../../../../packages/modules/customers/src/manifest.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { moveAccountToOrganization, predefinedRoleIdOf } from '../../helpers/seed-organization-roles.js';

/**
 * Feature 040, US5 — admin customer-detail actions: org assign/unassign,
 * addresses, NIP/VAT validate, and the read-only history panels.
 */
describe('Admin customer detail actions (US5)', () => {
  let h: BackendServerHandle;
  const admin = { b2b_session: 'stub-admin-session' };

  beforeAll(async () => {
    h = await setupBackendServer();
    const reconciler = new ManifestReconciler(h.em());
    await reconciler.apply([customersManifest.settings!]);
    await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/customers.allow_registration_without_organization/value',
      cookies: admin,
      payload: { scope: 'all', value: true },
    });
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function newCustomer(): Promise<string> {
    const email = `det-${Date.now()}-${Math.floor(Math.random() * 1e6)}@example.test`;
    await h.app.inject({
      method: 'POST',
      url: '/api/v1/customers/register',
      payload: { email, password: 'a-very-strong-pass', firstName: 'Det', lastName: 'Act', acceptedTermsVersion: 'v1' },
    });
    return (await h.em().findOne(CustomerAccount, { email }))!.id;
  }

  /**
   * D-178 U1 — the detach operation moves the customer to their own personal
   * organisation instead of nulling the column.
   *
   * The last line asserted `toBeNull()` until D-178, which is what the shipped
   * button produced: a first-class operator workflow whose only possible outcome
   * was an account that could not place an order, submit an RFQ or read an
   * address. The operator's intent is unchanged and so is the route, the
   * permission and the audit verb; the destination is a real tenant now.
   */
  it('assigns a customer to an organization and detaches them back to their own', async () => {
    const id = await newCustomer();
    // Registration already put this account in its own personal organisation,
    // so the detach has somewhere to go back to.
    const personalOrganizationId = (await h.em().findOne(CustomerAccount, { id }))!.organizationId;
    expect(personalOrganizationId).not.toBe(TEST_ORGANIZATION_ID);

    const assign = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${id}/organization`,
      cookies: admin,
      payload: { organizationId: TEST_ORGANIZATION_ID },
    });
    expect(assign.statusCode).toBe(200);
    expect((assign.json() as { data: { organizationId: string } }).data.organizationId).toBe(TEST_ORGANIZATION_ID);

    const detach = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/customers/${id}/organization`,
      cookies: admin,
    });
    expect(detach.statusCode).toBe(200);
    // Their own organisation, and the one they already had — the provisioning is
    // idempotent by account id, so no second personal organisation is created.
    expect((detach.json() as { data: { organizationId: string } }).data.organizationId).toBe(
      personalOrganizationId,
    );

    h.em().clear();
    const reloaded = await h.em().findOne(CustomerAccount, { id });
    expect(reloaded!.organizationId).toBe(personalOrganizationId);
  });

  /**
   * Issue #1407 — a personal organization belongs to the person it was made
   * for (owner decision). The body takes any organization id; only the admin
   * picker hid personal ones, so the route answered `200` and wrote a second
   * customer into someone else's personal organization.
   */
  it('refuses assigning a customer to another customer’s personal organization, and lets the owner back in', async () => {
    const owner = await newCustomer();
    const stranger = await newCustomer();
    const ownerPersonalId = (await h.em().findOne(CustomerAccount, { id: owner }))!.organizationId;
    const strangerPersonalId = (await h.em().findOne(CustomerAccount, { id: stranger }))!.organizationId;

    const refused = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${stranger}/organization`,
      cookies: admin,
      payload: { organizationId: ownerPersonalId },
    });
    expect(refused.statusCode, refused.body).toBe(422);
    const error = (refused.json() as { error: { code: string; details: Record<string, unknown> } }).error;
    expect(error.code).toBe(ERROR_CODES.ORGANIZATION_PERSONAL);
    expect(error.details).toMatchObject({ code: 'assign_member', organizationId: ownerPersonalId });
    expect(typeof error.details.organizationName).toBe('string');
    h.em().clear();
    expect((await h.em().findOne(CustomerAccount, { id: stranger }))!.organizationId).toBe(strangerPersonalId);

    // The owner, moved to a company, may be assigned back to their own.
    const away = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${owner}/organization`,
      cookies: admin,
      payload: { organizationId: TEST_ORGANIZATION_ID },
    });
    expect(away.statusCode, away.body).toBe(200);
    const back = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${owner}/organization`,
      cookies: admin,
      payload: { organizationId: ownerPersonalId },
    });
    expect(back.statusCode, back.body).toBe(200);
    expect((back.json() as { data: { organizationId: string } }).data.organizationId).toBe(ownerPersonalId);
  });

  /**
   * Issue #2147 — the owner moved back into their own personal organization
   * holds the role provisioning gave them (Administrator, owner ruling PR-3 of
   * `specs/170-organization-roles/`), not the target's Member.
   */
  it('gives the owner moved back into their own personal organization the role provisioning gave them', async () => {
    const owner = await newCustomer();
    const provisioned = (await h.em().findOne(CustomerAccount, { id: owner }))!;
    const ownerPersonalId = provisioned.organizationId;
    const administratorRoleId = provisioned.organizationRoleId;

    const away = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${owner}/organization`,
      cookies: admin,
      payload: { organizationId: TEST_ORGANIZATION_ID },
    });
    expect(away.statusCode, away.body).toBe(200);
    const back = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${owner}/organization`,
      cookies: admin,
      payload: { organizationId: ownerPersonalId },
    });
    expect(back.statusCode, back.body).toBe(200);

    h.em().clear();
    const returned = (await h.em().findOne(CustomerAccount, { id: owner }))!;
    expect(returned.organizationId).toBe(ownerPersonalId);
    expect(returned.organizationRoleId).toBe(administratorRoleId);

    // Assigning the owner to the personal organization they already stand in
    // keeps that role: it does not demote them to Member.
    const again = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${owner}/organization`,
      cookies: admin,
      payload: { organizationId: ownerPersonalId },
    });
    expect(again.statusCode, again.body).toBe(200);
    h.em().clear();
    expect((await h.em().findOne(CustomerAccount, { id: owner }))!.organizationRoleId).toBe(administratorRoleId);
  });

  /**
   * Review of PR #2186 — the Administrator default is the recorded owner's
   * alone. A customer another customer's personal organization took as Member
   * before #1407 (which shipped no data repair), assigned to it again, does
   * not move, so the #1407 refusal is not asked: an operator holding
   * `customers:manage` alone must not make them its Administrator, which
   * `organizations:manage-roles` gates.
   */
  it('keeps a non-owner already in another customer’s personal organization its Member when assigned to it again', async () => {
    const owner = await newCustomer();
    const stranger = await newCustomer();
    const ownerPersonalId = (await h.em().findOne(CustomerAccount, { id: owner }))!.organizationId;
    await moveAccountToOrganization(h.em(), stranger, ownerPersonalId, 'member');
    const memberRoleId = await predefinedRoleIdOf(h.em(), ownerPersonalId, 'member');
    const administratorRoleId = await predefinedRoleIdOf(h.em(), ownerPersonalId, 'administrator');

    const again = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${stranger}/organization`,
      cookies: admin,
      payload: { organizationId: ownerPersonalId },
    });
    expect(again.statusCode, again.body).toBe(200);

    h.em().clear();
    const after = (await h.em().findOne(CustomerAccount, { id: stranger }))!;
    expect(after.organizationId).toBe(ownerPersonalId);
    expect(after.organizationRoleId).toBe(memberRoleId);
    expect(after.organizationRoleId).not.toBe(administratorRoleId);
  });

  /**
   * `specs/173-b2c-address-book-merge/` release 1 (OD-5, OD-6) — the personal
   * book is retired: an admin cannot add to it, and the card reads the
   * Organization book with only the rows the retirement job refused under
   * `personal`. This test asserted a `201` and one personal row until #798
   * retired the write.
   */
  it('refuses adding a personal address, and lists the customer’s books', async () => {
    const id = await newCustomer();
    const create = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${id}/addresses`,
      cookies: admin,
      payload: { kind: 'delivery', recipientName: 'Jan', street: 'ul. 1', city: 'Wwa', postalCode: '00-001', country: 'PL' },
    });
    expect(create.statusCode).toBe(410);
    expect((create.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.CUSTOMER_ADDRESS_BOOK_RETIRED);

    const list = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/customers/${id}/addresses`,
      cookies: admin,
    });
    expect(list.statusCode).toBe(200);
    const book = (list.json() as { data: { organization: unknown[]; personal: unknown[] } }).data;
    expect(Array.isArray(book.organization)).toBe(true);
    // Nothing was written, and a fresh account has no refused rows.
    expect(book.personal).toEqual([]);
  });

  it('validates a NIP/VAT number', async () => {
    const id = await newCustomer();
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/customers/${id}/vat-validate`,
      cookies: admin,
      payload: { taxId: 'PL0000000099', countryCode: 'PL' },
    });
    expect(res.statusCode).toBe(200);
    expect((res.json() as { data: { outcome: string } }).data.outcome).toBe('validated');
  });

  it('returns read-only orders / quote-requests / carts panels', async () => {
    const id = await newCustomer();
    const orders = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${id}/orders`, cookies: admin });
    expect(orders.statusCode).toBe(200);
    expect((orders.json() as { data: unknown[] }).data).toEqual([]);

    const rfqs = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${id}/quote-requests`, cookies: admin });
    expect(rfqs.statusCode).toBe(200);
    expect((rfqs.json() as { data: unknown[] }).data).toEqual([]);

    const carts = await h.app.inject({ method: 'GET', url: `/api/v1/admin/customers/${id}/carts`, cookies: admin });
    expect(carts.statusCode).toBe(200);
    expect((carts.json() as { data: { current: unknown; abandoned: unknown[] } }).data).toMatchObject({
      current: null,
      abandoned: [],
    });
  });
});
