import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { ADMIN_COOKIE, CUSTOMER_COOKIE, anyReasonId, resetReturnGraph } from './helpers.js';

/**
 * Issue #3841 — the whole way of a sold piece that comes back: the order is paid, sent and
 * completed, a return of it is opened, received and settled through the returns module's own
 * routes, and the operator then adds the returned pieces back by hand, as the guide says. The
 * stock ends where it began, with nothing left reserved: sending took the pieces off once, the
 * return put nothing back by itself, and the hand-written count put them back once.
 */
describe('a sent order that comes back as a return (issue #3841) [integration]', () => {
  let h: BackendServerHandle;
  const QUANTITY = 3;

  const sql = async <T>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  beforeAll(async () => {
    h = await setupBackendServer();
    await resetReturnGraph(h.em());
    await sql(`update "stock_levels" set "on_hand" = 1000 where "product_id" = ?`, [SEED_PRODUCT_101_ID]);
    // A product is not returnable unless the shop says so; this one is, for the walk.
    await sql(`update "products" set "returnable" = true where "id" = ?`, [SEED_PRODUCT_101_ID]);
  });

  afterAll(async () => {
    await sql(`update "products" set "returnable" = false where "id" = ?`, [SEED_PRODUCT_101_ID]);
    await teardownBackendServer(h);
  });

  const stock = async (): Promise<{ onHand: number; reserved: number }> => {
    const [row] = await sql<{ on_hand: number; reserved: number }>(
      `select coalesce(sum("on_hand"), 0)::int as "on_hand", coalesce(sum("reserved"), 0)::int as "reserved"
         from "stock_levels" where "product_id" = ?`,
      [SEED_PRODUCT_101_ID],
    );
    return { onHand: row!.on_hand, reserved: row!.reserved };
  };

  async function ok(response: { statusCode: number; body: string }, status = 200): Promise<void> {
    expect(response.statusCode, response.body).toBe(status);
  }

  const admin = (method: 'GET' | 'POST' | 'PUT', url: string, payload?: Record<string, unknown>) =>
    h.app.inject({ method, url, cookies: ADMIN_COOKIE, ...(payload ? { payload } : {}) });

  it('ends with on hand as it was before the order and nothing reserved', async () => {
    const before = await stock();
    expect(before.reserved).toBe(0);

    // Placed by the buyer.
    await ok(
      await h.app.inject({
        method: 'POST',
        url: '/api/v1/cart/items',
        payload: { productId: SEED_PRODUCT_101_ID, quantity: QUANTITY },
        cookies: CUSTOMER_COOKIE,
      }),
    );
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
      cookies: CUSTOMER_COOKIE,
    });
    await ok(placed, 201);
    const orderId = (placed.json() as { data: { id: string } }).data.id;
    const [allocation] = await sql<{ warehouse_id: string }>(
      `select a."warehouse_id" from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id" where oi."order_id" = ?`,
      [orderId],
    );
    expect(await stock()).toEqual({ onHand: before.onHand, reserved: QUANTITY });

    // Paid, then sent: the pieces leave on hand and reserved together.
    await ok(await admin('POST', `/api/v1/admin/orders/${orderId}/payment-status`, { to: 'paid' }));
    for (const to of ['paid', 'processing', 'shipment_ready', 'shipment_sent']) {
      await ok(await admin('POST', `/api/v1/admin/orders/${orderId}/status`, { to }));
    }
    expect(await stock()).toEqual({ onHand: before.onHand - QUANTITY, reserved: 0 });

    await ok(await admin('POST', `/api/v1/admin/orders/${orderId}/status`, { to: 'completed' }));
    expect(await stock()).toEqual({ onHand: before.onHand - QUANTITY, reserved: 0 });

    // The buyer returns every piece; the operator authorises, receives and settles the return.
    const [line] = await sql<{ id: string }>(`select "id" from "order_items" where "order_id" = ?`, [orderId]);
    const reasonId = await anyReasonId(h.em());
    const opened = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: CUSTOMER_COOKIE,
      payload: { orderId, kind: 'return', lines: [{ orderItemId: line!.id, quantity: QUANTITY, reasonId }] },
    });
    await ok(opened, 201);
    const returnCase = (opened.json() as { data: { id: string; items: Array<{ id: string }> } }).data;
    await ok(await admin('POST', `/api/v1/admin/returns/${returnCase.id}/authorize`));
    await ok(await admin('POST', `/api/v1/admin/returns/${returnCase.id}/transition`, { to: 'received' }));
    const prefill = await admin('GET', `/api/v1/admin/returns/${returnCase.id}/settlement`);
    await ok(prefill);
    const [prefilled] = (prefill.json() as { data: { items: Array<{ defaultRefundAmount: number }> } }).data.items;
    await ok(
      await admin('POST', `/api/v1/admin/returns/${returnCase.id}/settlement`, {
        resolutionType: 'refund',
        lines: [{ returnCaseItemId: returnCase.items[0]!.id, approvedRefundAmount: prefilled!.defaultRefundAmount }],
        refundPaymentMethodId: SEED_PAYMENT_METHOD_ID,
        createCorrectiveInvoice: false,
      }),
    );
    const settled = await admin('GET', `/api/v1/admin/returns/${returnCase.id}`);
    expect((settled.json() as { data: { statusCode: string } }).data.statusCode).toBe('resolved');

    // A return does not restock.
    expect(await stock()).toEqual({ onHand: before.onHand - QUANTITY, reserved: 0 });

    // The operator adds the returned pieces back by hand, as the cancel dialog and the guide say.
    const [row] = await sql<{ on_hand: number }>(
      `select "on_hand" from "stock_levels" where "product_id" = ? and "variant_id" is null and "warehouse_id" = ?`,
      [SEED_PRODUCT_101_ID, allocation!.warehouse_id],
    );
    await ok(
      await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/inventory/levels',
        cookies: ADMIN_COOKIE,
        payload: { productId: SEED_PRODUCT_101_ID, warehouseId: allocation!.warehouse_id, onHand: row!.on_hand + QUANTITY },
      }),
    );

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: 0 });
  });
});
