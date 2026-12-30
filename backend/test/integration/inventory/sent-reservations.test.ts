import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productVariantLevelsResponseSchema, stockLevelRowSchema, type StockLevelRow } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { cartWritePortOf } from '../../helpers/orders-neighbour-ports.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';

/**
 * Issue #3841 — an order sent before its pieces were taken off at sending (an order sent before
 * the upgrade, written here by setting its status directly) keeps them reserved, and counted on
 * hand, until it is settled or a stock synchronisation that names its source system releases them. The stock screens
 * tell those pieces apart from the ones still waiting to be sent, so that an operator who counts
 * the shelf knows what to type.
 *
 * Every case has a warehouse and a product of its own.
 */
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const CTX = { customerAccountId: TEST_CUSTOMER_ID, organizationId: TEST_ORGANIZATION_ID };
const PLACEMENT = {
  deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
  billingAddressId: SEED_ADDRESS_BILLING_ID,
  deliveryMethodId: SEED_DELIVERY_METHOD_ID,
  paymentMethodId: SEED_PAYMENT_METHOD_ID,
};
const STOCK_SYNCS = '/api/v1/external/inventory/stock-syncs';

interface Shirt {
  id: string;
  sku: string;
  red: string;
}
type Figures = Pick<StockLevelRow['perWarehouse'][number], 'onHand' | 'reserved' | 'reservedNotSent' | 'reservedSent' | 'available'>;

describe('reserved pieces of sent orders (issue #3841) [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let channelId = '';
  let channels: string[] = [];
  let seq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  /** A warehouse the channel sells from alone, and a product with one variant with `onHand` pieces of the product in it. */
  async function shelf(onHand: number): Promise<{ warehouse: { id: string; code: string }; shirt: Shirt }> {
    const id = randomUUID();
    const code = `sr-${RUN}-${randomUUID().slice(0, 6)}`;
    await sql(`insert into warehouses (id, name, code, active, created_at, updated_at) values (?, ?, ?, true, now(), now())`, [id, `Sent ${code}`, code]);
    await sql(`delete from warehouse_channel_assignments where sales_channel_id = ?`, [channelId]);
    await sql(
      `insert into warehouse_channel_assignments (id, warehouse_id, sales_channel_id, is_default, sort_order, created_at)
       values (gen_random_uuid(), ?, ?, true, 0, now())`,
      [id, channelId],
    );
    seq += 1;
    const sku = `SR-${RUN}-${seq}`;
    const product = await createMinimumProduct(h.em(), { sku, nameEn: `Shirt ${sku}`, namePl: `Koszulka ${sku}`, type: 'configurable', channelIds: channels });
    const shirt = { id: product.id, sku, red: await createMinimumVariant(h.em(), product.id, `${sku}-R`) };
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      cookies: ADMIN,
      payload: { productId: shirt.id, warehouseId: id, onHand },
    });
    expect(put.statusCode, put.body).toBe(200);
    return { warehouse: { id, code }, shirt };
  }

  /** Places an order of `quantity` red shirts and answers its id. */
  async function order(shirt: Shirt, quantity: number): Promise<string> {
    await cartWritePortOf(h).replaceItemsForCustomer(
      { ...CTX, salesChannelId: channelId },
      [{ productId: shirt.id, variantId: shirt.red, quantity, unitPrice: '10.00', currency: 'PLN' }],
    );
    const placed = await h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string } }).data.id;
  }

  /** Where the fulfilment has got to; the lifecycle's own steps to it are not what this file is about. */
  const setStatus = (orderId: string, status: string) => sql(`update orders set status = ? where id = ?`, [status, orderId]);

  async function figures(shirt: Shirt, warehouseId: string): Promise<Figures> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/inventory/levels?productId=${shirt.id}`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    const row = stockLevelRowSchema.parse((res.json() as { items: unknown[] }).items[0]);
    const { onHand, reserved, reservedNotSent, reservedSent, available } = row.perWarehouse.find((w) => w.warehouseId === warehouseId)!;
    expect(row.cumulativeReservedSent).toBe(reservedSent);
    return { onHand, reserved, reservedNotSent, reservedSent, available };
  }

  async function sentOfRed(shirt: Shirt): Promise<Array<{ warehouseId: string; quantity: number }>> {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/inventory/products/${shirt.id}/variant-levels`, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return productVariantLevelsResponseSchema.parse(res.json()).data.variants.find((v) => v.variantId === shirt.red)!.sentByWarehouse;
  }

  /** A stock synchronisation of the shirt by an ERP that had the shirt's orders by its snapshot. */
  async function stockSync(shirt: Shirt, warehouse: { code: string }, quantity: number): Promise<void> {
    const mint = await h.app.inject({
      method: 'POST',
      url: '/api/v1/admin/api-keys',
      payload: { name: `sent stock ${RUN}`, scopes: ['inventory:write'] },
      cookies: ADMIN,
    });
    const token = (mint.json() as { data: { bearerToken: string } }).data.bearerToken;
    const external = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
      h.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
    const started = await external('POST', STOCK_SYNCS, {
      snapshotAt: new Date(Date.now() - 1000).toISOString(),
      warehouseCode: warehouse.code,
      sourceSystem: 'sent-erp',
    });
    expect(started.statusCode, started.body).toBe(201);
    const { syncId } = (started.json() as { data: { syncId: string } }).data;
    const staged = await external('PUT', `${STOCK_SYNCS}/${syncId}/batches/1`, { items: [{ sku: shirt.sku, quantity }] });
    expect(staged.statusCode, staged.body).toBe(200);
    await sql(
      `insert into order_external_references (id, organization_id, order_id, system, state, created_at, updated_at)
       select gen_random_uuid(), organization_id, id, 'sent-erp', 'synced', now() - interval '1 hour', now() - interval '1 hour'
         from orders where id in (select order_id from order_items where product_id = ?)
       on conflict do nothing`,
      [shirt.id],
    );
    const done = await external('POST', `${STOCK_SYNCS}/${syncId}/complete`, { batchCount: 1 });
    expect(done.statusCode, done.body).toBe(200);
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    channels = await buyerChannelIds(h.em());
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  it('follows an order from placed to sent to completed: still reserved and on hand, now counted as sent', async () => {
    const { warehouse, shirt } = await shelf(10);
    const orderId = await order(shirt, 3);
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 10, reserved: 3, reservedNotSent: 3, reservedSent: 0, available: 7 });
    expect(await sentOfRed(shirt)).toEqual([]);

    await setStatus(orderId, 'shipment_sent');
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 10, reserved: 3, reservedNotSent: 0, reservedSent: 3, available: 7 });
    expect(await sentOfRed(shirt)).toEqual([{ warehouseId: warehouse.id, quantity: 3 }]);

    await setStatus(orderId, 'completed');
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 10, reserved: 3, reservedNotSent: 0, reservedSent: 3, available: 7 });
  });

  // The coordinator's ruling B (issue #3841): an order sent before the upgrade was never taken off,
  // so cancelling it from its sent status gives the reservation back, as on master, and leaves on
  // hand alone; #3898 settles such orders.
  it('drops the pieces of a sent order that is cancelled, and leaves on hand alone', async () => {
    const { warehouse, shirt } = await shelf(10);
    const kept = await order(shirt, 1);
    const cancelled = await order(shirt, 2);
    await setStatus(kept, 'shipment_sent');
    await setStatus(cancelled, 'shipment_sent');
    expect(await figures(shirt, warehouse.id)).toMatchObject({ reserved: 3, reservedSent: 3 });

    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${cancelled}/status`, payload: { to: 'cancelled' }, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 10, reserved: 1, reservedNotSent: 0, reservedSent: 1, available: 9 });
  });

  it('shows nothing as sent, not yet taken off, once the lifecycle has sent the order', async () => {
    const { warehouse, shirt } = await shelf(10);
    const orderId = await order(shirt, 3);
    for (const to of ['on_hold', 'shipment_sent']) {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, payload: { to }, cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
    }
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 7, reserved: 0, reservedNotSent: 0, reservedSent: 0, available: 7 });
    expect(await sentOfRed(shirt)).toEqual([]);
  });

  it('drops the pieces a stock synchronisation with a source system releases', async () => {
    const { warehouse, shirt } = await shelf(10);
    const orderId = await order(shirt, 4);
    await setStatus(orderId, 'shipment_sent');
    expect(await figures(shirt, warehouse.id)).toMatchObject({ reserved: 4, reservedSent: 4 });

    await stockSync(shirt, warehouse, 6);
    expect(await figures(shirt, warehouse.id)).toEqual({ onHand: 6, reserved: 0, reservedNotSent: 0, reservedSent: 0, available: 6 });
    expect(await sentOfRed(shirt)).toEqual([]);
  });

  it('counts an allocation made before its stock row was recorded, on the row of its line, as the release does', async () => {
    const { warehouse, shirt } = await shelf(10);
    const orderId = await order(shirt, 2);
    // Made before 0.118.0: the allocation names neither its row nor its variant. Its line names the
    // variant, so the release decrements the variant's own row; here that row holds the pieces.
    await sql(`insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
               values (gen_random_uuid(), ?, ?, ?, 0, 2, now(), now())`, [shirt.id, shirt.red, warehouse.id]);
    await sql(`update stock_levels set reserved = 0 where product_id = ? and variant_id is null`, [shirt.id]);
    await sql(
      `update stock_allocations set stock_level_id = null, variant_id = null
        where order_item_id in (select id from order_items where order_id = ?)`,
      [orderId],
    );
    expect(await figures(shirt, warehouse.id)).toMatchObject({ reserved: 2, reservedNotSent: 2, reservedSent: 0 });

    await setStatus(orderId, 'shipment_sent');
    expect(await figures(shirt, warehouse.id)).toMatchObject({ reserved: 2, reservedNotSent: 0, reservedSent: 2 });
    expect(await sentOfRed(shirt)).toEqual([{ warehouseId: warehouse.id, quantity: 2 }]);

    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, payload: { to: 'cancelled' }, cookies: ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    expect(await figures(shirt, warehouse.id)).toMatchObject({ reserved: 0, reservedSent: 0 });
  });
});
