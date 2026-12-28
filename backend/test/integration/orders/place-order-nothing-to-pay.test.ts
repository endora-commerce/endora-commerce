import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EmailMailerSendInput, PaymentAdapterRegistryPort, PaymentRefundPort, ShippingAdapterRegistryPort } from '@endora-commerce/contracts';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { InMemoryMailer } from '../../../../packages/modules/email/src/backend/services/mailer.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { Cart, CreditLimit, Invoice, Order, Payment, PaymentMethod } from '../../helpers/package-entities.js';
import { promotionServiceFor } from '../../helpers/promotion-service.js';
import {
  seedCartForStubCustomer,
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { clearSellerSettings, setSellerSettings } from '../invoices/helpers.js';
import { setSetting } from '../related_payers/fixtures.js';
import { anyReasonId } from '../returns/helpers.js';

const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const COUPON = 'NOTHING3575';

/**
 * Issue #3575 — an order whose total is 0 used to wait for a payment nobody would make. It is
 * paid when it is placed, whatever the payment method, and nobody is asked for money.
 */
describe('an order with nothing to pay (issue #3575)', () => {
  const mailer = new InMemoryMailer();
  let h: BackendServerHandle;
  let events: Array<{ name: string; payload: Record<string, unknown> }>;
  let unsubscribe: Array<() => void> = [];

  beforeAll(async () => {
    h = await setupBackendServer({ organizationsMailer: mailer });
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    await setSellerSettings(h);
    await promotionServiceFor(h).upsert({ code: COUPON, name: 'All of it', kind: 'percentage_off', value: 100 });
  });
  afterAll(async () => {
    if (h) await clearSellerSettings(h);
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    mailer.sent.length = 0;
    events = [];
    unsubscribe = ['order.created.v1', 'order.status_changed.v1', 'payment.received.v1'].map((name) =>
      h.eventBus.on(name as never, (payload: unknown) => {
        events.push({ name, payload: payload as Record<string, unknown> });
      }),
    );
  });
  afterEach(() => {
    for (const stop of unsubscribe) stop();
    vi.restoreAllMocks();
  });

  async function method(kind: 'bank_transfer' | 'pickup' | 'gateway' | 'credit_limit', statusOnSuccess = 'paid'): Promise<string> {
    const em = h.em();
    const row = em.create(PaymentMethod, {
      code: `ntp_${randomUUID().slice(0, 8)}`,
      name: { default: 'Nothing to pay' },
      kind,
      adapter: kind,
      status: 'active',
      statusOnPending: 'new',
      statusOnSuccess,
      statusOnFailure: 'on_hold',
    });
    await em.persist(row).flush();
    return row.id;
  }

  async function checkout(paymentMethodId: string, coupon: string | null = COUPON) {
    await seedCartForStubCustomer(h.em());
    const em = h.em();
    const cart = await em.findOneOrFail(Cart, { customerAccountId: TEST_CUSTOMER_ID, status: 'active' });
    cart.appliedPromotionCode = coupon;
    await em.flush();
    return h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId,
      },
    });
  }

  async function place(paymentMethodId: string): Promise<{ id: string; nextAction: unknown }> {
    const res = await checkout(paymentMethodId);
    expect(res.statusCode, res.body).toBe(201);
    const { data } = res.json() as { data: { id: string; total: number; nextAction?: unknown } };
    expect(Number(data.total)).toBe(0);
    return { id: data.id, nextAction: data.nextAction };
  }

  const read = <T>(fn: () => Promise<T>) => withSystemScope('test: read what the placement wrote', fn);
  const orderOf = (id: string) => read(() => h.em().fork().findOneOrFail(Order, { id }));
  const paymentsOf = (orderId: string) => read(() => h.em().fork().find(Payment, { orderId }));
  const reservationsOf = (orderId: string) =>
    h.em().getConnection().execute('select 1 from credit_limit_reservations where order_id = ?', [orderId]) as Promise<unknown[]>;
  const heard = (name: string, orderId: string) => events.filter((e) => e.name === name && e.payload['orderId'] === orderId);
  const mailsOf = (orderId: string, kind: string): EmailMailerSendInput[] =>
    mailer.sent.filter((m) => m.meta?.['kind'] === kind && m.meta?.['orderId'] === orderId);

  it.each(['bank_transfer', 'pickup', 'gateway'] as const)('is paid at placement with %s, and no adapter is asked', async (kind) => {
    const adapter = h.container.resolve<PaymentAdapterRegistryPort>('paymentAdapterRegistry').get(kind)!;
    const asked = vi.spyOn(adapter, 'onStorefrontOrderCreated');
    const { id } = await place(await method(kind));

    expect(asked).not.toHaveBeenCalled();
    expect(await orderOf(id)).toMatchObject({ status: 'paid', paymentStatus: 'paid', total: '0.00' });
    const payments = await paymentsOf(id);
    expect(payments).toHaveLength(1);
    expect(payments[0]).toMatchObject({ status: 'paid', amount: '0.00' });
    expect(payments[0]!.paidAt).toBeInstanceOf(Date);

    await expect.poll(() => heard('payment.received.v1', id)).toHaveLength(1);
    expect(heard('payment.received.v1', id)[0]!.payload).toMatchObject({ paymentId: payments[0]!.id, adapter: kind });
    expect(heard('order.status_changed.v1', id).map((e) => [e.payload['from'], e.payload['to']])).toEqual([['new', 'paid']]);
  });

  it('can be cancelled by the buyer at the initial status, and not once it moved on', async () => {
    const cancel = (id: string) => h.app.inject({ method: 'POST', url: `/api/v1/orders/${id}/cancel`, cookies: CUSTOMER });
    const offered = async (id: string) =>
      ((await h.app.inject({ method: 'GET', url: `/api/v1/orders/${id}`, cookies: CUSTOMER })).json() as { data: { customerCancellable: boolean } }).data
        .customerCancellable;

    const moved = await place(await method('bank_transfer'));
    expect(await offered(moved.id)).toBe(false);
    const refused = await cancel(moved.id);
    expect([refused.statusCode, (refused.json() as { error: { code: string } }).error.code]).toEqual([409, 'ORDER_NOT_CANCELLABLE']);
    expect(await orderOf(moved.id)).toMatchObject({ status: 'paid' });

    const fresh = await place(await method('bank_transfer', 'new'));
    expect(await offered(fresh.id)).toBe(true);
    const cancelled = await cancel(fresh.id);
    expect(cancelled.statusCode, cancelled.body).toBe(200);
    expect(await orderOf(fresh.id)).toMatchObject({ status: 'cancelled' });
  });

  it('gets the shipment that is created on payment', async () => {
    const create = vi.spyOn(h.container.resolve<{ createShipment: (orderId: string) => Promise<unknown> }>('shipmentService'), 'createShipment');
    const adapter = h.container.resolve<ShippingAdapterRegistryPort>('shippingAdapterRegistry').get('personal_pickup')!;
    const before = adapter.shouldAutoCreateOnPaid;
    adapter.shouldAutoCreateOnPaid = async () => true;
    try {
      const { id } = await place(await method('bank_transfer'));
      await expect.poll(() => create.mock.calls.map(([orderId]) => orderId)).toEqual([id]);
      const shipments = () => h.em().getConnection().execute('select 1 from shipments where order_id = ?', [id]) as Promise<unknown[]>;
      await expect.poll(async () => (await shipments()).length).toBe(1);
    } finally {
      if (before) adapter.shouldAutoCreateOnPaid = before;
      else delete adapter.shouldAutoCreateOnPaid;
    }
  });

  it('gives no transfer details, not in the confirmation either, and tells nobody of a payment', async () => {
    const { id, nextAction } = await place(await method('bank_transfer'));
    expect(nextAction).toEqual({ kind: 'none' });
    const details = await h.app.inject({ method: 'GET', url: `/api/v1/orders/${id}/transfer-details`, cookies: CUSTOMER });
    expect((details.json() as { data?: unknown }).data ?? null).toBeNull();

    await expect.poll(() => mailsOf(id, 'order_confirmation').length, { timeout: 5000 }).toBeGreaterThan(0);
    for (const mail of mailsOf(id, 'order_confirmation')) {
      expect(mail.text).not.toContain('Transfer title');
      expect(mail.text).not.toContain('details of the transfer');
    }
    await expect.poll(() => heard('payment.received.v1', id)).toHaveLength(1);
    await new Promise((done) => setTimeout(done, 300));
    expect(mailsOf(id, 'payment_status_changed')).toEqual([]);
  });

  it('keeps its pending status where the lifecycle has no way to the success status', async () => {
    const { id } = await place(await method('pickup', 'no_such_status'));
    expect(await orderOf(id)).toMatchObject({ status: 'new', paymentStatus: 'paid' });
    expect(heard('order.status_changed.v1', id)).toEqual([]);
  });

  it('with a credit limit: refused without one, and draws nothing from an exhausted one', async () => {
    const creditMethod = await method('credit_limit');
    const grant = async (amount: string | null, currency = 'PLN') => {
      await withSystemScope('test: the credit limit', async () => {
        const em = h.em().fork();
        await em.nativeDelete(CreditLimit, { organizationId: TEST_ORGANIZATION_ID });
        if (amount !== null) await em.persist(em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: amount, currency })).flush();
      });
    };
    await grant(null);
    const refused = await checkout(creditMethod);
    expect([refused.statusCode, (refused.json() as { error: { code: string } }).error.code]).toEqual([409, 'CREDIT_LIMIT_NOT_GRANTED']);
    await grant('100.00', 'EUR');
    const foreign = await checkout(creditMethod);
    expect([foreign.statusCode, (foreign.json() as { error: { code: string } }).error.code]).toEqual([422, 'CURRENCY_MISMATCH']);

    await grant('0.00');
    try {
      const { id } = await place(creditMethod);
      expect(await orderOf(id)).toMatchObject({ paymentStatus: 'paid', status: 'paid' });
      expect((await paymentsOf(id)).map((p) => p.status)).toEqual(['paid']);
      expect(await reservationsOf(id)).toEqual([]);

      // Its cancellation owes a release of credit, which finds none.
      const cancelled = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/orders/${id}/status`,
        cookies: ADMIN,
        payload: { to: 'cancelled' },
      });
      expect(cancelled.statusCode, cancelled.body).toBe(200);
      const effects = (await h
        .em()
        .getConnection()
        .execute('select effect, completed_at from order_transition_effects where order_id = ? order by effect', [id])) as Array<{
        effect: string;
        completed_at: Date | null;
      }>;
      expect(effects.map((e) => [e.effect, e.completed_at !== null])).toEqual([
        ['credit.release', true],
        ['stock.release', true],
      ]);
    } finally {
      await grant(null);
    }
  });

  it('is invoiced once by the automatic invoice of paid orders, and gets no proforma, also where bank transfer orders get one', async () => {
    await setSetting(h, 'invoices.auto_issue.trigger_status', 'paid');
    await setSetting(h, 'invoices.proforma.issue_on_order', true);
    try {
      const { id } = await place(await method('bank_transfer'));
      const invoices = () => read(() => h.em().fork().find(Invoice, { orderId: id }));
      await expect.poll(async () => (await invoices()).length, { timeout: 10_000 }).toBe(1);
      await new Promise((done) => setTimeout(done, 500));
      expect((await invoices()).map((i) => [i.kind, i.total])).toEqual([['invoice', '0.00']]);
    } finally {
      await setSetting(h, 'invoices.auto_issue.trigger_status', '');
      await setSetting(h, 'invoices.proforma.issue_on_order', false);
    }
  });

  it('is returned without asking for a refund', async () => {
    const refund = vi.spyOn(h.container.resolve<PaymentRefundPort>('paymentRefundPort'), 'refund');
    const refundPaymentMethodId = await method('gateway');
    const { id } = await place(refundPaymentMethodId);
    await h.em().getConnection().execute(`update orders set status = 'completed', completed_at = now() where id = ?`, [id]);
    await h.em().getConnection().execute('update order_items set returnable_at_purchase = true where order_id = ?', [id]);
    const [item] = (await h.em().getConnection().execute('select id from order_items where order_id = ?', [id])) as Array<{ id: string }>;
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER,
      payload: { orderId: id, kind: 'return', lines: [{ orderItemId: item!.id, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const { data } = created.json() as { data: { id: string; items: Array<{ id: string }> } };
    const admin = (path: string, payload?: object) =>
      h.app.inject({ method: 'POST', url: `/api/v1/admin/returns/${data.id}/${path}`, cookies: ADMIN, ...(payload ? { payload } : {}) });
    expect((await admin('authorize')).statusCode).toBe(200);
    expect((await admin('transition', { to: 'received' })).statusCode).toBe(200);
    const settled = await admin('settlement', {
      resolutionType: 'refund',
      refundPaymentMethodId,
      lines: [{ returnCaseItemId: data.items[0]!.id, approvedRefundAmount: 0 }],
    });
    expect(settled.statusCode, settled.body).toBe(200);
    expect(refund).not.toHaveBeenCalled();
  });

  it('leaves an order with something to pay as it was', async () => {
    const res = await checkout(await method('bank_transfer'), null);
    expect(res.statusCode, res.body).toBe(201);
    const { id } = (res.json() as { data: { id: string } }).data;
    expect(await orderOf(id)).toMatchObject({ status: 'new', paymentStatus: 'awaiting_payment' });
    await new Promise((done) => setTimeout(done, 300));
    expect(heard('payment.received.v1', id)).toEqual([]);
    expect(heard('order.status_changed.v1', id)).toEqual([]);
  });
});
