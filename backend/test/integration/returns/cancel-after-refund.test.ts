import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { CreditTopupPort, OrderAmountDueReadPort, ReturnCaseDetail } from '@endora-commerce/contracts';
import type { CreditLimitService } from '../../../../packages/modules/credit_limits/src/backend/services/credit-limit-service.js';
import { withSystemScope } from '@endora-commerce/platform/tenancy';
import { CreditLimit } from '../../helpers/package-entities.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { setSellerSettings } from '../invoices/helpers.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from './helpers.js';

/**
 * Issue #905 — the guide tells an operator to cancel an order whose goods never left, once its
 * withdrawal is refunded, because a return does not move stock. The cancellation then releases the
 * stock once, and gives no money back a second time: by no gateway, to no credit limit, and with the
 * invoices, the refund and the order's payment as they were.
 */
describe('returns — cancelling an order after its withdrawal was refunded (#905)', () => {
  let h: BackendServerHandle;
  let taxId: string | null;

  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;
  const personal = (is: boolean) =>
    sql('update organizations set is_personal = ?, tax_id = ? where id = ?', [is, is ? null : taxId, TEST_ORGANIZATION_ID]);

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await setSellerSettings(h);
    taxId = (await sql<{ tax_id: string | null }>('select tax_id from organizations where id = ?', [TEST_ORGANIZATION_ID]))[0]!.tax_id;
    await personal(true);
    await sql('update stock_levels set on_hand = 1000 where product_id = ?', [SEED_PRODUCT_101_ID]);
    await sql('update products set returnable = true where id = ?', [SEED_PRODUCT_101_ID]);
    await withSystemScope('test: a credit limit', async () => {
      const em = h.em().fork();
      if (!(await em.findOne(CreditLimit, { organizationId: TEST_ORGANIZATION_ID }))) {
        em.create(CreditLimit, { organizationId: TEST_ORGANIZATION_ID, grantedAmount: '100000.00', currency: 'PLN' });
        await em.flush();
      }
    });
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await personal(false);
    await teardownBackendServer(h);
  });

  const admin = (method: 'GET' | 'POST', url: string, payload?: object) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });
  const ok = async (sent: ReturnType<typeof admin>, status = 200) => {
    const res = await sent;
    expect(res.statusCode, res.body).toBe(status);
    return (res.json() as { data: never }).data;
  };

  /** An order placed in the shop, which holds stock, not started yet. */
  async function place(): Promise<{ id: string; total: number }> {
    const buyer = (method: 'POST', url: string, payload: object) => h.app.inject({ method, url, payload, cookies: CUSTOMER_COOKIE });
    const added = await buyer('POST', '/api/v1/cart/items', { productId: SEED_PRODUCT_101_ID, quantity: 1 });
    expect(added.statusCode, added.body).toBe(200);
    const placed = await buyer('POST', '/api/v1/orders', {
      deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
      billingAddressId: SEED_ADDRESS_BILLING_ID,
      deliveryMethodId: SEED_DELIVERY_METHOD_ID,
      paymentMethodId: SEED_PAYMENT_METHOD_ID,
    });
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string; total: number } }).data;
  }

  async function withdrawAndSettle(orderId: string, resolutionType: 'refund' | 'credit'): Promise<ReturnCaseDetail> {
    const lines = await sql<{ id: string; quantity: number }>('select id, quantity from order_items where order_id = ?', [orderId]);
    const reasonId = await anyReasonId(h.em());
    const filed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: lines.map((l) => ({ orderItemId: l.id, quantity: l.quantity, reasonId })) },
    });
    expect(filed.statusCode, filed.body).toBe(201);
    const { id, consumerWithdrawal } = (filed.json() as { data: ReturnCaseDetail }).data;
    expect(consumerWithdrawal).toBe(true);
    await ok(admin('POST', `/api/v1/admin/returns/${id}/authorize`));
    await ok(admin('POST', `/api/v1/admin/returns/${id}/transition`, { to: 'received' }));
    if (resolutionType === 'credit') {
      const consent = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/returns/${id}/alternative-consent`,
        cookies: ADMIN_COOKIE,
        payload: { resolution: 'credit', consentGivenAt: new Date().toISOString(), note: 'E-mail' },
      });
      expect(consent.statusCode, consent.body).toBe(200);
    }
    await ok(
      admin('POST', `/api/v1/admin/returns/${id}/settlement`, {
        resolutionType,
        lines: [],
        ...(resolutionType === 'refund' ? { refundPaymentMethodId: SEED_PAYMENT_METHOD_ID } : {}),
      }),
    );
    return ok(admin('GET', `/api/v1/admin/returns/${id}`));
  }

  /** Everything money can be read from. */
  const money = async (orderId: string) => ({
    refunds: await sql('select r.* from refunds r join return_cases c on c.id = r.return_case_id where c.order_id = ? order by r.id', [orderId]),
    payments: await sql('select * from payments where order_id = ? order by id', [orderId]),
    limit: await sql('select granted_amount from credit_limits where organization_id = ?', [TEST_ORGANIZATION_ID]),
    invoices: await sql('select * from invoices where order_id = ? order by id', [orderId]),
    payment: await sql('select payment_status, total from orders where id = ?', [orderId]),
    mark: await ok(admin('GET', `/api/v1/admin/orders/${orderId}/refund-mark`)),
    due: await h.container.resolve<OrderAmountDueReadPort>('orderAmountDueReadPort').findByOrderId(orderId),
  });
  const held = async () =>
    Number((await sql<{ n: string }>('select sum(reserved) as n from stock_levels where product_id = ?', [SEED_PRODUCT_101_ID]))[0]!.n);
  const credit = async (orderId: string) =>
    (await sql<{ amount: string; status: string }>('select amount, status from credit_limit_reservations where order_id = ?', [orderId]))[0] ?? null;

  async function cancelled(orderId: string): Promise<void> {
    const refund = vi.spyOn(h.container.resolve<{ refund: (...args: unknown[]) => unknown }>('paymentRefundPort'), 'refund');
    const creditPort = h.container.resolve<CreditTopupPort>('creditTopupPort');
    const topup = vi.spyOn(creditPort, 'creditFromReturn');
    const lowered = vi.spyOn(creditPort, 'lowerDebtFromReturn');
    const before = { money: await money(orderId), held: await held() };
    await ok(admin('POST', `/api/v1/admin/orders/${orderId}/status`, { to: 'cancelled' }));
    await expect.poll(held).toBe(before.held - 1);
    // Asked again, it changes nothing more.
    await ok(admin('POST', `/api/v1/admin/orders/${orderId}/status`, { to: 'cancelled' }));
    expect(await held()).toBe(before.held - 1);
    expect(await money(orderId)).toEqual(before.money);
    expect(refund).not.toHaveBeenCalled();
    expect(topup).not.toHaveBeenCalled();
    expect(lowered).not.toHaveBeenCalled();
  }

  it.each(['refund', 'credit'] as const)('of a paid order settled as a %s', async (resolution) => {
    const { id } = await place();
    await ok(admin('POST', `/api/v1/admin/orders/${id}/payment-status`, { to: 'paid' }));
    await ok(admin('POST', `/api/v1/admin/orders/${id}/invoices`, { kind: 'invoice' }), 201);
    const held0 = await held();
    const settled = await withdrawAndSettle(id, resolution);
    expect(settled.totalRefundAmount).toBeGreaterThan(0);
    // The return itself moves no stock.
    expect(await held()).toBe(held0);
    // The operator says that the whole order was given back; the cancellation leaves that standing.
    if (resolution === 'refund') {
      await ok(admin('POST', `/api/v1/admin/orders/${id}/payment-status`, { to: 'refunded' }));
      expect(await sql('select payment_status from orders where id = ?', [id])).toEqual([{ payment_status: 'refunded' }]);
    }
    await cancelled(id);
  });

  it('of an order bought on a credit limit, whose debt the return lowered', async () => {
    const { id } = await place();
    const [{ total }] = (await sql<{ total: string }>('select total from orders where id = ?', [id])) as [{ total: string }];
    await sql(`update orders set payment_status = 'deferred', payment_method_snapshot = ?::jsonb where id = ?`, [
      JSON.stringify({ code: 'credit', name: 'Credit limit', kind: 'credit_limit' }),
      id,
    ]);
    await withSystemScope('test: buy on the limit', () =>
      h.em().fork().transactional((tx) =>
        h.container
          .resolve<CreditLimitService>('creditLimitService')
          .reserve({ organizationId: TEST_ORGANIZATION_ID, orderId: id, amount: Number(total), currency: 'PLN', tx }),
      ),
    );
    await withdrawAndSettle(id, 'refund');
    const owed = await credit(id);
    expect(owed).toEqual({ amount: '0.00', status: 'released' });
    await cancelled(id);
    expect(await credit(id)).toEqual(owed);
  });
});
