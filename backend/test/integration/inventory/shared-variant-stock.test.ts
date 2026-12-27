import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { cartWritePortOf, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';
import { AvailabilityWorker } from '../../../../packages/modules/inventory/src/backend/services/availability-worker.js';
import { Migration20261227T170500InventorySharedVariantStock } from '../../../../packages/modules/inventory/src/migrations/20261227T170500_inventory_shared_variant_stock.js';

/**
 * Issue #3558 — whose stock a variant uses. A product without a quantity of its own for any of
 * its variants shares its stock among them; once one variant has a quantity, each variant uses
 * only its own (`packages/modules/inventory/src/backend/services/stock-scope.ts`).
 *
 * Every case has warehouses, products and variants of its own.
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
  blue: string;
}
interface Level {
  variant: 'product' | 'red' | 'blue';
  on_hand: number;
  reserved: number;
}

describe('stock shared by the variants of a product (issue #3558) [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let channelId = '';
  let channels: string[] = [];
  let seq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  async function createWarehouse(): Promise<{ id: string; code: string }> {
    const id = randomUUID();
    const code = `sv-${RUN}-${randomUUID().slice(0, 6)}`;
    await sql(
      `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at") values (?, ?, ?, true, now(), now())`,
      [id, `Shared ${code}`, code],
    );
    return { id, code };
  }

  /** The named warehouses become the channel's only candidates, the first one its default. */
  async function useWarehouses(ids: readonly string[]): Promise<void> {
    await sql(`delete from "warehouse_channel_assignments" where "sales_channel_id" = ?`, [channelId]);
    for (const [index, id] of ids.entries()) {
      await sql(
        `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
         values (gen_random_uuid(), ?, ?, ?, ?, now())`,
        [id, channelId, index === 0, index],
      );
    }
  }

  async function createShirt(): Promise<Shirt> {
    seq += 1;
    const sku = `SV-${RUN}-${seq}`;
    const { id } = await createMinimumProduct(h.em(), {
      sku,
      nameEn: `Shirt ${RUN} ${seq}`,
      namePl: `Koszulka ${RUN} ${seq}`,
      type: 'configurable',
      channelIds: channels,
    });
    return { id, sku, red: await createMinimumVariant(h.em(), id, `${sku}-R`), blue: await createMinimumVariant(h.em(), id, `${sku}-B`) };
  }

  /** A warehouse the channel sells from, a product with two variants, and `onHand` pieces of the product in it. */
  async function shelf(onHand: number): Promise<{ warehouse: { id: string; code: string }; shirt: Shirt }> {
    const warehouse = await createWarehouse();
    await useWarehouses([warehouse.id]);
    const shirt = await createShirt();
    await setStock(shirt, warehouse.id, null, onHand);
    return { warehouse, shirt };
  }

  /** The operator's write of one quantity, through the API. */
  async function setStock(shirt: Shirt, warehouseId: string, variantId: string | null, onHand: number): Promise<void> {
    const response = await putStock(shirt, warehouseId, variantId, onHand);
    expect(response.statusCode, response.body).toBe(200);
  }
  const putStock = (shirt: Shirt, warehouseId: string, variantId: string | null, onHand: number) =>
    h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      cookies: ADMIN,
      payload: { productId: shirt.id, warehouseId, onHand, ...(variantId ? { variantId } : {}) },
    });

  const share = (shirt: Shirt, levels: Array<{ warehouseId: string; onHand: number }>) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/inventory/products/${shirt.id}/share-stock`,
      cookies: ADMIN,
      payload: { levels },
    });

  async function levels(shirt: Shirt, warehouseId?: string): Promise<Level[]> {
    const rows = await sql<{ variant_id: string | null; on_hand: number; reserved: number }>(
      `select variant_id, on_hand, reserved from stock_levels
        where product_id = ? ${warehouseId ? 'and warehouse_id = ?' : ''} order by variant_id nulls first`,
      [shirt.id, ...(warehouseId ? [warehouseId] : [])],
    );
    const name = (id: string | null): Level['variant'] => (id === null ? 'product' : id === shirt.red ? 'red' : 'blue');
    const order = ['product', 'red', 'blue'];
    return rows
      .map((row) => ({ variant: name(row.variant_id), on_hand: row.on_hand, reserved: row.reserved }))
      .sort((a, b) => order.indexOf(a.variant) - order.indexOf(b.variant));
  }

  async function basket(shirt: Shirt, lines: Array<{ variantId: string | null; quantity: number }>): Promise<void> {
    await cartWritePortOf(h).replaceItemsForCustomer(
      { ...CTX, salesChannelId: channelId },
      lines.map((line) => ({
        productId: shirt.id,
        ...(line.variantId ? { variantId: line.variantId } : {}),
        quantity: line.quantity,
        unitPrice: '10.00',
        currency: 'PLN',
      })),
    );
  }
  const place = () => h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });

  async function order(shirt: Shirt, lines: Array<{ variantId: string | null; quantity: number }>): Promise<void> {
    await basket(shirt, lines);
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
  }

  const port = () => {
    const inventory = orderServiceNeighbours(h.em).inventory();
    if (inventory === null) throw new Error('the rig must hand back a live `inventory` here');
    return inventory.reservationApply;
  };

  const linesOf = async (shirt: Shirt) =>
    (
      await sql<{ id: string; variant_id: string | null }>(`select id, variant_id from order_items where product_id = ?`, [shirt.id])
    ).map((row) => ({ orderItemId: row.id, productId: shirt.id, variantId: row.variant_id }));

  /** Releases every order line of the product, as a cancellation does. */
  async function release(shirt: Shirt): Promise<void> {
    const items = await linesOf(shirt);
    await h.em().transactional(async (tx) => {
      await port().releaseForOrderItems(tx as EntityManager, { items });
    });
  }

  /** What placement may still take of a variant in a warehouse. */
  async function available(shirt: Shirt, variantId: string | null, warehouseId: string): Promise<number> {
    return h.em().transactional(async (tx) => {
      const rows = await port().lockStockForPlacement(tx as EntityManager, {
        lines: [{ productId: shirt.id, variantId }],
        warehouseIds: [warehouseId],
      });
      return rows[0]!.available;
    });
  }

  async function roster(shirt: Shirt): Promise<{ cumulativeOnHand: number; stockMode: string; perWarehouse: Array<{ onHand: number; reserved: number }> }> {
    const response = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/inventory/levels?productId=${shirt.id}`,
      cookies: ADMIN,
    });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { items: never[] }).items[0]!;
  }

  const audit = (shirt: Shirt, action: string) =>
    sql<{ state_before: Record<string, unknown> | null; state_after: Record<string, unknown> | null }>(
      `select state_before, state_after from audit_log_entries
        where action = ? and state_after->>'productId' = ? order by acted_at desc, id`,
      [action, shirt.id],
    );

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    channels = await buyerChannelIds(h.em());
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  describe('while no variant has a quantity of its own', () => {
    it('sells a variant from the product stock, reserved on the product row and never on a variant row', async () => {
      const { warehouse, shirt } = await shelf(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);

      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 5, reserved: 2 }]);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(3);
      const [allocation] = await sql<{ variant_id: string; on_row: string | null }>(
        `select a.variant_id, sl.variant_id as on_row from stock_allocations a
           join order_items i on i.id = a.order_item_id join stock_levels sl on sl.id = a.stock_level_id
          where i.product_id = ?`,
        [shirt.id],
      );
      expect(allocation).toEqual({ variant_id: shirt.red, on_row: null });
    });

    it('adds up the variants of one order: 3 red and 3 blue of 5 pieces are refused, 2 and 3 are not', async () => {
      const { shirt } = await shelf(5);
      await basket(shirt, [
        { variantId: shirt.red, quantity: 3 },
        { variantId: shirt.blue, quantity: 3 },
      ]);
      const refused = await place();
      expect(refused.statusCode, refused.body).toBe(409);
      expect((refused.json() as { error: { code: string } }).error.code).toBe(ERROR_CODES.STOCK_UNAVAILABLE);
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 5, reserved: 0 }]);

      await order(shirt, [
        { variantId: shirt.red, quantity: 2 },
        { variantId: shirt.blue, quantity: 3 },
      ]);
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 5, reserved: 5 }]);
    });

    it('lets two buyers of different variants have the last piece once', async () => {
      const { warehouse, shirt } = await shelf(1);
      const take = (variantId: string): Promise<number> =>
        h.em().fork().transactional(async (tx) => {
          const em = tx as EntityManager;
          const [row] = await port().lockStockForPlacement(em, { lines: [{ productId: shirt.id, variantId }], warehouseIds: [warehouse.id] });
          if (row!.available < 1) return 0;
          await new Promise((resolve) => setTimeout(resolve, 100));
          await port().reserveForPlacement(em, { productId: shirt.id, variantId, allocations: [{ warehouseId: warehouse.id, quantity: 1 }] });
          return 1;
        });
      const taken = await Promise.all([take(shirt.red), take(shirt.blue)]);
      expect(taken.sort()).toEqual([0, 1]);
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 1, reserved: 1 }]);
    });

    it('keeps the stock shared after a backorder in a warehouse without any row', async () => {
      const warehouse = await createWarehouse();
      await useWarehouses([warehouse.id]);
      const shirt = await createShirt();
      await h.em().transactional(async (tx) => {
        const em = tx as EntityManager;
        await port().lockStockForPlacement(em, { lines: [{ productId: shirt.id, variantId: shirt.red }], warehouseIds: [warehouse.id] });
        await port().reserveForPlacement(em, {
          productId: shirt.id,
          variantId: shirt.red,
          allocations: [{ warehouseId: warehouse.id, quantity: 4 }],
        });
      });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 0, reserved: 4 }]);
      expect((await roster(shirt)).stockMode).toBe('shared');
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(-4);
    });

    it('sells any quantity of a product whose stock is not tracked', async () => {
      const { shirt } = await shelf(0);
      await sql(`update products set manage_stock = false where id = ?`, [shirt.id]);
      await order(shirt, [{ variantId: shirt.red, quantity: 7 }]);
      expect((await levels(shirt)).filter((level) => level.variant !== 'product')).toEqual([]);
    });

    it('releases what a stock synchronisation covers for lines that name a variant', async () => {
      const { warehouse, shirt } = await shelf(10);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const mint = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/api-keys',
        payload: { name: `shared stock ${RUN}`, scopes: ['inventory:write'] },
        cookies: ADMIN,
      });
      const token = (mint.json() as { data: { bearerToken: string } }).data.bearerToken;
      const external = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
        h.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });
      const started = await external('POST', STOCK_SYNCS, {
        snapshotAt: new Date(Date.now() - 1000).toISOString(),
        warehouseCode: warehouse.code,
        sourceSystem: 'shared-erp',
      });
      expect(started.statusCode, started.body).toBe(201);
      const { syncId } = (started.json() as { data: { syncId: string } }).data;
      await external('PUT', `${STOCK_SYNCS}/${syncId}/batches/1`, { items: [{ sku: shirt.sku, quantity: 8 }] });
      // The ERP had the order by the snapshot, so its count is without those pieces.
      await sql(
        `insert into order_external_references (id, organization_id, order_id, system, state, created_at, updated_at)
         select gen_random_uuid(), organization_id, id, 'shared-erp', 'synced', now() - interval '1 hour', now() - interval '1 hour'
           from orders where id in (select order_id from order_items where product_id = ?)`,
        [shirt.id],
      );
      const done = await external('POST', `${STOCK_SYNCS}/${syncId}/complete`, { batchCount: 1 });
      expect(done.statusCode, done.body).toBe(200);
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 8, reserved: 0 }]);
    });
  });

  describe('when a variant gets a quantity', () => {
    it('counts every variant on its own, and the product quantity in no total', async () => {
      const { warehouse, shirt } = await shelf(5);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 5, stockMode: 'shared' });
      await setStock(shirt, warehouse.id, shirt.red, 3);

      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 3, stockMode: 'per_variant', perWarehouse: [{ onHand: 3 }] });
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(3);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(0);

      const soldOut = async (): Promise<boolean> => {
        const response = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/inventory/stock/${shirt.id}`, cookies: CUSTOMER });
        expect(response.statusCode, response.body).toBe(200);
        return (response.json() as { data: { isOutOfStock: boolean } }).data.isOutOfStock;
      };
      expect(await soldOut()).toBe(false);
      await setStock(shirt, warehouse.id, shirt.red, 0);
      expect(await soldOut()).toBe(true);
    });

    it('holds over all warehouses, not only the one that was written', async () => {
      const { shirt } = await shelf(5);
      const other = await createWarehouse();
      await setStock(shirt, other.id, shirt.red, 0);
      expect((await roster(shirt)).cumulativeOnHand).toBe(0);
      const [entry] = await audit(shirt, 'stock_level.adjust');
      expect(entry?.state_after).toMatchObject({ onHand: 0, variantId: shirt.red, countedPerVariant: true, movedAllocationIds: [] });
    });

    it('moves the open reservations to the variants they name, even above their stock, and releases them there', async () => {
      const { warehouse, shirt } = await shelf(10);
      await order(shirt, [{ variantId: shirt.red, quantity: 4 }]);
      await order(shirt, [{ variantId: shirt.blue, quantity: 1 }]);
      await setStock(shirt, warehouse.id, shirt.red, 3);

      expect(await levels(shirt)).toEqual([
        { variant: 'product', on_hand: 10, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 4 },
        { variant: 'blue', on_hand: 0, reserved: 1 },
      ]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(-1);
      const [entry] = await audit(shirt, 'stock_level.adjust');
      expect(entry?.state_after?.['movedAllocationIds']).toHaveLength(2);

      await release(shirt);
      expect((await levels(shirt)).map((level) => level.reserved)).toEqual([0, 0, 0]);
    });

    it('leaves the reservation of a line without a variant on the product row, and releases it there', async () => {
      const { warehouse, shirt } = await shelf(10);
      await order(shirt, [{ variantId: null, quantity: 2 }]);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      expect((await levels(shirt))[0]).toEqual({ variant: 'product', on_hand: 10, reserved: 2 });
      await release(shirt);
      expect((await levels(shirt))[0]).toEqual({ variant: 'product', on_hand: 10, reserved: 0 });
    });

    it('releases a reservation made before the row was recorded on the row of its own line', async () => {
      const { warehouse, shirt } = await shelf(10);
      await setStock(shirt, warehouse.id, shirt.red, 5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      await sql(
        `update stock_allocations set stock_level_id = null, variant_id = null
          where order_item_id in (select id from order_items where product_id = ?)`,
        [shirt.id],
      );
      await release(shirt);
      expect(await levels(shirt)).toEqual([
        { variant: 'product', on_hand: 10, reserved: 0 },
        { variant: 'red', on_hand: 5, reserved: 0 },
      ]);
    });

    it('waits for a placement under way, whose reservation then moves with the others', async () => {
      const { warehouse, shirt } = await shelf(5);
      let locked!: () => void;
      const underWay = new Promise<void>((resolve) => (locked = resolve));
      let go!: () => void;
      const gate = new Promise<void>((resolve) => (go = resolve));
      const placement = h.em().fork().transactional(async (tx) => {
        const em = tx as EntityManager;
        const line = { productId: shirt.id, variantId: shirt.red };
        const [row] = await port().lockStockForPlacement(em, { lines: [line], warehouseIds: [warehouse.id] });
        expect(row!.available).toBe(5);
        locked();
        await gate;
        await port().reserveForPlacement(em, { ...line, allocations: [{ warehouseId: warehouse.id, quantity: 5 }] });
      });
      await underWay;
      let written = false;
      const write = putStock(shirt, warehouse.id, shirt.red, 9).then((response) => {
        written = true;
        return response;
      });
      const deadline = Date.now() + 10_000;
      for (;;) {
        const [waiting] = await sql<{ n: number }>(
          `select count(*)::int as n from pg_locks where locktype = 'advisory' and classid = 3558 and not granted`,
        );
        if (waiting!.n > 0) break;
        if (Date.now() > deadline) throw new Error('the switch never waited');
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(written).toBe(false);
      go();
      await placement;
      expect((await write).statusCode).toBe(200);
      expect((await levels(shirt))[0]).toMatchObject({ variant: 'product', reserved: 5 });
    });

    it('refuses an id that is not one of the product variants, and keeps the stock shared', async () => {
      const { warehouse, shirt } = await shelf(5);
      const other = await createShirt();
      const response = await putStock(shirt, warehouse.id, other.red, 3);
      expect(response.statusCode, response.body).toBe(422);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 5, stockMode: 'shared' });
    });

    it('stops counting the quantity of a deleted variant, and stays per variant', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      await setStock(shirt, warehouse.id, shirt.blue, 4);
      const removed = await h.app.inject({
        method: 'DELETE',
        url: `/api/v1/admin/catalog/products/${shirt.id}/variants/${shirt.red}`,
        cookies: ADMIN,
      });
      expect(removed.statusCode, removed.body).toBe(204);
      await vi.waitFor(async () => {
        expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 4, stockMode: 'per_variant' });
      });
    });
  });

  describe('the stock import', () => {
    const upload = (csv: string) =>
      h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/import/stock',
        cookies: ADMIN,
        headers: { 'content-type': 'text/csv' },
        payload: csv,
      });

    it('names the products that count per variant from now on, once', async () => {
      const { shirt } = await shelf(5);
      const csv = `product_sku,variant_id,on_hand\n${shirt.sku},${shirt.red},2\n${shirt.sku},${shirt.blue},0\n`;
      const first = await upload(csv);
      expect(first.statusCode, first.body).toBeLessThan(300);
      expect(first.body).toContain('stock_counted_per_variant');
      expect(first.body).toContain(shirt.sku);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 2, stockMode: 'per_variant' });
      expect((await upload(csv)).body).not.toContain('stock_counted_per_variant');
    });

    it('exports only the quantities that count, so the file read back changes nothing', async () => {
      const { warehouse, shirt } = await shelf(5);
      const rows = async (): Promise<string[]> => {
        const file = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/stock.csv', cookies: ADMIN });
        expect(file.statusCode, file.body).toBe(200);
        return file.body.split(/\r?\n/).filter((row) => row.includes(shirt.sku));
      };
      expect(await rows()).toEqual([`${shirt.sku},,5,0`]);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      expect(await rows()).toEqual([`${shirt.sku},${shirt.red},3,0`]);
    });

    it('reports a wrong variant id and an unreadable quantity by their rows, and stores the others', async () => {
      const { shirt } = await shelf(5);
      const ghost = randomUUID();
      const report = await upload(
        `product_sku,variant_id,on_hand\n${shirt.sku},,many\n${shirt.sku},${ghost},2\n${shirt.sku},${shirt.red},4\n`,
      );
      expect(report.statusCode, report.body).toBeLessThan(300);
      expect((report.json() as { data: unknown }).data).toMatchObject({
        imported: 1,
        errors: [
          { rowNumber: 2, reason: 'invalid on_hand: many' },
          { rowNumber: 3, reason: `unknown variant_id for ${shirt.sku}: ${ghost}` },
        ],
      });
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 4, stockMode: 'per_variant' });
    });

    it('does not make a product count per variant through a wrong variant id alone', async () => {
      const { shirt } = await shelf(5);
      const refused = await upload(`product_sku,variant_id,on_hand\n${shirt.sku},${randomUUID()},2\n`);
      expect(refused.body).toContain('unknown variant_id');
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 5, stockMode: 'shared' });
    });
  });

  describe('back to shared stock', () => {
    it('puts on sale only what the operator gives, sets the rest to 0 and names the warehouses left out', async () => {
      const { warehouse, shirt } = await shelf(50);
      const forgotten = await createWarehouse();
      await setStock(shirt, forgotten.id, null, 7);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);

      const response = await share(shirt, [{ warehouseId: warehouse.id, onHand: 6 }]);
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toEqual({
        data: {
          productId: shirt.id,
          stockMode: 'shared',
          changed: true,
          zeroedWarehouses: [{ id: forgotten.id, code: forgotten.code, name: `Shared ${forgotten.code}` }],
        },
      });
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 6, reserved: 0 },
        { variant: 'red', on_hand: 0, reserved: 2 },
      ]);
      expect(await levels(shirt, forgotten.id)).toEqual([{ variant: 'product', on_hand: 0, reserved: 0 }]);
      // The open reservation stays on its row and is taken off the shared quantity.
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(4);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 6, stockMode: 'shared' });
      const [entry] = await audit(shirt, 'stock_level.share_product_stock');
      expect(entry?.state_before?.['levels']).toContainEqual({ variantId: shirt.red, warehouseId: warehouse.id, onHand: 3, reserved: 2 });

      await release(shirt);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(6);
    });

    it('never brings an old variant quantity back on the next switch', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 9);
      await share(shirt, [{ warehouseId: warehouse.id, onHand: 5 }]);
      await setStock(shirt, warehouse.id, shirt.blue, 1);
      expect((await roster(shirt)).cumulativeOnHand).toBe(1);
    });

    it('changes and records nothing for a product whose stock is shared already', async () => {
      const { shirt } = await shelf(5);
      const response = await share(shirt, []);
      expect(response.json()).toEqual({ data: { productId: shirt.id, stockMode: 'shared', changed: false, zeroedWarehouses: [] } });
      expect((await roster(shirt)).cumulativeOnHand).toBe(5);
      expect(await audit(shirt, 'stock_level.share_product_stock')).toEqual([]);
    });

    it('refuses an unknown warehouse and one named twice', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      expect((await share(shirt, [{ warehouseId: randomUUID(), onHand: 1 }])).statusCode).toBe(404);
      const twice = { warehouseId: warehouse.id, onHand: 1 };
      expect((await share(shirt, [twice, twice])).statusCode).toBe(400);
      expect((await roster(shirt)).stockMode).toBe('per_variant');
    });
  });

  describe('back-in-stock notices', () => {
    async function dispatchedBy(shirt: Shirt, change: { variantId: string | null; before: number; after: number }) {
      const worker = new AvailabilityWorker(h.em, ...([{}, {}, {}, {}, {}] as unknown as [never, never, never, never, never]));
      const dispatch = vi.spyOn(worker, 'dispatchForStockIncrease').mockResolvedValue({ notified: 0 });
      await worker.handleAdjusted({ productId: shirt.id, warehouseId: randomUUID(), ...change });
      return dispatch.mock.calls.map(([input]) => input);
    }

    it('tells whoever waits for any variant when the shared stock returns', async () => {
      const { shirt } = await shelf(5);
      expect(await dispatchedBy(shirt, { variantId: null, before: 0, after: 5 })).toEqual([{ productId: shirt.id, everyVariant: true }]);
      expect(await dispatchedBy(shirt, { variantId: null, before: 2, after: 5 })).toEqual([]);
    });

    it('tells only the subscribers of the variant that returned, and not through the product quantity', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      await setStock(shirt, warehouse.id, shirt.blue, 2);
      expect(await dispatchedBy(shirt, { variantId: shirt.blue, before: 0, after: 2 })).toEqual([
        { productId: shirt.id, variantId: shirt.blue },
      ]);
      expect(await dispatchedBy(shirt, { variantId: null, before: 0, after: 5 })).toEqual([]);
    });
  });

  it('the upgrade keeps every product with a variant row per variant, and shares the others', async () => {
    const { warehouse, shirt } = await shelf(5);
    const { shirt: counted } = await shelf(5);
    const ghost = randomUUID();
    await sql(
      `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
       values (gen_random_uuid(), ?, ?, ?, 0, 1, now(), now()), (gen_random_uuid(), ?, ?, ?, 4, 0, now(), now())`,
      [counted.id, counted.red, warehouse.id, counted.id, ghost, warehouse.id],
    );
    const migration = new Migration20261227T170500InventorySharedVariantStock(h.orm.em.getDriver() as never, {} as never);
    await migration.up();
    for (const query of migration.getQueries()) await sql(String(query));

    expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 5, stockMode: 'shared' });
    // The row of the variant that no longer exists counts nowhere.
    expect(await roster(counted)).toMatchObject({ cumulativeOnHand: 0, stockMode: 'per_variant' });
  });
});
