import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AdminRole, AdminUser, OrganizationSalesRepAssignment } from '../../helpers/package-entities.js';
import { randomUUID } from 'crypto';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { ADMIN_COOKIES, TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { runWithTenantContext, type TenantContext } from '../../../src/tenancy/tenant-context.js';
import { Refund, ReturnCase, ReturnCaseItem } from '../../helpers/package-entities.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { insertOrderItemRow, insertOrderRow } from '../../helpers/order-rows.js';
import type { ReturnRefundReadPort } from '@endora-commerce/contracts';

/**
 * Feature 050 US1 — the tenant guard confines the returns admin surface. A
 * sales-rep granted `returns:read`/`returns:write` and assigned to Org A only
 * MUST NOT see or act on an Org B return case (historically `getByIdForAdmin`
 * / admin list loaded by id/params with no assignment filter).
 */
describe('Returns — cross-tenant scoping (feature 050 US1)', () => {
  let h: BackendServerHandle;
  let repCookie: string;
  let orgAId: string;
  let orgBId: string;
  let returnAId: string;
  let returnBId: string;
  const OTHER_REP_ID = randomUUID();
  // Issue #2537 — a settled case on each side of the scope, each with a line
  // and a refund carrying a corrective invoice, and a buyer's own case.
  const stamp = randomUUID().slice(0, 8);
  const settled = {
    A: { id: '', orderId: '', invoiceId: randomUUID(), productName: `2537 line A ${stamp}` },
    B: { id: '', orderId: '', invoiceId: randomUUID(), productName: `2537 line B ${stamp}` },
  };
  let buyerCaseId = '';
  const buyerProductName = `2537 buyer line ${stamp}`;

  beforeAll(async () => {
    h = await setupBackendServer();
    orgAId = randomUUID();
    orgBId = randomUUID();

    await withSystemScope('test seed', async () => {
      const em = h.em();
      let role = await em.findOne(AdminRole, { code: 'sales_representative' });
      if (!role) {
        role = em.create(AdminRole, {
          code: 'sales_representative',
          name: 'Sales Representative',
          permissions: ['returns:read', 'returns:write'],
        });
      } else {
        for (const p of ['returns:read', 'returns:write']) {
          if (!role.permissions.includes(p)) role.permissions = [...role.permissions, p];
        }
      }
      await em.persist(role).flush();

      const rep = em.create(AdminUser, {
        email: `sales-rep-050-ret-${Date.now()}@r.local`,
        passwordHash: 'x'.repeat(60),
        adminRoleId: role.id,
        firstName: '050',
        lastName: 'Rep',
      });
      await em.persist(rep).flush();
      await em.persist([
        em.create(OrganizationSalesRepAssignment, { organizationId: orgAId, adminUserId: rep.id }),
        // #305 — Org B is another representative's: an unassigned organization
        // is in every representative's reach.
        em.create(OrganizationSalesRepAssignment, { organizationId: orgBId, adminUserId: OTHER_REP_ID }),
      ]).flush();

      repCookie = `stub-sales-rep-050-ret-${Date.now()}`;
      ADMIN_COOKIES[repCookie] = { adminUserId: rep.id };

      const em2 = h.em();
      // `return_cases.order_id` references `orders(id)` (#2695): each case names a real order.
      settled.A.orderId = await insertOrderRow(em2, { organization_id: orgAId });
      settled.B.orderId = await insertOrderRow(em2, { organization_id: orgBId });
      const rcA = em2.create(ReturnCase, {
        kind: 'return', orderId: await insertOrderRow(em2, { organization_id: orgAId }), salesChannelId: randomUUID(),
        customerAccountId: randomUUID(), organizationId: orgAId, statusCode: 'requested',
        currency: 'PLN', submittedAt: new Date(),
      });
      const rcB = em2.create(ReturnCase, {
        kind: 'return', orderId: await insertOrderRow(em2, { organization_id: orgBId }), salesChannelId: randomUUID(),
        customerAccountId: randomUUID(), organizationId: orgBId, statusCode: 'requested',
        currency: 'PLN', submittedAt: new Date(),
      });
      await em2.persist([rcA, rcB]).flush();
      returnAId = rcA.id;
      returnBId = rcB.id;

      for (const side of ['A', 'B'] as const) {
        const rc = em2.create(ReturnCase, {
          kind: 'return', orderId: settled[side].orderId, salesChannelId: randomUUID(),
          customerAccountId: randomUUID(), organizationId: side === 'A' ? orgAId : orgBId, statusCode: 'refunded',
          currency: 'PLN', submittedAt: new Date(), resolutionType: 'refund', approvedDeliveryRefund: '5.00',
        });
        await em2.persist(rc).flush();
        settled[side].id = rc.id;
        await em2.persist([
          // `return_case_items.order_item_id` references `order_items(id)` (#2702): each line names a real one.
          em2.create(ReturnCaseItem, {
            returnCaseId: rc.id, orderItemId: await insertOrderItemRow(em2, { order_id: settled[side].orderId }),
            productId: randomUUID(),
            productName: settled[side].productName, quantity: 1, defaultRefundAmount: '10.00', approvedRefundAmount: '10.00',
          }),
          em2.create(Refund, {
            returnCaseId: rc.id, resolutionType: 'refund', amount: '15.00', currency: 'PLN', settlementState: 'issued',
            correctiveInvoiceId: settled[side].invoiceId, correctiveInvoiceOutcome: 'issued',
          }),
        ]).flush();
      }

      // Issue #1364 — a complaint settled with money on side B's order: what an
      // invoice issued afterwards takes off the line, and only B's scope reads it.
      const complaintB = em2.create(ReturnCase, {
        kind: 'complaint', orderId: settled.B.orderId, salesChannelId: randomUUID(),
        customerAccountId: randomUUID(), organizationId: orgBId, statusCode: 'resolved',
        currency: 'PLN', submittedAt: new Date(), resolutionType: 'refund',
      });
      await em2.persist(complaintB).flush();
      await em2.persist(
        em2.create(ReturnCaseItem, {
          returnCaseId: complaintB.id, orderItemId: await insertOrderItemRow(em2, { order_id: settled.B.orderId }),
          productId: randomUUID(),
          productName: settled.B.productName, quantity: 1, defaultRefundAmount: '4.00', approvedRefundAmount: '4.00',
        }),
      ).flush();

      const buyerOrderId = await insertOrderRow(em2, { organization_id: TEST_ORGANIZATION_ID });
      const buyerCase = em2.create(ReturnCase, {
        kind: 'return', orderId: buyerOrderId, salesChannelId: randomUUID(),
        customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID, statusCode: 'requested',
        currency: 'PLN', submittedAt: new Date(),
      });
      await em2.persist(buyerCase).flush();
      buyerCaseId = buyerCase.id;
      await em2.persist(
        em2.create(ReturnCaseItem, {
          returnCaseId: buyerCase.id, orderItemId: await insertOrderItemRow(em2, { order_id: buyerOrderId }),
          productId: randomUUID(),
          productName: buyerProductName, quantity: 1, defaultRefundAmount: '10.00',
        }),
      ).flush();
      await seedOtherTestCustomer(em2);
    });
  });

  afterAll(async () => {
    await h.em().getConnection().execute('delete from organization_sales_rep_assignments where admin_user_id = ?', [OTHER_REP_ID]);
    delete ADMIN_COOKIES[repCookie];
    await teardownBackendServer(h);
  });

  it('scoped sales-rep admin returns list contains only assigned-org cases', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/returns',
      cookies: { b2b_session: repCookie },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { rows: Array<{ id: string }> } };
    const ids = body.data.rows.map((r) => r.id);
    expect(ids).toContain(returnAId);
    expect(ids).not.toContain(returnBId);
  });

  it('scoped sales-rep cannot act on an unassigned org return (404)', async () => {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/returns/${returnBId}/authorize`,
      cookies: { b2b_session: repCookie },
    });
    expect(res.statusCode).toBe(404);
  });

  it('platform admin still sees both orgs', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/returns',
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { data: { rows: Array<{ id: string }> } };
    const ids = body.data.rows.map((r) => r.id);
    expect(ids).toContain(returnAId);
    expect(ids).toContain(returnBId);
  });

  const errorOf = (res: { json(): unknown }) => {
    const { requestId: _requestId, ...rest } = (res.json() as { error: Record<string, unknown> }).error;
    return rest;
  };
  const asRep = () => ({ b2b_session: repCookie });

  it('answers the detail of a case outside the scope exactly as an unknown case, serving none of its lines and no refund (#2537)', async () => {
    const detail = (id: string) => h.app.inject({ method: 'GET', url: `/api/v1/admin/returns/${id}`, cookies: asRep() });
    const foreign = await detail(settled.B.id);
    const unknown = await detail(randomUUID());
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign)).toEqual(errorOf(unknown));
    expect(foreign.body).not.toContain(settled.B.productName);
    expect(foreign.body).not.toContain(settled.B.invoiceId);

    const own = await detail(settled.A.id);
    expect(own.statusCode, own.body).toBe(200);
    const data = (own.json() as {
      data: { items: Array<{ productName: string }>; correctiveInvoice: { invoiceId: string | null } | null };
    }).data;
    expect(data.items.map((item) => item.productName)).toEqual([settled.A.productName]);
    expect(data.correctiveInvoice).toMatchObject({ invoiceId: settled.A.invoiceId });
  });

  it('answers a buyer of another Organization with the unknown-case 404, serving none of its lines (#2537)', async () => {
    const foreignBuyer = { b2b_session: 'stub-customer-session-other-org' };
    const foreign = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${buyerCaseId}`, cookies: foreignBuyer });
    const unknown = await h.app.inject({ method: 'GET', url: `/api/v1/returns/${randomUUID()}`, cookies: foreignBuyer });
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign)).toEqual(errorOf(unknown));
    expect(foreign.body).not.toContain(buyerProductName);

    const own = await h.app.inject({
      method: 'GET',
      url: `/api/v1/returns/${buyerCaseId}`,
      cookies: { b2b_session: 'stub-customer-session' },
    });
    expect(own.statusCode, own.body).toBe(200);
    expect((own.json() as { data: { items: Array<{ productName: string }> } }).data.items.map((item) => item.productName)).toEqual([
      buyerProductName,
    ]);
  });

  it('reads no refund, returned quantity, refunded charge or price reduction of another Organization through the refund read port (#2537, #1364)', async () => {
    const port = (h.container.cradle as unknown as { returnRefundReadPort: ReturnRefundReadPort }).returnRefundReadPort;
    const singleOrg = (organizationId: string): TenantContext => ({
      mode: 'single-org',
      organizationId,
      actor: { kind: 'admin', id: 'returns-cross-tenant-2537' },
    });
    const read = (organizationId: string, orderId: string) =>
      runWithTenantContext(singleOrg(organizationId), async () => ({
        refunds: await port.listForOrder(orderId),
        quantities: await port.listReturnedQuantities(orderId),
        charges: await port.listRefundedCharges(orderId),
        reductions: await port.listPriceReductions(orderId),
      }));

    const foreign = await read(orgAId, settled.B.orderId);
    expect(foreign.refunds).toEqual([]);
    expect(foreign.quantities).toEqual([]);
    expect(foreign.reductions).toEqual([]);
    expect(foreign.charges).toEqual((await read(orgAId, randomUUID())).charges);
    expect(Number(foreign.charges.delivery)).toBe(0);
    expect(Number(foreign.charges.surcharge)).toBe(0);

    const own = await read(orgBId, settled.B.orderId);
    expect(own.refunds).toEqual([expect.objectContaining({ resolutionType: 'refund', settlementState: 'issued' })]);
    expect(own.quantities).toEqual([expect.objectContaining({ quantity: 1 })]);
    expect(Number(own.charges.delivery)).toBe(5);
    expect(own.reductions).toEqual([expect.objectContaining({ gross: '4.00' })]);
  });

  it('refuses recording a shipment on a case outside the scope, writing nothing (#2537)', async () => {
    const shipments = async (caseId: string) =>
      Number(
        (
          await h.em().getConnection().execute<Array<{ count: number }>>(
            'select count(*)::int as count from "return_shipments" where "return_case_id" = ?',
            [caseId],
          )
        )[0]!.count,
      );
    const record = (id: string) =>
      h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${id}/shipments`,
        cookies: asRep(),
        payload: { direction: 'inbound' },
      });

    const foreign = await record(settled.B.id);
    const unknown = await record(randomUUID());
    expect(unknown.statusCode).toBe(404);
    expect(foreign.statusCode).toBe(404);
    expect(errorOf(foreign)).toEqual(errorOf(unknown));
    expect(await shipments(settled.B.id)).toBe(0);

    const own = await record(settled.A.id);
    expect(own.statusCode, own.body).toBe(201);
    expect(await shipments(settled.A.id)).toBe(1);
  });
});
