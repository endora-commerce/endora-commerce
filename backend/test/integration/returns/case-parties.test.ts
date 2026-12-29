import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CustomerAccountReadPort, OrganizationDetailsPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { CustomerAccount } from '../../helpers/package-entities.js';
import { ADMIN_COOKIE, anyReasonId, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { makeMember, makeOrganization, releaseMembers, type ReturnsFixtureMember } from './organization-fixtures.js';

/**
 * Issue #3791 — the admin's list and case name the customer and the organization, within
 * the reader's reach, and no name comes back once the account is erased.
 */
describe('returns — who filed the case, in the admin', () => {
  let h: BackendServerHandle;
  let organizationId: string;
  let otherOrganizationId: string;
  let member: ReturnsFixtureMember;
  let rep: { cookies: { b2b_session: string }; undo: () => void };
  let otherRep: { cookies: { b2b_session: string }; undo: () => void };

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    organizationId = await makeOrganization(h.em(), '3791 mine');
    otherOrganizationId = await makeOrganization(h.em(), '3791 other');
    member = await makeMember(h.em(), organizationId, 'member', { label: 'Filer' });
    rep = await seedCrmSalesRep(h.em(), [organizationId], ['returns:read']);
    otherRep = await seedCrmSalesRep(h.em(), [otherOrganizationId], ['returns:read']);
  });
  afterAll(async () => {
    rep?.undo();
    otherRep?.undo();
    releaseMembers();
    await teardownBackendServer(h);
  });

  async function fileAs(who: ReturnsFixtureMember): Promise<string> {
    const { orderId, itemIds } = await seedReturnableOrder(h.em(), {
      organizationId: who.organizationId,
      placedByCustomerAccountId: who.id,
    });
    const res = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: { b2b_session: who.cookie },
      payload: {
        orderId,
        kind: 'complaint',
        lines: [{ orderItemId: itemIds[0], quantity: 1, reasonId: await anyReasonId(h.em()), description: 'It rattles.', serialNumber: 'SN-1' }],
      },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  }

  interface Named {
    id: string;
    customerName: string | null;
    organizationName: string | null;
  }
  const rowOf = async (cookies: Record<string, string>, id: string): Promise<Named | undefined> => {
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/returns?pageSize=200', cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { rows: Named[] } }).data.rows.find((r) => r.id === id);
  };
  const detailOf = async (cookies: Record<string, string>, id: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: Record<string, unknown> }).data;
  };
  const ORG_NAME = expect.stringMatching(/^3791 mine /);

  it('names both on the list and the case, with one lookup of each per page', async () => {
    await fileAs(member);
    const id = await fileAs(member);
    const customers = vi.spyOn(h.container.resolve<CustomerAccountReadPort>('customerAccountReadPort'), 'findByIds');
    const organizations = vi.spyOn(h.container.resolve<OrganizationDetailsPort>('organizationDetailsPort'), 'findByIds');
    try {
      expect(await rowOf(ADMIN_COOKIE, id)).toMatchObject({ customerName: 'WP14 Filer', organizationName: ORG_NAME });
      expect(customers).toHaveBeenCalledTimes(1);
      expect(organizations).toHaveBeenCalledTimes(1);
    } finally {
      customers.mockRestore();
      organizations.mockRestore();
    }
    expect(await detailOf(ADMIN_COOKIE, id)).toMatchObject({
      customer: { id: member.id, name: 'WP14 Filer' },
      organization: { id: organizationId, name: ORG_NAME, hasPage: true },
      items: [{ description: 'It rattles.', serialNumber: 'SN-1' }],
    });
  });

  it('leaves the buyer’s view without them', async () => {
    const id = await fileAs(member);
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${id}`, cookies: { b2b_session: member.cookie } });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: object }).data;
    expect(data).not.toHaveProperty('customer');
    expect(data).not.toHaveProperty('organization');
  });

  it('keeps a sales representative to their reach: the case, and the account that has since moved', async () => {
    const mover = await makeMember(h.em(), organizationId, 'member', { label: 'Mover' });
    const id = await fileAs(mover);
    expect(await rowOf(rep.cookies, id)).toMatchObject({ customerName: 'WP14 Mover', organizationName: ORG_NAME });
    expect(await rowOf(otherRep.cookies, id)).toBeUndefined();

    // The account belongs to the other representative's organization now; the case stays.
    const { organizationRoleId } = await h.em().fork().findOneOrFail(
      CustomerAccount,
      { id: (await makeMember(h.em(), otherOrganizationId, 'member')).id },
      { filters: false },
    );
    await h.em().fork().nativeUpdate(CustomerAccount, { id: mover.id }, { organizationId: otherOrganizationId, organizationRoleId }, { filters: false });
    expect(await rowOf(rep.cookies, id)).toMatchObject({ customerName: null, organizationName: ORG_NAME });
    expect(await detailOf(rep.cookies, id)).toMatchObject({ customer: null, organization: { id: organizationId } });
    expect(await rowOf(ADMIN_COOKIE, id)).toMatchObject({ customerName: 'WP14 Mover' });
  });

  it('names nobody once the account is erased', async () => {
    const gone = await makeMember(h.em(), organizationId, 'member', { label: 'Gone' });
    const id = await fileAs(gone);
    await h.em().fork().nativeUpdate(CustomerAccount, { id: gone.id }, { anonymizedAt: new Date() }, { filters: false });
    expect(await rowOf(ADMIN_COOKIE, id)).toMatchObject({ customerName: null, organizationName: ORG_NAME });
    expect(await detailOf(ADMIN_COOKIE, id)).toMatchObject({ customer: null });
  });
});
