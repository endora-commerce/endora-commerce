import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ReturnCaseDetail, SubmitWithdrawalResult, WithdrawalAvailability, GuestCaseView } from '@endora-commerce/contracts';
import { Organization } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { bindOrganizationsToFixtureChannelsSql } from '../../helpers/sales-channel-access.js';
import { ADMIN_COOKIE, resetReturnGraph, seedReturnableOrder } from './helpers.js';
import { asMember, makeMember, releaseMembers, submitCase, type ReturnsFixtureMember } from './organization-fixtures.js';
import { overrideReturnsSetting } from './notification-jobs.js';
import { complaintReasonId } from './off-platform-fixtures.js';
import { allowGuests, fileGuestCase, track } from './guest-fixtures.js';

const ADDRESS_CODE = 'returns.return_address';
const COST_CODE = 'returns.return_shipping_cost_bearer';
const ADDRESS = { name: 'Returns desk', street: 'Magazynowa 1', postalCode: '00-001', city: 'Warszawa', countryCode: 'PL' };

/**
 * Issues #3777 and #3896 — the customer's case says where the goods go back to, read live, and
 * who pays for sending them, as stated when the case was filed; the withdrawal form says the
 * latter before the consumer sends it. A malformed address is refused when it is saved.
 *
 * Both are said only while the customer still has goods to send: not before an ordinary return
 * or a complaint is authorized (the address), not of goods that never left the shop, and not once
 * the goods are back or proven on their way (round 2 of #3777 / #3896).
 */
describe('returns — the return address and who pays for sending the goods back (#3777, #3896)', () => {
  let h: BackendServerHandle;
  let consumer: ReturnsFixtureMember;
  /** A business's buyer: their return is an ordinary one, never a consumer's withdrawal. */
  let buyer: ReturnsFixtureMember;
  const undo: Array<() => Promise<void>> = [];

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    const em = h.em();
    const id = randomUUID();
    const businessId = randomUUID();
    for (const [orgId, isPersonal] of [[id, true], [businessId, false]] as const) {
      em.create(Organization, {
        id: orgId,
        path: `/${orgId}/`,
        name: `3896 ${isPersonal ? 'Consumer' : 'Business'} ${orgId.slice(0, 8)}`,
        taxId: isPersonal ? null : `PL${orgId.replace(/\D/g, '').padEnd(10, '7').slice(0, 10)}`,
        status: 'active',
        vatStatus: 'vat_payer',
        isPersonal,
        registeredAddress: { street: '-', city: '-', postalCode: '-', country: 'PL' },
      } as never);
    }
    await em.flush();
    await bindOrganizationsToFixtureChannelsSql(em, [id, businessId]);
    consumer = await makeMember(em, id, 'administrator', { label: 'Cost3896' });
    buyer = await makeMember(em, businessId, 'administrator', { label: 'Buyer3777' });
  });
  afterAll(async () => {
    for (const restore of undo.reverse()) await restore();
    releaseMembers();
    await resetReturnGraph(h.em());
    await teardownBackendServer(h);
  });

  const set = async (code: string, value: unknown) => undo.push(await overrideReturnsSetting(h, code, value));
  const order = async () =>
    (await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id })).orderId;
  const withdraw = async (orderId: string): Promise<string> => {
    const res = await asMember(h, consumer, 'POST', `/api/v1/orders/${orderId}/withdrawal`, {
      submissionId: randomUUID(),
      consumerName: 'Ewa Nowak',
      confirmationEmail: consumer.email,
      scope: 'whole_order',
      confirm: true,
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: SubmitWithdrawalResult }).data.returnCase.id;
  };
  const asCustomer = async (id: string, member = consumer) => {
    const res = await asMember(h, member, 'GET', `/api/v1/returns/${id}`);
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: ReturnCaseDetail }).data;
  };
  const asAdmin = async (id: string) => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies: ADMIN_COOKIE });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: ReturnCaseDetail }).data;
  };
  const admin = async (method: 'POST' | 'PUT', url: string, payload?: object) => {
    const res = await h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
    expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
    return res;
  };
  const authorize = (id: string) => admin('POST', `/api/v1/admin/returns/${id}/authorize`);
  const file = async (kind: 'return' | 'complaint'): Promise<string> => {
    const seeded = await seedReturnableOrder(h.em(), { organizationId: buyer.organizationId, placedByCustomerAccountId: buyer.id });
    const res = await submitCase(h, buyer, seeded, { kind });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { data: { id: string } }).data.id;
  };
  /** An order nothing was done with yet: nothing left the shop, so nothing comes back. */
  const unsentOrder = async () =>
    (await seedReturnableOrder(h.em(), { organizationId: consumer.organizationId, placedByCustomerAccountId: consumer.id, status: 'new' }))
      .orderId;
  const stored = async (id: string) =>
    (
      (await h.em().getConnection().execute(
        'select "stated_cost_bearer" as "stated", "return_cost_bearer" as "recorded" from "return_cases" where "id" = ?',
        [id],
      )) as Array<{ stated: string | null; recorded: string }>
    )[0]!;

  it('tells the withdrawal form who pays, and says nothing while the setting states nothing', async () => {
    const orderId = await order();
    const availability = async () => {
      const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
      expect(res.statusCode, res.body).toBe(200);
      return (res.json() as { data: WithdrawalAvailability }).data;
    };
    expect(await availability()).not.toHaveProperty('returnCostBearer');
    await set(COST_CODE, 'customer');
    expect((await availability()).returnCostBearer).toBe('customer');
  });

  it('stores what it stated at filing, shows it with the live address to the customer only', async () => {
    await set(COST_CODE, 'customer');
    await set(ADDRESS_CODE, ADDRESS);
    const id = await withdraw(await order());

    expect(await stored(id)).toEqual({ stated: 'customer', recorded: 'customer' });
    expect((await asCustomer(id)).returnShipping).toEqual({ address: ADDRESS, costBearer: 'customer' });
    expect(await asAdmin(id)).not.toHaveProperty('returnShipping');

    // The setting changes afterwards: the case says what it said; the address is read live.
    const moved = { ...ADDRESS, street: 'Składowa 2', city: 'Kraków', postalCode: '30-001' };
    await set(COST_CODE, 'shop');
    await set(ADDRESS_CODE, moved);
    expect((await asCustomer(id)).returnShipping).toEqual({ address: moved, costBearer: 'customer' });
    expect(await stored(id)).toEqual({ stated: 'customer', recorded: 'customer' });
  });

  it('says nothing of the cost on a case filed before anything was stated', async () => {
    await set(COST_CODE, 'shop');
    await set(ADDRESS_CODE, null);
    const id = await withdraw(await order());
    await h.em().getConnection().execute('update "return_cases" set "stated_cost_bearer" = null where "id" = ?', [id]);
    expect(await asCustomer(id)).not.toHaveProperty('returnShipping');
  });

  it('shows nothing on a resolved case', async () => {
    await set(COST_CODE, 'shop');
    await set(ADDRESS_CODE, ADDRESS);
    const id = await withdraw(await order());
    expect((await asCustomer(id)).returnShipping).toEqual({ address: ADDRESS, costBearer: 'shop' });
    await h.em().getConnection().execute('update "return_cases" set "resolution_type" = ? where "id" = ?', ['refund', id]);
    expect(await asCustomer(id)).not.toHaveProperty('returnShipping');
  });

  describe('only while the customer still has goods to send', () => {
    it('leaves both out once the goods are back, or proven on their way; a parcel without proof keeps them', async () => {
      await set(COST_CODE, 'customer');
      await set(ADDRESS_CODE, ADDRESS);
      const both = { address: ADDRESS, costBearer: 'customer' };

      const sent = await withdraw(await order());
      await admin('POST', `/api/v1/admin/returns/${sent}/shipments`, { direction: 'inbound' });
      expect((await asCustomer(sent)).returnShipping, 'a parcel nothing proves is not yet the goods').toEqual(both);
      await admin('POST', `/api/v1/admin/returns/${sent}/shipments`, { direction: 'inbound', externalReference: 'TRACK-3777' });
      expect(await asCustomer(sent)).not.toHaveProperty('returnShipping');

      const back = await withdraw(await order());
      await authorize(back);
      expect((await asCustomer(back)).returnShipping).toEqual(both);
      await admin('POST', `/api/v1/admin/returns/${back}/transition`, { to: 'received' });
      expect(await asCustomer(back)).not.toHaveProperty('returnShipping');
      expect(await stored(back), 'what was stated stays recorded').toEqual({ stated: 'customer', recorded: 'customer' });
    });

    it('says nothing of the cost of goods that never left, and says it once they are expected after all', async () => {
      await set(COST_CODE, 'customer');
      await set(ADDRESS_CODE, ADDRESS);
      const orderId = await unsentOrder();
      const res = await asMember(h, consumer, 'GET', `/api/v1/orders/${orderId}/withdrawal`);
      expect(res.statusCode, res.body).toBe(200);
      expect((res.json() as { data: WithdrawalAvailability }).data).not.toHaveProperty('returnCostBearer');

      const id = await withdraw(orderId);
      expect(await asCustomer(id)).not.toHaveProperty('returnShipping');
      expect(await stored(id)).toEqual({ stated: 'customer', recorded: 'customer' });

      await admin('PUT', `/api/v1/admin/returns/${id}/goods-not-expected`, { reason: null });
      expect((await asCustomer(id)).returnShipping).toEqual({ address: ADDRESS, costBearer: 'customer' });
    });

    it("shows the address of an ordinary return and of a complaint from Authorized on; a withdrawal's at once", async () => {
      await set(COST_CODE, 'customer');
      await set(ADDRESS_CODE, ADDRESS);
      const ret = await file('return');
      const complaint = await file('complaint');
      const asBuyer = (id: string) => asCustomer(id, buyer);
      expect((await asBuyer(ret)).consumerWithdrawal).not.toBe(true);
      expect((await asBuyer(ret)).returnShipping?.address).toBeUndefined();
      expect(await asBuyer(complaint)).not.toHaveProperty('returnShipping');

      await authorize(ret);
      await authorize(complaint);
      expect((await asBuyer(ret)).returnShipping?.address).toEqual(ADDRESS);
      expect((await asBuyer(complaint)).returnShipping).toEqual({ address: ADDRESS });

      expect((await asCustomer(await withdraw(await order()))).returnShipping?.address).toEqual(ADDRESS);
    });
  });

  describe('saving the address', () => {
    const write = (value: unknown) =>
      h.app.inject({ method: 'PUT', url: `/api/v1/admin/settings/${ADDRESS_CODE}/value`, cookies: ADMIN_COOKIE, payload: { scope: 'all', value } });

    it('refuses a malformed address and names the field', async () => {
      const res = await write({ ...ADDRESS, countryCode: 'Poland' });
      expect(res.statusCode, res.body).toBe(422);
      const error = (res.json() as { error: { code: string; message: string; details: Array<{ path: string }> } }).error;
      expect(error.code).toBe('VALIDATION_FAILED');
      expect(error.message).toBe('Choose the country of the return address.');
      expect(error.details.map((d) => d.path)).toEqual(['countryCode']);
    });

    it('takes a valid address, and none', async () => {
      undo.push(async () => void (await write(null)));
      expect((await write(ADDRESS)).statusCode).toBe(200);
      expect((await write(null)).statusCode).toBe(200);
    });
  });

  describe("a guest's complaint", () => {
    it('shows the address on the tracking page from Authorized until the goods are back, and never who pays', async () => {
      undo.push(await allowGuests(h));
      await set(COST_CODE, 'shop');
      await set(ADDRESS_CODE, ADDRESS);
      const filed = await fileGuestCase(h, await complaintReasonId(h.em()));
      const view = async () => {
        const res = await track(h, filed.trackingToken);
        expect(res.statusCode, res.body).toBe(200);
        return (res.json() as { data: GuestCaseView }).data;
      };
      expect(await view(), 'not before the complaint is authorized').not.toHaveProperty('returnShipping');
      await authorize(filed.caseId);
      expect((await view()).returnShipping).toEqual({ address: ADDRESS });
      expect((await stored(filed.caseId)).stated).toBeNull();
      await admin('POST', `/api/v1/admin/returns/${filed.caseId}/transition`, { to: 'received' });
      expect(await view()).not.toHaveProperty('returnShipping');
    });
  });
});
