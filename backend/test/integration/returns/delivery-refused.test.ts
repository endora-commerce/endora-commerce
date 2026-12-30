import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { expectNoAuditValues } from '@endora-commerce/test-kit/audit';
import { AuditLogEntry } from '@endora-commerce/platform/kernel';
import { Order, OrderItem, ReturnCase } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from './helpers.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';

/**
 * Issue #2787 (PR 2) — `PUT /api/v1/admin/returns/:id/delivery-refused`: the
 * operator marks a return case *Parcel refused — never delivered*, or clears
 * the mark, until the case is settled. One Command,
 * `return_case.delivery_refused.set`, under `returns:write`; its audit entry
 * records the flag before and after and no value of the case. The case detail
 * shows the mark.
 */
describe('returns — the refused-parcel mark (#2787)', () => {
  let h: BackendServerHandle;
  let CH: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    CH = await ensureSalesChannelId(h.em(), 'ret-refused');
    await resetReturnGraph(h.em());
  });
  afterAll(async () => {
    await teardownBackendServer(h);
  });

  async function seedOrder(): Promise<{ orderId: string; itemId: string }> {
    const em = h.em().fork();
    const order = em.create(Order, {
      organizationId: TEST_ORGANIZATION_ID,
      placedByCustomerAccountId: TEST_CUSTOMER_ID,
      salesChannelId: CH,
      status: 'completed',
      paymentStatus: 'paid',
      vatMethod: 'per_rate',
      deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
      deliveryMethodId: randomUUID(),
      deliveryMethodSnapshot: { code: 'dm', name: 'DM', cost: 0 },
      paymentMethodId: randomUUID(),
      paymentMethodSnapshot: { code: 'pm', name: 'Przelew', kind: 'bank_transfer' },
      subtotal: '20.00',
      taxTotal: '4.60',
      deliveryTotal: '0.00',
      discountTotal: '0.00',
      total: '24.60',
      currency: 'PLN',
      placedAt: new Date(),
    });
    await em.persist(order).flush();
    const item = em.create(OrderItem, {
      orderId: order.id,
      productId: randomUUID(),
      productSnapshot: { sku: 'S470-SKU', name: 'S470-PRODUCT', primaryAssetUrl: null },
      quantity: 1,
      position: 0,
      unitPrice: '20.00',
      taxRate: '0.2300',
      lineTotal: '24.60',
    });
    await em.persist(item).flush();
    return { orderId: order.id, itemId: item.id };
  }

  async function received(kind: 'return' | 'complaint' = 'return'): Promise<string> {
    const { orderId, itemId } = await seedOrder();
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind, lines: [{ orderItemId: itemId, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const id = (created.json() as { data: { id: string } }).data.id;
    expect((await admin('POST', `/api/v1/admin/returns/${id}/authorize`)).statusCode).toBe(200);
    expect((await admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' })).statusCode).toBe(200);
    return id;
  }

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const mark = (id: string, deliveryRefused: unknown) => admin('PUT', `/api/v1/admin/returns/${id}/delivery-refused`, { deliveryRefused });
  const entriesOf = (id: string) =>
    h.em().fork().find(AuditLogEntry, { action: 'return_case.delivery_refused.set', objectId: id }, { orderBy: { actedAt: 'asc' } });

  it('marks and clears the case, answers its detail, and records one entry per change with the flag only', async () => {
    const id = await received();
    expect(((await admin('GET', `/api/v1/admin/returns/${id}`)).json() as { data: { deliveryRefused: unknown } }).data.deliveryRefused).toBe(false);

    const marked = await mark(id, true);
    expect(marked.statusCode, marked.body).toBe(200);
    expect((marked.json() as { data: { id: string; deliveryRefused: unknown } }).data).toMatchObject({ id, deliveryRefused: true });
    // Saying it again changes nothing and records nothing.
    expect((await mark(id, true)).statusCode).toBe(200);
    const cleared = await mark(id, false);
    expect((cleared.json() as { data: { deliveryRefused: unknown } }).data.deliveryRefused).toBe(false);

    const entries = await entriesOf(id);
    expect(entries.map((e) => [e.objectType, e.stateBefore, e.stateAfter])).toEqual([
      ['return_case', { deliveryRefused: false }, { deliveryRefused: true }],
      ['return_case', { deliveryRefused: true }, { deliveryRefused: false }],
    ]);
    expectNoAuditValues(entries as never, ['S470-PRODUCT', 'S470-SKU', '24.60', TEST_ORGANIZATION_ID]);
  });

  it('refuses a body that is not a boolean', async () => {
    const id = await received();
    expect((await mark(id, 'yes')).statusCode).toBe(400);
  });

  it('refuses the change once the case is settled, and leaves the mark as settled', async () => {
    const id = await received();
    expect((await mark(id, true)).statusCode).toBe(200);
    const items = ((await admin('GET', `/api/v1/admin/returns/${id}`)).json() as { data: { items: Array<{ id: string }> } }).data.items;
    const settle = (approvedRefundAmount: number) =>
      admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
        resolutionType: 'refund',
        lines: items.map((it) => ({ returnCaseItemId: it.id, approvedRefundAmount })),
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
      });
    // Coordinator's ruling on PR 2 — a refused parcel is refunded in full:
    // nothing may be withheld on it, and nothing is settled when it is.
    const withheld = await settle(1);
    expect(withheld.statusCode, withheld.body).toBe(422);
    expect((withheld.json() as { error: { code: string; details: { code: string } } }).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { code: 'delivery_refused_withheld', returnCaseItemId: items[0]!.id },
    });
    const open = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id }));
    expect(open.resolutionType ?? null).toBeNull();
    const settled = await settle(24.6);
    expect(settled.statusCode, settled.body).toBe(200);

    const refused = await mark(id, false);
    expect(refused.statusCode, refused.body).toBe(409);
    expect((refused.json() as { error: { code: string; details: { code: string } } }).error).toMatchObject({
      code: 'INVALID_TRANSITION',
      details: { code: 'delivery_refused_frozen' },
    });
    const rc = await withSystemScope('test: read the case', () => h.em().fork().findOneOrFail(ReturnCase, { id }));
    expect(rc.deliveryRefused).toBe(true);
  });

  it('refuses a complaint, which is about goods that were delivered', async () => {
    const id = await received('complaint');
    const res = await mark(id, true);
    expect(res.statusCode, res.body).toBe(422);
    expect((res.json() as { error: { code: string; details: { code: string } } }).error).toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { code: 'delivery_refused_not_a_return' },
    });
  });

  it('answers 404 for a case that does not exist', async () => {
    expect((await mark(randomUUID(), true)).statusCode).toBe(404);
  });
});
