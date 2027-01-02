import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { DEFAULT_WAREHOUSE_ID, ERROR_CODES, productVariantLevelsResponseSchema, splitProductStockResponseSchema, stockSyncSummarySchema, storefrontProductStockSchema, type InventoryAvailabilityPort, type StockSyncSummary } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import { releaseOrderAllocations } from '../../../../packages/modules/orders/src/backend/services/order-allocation-release.js';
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
import type { AvailabilityWorker } from '../../../../packages/modules/inventory/src/backend/services/availability-worker.js';
import { CommandBus } from '@endora-commerce/platform/commands';
import { InventoryStockImportService, STOCK_IMPORT_BROKE_OFF } from '../../../../packages/modules/inventory/src/backend/services/stock-import.service.js';
import { LowStockAlertService } from '../../../../packages/modules/inventory/src/backend/services/low-stock-alert-service.js';
import { retireAllDeletedVariants } from '../../../../packages/modules/inventory/src/backend/services/retired-variants.js';
import { lockProductsForSwitch } from '../../../../packages/modules/inventory/src/backend/services/stock-scope.js';
import { LowStockAlertService as SentAlerts } from '../../../../packages/modules/inventory/dist/backend/services/low-stock-alert-service.js';
import { CatalogProductReadService } from '../../../../packages/modules/catalog/dist/backend/services/catalog-product-read.service.js';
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

  const split = (shirt: Shirt, levels: Array<{ variantId: string; warehouseId: string; onHand: number }>, cookies: Record<string, string> = ADMIN) =>
    h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/inventory/products/${shirt.id}/split-stock`,
      cookies,
      payload: { levels },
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

  /** Until some transaction waits for the lock of a product's stock mode. */
  async function someoneWaits(): Promise<void> {
    await vi.waitFor(
      async () => {
        const [waiting] = await sql<{ n: number }>(
          `select count(*)::int as n from pg_locks where locktype = 'advisory' and classid = 3558 and not granted`,
        );
        expect(waiting!.n).toBeGreaterThan(0);
      },
      { timeout: 10_000, interval: 25 },
    );
  }

  /** Holds the exclusive lock of the product until `letGo`, so that writes line up behind it in the order they are sent. */
  async function holdProduct(shirt: Shirt): Promise<() => Promise<void>> {
    let letGo!: () => void;
    const gate = new Promise<void>((resolve) => (letGo = resolve));
    let held!: () => void;
    const holding = new Promise<void>((resolve) => (held = resolve));
    const transaction = h.em().fork().transactional(async (tx) => {
      await lockProductsForSwitch(tx as EntityManager, [shirt.id]);
      held();
      await gate;
    });
    await holding;
    return async () => {
      letGo();
      await transaction;
    };
  }

  async function deleteVariant(shirt: Shirt, variantId: string): Promise<void> {
    const removed = await h.app.inject({
      method: 'DELETE',
      url: `/api/v1/admin/catalog/products/${shirt.id}/variants/${variantId}`,
      cookies: ADMIN,
    });
    expect(removed.statusCode, removed.body).toBe(204);
  }

  /** A stock synchronisation of the product, ready to complete, by an ERP that already has its orders. */
  const stockSync = (shirt: Shirt, warehouse: { code: string }, quantity: number) =>
    stockSyncOf([{ sku: shirt.sku, quantity }], warehouse, [shirt]);

  /** The same with any items; the ERP has the orders of `shirts`. */
  async function stockSyncOf(items: Array<{ sku: string; quantity: number }>, warehouse: { code: string }, shirts: readonly Shirt[] = []) {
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
    const staged = await external('PUT', `${STOCK_SYNCS}/${syncId}/batches/1`, { items });
    expect(staged.statusCode, staged.body).toBe(200);
    // The ERP had the order by the snapshot, so its count is without those pieces.
    for (const shirt of shirts) {
      await sql(
        `insert into order_external_references (id, organization_id, order_id, system, state, created_at, updated_at)
         select gen_random_uuid(), organization_id, id, 'shared-erp', 'synced', now() - interval '1 hour', now() - interval '1 hour'
           from orders where id in (select order_id from order_items where product_id = ?)
         on conflict do nothing`,
        [shirt.id],
      );
    }
    return { complete: () => external('POST', `${STOCK_SYNCS}/${syncId}/complete`, { batchCount: 1 }) };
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

    it('keeps the reservation of one variant when a caller locks line by line', async () => {
      const { warehouse, shirt } = await shelf(5);
      // One instance, as in the application: it remembers what it reserved on a transaction.
      const placement = port();
      await h.em().transactional(async (tx) => {
        const em = tx as EntityManager;
        const warehouseIds = [warehouse.id];
        for (const [variantId, left] of [[shirt.red, 5], [shirt.blue, 2], [shirt.red, -1]] as const) {
          const line = { productId: shirt.id, variantId };
          const [row] = await placement.lockAvailabilityForPlacement(em, { ...line, warehouseIds });
          expect(row!.available).toBe(left);
          await placement.reserveForPlacement(em, { ...line, allocations: [{ warehouseId: warehouse.id, quantity: 3 }] });
        }
      });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 5, reserved: 9 }]);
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
      const done = await (await stockSync(shirt, warehouse, 8)).complete();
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

    it('tells the shop the stock of each variant, and nothing of them while they share it (#377)', async () => {
      const shop = async (shirt: { id: string }) => {
        const response = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/inventory/stock/${shirt.id}`, cookies: CUSTOMER });
        expect(response.statusCode, response.body).toBe(200);
        return storefrontProductStockSchema.parse((response.json() as { data: unknown }).data);
      };
      const { warehouse, shirt } = await shelf(5);
      expect(await shop(shirt)).toMatchObject({ isOutOfStock: false });
      expect((await shop(shirt)).variants).toBeUndefined();
      await setStock(shirt, warehouse.id, shirt.red, 3);
      const stock = await shop(shirt);
      expect(stock.isOutOfStock).toBe(false);
      // Blue has no row of its own: it is sold out, not unknown.
      expect(new Map(stock.variants!.map((one) => [one.variantId, [one.isOutOfStock, one.showNotifyButton]]))).toEqual(
        new Map([[shirt.red, [false, false]], [shirt.blue, [true, true]]]),
      );
    });

    describe('what the product page says and what an order can take (#377)', () => {
      const ALLOW_NEGATIVE = 'inventory.allow_negative_stock';
      const allowNegative = async (allowed: boolean) => {
        await h.settings.adminService.setValueForAllChannels(ALLOW_NEGATIVE, allowed, null, { actorAdminUserId: null });
        await h.settings.cache.invalidate(ALLOW_NEGATIVE);
      };
      const reserve = (shirt: Shirt, warehouseId: string, variantId: string | null, quantity: number) =>
        sql(
          `update stock_levels set reserved = ? where product_id = ? and warehouse_id = ? and variant_id is not distinct from ?::uuid`,
          [quantity, shirt.id, warehouseId, variantId],
        );
      const shown = async (shirt: Shirt) => {
        const response = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/inventory/stock/${shirt.id}`, cookies: CUSTOMER });
        expect(response.statusCode, response.body).toBe(200);
        return storefrontProductStockSchema.parse((response.json() as { data: unknown }).data);
      };
      afterEach(() => allowNegative(false));

      // `sold`: whether one piece of the red shirt can be ordered; the page has to say the same.
      const cases: Array<[name: string, sold: boolean, prepare: () => Promise<Shirt>]> = [
        ['pieces on hand', true, async () => (await shelf(7)).shirt],
        ['every piece reserved', false, async () => {
          const { warehouse, shirt } = await shelf(7);
          await reserve(shirt, warehouse.id, null, 7);
          return shirt;
        }],
        ['every piece reserved on the row of another variant that shares the stock', false, async () => {
          const { warehouse, shirt } = await shelf(2);
          await sql(
            `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at) values (gen_random_uuid(), ?, ?, ?, 9, 2, now(), now())`,
            [shirt.id, shirt.blue, warehouse.id],
          );
          return shirt;
        }],
        ['every piece of the variant reserved, another one left', false, async () => {
          const { warehouse, shirt } = await shelf(0);
          await setStock(shirt, warehouse.id, shirt.red, 3);
          await setStock(shirt, warehouse.id, shirt.blue, 3);
          await reserve(shirt, warehouse.id, shirt.red, 3);
          return shirt;
        }],
        ['another variant that owes pieces', true, async () => {
          const { warehouse, shirt } = await shelf(0);
          await setStock(shirt, warehouse.id, shirt.red, 1);
          await setStock(shirt, warehouse.id, shirt.blue, 1);
          await reserve(shirt, warehouse.id, shirt.blue, 5);
          return shirt;
        }],
        ['a warehouse that owes more than the other has', true, async () => {
          const { warehouse, shirt } = await shelf(1);
          const other = await createWarehouse();
          await useWarehouses([warehouse.id, other.id]);
          await setStock(shirt, other.id, null, 0);
          await reserve(shirt, other.id, null, 5);
          return shirt;
        }],
        ['pieces only in a warehouse of another channel', false, async () => {
          const { shirt } = await shelf(0);
          await setStock(shirt, (await createWarehouse()).id, null, 4);
          return shirt;
        }],
        ['pieces only in a warehouse that is switched off', false, async () => {
          const { warehouse, shirt } = await shelf(4);
          await useWarehouses([(await createWarehouse()).id, warehouse.id]);
          await sql(`update warehouses set active = false where id = ?`, [warehouse.id]);
          return shirt;
        }],
        ['no row at all', false, async () => {
          await useWarehouses([(await createWarehouse()).id]);
          return createShirt();
        }],
        ['no row, stock not managed', true, async () => {
          await useWarehouses([(await createWarehouse()).id]);
          const shirt = await createShirt();
          await sql(`update products set manage_stock = false where id = ?`, [shirt.id]);
          return shirt;
        }],
        ['no row, may be ordered below zero', true, async () => {
          await useWarehouses([(await createWarehouse()).id]);
          const shirt = await createShirt();
          await sql(`update products set backorder_enabled = true where id = ?`, [shirt.id]);
          await allowNegative(true);
          return shirt;
        }],
        ['no row, allowed below zero by the product alone', false, async () => {
          await useWarehouses([(await createWarehouse()).id]);
          const shirt = await createShirt();
          await sql(`update products set backorder_enabled = true where id = ?`, [shirt.id]);
          return shirt;
        }],
        ['no row, allowed below zero by the channel alone', false, async () => {
          await useWarehouses([(await createWarehouse()).id]);
          await allowNegative(true);
          return createShirt();
        }],
        ['every piece reserved, may be ordered below zero', true, async () => {
          const { warehouse, shirt } = await shelf(7);
          await reserve(shirt, warehouse.id, null, 7);
          await sql(`update products set backorder_enabled = true where id = ?`, [shirt.id]);
          await allowNegative(true);
          return shirt;
        }],
        ['pieces on hand, may be ordered below zero', true, async () => {
          const { shirt } = await shelf(7);
          await sql(`update products set backorder_enabled = true where id = ?`, [shirt.id]);
          await allowNegative(true);
          return shirt;
        }],
      ];
      it.each(cases)('%s: %s', async (_name, sold, prepare) => {
        const shirt = await prepare();
        const stock = await shown(shirt);
        const red = stock.variants?.find((variant) => variant.variantId === shirt.red) ?? stock;
        expect(red.showNotifyButton).toBe(!sold);
        // Feeds and the external catalogue say the same as the page.
        const { inventoryAvailabilityPort: elsewhere } = h.container.cradle as never as { inventoryAvailabilityPort: InventoryAvailabilityPort };
        const whole = (await elsewhere.resolveAvailabilityBands([shirt.id], channelId)).get(shirt.id);
        // Issue #3884 — what is sold with nothing left is neither in stock nor sold out.
        const belowZero = (soldOut: boolean) => (soldOut && sold ? { backorder: true } : {});
        expect(whole).toEqual({ band: stock.displayBand, inStock: !stock.isOutOfStock, ...belowZero(stock.isOutOfStock) });
        const ofRed = await elsewhere.resolveVariantAvailability([{ productId: shirt.id, variantId: shirt.red }], channelId);
        expect(ofRed.get(shirt.red)).toEqual({ inStock: !red.isOutOfStock, ...belowZero(red.isOutOfStock) });
        await basket(shirt, [{ variantId: shirt.red, quantity: 1 }]);
        const placed = await place();
        expect(placed.statusCode, placed.body).toBe(sold ? 201 : 409);
        // Whoever is offered the message can ask for it.
        if (!sold) {
          const asked = await h.app.inject({
            method: 'POST',
            url: '/api/v1/storefront/inventory/notify-when-available',
            payload: { productId: shirt.id, variantId: shirt.red, email: `wait-${randomUUID().slice(0, 8)}@example.com` },
          });
          expect(asked.statusCode, asked.body).toBe(202);
        }
      });
    });

    it("counts only the organization's own warehouses, and nothing when the channel has none of them (#377)", async () => {
      const { warehouse, shirt } = await shelf(4);
      const other = await createWarehouse();
      const soldOut = async (...own: string[]): Promise<boolean> => {
        await sql(`delete from organization_warehouses where organization_id = ?`, [TEST_ORGANIZATION_ID]);
        for (const id of own) {
          await sql(`insert into organization_warehouses (organization_id, warehouse_id, created_at) values (?, ?, now())`, [TEST_ORGANIZATION_ID, id]);
        }
        const response = await h.app.inject({ method: 'GET', url: `/api/v1/storefront/inventory/stock/${shirt.id}`, cookies: CUSTOMER });
        expect(response.statusCode, response.body).toBe(200);
        return (response.json() as { data: { isOutOfStock: boolean } }).data.isOutOfStock;
      };
      try {
        expect(await soldOut(warehouse.id, other.id)).toBe(false);
        expect(await soldOut(other.id)).toBe(true);
        const asked = await h.app.inject({
          method: 'POST',
          url: '/api/v1/storefront/inventory/notify-when-available',
          cookies: CUSTOMER,
          payload: { productId: shirt.id, email: `wait-${randomUUID().slice(0, 8)}@example.com` },
        });
        expect(asked.statusCode, asked.body).toBe(202);

        // The external catalogue says so to a key of the organization, and the message waits for it.
        const { inventoryAvailabilityPort, inventory } = h.container.cradle as never as {
          inventoryAvailabilityPort: InventoryAvailabilityPort;
          inventory: { handle: { availabilityWorker: AvailabilityWorker } };
        };
        const elsewhere = async (organizationId?: string) =>
          (await inventoryAvailabilityPort.resolveAvailabilityBands([shirt.id], channelId, organizationId)).get(shirt.id)?.inStock;
        expect(await elsewhere(TEST_ORGANIZATION_ID)).toBe(false);
        expect(await elsewhere()).toBe(true);
        const { availabilityWorker } = inventory.handle;
        expect(await availabilityWorker.tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
        expect(await soldOut(warehouse.id)).toBe(false);
        expect(await availabilityWorker.tellWhoCanOrder(shirt.id)).toEqual({ notified: 1 });
      } finally {
        expect(await soldOut()).toBe(false);
      }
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
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      // Placement asks for a variant now; an order placed before that has none on its line and its reservation.
      await sql(
        `update stock_allocations set variant_id = null
          where order_item_id in (select id from order_items where product_id = ?)`,
        [shirt.id],
      );
      await sql(`update order_items set variant_id = null where product_id = ?`, [shirt.id]);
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
      await someoneWaits();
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
      await deleteVariant(shirt, shirt.red);
      await vi.waitFor(async () => {
        expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 4, stockMode: 'per_variant' });
      });
      // An old basket line still names it: nothing is left to sell.
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(0);
    });

    it('retires the variants that were deleted while nobody listened', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      await setStock(shirt, warehouse.id, shirt.blue, 4);
      await sql(`delete from product_variants where id = ?`, [shirt.red]);
      expect((await roster(shirt)).cumulativeOnHand).toBe(7);
      await retireAllDeletedVariants(h.em, new CatalogProductReadService(h.em));
      expect((await roster(shirt)).cumulativeOnHand).toBe(4);
    });

    /** The rows of the Import/Export stock file for the product. */
    async function exported(shirt: Shirt): Promise<string[]> {
      const file = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/stock.csv', cookies: ADMIN });
      expect(file.statusCode, file.body).toBe(200);
      return file.body.split(/\r?\n/).filter((row) => row.includes(shirt.sku));
    }

    const rowOf = async (shirt: Shirt, variantId: string) =>
      sql<{ on_hand: number; reserved: number; retired: boolean }>(
        `select on_hand, reserved, retired_at is not null as retired from stock_levels where product_id = ? and variant_id = ?`,
        [shirt.id, variantId],
      );

    it('opens the row of a deleted variant for its reservation as retired: in no total, not exported, and released there (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      await deleteVariant(shirt, shirt.red);
      await setStock(shirt, warehouse.id, shirt.blue, 3);
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 2, retired: true }]);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 3, stockMode: 'per_variant' });
      expect(await exported(shirt)).toEqual([`${shirt.sku},${shirt.blue},3,0,${warehouse.code}`]);
      await release(shirt);
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 0, retired: true }]);
    });

    it('retires at the switch the row a deleted variant kept from an earlier time, which holds no quantity (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 2);
      const shared = await share(shirt, [{ warehouseId: warehouse.id, onHand: 5 }]);
      expect(shared.statusCode, shared.body).toBe(200);
      // Deleted while nobody listened: the row stays as the share left it.
      await sql(`delete from product_variants where id = ?`, [shirt.red]);
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 0, retired: false }]);
      await setStock(shirt, warehouse.id, shirt.blue, 3);
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 0, retired: true }]);
      expect(await exported(shirt)).toEqual([`${shirt.sku},${shirt.blue},3,0,${warehouse.code}`]);
    });

    it('a write that overlaps the deletion of its variant ends as if it came first (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const letGo = await holdProduct(shirt);
      const answer = putStock(shirt, warehouse.id, shirt.red, 4);
      await someoneWaits();
      await sql(`delete from product_variants where id = ?`, [shirt.red]);
      await letGo();
      const response = await answer;
      expect(response.statusCode, response.body).toBe(200);
      // Retired after the commit, as the deletion's clean-up would have retired it had it come second.
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 4, reserved: 2, retired: true }]);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 0, stockMode: 'per_variant' });
      expect(await exported(shirt)).toEqual([]);
    });

    it('stores the write when retiring the rows of deleted variants after it fails, and the catch-up retires them later (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      await sql(`delete from product_variants where id = ?`, [shirt.red]);
      const failing = vi
        .spyOn(CatalogProductReadService.prototype, 'listVariantsByProductIds')
        .mockRejectedValue(new Error('catalog unreachable'));
      try {
        await setStock(shirt, warehouse.id, shirt.blue, 3);
      } finally {
        failing.mockRestore();
      }
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 3, stockMode: 'per_variant' });
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 2, retired: false }]);
      await retireAllDeletedVariants(h.em, new CatalogProductReadService(h.em));
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 0, reserved: 2, retired: true }]);
    });

    it('refuses a quantity for a variant whose row was retired while the write waited, and writes nothing there (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      await setStock(shirt, warehouse.id, shirt.blue, 1);
      const letGo = await holdProduct(shirt);
      const answer = putStock(shirt, warehouse.id, shirt.red, 4);
      await someoneWaits();
      await deleteVariant(shirt, shirt.red);
      await vi.waitFor(async () => expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 3, reserved: 0, retired: true }]));
      await letGo();
      const response = await answer;
      expect(response.statusCode, response.body).toBe(422);
      expect(await rowOf(shirt, shirt.red)).toEqual([{ on_hand: 3, reserved: 0, retired: true }]);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 1, stockMode: 'per_variant' });
    });

    it('has nothing for a line without a variant nor for one with no stock, as the shop shows, and everything again once the stock is shared', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 0);
      expect(await available(shirt, null, warehouse.id)).toBe(0);
      await basket(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      const refused = await place();
      expect(refused.statusCode, refused.body).toBe(409);
      expect((await levels(shirt))[0]).toEqual({ variant: 'product', on_hand: 5, reserved: 0 });

      await share(shirt, [{ warehouseId: warehouse.id, onHand: 5 }]);
      expect(await available(shirt, null, warehouse.id)).toBe(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }]);
    });

    it('leaves a reservation it moved alone when a stock synchronisation completes beside it', async () => {
      const { warehouse, shirt } = await shelf(10);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const sync = await stockSync(shirt, warehouse, 8);
      // Both start while the reservation is locked, so each has to wait for the other or for this.
      let letGo!: () => void;
      const gate = new Promise<void>((resolve) => (letGo = resolve));
      let held!: () => void;
      const holding = new Promise<void>((resolve) => (held = resolve));
      const holder = h.em().fork().transactional(async (tx) => {
        await tx.execute(`select a.id from stock_allocations a join order_items oi on oi.id = a.order_item_id where oi.product_id = ? for update of a`, [shirt.id]);
        held();
        await gate;
      });
      await holding;
      const both = Promise.all([putStock(shirt, warehouse.id, shirt.red, 6), sync.complete()]);
      await new Promise((resolve) => setTimeout(resolve, 300));
      letGo();
      await holder;
      const [written, done] = await both;
      expect(written.statusCode, written.body).toBe(200);
      expect(done.statusCode, done.body).toBe(200);
      const after = await levels(shirt);
      const [open] = await sql<{ n: number }>(
        `select coalesce(sum(a.quantity), 0)::int as n from stock_allocations a join order_items oi on oi.id = a.order_item_id
          where oi.product_id = ? and a.released_at is null`,
        [shirt.id],
      );
      // The synchronisation came first: it wrote the product's quantity and released the reservation.
      // Or the variant's quantity did: the product's own is used no more, and the reservation moved.
      expect([
        { product: { variant: 'product', on_hand: 8, reserved: 0 }, open: 0 },
        { product: { variant: 'product', on_hand: 10, reserved: 0 }, open: 2 },
      ]).toContainEqual({ product: after[0], open: open!.n });
      expect(after[1]).toEqual({ variant: 'red', on_hand: 6, reserved: open!.n });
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

    it('names in its one low-stock message the warehouses it took to their threshold (issue #4013)', async () => {
      vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
      const digests = () =>
        sql<{ kind: string }>(`select kind from email_deliveries where recipient = ?`, [process.env['INVENTORY_LOW_STOCK_RECIPIENT']]);
      try {
        const { warehouse: west, shirt } = await shelf(20);
        const east = await createWarehouse();
        await setStock(shirt, east.id, null, 20);
        await sql(`update warehouses set default_low_stock_threshold = 5 where id = ?`, [west.id]);
        await sql(`update products set manage_stock = true, low_stock_threshold_mode = 'per_warehouse' where id = ?`, [shirt.id]);
        const both = (inWest: number, inEast: number) =>
          upload(`product_sku,variant_id,warehouse_code,on_hand\n${shirt.sku},,${west.code},${inWest}\n${shirt.sku},,${east.code},${inEast}\n`);
        // The total rises from 40 to 64, and West falls to its default threshold.
        const file = await both(4, 60);
        expect(file.statusCode, file.body).toBeLessThan(300);
        await vi.waitFor(async () => expect(await digests()).toEqual([{ kind: 'low_stock_digest' }]));
        // Still low: nothing more.
        expect((await both(3, 50)).statusCode).toBeLessThan(300);
        // The file of one warehouse, for another product beside it that crosses: one message, by then the second.
        const { shirt: other } = await shelf(1);
        await setStock(other, west.id, null, 9);
        await sql(`update products set manage_stock = true where id = ?`, [other.id]);
        const response = await h.app.inject({
          method: 'POST',
          url: '/api/v1/admin/inventory/import',
          cookies: ADMIN,
          payload: { csv: `sku,onHand\n${shirt.sku},2\n${other.sku},4\n`, warehouseId: west.id },
        });
        expect(response.statusCode, response.body).toBe(200);
        await vi.waitFor(async () => expect(await digests()).toHaveLength(2));
      } finally {
        vi.unstubAllEnvs();
      }
    });

    /** The export's header and the rows of `shirts`: the file an operator keeps for these products. */
    async function exported(...shirts: Shirt[]): Promise<string[]> {
      const file = await h.app.inject({ method: 'GET', url: '/api/v1/admin/export/stock.csv', cookies: ADMIN });
      expect(file.statusCode, file.body).toBe(200);
      const [header, ...rows] = file.body.split(/\r?\n/);
      return [header!, ...rows.filter((row) => shirts.some((shirt) => row.startsWith(`${shirt.sku},`)))];
    }
    const fileImports = async (): Promise<number> =>
      (await sql<{ n: number }>(`select count(*)::int as n from audit_log_entries where action = 'inventory.stock_levels.import'`))[0]!.n;
    const defaultCode = async (): Promise<string> =>
      (await sql<{ code: string }>(`select code from warehouses where id = ?`, [DEFAULT_WAREHOUSE_ID]))[0]!.code;
    const everyLevel = (shirt: Shirt) =>
      sql(`select warehouse_id, variant_id, on_hand, reserved from stock_levels where product_id = ? order by warehouse_id, variant_id nulls first`, [shirt.id]);

    /**
     * Issue #3792 — the file read back. It used to name no warehouse, so every row went to the default
     * one and a later row for the same level replaced an earlier one.
     */
    it('reads its own export back and changes nothing: no quantity, no message, no entry in the audit log', async () => {
      vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
      try {
        // A product in one warehouse that is not the default one.
        const { warehouse: west, shirt: shared } = await shelf(5);
        // A product counted per variant over the default warehouse and another one.
        const { warehouse: north, shirt: split } = await shelf(0);
        await setStock(split, DEFAULT_WAREHOUSE_ID, split.red, 7);
        await setStock(split, north.id, split.red, 1);
        await setStock(split, DEFAULT_WAREHOUSE_ID, split.blue, 3);
        // A switched-off warehouse is in the file too, and its row is read back as it stands.
        await sql(`update warehouses set active = false where id = ?`, [north.id]);
        await sql(`update products set manage_stock = true, low_stock_threshold = 5 where id in (?, ?)`, [shared.id, split.id]);
        const waiting = `waits-${randomUUID()}@example.test`;
        await sql(
          `insert into availability_notifications (id, product_id, variant_id, email, status, requested_at) values (gen_random_uuid(), ?, ?, ?, 'queued', now())`,
          [split.id, split.blue, waiting],
        );
        const before = { shared: await everyLevel(shared), split: await everyLevel(split), imports: await fileImports() };

        const file = await exported(shared, split);
        const report = await upload(`${file.join('\n')}\n`);
        expect(report.statusCode, report.body).toBeLessThan(300);
        await (h.container.cradle as never as { stockImportNotifier: { settled(): Promise<void> } }).stockImportNotifier.settled();

        expect(await everyLevel(shared)).toEqual(before.shared);
        expect(await everyLevel(split)).toEqual(before.split);
        expect(await fileImports()).toBe(before.imports);
        expect(await sql(`select 1 from email_deliveries where recipient in (?, ?)`, [process.env['INVENTORY_LOW_STOCK_RECIPIENT'], waiting])).toEqual([]);
        expect((report.json() as { data: unknown }).data).toEqual({ imported: 4, errors: [] });
        const DEFAULT_WAREHOUSE_CODE = await defaultCode();
        expect(file[0]!.replace(/^\uFEFF/, '')).toBe('product_sku,variant_id,on_hand,reserved,warehouse_code');
        expect(file.slice(1).sort()).toEqual(
          [
            `${shared.sku},,5,0,${west.code}`,
            `${split.sku},${split.red},7,0,${DEFAULT_WAREHOUSE_CODE}`,
            `${split.sku},${split.red},1,0,${north.code}`,
            `${split.sku},${split.blue},3,0,${DEFAULT_WAREHOUSE_CODE}`,
          ].sort(),
        );
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('exports only the quantities that count, and the file read back changes nothing', async () => {
      const { warehouse, shirt } = await shelf(5);
      expect((await exported(shirt)).slice(1)).toEqual([`${shirt.sku},,5,0,${warehouse.code}`]);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      const file = await exported(shirt);
      expect(file.slice(1)).toEqual([`${shirt.sku},${shirt.red},3,0,${warehouse.code}`]);
      const before = await everyLevel(shirt);
      const report = await upload(`${file.join('\n')}\n`);
      expect((report.json() as { data: unknown }).data).toEqual({ imported: 1, errors: [] });
      expect(await everyLevel(shirt)).toEqual(before);
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 3, stockMode: 'per_variant' });
    });

    /** A switched-off warehouse that holds 4 of `shirt` and nothing of `other`. */
    async function switchedOff(): Promise<{ warehouse: { id: string; code: string }; shirt: Shirt; other: Shirt; off: { id: string; code: string } }> {
      const { warehouse, shirt } = await shelf(5);
      const other = await createShirt();
      const off = await createWarehouse();
      await setStock(shirt, off.id, null, 4);
      await sql(`update warehouses set active = false where id = ?`, [off.id]);
      return { warehouse, shirt, other, off };
    }

    it('accepts a row for a switched-off warehouse that repeats what it holds, and changes nothing', async () => {
      vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
      try {
        const { shirt, other, off } = await switchedOff();
        await sql(`update products set manage_stock = true, low_stock_threshold = 10 where id in (?, ?)`, [shirt.id, other.id]);
        const before = { shirt: await everyLevel(shirt), other: await everyLevel(other), imports: await fileImports() };
        // Equal to what is stored, and 0 where no stock is stored.
        const report = await upload(`product_sku,variant_id,on_hand,warehouse_code\n${shirt.sku},,4,${off.code}\n${other.sku},,0,${off.code}\n`);
        expect(report.statusCode, report.body).toBeLessThan(300);
        await (h.container.cradle as never as { stockImportNotifier: { settled(): Promise<void> } }).stockImportNotifier.settled();
        expect((report.json() as { data: unknown }).data).toEqual({ imported: 2, errors: [] });
        expect(await everyLevel(shirt)).toEqual(before.shirt);
        // No stock row is opened for the 0.
        expect(await everyLevel(other)).toEqual(before.other);
        expect(await levels(other, off.id)).toEqual([]);
        expect(await fileImports()).toBe(before.imports);
        expect(await sql(`select 1 from email_deliveries where recipient = ?`, [process.env['INVENTORY_LOW_STOCK_RECIPIENT']])).toEqual([]);
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('refuses a row naming an unknown warehouse, or another quantity than a switched-off one holds, by its row, and stores the others', async () => {
      const { warehouse, shirt, other, off } = await switchedOff();
      const report = await upload(
        [
          'product_sku,variant_id,on_hand,warehouse_code',
          `${shirt.sku},${shirt.red},2,NOWHERE-${RUN}`,
          `${shirt.sku},,6,${off.code}`,
          `${other.sku},,3,${off.code}`,
          `${shirt.sku},,6,${warehouse.code}`,
          '',
        ].join('\n'),
      );
      expect(report.statusCode, report.body).toBeLessThan(300);
      expect((report.json() as { data: unknown }).data).toMatchObject({
        imported: 1,
        errors: [
          { rowNumber: 2, code: 'unknown_warehouse', reason: `unknown warehouse_code: NOWHERE-${RUN}` },
          { rowNumber: 3, code: 'inactive_warehouse', reason: `warehouse ${off.code} is switched off and holds 4: only that quantity is accepted` },
          { rowNumber: 4, code: 'inactive_warehouse', reason: `warehouse ${off.code} is switched off and holds 0: only that quantity is accepted` },
        ],
      });
      expect(await levels(shirt, off.id)).toEqual([{ variant: 'product', on_hand: 4, reserved: 0 }]);
      expect(await levels(other, off.id)).toEqual([]);
      expect(await levels(shirt, warehouse.id)).toEqual([{ variant: 'product', on_hand: 6, reserved: 0 }]);
    });

    it('refuses two rows for the same stock of a file without the warehouse column, and says that the column is missing', async () => {
      const { shirt } = await shelf(5);
      const report = await upload(
        `product_sku,variant_id,on_hand\n${shirt.sku},${shirt.red},5\n${shirt.sku},${shirt.blue},1\n${shirt.sku},${shirt.red},7\n`,
      );
      expect(report.statusCode, report.body).toBeLessThan(300);
      const data = (report.json() as { data: { imported: number; errors: Array<{ rowNumber: number; code?: string; reason: string }> } }).data;
      expect(data.imported).toBe(1);
      expect(data.errors.map((error) => [error.rowNumber, error.code])).toEqual([
        [2, 'repeated_stock_row_no_warehouse'],
        [4, 'repeated_stock_row_no_warehouse'],
      ]);
      expect(data.errors[0]!.reason).toContain('warehouse_code');
      expect(await levels(shirt, DEFAULT_WAREHOUSE_ID)).toEqual([{ variant: 'blue', on_hand: 1, reserved: 0 }]);
    });

    it('refuses two rows for the same stock in the same warehouse of a file with the column', async () => {
      const { warehouse, shirt } = await shelf(5);
      const DEFAULT_WAREHOUSE_CODE = await defaultCode();
      const report = await upload(
        `product_sku,variant_id,on_hand,warehouse_code\n${shirt.sku},,6,${warehouse.code}\n${shirt.sku},,7,${warehouse.code}\n${shirt.sku},,2,${DEFAULT_WAREHOUSE_CODE}\n`,
      );
      const data = (report.json() as { data: { imported: number; errors: Array<{ rowNumber: number; code?: string }> } }).data;
      expect(data.imported).toBe(1);
      expect(data.errors.map((error) => [error.rowNumber, error.code])).toEqual([
        [2, 'repeated_stock_row'],
        [3, 'repeated_stock_row'],
      ]);
      // Neither the 6 nor the 7: the 5 it held, and the third row's 2 in the default warehouse.
      expect(await levels(shirt, warehouse.id)).toEqual([{ variant: 'product', on_hand: 5, reserved: 0 }]);
      expect(await levels(shirt, DEFAULT_WAREHOUSE_ID)).toEqual([{ variant: 'product', on_hand: 2, reserved: 0 }]);
    });

    /** Issue #3792 — the product's own quantity counts nowhere once each variant has its own. */
    it('refuses a row without a variant for a product that counts per variant, by its row', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      const { shirt: other } = await shelf(4);
      const report = await upload(
        `product_sku,variant_id,on_hand,warehouse_code\n${shirt.sku},,20,${warehouse.code}\n${other.sku},${other.red},2,${warehouse.code}\n${other.sku},,9,${warehouse.code}\n`,
      );
      expect(report.statusCode, report.body).toBeLessThan(300);
      const data = (report.json() as { data: { imported: number; errors: Array<{ rowNumber: number; code?: string; reason: string }> } }).data;
      expect(data.imported).toBe(1);
      expect(data.errors.map((error) => [error.rowNumber, error.code])).toEqual([
        [2, 'stock_kept_per_variant'],
        [4, 'stock_kept_per_variant'],
      ]);
      expect(data.errors[0]!.reason).toContain(shirt.sku);
      expect(await levels(shirt)).toEqual([
        { variant: 'product', on_hand: 5, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 0 },
      ]);
      expect(await levels(other)).toEqual([
        { variant: 'product', on_hand: 4, reserved: 0 },
        { variant: 'red', on_hand: 2, reserved: 0 },
      ]);
    });

    it('refuses a warehouse file row for a product that counts per variant, and in its dry run too', async () => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      const { shirt: plain } = await shelf(1);
      for (const dryRun of [true, false]) {
        const response = await h.app.inject({
          method: 'POST',
          url: `/api/v1/admin/inventory/import${dryRun ? '?dryRun=true' : ''}`,
          cookies: ADMIN,
          payload: { csv: `sku,onHand\n${shirt.sku},20\n${plain.sku},8\n`, warehouseId: warehouse.id },
        });
        expect(response.statusCode, response.body).toBe(200);
        expect((response.json() as { data: unknown }).data).toEqual({
          rowsRead: 2,
          rowsApplied: 1,
          rowsSkipped: 1,
          errors: [{ row: 2, sku: shirt.sku, reason: 'stock_kept_per_variant' }],
        });
      }
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 5, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 0 },
      ]);
      // Its 1 in its own warehouse, and the 8 the file stored once.
      expect(await roster(plain)).toMatchObject({ cumulativeOnHand: 9 });
    });

    it('refuses the row of a variant whose stock row was retired while the file waited, and stores the others (issue #3793)', async () => {
      const shirt = await createShirt();
      await setStock(shirt, DEFAULT_WAREHOUSE_ID, shirt.red, 3);
      await setStock(shirt, DEFAULT_WAREHOUSE_ID, shirt.blue, 1);
      const letGo = await holdProduct(shirt);
      const answer = upload(`product_sku,variant_id,on_hand\n${shirt.sku},${shirt.red},4\n${shirt.sku},${shirt.blue},2\n`);
      await someoneWaits();
      await deleteVariant(shirt, shirt.red);
      const red = () =>
        sql<{ on_hand: number; retired: boolean }>(
          `select on_hand, retired_at is not null as retired from stock_levels where product_id = ? and variant_id = ? and warehouse_id = ?`,
          [shirt.id, shirt.red, DEFAULT_WAREHOUSE_ID],
        );
      await vi.waitFor(async () => expect(await red()).toEqual([{ on_hand: 3, retired: true }]));
      await letGo();
      const response = await answer;
      expect(response.statusCode, response.body).toBeLessThan(300);
      expect(response.body).toContain(`unknown variant_id`);
      expect(response.body).toContain(shirt.red);
      expect(await red()).toEqual([{ on_hand: 3, retired: true }]);
      const [blue] = await sql<{ on_hand: number }>(
        `select on_hand from stock_levels where product_id = ? and variant_id = ? and warehouse_id = ?`,
        [shirt.id, shirt.blue, DEFAULT_WAREHOUSE_ID],
      );
      expect(blue).toEqual({ on_hand: 2 });
    });

    it('leaves live the row of a variant created and ordered after the file read the variants (issue #3793)', async () => {
      const { warehouse, shirt } = await shelf(5);
      const original = CatalogProductReadService.prototype.listVariantsByProductIds;
      let green: string | null = null;
      // Right after the file asked for the variants, before its transaction: a new variant, and an order for it.
      const reading = vi
        .spyOn(CatalogProductReadService.prototype, 'listVariantsByProductIds')
        .mockImplementation(async function (this: CatalogProductReadService, ...args: Parameters<typeof original>) {
          const variants = await original.apply(this, args);
          if (green === null && args[0].includes(shirt.id)) {
            green = await createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-G`);
            await order(shirt, [{ variantId: green, quantity: 1 }]);
          }
          return variants;
        });
      try {
        const stored = await upload(`product_sku,variant_id,on_hand\n${shirt.sku},${shirt.red},2\n${shirt.sku},${shirt.blue},1\n`);
        expect(stored.statusCode, stored.body).toBeLessThan(300);
      } finally {
        reading.mockRestore();
      }
      expect(green).not.toBeNull();
      const [row] = await sql<{ on_hand: number; reserved: number; retired: boolean }>(
        `select on_hand, reserved, retired_at is not null as retired from stock_levels where product_id = ? and variant_id = ?`,
        [shirt.id, green],
      );
      expect(row).toEqual({ on_hand: 0, reserved: 1, retired: false });
      // Its quantity can be written: the variant is live.
      expect((await putStock(shirt, warehouse.id, green, 2)).statusCode).toBe(200);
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

    it('stores a large file in parts, every product whole, and keeps the row numbers of the errors', async () => {
      const { shirt } = await shelf(5);
      const shirts = [shirt];
      while (shirts.length < 27) shirts.push(await createShirt());
      const rows = shirts.flatMap((one) => [`${one.sku},${one.red},2`, `${one.sku},${one.blue},1`]);
      rows.splice(10, 0, `NOBODY-${RUN},,4`);
      rows.push(`${shirt.sku},${randomUUID()},4`);
      const stored = await upload(`product_sku,variant_id,on_hand\n${rows.join('\n')}\n`);
      expect(stored.statusCode, stored.body).toBeLessThan(300);
      expect(stored.body).toContain(`unknown product_sku: NOBODY-${RUN}`);
      for (const one of shirts) expect(await roster(one)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 3 });
      const entries = await sql<{ object_id: string; rows: number }>(
        `select object_id, (state_after->>'rows')::int as rows from audit_log_entries
          where action = 'inventory.stock_levels.import' order by acted_at desc limit 2`,
      );
      // Two transactions of one import: 25 products and the other 2.
      expect(new Set(entries.map((entry) => entry.object_id)).size).toBe(1);
      expect(entries.map((entry) => entry.rows).sort((a, b) => a - b)).toEqual([4, 50]);
    });

    it('says which rows are not stored when it breaks off, and the same file again completes it', async () => {
      const { shirt } = await shelf(5);
      const shirts = [shirt];
      while (shirts.length < 55) shirts.push(await createShirt());
      const rows = shirts.flatMap((one) => [
        { productSku: one.sku, variantId: one.red, onHand: 2 },
        { productSku: one.sku, variantId: one.blue, onHand: 1 },
      ]);
      const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
      const service = new InventoryStockImportService(bus, new CatalogProductReadService(h.em), h.em);
      const announced = vi.fn();
      h.eventBus.on('inventory.adjusted.v1', announced);
      const run = bus.run.bind(bus);
      let calls = 0;
      const failing = vi.spyOn(bus, 'run').mockImplementation(((command: never) => {
        calls += 1;
        return calls === 3 ? Promise.reject(new Error('connection lost')) : run(command);
      }) as never);

      const broken = await service.importStockLevels(rows);
      expect(broken.imported).toBe(100);
      expect(broken.errors).toHaveLength(10);
      const missing = new Set(broken.errors.map((error) => rows[error.index]!.productSku));
      expect(new Set(broken.errors.map((error) => error.reason))).toEqual(new Set([STOCK_IMPORT_BROKE_OFF]));
      const switched = await sql<{ sku: string }>(
        `select p.sku from inventory_per_variant_products v join products p on p.id = v.product_id where p.sku in (${shirts.map(() => '?').join(', ')})`,
        shirts.map((one) => one.sku),
      );
      expect(switched.map((row) => row.sku).sort()).toEqual(shirts.map((one) => one.sku).filter((sku) => !missing.has(sku)).sort());

      // An order between the two: the second run must not touch its reservation.
      const sold = shirts.find((one) => !missing.has(one.sku))!;
      const { warehouseId } = (await sql<{ warehouseId: string }>(`select warehouse_id as "warehouseId" from stock_levels where variant_id = ?`, [sold.red]))[0]!;
      await useWarehouses([warehouseId]);
      await order(sold, [{ variantId: sold.red, quantity: 1 }]);

      failing.mockRestore();
      const again = await service.importStockLevels(rows);
      expect(again).toMatchObject({ imported: 110, errors: [] });
      expect(again.warnings?.map((warning) => (warning as { sku: string }).sku).sort()).toEqual([...missing].sort());
      for (const one of shirts) expect(await roster(one)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 3 });
      expect((await levels(sold)).find((level) => level.variant === 'red')).toEqual({ variant: 'red', on_hand: 2, reserved: 1 });
      // A stock file announces no change of a level; what it tells is one summary (#3589).
      expect(announced).not.toHaveBeenCalled();
    });

    it('fails as a whole when nothing was stored yet', async () => {
      const { shirt } = await shelf(5);
      const bus = new CommandBus(h.orm, h.auditLogService, h.eventBus);
      vi.spyOn(bus, 'run').mockRejectedValue(new Error('connection lost'));
      const service = new InventoryStockImportService(bus, new CatalogProductReadService(h.em), h.em);
      await expect(service.importStockLevels([{ productSku: shirt.sku, variantId: shirt.red, onHand: 2 }])).rejects.toThrow('connection lost');
    });

    it('does not make a product count per variant through a wrong variant id alone', async () => {
      const { shirt } = await shelf(5);
      const refused = await upload(`product_sku,variant_id,on_hand\n${shirt.sku},${randomUUID()},2\n`);
      expect(refused.body).toContain('unknown variant_id');
      expect(await roster(shirt)).toMatchObject({ cumulativeOnHand: 5, stockMode: 'shared' });
    });
  });

  describe('a stock synchronisation that names the variants', () => {
    /** Runs the synchronisation and answers its summary. */
    async function synchronise(
      items: Array<{ sku: string; quantity: number }>,
      warehouse: { code: string },
      shirts: readonly Shirt[] = [],
    ): Promise<StockSyncSummary> {
      const { complete } = await stockSyncOf(items, warehouse, shirts);
      const response = await complete();
      expect(response.statusCode, response.body).toBe(200);
      return stockSyncSummarySchema.parse((response.json() as { data: unknown }).data);
    }
    const none = { count: 0, skus: [] };
    const nothing = {
      switchedToPerVariant: none,
      stockLeftElsewhere: none,
      partialProducts: none,
      variantsNotInRun: none,
      ignoredProductQuantities: none,
    };
    const one = (sku: string) => ({ count: 1, skus: [sku] });

    it('gives each variant its own stock when the run names all of them, and ignores the product quantity beside them', async () => {
      const { warehouse, shirt } = await shelf(9);
      const other = await createWarehouse();
      await setStock(shirt, other.id, null, 0);
      const summary = await synchronise(
        [{ sku: shirt.sku, quantity: 50 }, { sku: `${shirt.sku}-R`, quantity: 3 }, { sku: `${shirt.sku}-B`, quantity: 0 }],
        warehouse,
      );
      expect(summary).toMatchObject({
        counts: { received: 3, recognised: 3, unknown: 0, changed: 1 },
        unknownSkus: [],
        // The product's own SKU beside all its variants needs nobody's attention.
        variantStock: { ...nothing, switchedToPerVariant: one(shirt.sku) },
      });
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 0 },
      ]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(3);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(0);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 3 });
      const [entry] = await sql<{ state_after: { nowCountedPerVariant: unknown } }>(
        `select state_after from audit_log_entries where action = 'stock_sync.complete' and object_id = ?`,
        [summary.syncId],
      );
      expect(entry!.state_after.nowCountedPerVariant).toEqual([{ productId: shirt.id, movedAllocationIds: [], countedBefore: 9 }]);
    });

    it('sets the shared stock to the sum of the variants while another warehouse has stock of the product, and says so until that is gone', async () => {
      const { warehouse, shirt } = await shelf(9);
      const other = await createWarehouse();
      await setStock(shirt, other.id, null, 4);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const items = [{ sku: `${shirt.sku}-R`, quantity: 3 }, { sku: `${shirt.sku}-B`, quantity: 1 }];
      const summary = await synchronise(items, warehouse, [shirt]);
      expect(summary).toMatchObject({
        counts: { changed: 1, zeroed: 0, releasedAllocations: 1 },
        variantStock: { ...nothing, stockLeftElsewhere: one(shirt.sku) },
      });
      expect(await levels(shirt, warehouse.id)).toEqual([{ variant: 'product', on_hand: 4, reserved: 0 }]);
      expect(await levels(shirt, other.id)).toEqual([{ variant: 'product', on_hand: 4, reserved: 0 }]);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'shared', cumulativeOnHand: 8 });

      await setStock(shirt, other.id, null, 0);
      expect((await synchronise(items, warehouse)).variantStock).toEqual({ ...nothing, switchedToPerVariant: one(shirt.sku) });
      expect(await roster(shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 4 });
    });

    it('sets the shared stock to the sum of the variants named when one is missing, and says so', async () => {
      const { warehouse, shirt } = await shelf(9);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }, { variantId: shirt.blue, quantity: 1 }]);
      const seen: unknown[] = [];
      const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { productId: string }) => {
        if (payload.productId === shirt.id) seen.push(payload);
      }) as never);
      const red = [{ sku: `${shirt.sku}-R`, quantity: 3 }];
      const summary = await synchronise(red, warehouse, [shirt]);
      await vi.waitFor(() => expect(seen).toHaveLength(1));
      (off as unknown as () => void)();
      // The ERP's figure is without both orders, also without that of the variant it has no pieces of.
      expect(summary).toMatchObject({ counts: { changed: 1, zeroed: 0, releasedAllocations: 2 }, variantStock: { ...nothing, partialProducts: one(shirt.sku) } });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 3, reserved: 0 }]);
      expect((await roster(shirt)).stockMode).toBe('shared');
      expect(seen).toEqual([expect.objectContaining({ variantId: null, before: 9, after: 3 })]);

      // The next run finds the same: it writes nothing, and takes no other order's reservation.
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      expect((await synchronise(red, warehouse)).counts).toMatchObject({ changed: 0, zeroed: 0, releasedAllocations: 0 });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 3, reserved: 1 }]);
    });

    it.each([7, 0])('takes the quantity sent for the product, %i, and not the sum when a variant is missing beside it', async (quantity) => {
      const { warehouse, shirt } = await shelf(9);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const summary = await synchronise([{ sku: shirt.sku, quantity }, { sku: `${shirt.sku}-R`, quantity: 3 }], warehouse, [shirt]);
      expect(summary).toMatchObject({ counts: { changed: 1, zeroed: 0, releasedAllocations: 1 }, variantStock: { ...nothing, partialProducts: one(shirt.sku) } });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: quantity, reserved: 0 }]);
    });

    it('opens the row of the product for the sum in a warehouse that had none, and not for 0', async () => {
      const { warehouse, shirt } = await shelf(9);
      const other = await createWarehouse();
      const both = (red: number, blue: number) => [{ sku: `${shirt.sku}-R`, quantity: red }, { sku: `${shirt.sku}-B`, quantity: blue }];
      expect((await synchronise(both(0, 0), other)).counts).toMatchObject({ changed: 0, zeroed: 0 });
      expect(await levels(shirt, other.id)).toEqual([]);
      const max = 2_147_483_647;
      expect((await synchronise(both(2, 1), other)).counts).toMatchObject({ changed: 1, zeroed: 0 });
      expect(await levels(shirt, other.id)).toEqual([{ variant: 'product', on_hand: 3, reserved: 0 }]);
      expect(await levels(shirt, warehouse.id)).toEqual([{ variant: 'product', on_hand: 9, reserved: 0 }]);
      // More than a row can hold is as much as it can.
      expect((await synchronise(both(max, max), other)).counts).toMatchObject({ changed: 1 });
      expect((await levels(shirt, other.id))[0]!.on_hand).toBe(max);
    });

    it.each([
      ['alone', false],
      ['beside the SKU of the product, which is not used', true],
    ])('sets a variant it leaves out of a product that counts per variant to 0 when it names another %s, and names it', async (_name, withProduct) => {
      const { warehouse, shirt } = await shelf(9);
      const other = await createWarehouse();
      await setStock(shirt, warehouse.id, shirt.red, 5);
      await setStock(shirt, warehouse.id, shirt.blue, 6);
      await setStock(shirt, other.id, shirt.blue, 8);
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }, { variantId: shirt.blue, quantity: 2 }]);
      const items = [{ sku: `${shirt.sku}-R`, quantity: 4 }, ...(withProduct ? [{ sku: shirt.sku, quantity: 30 }] : [])];
      const summary = await synchronise(items, warehouse, [shirt]);
      expect(summary).toMatchObject({ counts: { changed: 1, zeroed: 1, releasedAllocations: 2 }, variantStock: { ...nothing, variantsNotInRun: one(`${shirt.sku}-B`) } });
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 4, reserved: 0 },
        { variant: 'blue', on_hand: 0, reserved: 0 },
      ]);
      expect(await levels(shirt, other.id)).toEqual([{ variant: 'blue', on_hand: 8, reserved: 0 }]);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(0);

      // Reported again, and nothing is left to write or to release.
      expect(await synchronise(items, warehouse, [shirt])).toMatchObject({
        counts: { changed: 0, zeroed: 0, releasedAllocations: 0 },
        variantStock: { ...nothing, variantsNotInRun: one(`${shirt.sku}-B`) },
      });
    });

    it('releases the reservation of a variant it leaves out once, and keeps one the ERP does not know', async () => {
      const { warehouse, shirt } = await shelf(9);
      await setStock(shirt, warehouse.id, shirt.red, 5);
      await setStock(shirt, warehouse.id, shirt.blue, 6);
      await order(shirt, [{ variantId: shirt.blue, quantity: 2 }]);
      const { complete } = await stockSyncOf([{ sku: `${shirt.sku}-R`, quantity: 5 }], warehouse, [shirt]);
      await order(shirt, [{ variantId: shirt.blue, quantity: 3 }]);
      const blue = async () => (await levels(shirt)).find((level) => level.variant === 'blue');
      expect(await blue()).toEqual({ variant: 'blue', on_hand: 6, reserved: 5 });
      const done = await complete();
      expect(done.statusCode, done.body).toBe(200);
      expect(await blue()).toEqual({ variant: 'blue', on_hand: 0, reserved: 3 });
      expect((await synchronise([{ sku: `${shirt.sku}-R`, quantity: 5 }], warehouse)).counts.releasedAllocations).toBe(0);
      expect(await blue()).toEqual({ variant: 'blue', on_hand: 0, reserved: 3 });
      // Cancelling both gives back the one that still counts, and the other not a second time.
      await release(shirt);
      expect(await blue()).toEqual({ variant: 'blue', on_hand: 0, reserved: 0 });
      const [open] = await sql<{ n: number }>(
        `select count(*)::int as n from stock_allocations where released_at is null and order_item_id in (select id from order_items where product_id = ?)`,
        [shirt.id],
      );
      expect(open!.n).toBe(0);
    });

    /** A product that counts per variant in two warehouses, and an order of its red variant from the first. */
    async function perVariantShelf() {
      const { warehouse, shirt } = await shelf(9);
      const other = await createWarehouse();
      for (const [warehouseId, red, blue] of [[warehouse.id, 5, 6], [other.id, 7, 8]] as const) {
        await setStock(shirt, warehouseId, shirt.red, red);
        await setStock(shirt, warehouseId, shirt.blue, blue);
      }
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      return { warehouse, other, shirt };
    }

    it('uses no quantity above 0 sent for a product that counts per variant, and says so', async () => {
      const { warehouse, shirt } = await perVariantShelf();
      expect(await synchronise([{ sku: shirt.sku, quantity: 1 }], warehouse, [shirt])).toMatchObject({
        counts: { changed: 0, zeroed: 0, releasedAllocations: 0 },
        variantStock: { ...nothing, ignoredProductQuantities: one(shirt.sku) },
      });
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 5, reserved: 1 },
        { variant: 'blue', on_hand: 6, reserved: 0 },
      ]);
    });

    it.each([
      ['named with 0', true],
      ['left out', false],
    ])('sets every variant to 0 in the warehouse when the product is %s, and in no other', async (_name, named) => {
      const { warehouse, other, shirt } = await perVariantShelf();
      const elsewhere = await createShirt();
      const seen: unknown[] = [];
      const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { productId: string }) => {
        if (payload.productId === shirt.id) seen.push(payload);
      }) as never);
      const summary = await synchronise([{ sku: elsewhere.sku, quantity: 2 }, ...(named ? [{ sku: shirt.sku, quantity: 0 }] : [])], warehouse, [shirt]);
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      (off as unknown as () => void)();
      expect(summary).toMatchObject({ counts: { zeroed: 2, releasedAllocations: 1 }, variantStock: nothing });
      expect((await levels(shirt, warehouse.id)).slice(1)).toEqual([
        { variant: 'red', on_hand: 0, reserved: 0 },
        { variant: 'blue', on_hand: 0, reserved: 0 },
      ]);
      expect((await levels(shirt, other.id)).map((level) => level.on_hand)).toEqual([7, 8]);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 15 });
      expect(seen).toContainEqual(expect.objectContaining({ variantId: shirt.red, before: 5, after: 0, cumulativeBefore: 26 }));
    });

    it('tells the operator what changed or was not used, and not again while the runs say the same', async () => {
      const { warehouse, shirt } = await shelf(9);
      const told = vi.spyOn(SentAlerts.prototype, 'sendVariantStockReport').mockResolvedValue(undefined);
      try {
        const items = [{ sku: `${shirt.sku}-R`, quantity: 3 }];
        const first = await synchronise(items, warehouse);
        await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
        expect(told.mock.calls[0]).toEqual([first.syncId, warehouse.code, first.variantStock, null]);
        const second = await synchronise(items, warehouse);
        await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(2));
        expect(told.mock.calls[1]).toEqual([second.syncId, warehouse.code, second.variantStock, first.variantStock]);
      } finally {
        told.mockRestore();
      }
    });

    it('moves the open reservations when it switches, and releases those the ERP already holds', async () => {
      const { warehouse, shirt } = await shelf(9);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const items = [{ sku: `${shirt.sku}-R`, quantity: 3 }, { sku: `${shirt.sku}-B`, quantity: 4 }];
      const second = await createShirt();
      await setStock(second, warehouse.id, null, 5);
      await order(second, [{ variantId: second.blue, quantity: 1 }]);
      const summary = await synchronise(
        [...items, { sku: `${second.sku}-R`, quantity: 1 }, { sku: `${second.sku}-B`, quantity: 1 }],
        warehouse,
        [shirt],
      );
      expect(summary.counts.releasedAllocations).toBe(1);
      expect(await levels(shirt)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 0 },
        { variant: 'blue', on_hand: 4, reserved: 0 },
      ]);
      expect(await levels(second)).toEqual([
        { variant: 'product', on_hand: 5, reserved: 0 },
        { variant: 'red', on_hand: 1, reserved: 0 },
        { variant: 'blue', on_hand: 1, reserved: 1 },
      ]);
    });

    it('waits for a placement under way, whose reservation then moves with the others', async () => {
      const { warehouse, shirt } = await shelf(9);
      const { complete } = await stockSyncOf([{ sku: `${shirt.sku}-R`, quantity: 3 }, { sku: `${shirt.sku}-B`, quantity: 4 }], warehouse);
      await basket(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const letGo = await holdProduct(shirt);
      const placing = place();
      await someoneWaits();
      const completing = complete();
      await vi.waitFor(
        async () => {
          const [waiting] = await sql<{ n: number }>(
            `select count(*)::int as n from pg_locks where locktype = 'advisory' and classid = 3558 and not granted`,
          );
          expect(waiting!.n).toBeGreaterThan(1);
        },
        { timeout: 10_000, interval: 25 },
      );
      await letGo();
      const [placed, completed] = await Promise.all([placing, completing]);
      expect(placed.statusCode, placed.body).toBe(201);
      expect(completed.statusCode, completed.body).toBe(200);
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 3, reserved: 2 },
        { variant: 'blue', on_hand: 4, reserved: 0 },
      ]);
    });

    it('reports the SKU of a variant whose product was deleted as unknown', async () => {
      const { warehouse, shirt } = await shelf(1);
      const other = await createShirt();
      await sql(`update products set deleted_at = now() where id = ?`, [other.id]);
      const summary = await synchronise([{ sku: shirt.sku, quantity: 1 }, { sku: `${other.sku}-R`, quantity: 1 }], warehouse);
      expect(summary).toMatchObject({ counts: { recognised: 1, unknown: 1 }, unknownSkus: [`${other.sku}-R`] });
    });

    it('says once that a product is back, with the total each change found', async () => {
      const { warehouse, shirt } = await shelf(0);
      const seen: Array<{ variantId: string | null; before: number; after: number; cumulativeBefore?: number }> = [];
      const off = h.eventBus.on('inventory.adjusted.v1' as never, ((payload: { productId: string; variantId: string | null; before: number; after: number }) => {
        if (payload.productId === shirt.id) seen.push(payload);
      }) as never);
      await synchronise([{ sku: `${shirt.sku}-R`, quantity: 3 }, { sku: `${shirt.sku}-B`, quantity: 5 }], warehouse);
      await vi.waitFor(() => expect(seen).toHaveLength(2));
      await synchronise([{ sku: `${shirt.sku}-R`, quantity: 6 }, { sku: `${shirt.sku}-B`, quantity: 0 }], warehouse);
      await vi.waitFor(() => expect(seen).toHaveLength(4));
      (off as unknown as () => void)();
      const about = (variantId: string) => seen.filter((e) => e.variantId === variantId).map(({ before, after, cumulativeBefore }) => ({ before, after, cumulativeBefore }));
      expect(about(shirt.blue)).toEqual([
        { before: 0, after: 5, cumulativeBefore: 0 },
        { before: 5, after: 0, cumulativeBefore: 11 },
      ]);
      expect(about(shirt.red)).toEqual([
        { before: 0, after: 3, cumulativeBefore: 5 },
        { before: 3, after: 6, cumulativeBefore: 8 },
      ]);
    });
  });

  // Issue #3841 — a sent order's pieces leave the stock when it is sent (`stock.consume`), and a full
  // run of an ERP writes the ERP's figure and releases the orders it had. The two never take the same
  // pieces off twice, for a product counted per variant too, in either order, and when the run leaves
  // the variant out, so that it counts as 0 (#3888).
  describe('a sent order and a full run of the ERP (issue #3841)', () => {
    /** Places an order of the lines and answers its id. */
    async function placed(shirt: Shirt, lines: Array<{ variantId: string | null; quantity: number }>): Promise<string> {
      await basket(shirt, lines);
      const response = await place();
      expect(response.statusCode, response.body).toBe(201);
      return (response.json() as { data: { id: string } }).data.id;
    }

    /** `on_hold` has an edge to every status, so it is the shortest way to the sent one. */
    async function send(orderId: string): Promise<void> {
      for (const to of ['on_hold', 'shipment_sent']) {
        const moved = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, cookies: ADMIN, payload: { to } });
        expect(moved.statusCode, moved.body).toBe(200);
      }
    }

    const allocationsOf = (orderId: string) =>
      sql<{ variant_id: string; released_at: string | null; consumed_at: string | null }>(
        `select a.variant_id, a.released_at::text, a.consumed_at::text from stock_allocations a
           join order_items i on i.id = a.order_item_id where i.order_id = ? order by a.variant_id`,
        [orderId],
      );

    const consumeOf = async (orderId: string) =>
      (
        await sql<{ completed: boolean; result: Record<string, unknown> | null }>(
          `select (completed_at is not null) as completed, result from order_transition_effects where order_id = ? and effect = 'stock.consume'`,
          [orderId],
        )
      )[0];

    /** A product counted per variant in its own warehouse: red 5, blue 6. */
    async function perVariant() {
      const { warehouse, shirt } = await shelf(9);
      await setStock(shirt, warehouse.id, shirt.red, 5);
      await setStock(shirt, warehouse.id, shirt.blue, 6);
      return { warehouse, shirt };
    }

    /**
     * One variant's row and what an order can still take of it: `max(0, on hand − reserved)`. The
     * placement's own figure goes below 0 when more is reserved than is on hand; nothing can be
     * ordered then either.
     */
    const variant = async (shirt: Shirt, warehouseId: string, name: 'red' | 'blue') => ({
      ...(await levels(shirt, warehouseId)).find((level) => level.variant === name)!,
      orderable: Math.max(0, await available(shirt, name === 'red' ? shirt.red : shirt.blue, warehouseId)),
    });

    /**
     * An order of 2 red, rewritten as a release before this one left it: reserved on the variant's
     * own row, opened at 0, and with no `stock_level_id`. The upgrade then left the product shared,
     * so the product's row is the one that counts.
     */
    async function legacyOrder() {
      const { warehouse, shirt } = await shelf(9);
      const orderId = await placed(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      await sql(`update stock_levels set reserved = reserved - 2 where product_id = ? and variant_id is null and warehouse_id = ?`, [shirt.id, warehouse.id]);
      await sql(
        `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
         values (gen_random_uuid(), ?, ?, ?, 0, 2, now(), now())`,
        [shirt.id, shirt.red, warehouse.id],
      );
      await sql(`update stock_allocations set stock_level_id = null where order_item_id in (select id from order_items where order_id = ?)`, [orderId]);
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 0, reserved: 2 },
      ]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(7);
      expect((await roster(shirt)).stockMode).toBe('shared');
      return { warehouse, shirt, orderId };
    }

    // The architect's finding: the consume took `on_hand` from the allocation's own row, which for
    // such an allocation is the variant row at 0, so the clamp hid the decrease and what can be
    // ordered rose by the order's pieces.
    it('takes on hand off the row that counts, and reserved off the row it was reserved on, for an order placed before the upgrade', async () => {
      const { warehouse, shirt, orderId } = await legacyOrder();

      await send(orderId);

      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 7, reserved: 0 },
        { variant: 'red', on_hand: 0, reserved: 0 },
      ]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(7);
      expect((await roster(shirt)).cumulativeOnHand).toBe(7);
    });

    // The release, checked for the same mismatch: it touches only `reserved`, and takes it off the
    // row the pieces were reserved on, which is where it is counted. Cancelling gives the 2 back.
    it('releases such an order from the row it was reserved on, and leaves on hand alone', async () => {
      const { warehouse, shirt, orderId } = await legacyOrder();

      const cancelled = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, cookies: ADMIN, payload: { to: 'cancelled' } });
      expect(cancelled.statusCode, cancelled.body).toBe(200);

      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 0, reserved: 0 },
      ]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(9);
    });

    it('takes the pieces off once when the order is sent and then the run comes', async () => {
      const { warehouse, shirt } = await perVariant();
      const sent = await placed(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 5, reserved: 2, orderable: 3 });

      await send(sent);
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 3, reserved: 0, orderable: 3 });
      const [taken] = await allocationsOf(sent);
      expect(taken!.consumed_at).not.toBeNull();

      // The ERP has the sent order by the snapshot; an order placed after it keeps its reservation.
      const { complete } = await stockSyncOf([{ sku: `${shirt.sku}-R`, quantity: 4 }, { sku: `${shirt.sku}-B`, quantity: 6 }], warehouse, [shirt]);
      await placed(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 3, reserved: 1, orderable: 2 });

      const done = await complete();
      expect(done.statusCode, done.body).toBe(200);
      expect(stockSyncSummarySchema.parse((done.json() as { data: unknown }).data).counts.releasedAllocations).toBe(0);
      // The ERP's figure, and only the later order's reservation: nothing of the sent order again.
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 4, reserved: 1, orderable: 3 });
      expect(await allocationsOf(sent)).toEqual([taken]);
    });

    it('takes the pieces off once when the order is sent and then the run leaves its variant out', async () => {
      const { warehouse, shirt } = await perVariant();
      const sent = await placed(shirt, [{ variantId: shirt.blue, quantity: 2 }]);

      await send(sent);
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 4, reserved: 0, orderable: 4 });
      const [taken] = await allocationsOf(sent);
      expect(taken!.consumed_at).not.toBeNull();

      const { complete } = await stockSyncOf([{ sku: `${shirt.sku}-R`, quantity: 5 }], warehouse, [shirt]);
      await placed(shirt, [{ variantId: shirt.blue, quantity: 1 }]);
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 4, reserved: 1, orderable: 3 });

      const done = await complete();
      expect(done.statusCode, done.body).toBe(200);
      const summary = stockSyncSummarySchema.parse((done.json() as { data: unknown }).data);
      expect(summary.counts.releasedAllocations).toBe(0);
      expect(summary.variantStock?.variantsNotInRun.skus).toEqual([`${shirt.sku}-B`]);
      // Left out counts as 0; the later order keeps its reservation, and the sent one is not touched again.
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 0, reserved: 1, orderable: 0 });
      expect(await allocationsOf(sent)).toEqual([taken]);
    });

    it('takes nothing when the order is sent after the run released it, named or left out', async () => {
      const { warehouse, shirt } = await perVariant();
      const order = await placed(shirt, [
        { variantId: shirt.red, quantity: 2 },
        { variantId: shirt.blue, quantity: 1 },
      ]);
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 5, reserved: 2, orderable: 3 });
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 6, reserved: 1, orderable: 5 });

      // The ERP had the order by the snapshot: red is named without its pieces, blue is left out.
      const { complete } = await stockSyncOf([{ sku: `${shirt.sku}-R`, quantity: 3 }], warehouse, [shirt]);
      const done = await complete();
      expect(done.statusCode, done.body).toBe(200);
      expect(stockSyncSummarySchema.parse((done.json() as { data: unknown }).data).counts.releasedAllocations).toBe(2);
      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 3, reserved: 0, orderable: 3 });
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 0, reserved: 0, orderable: 0 });
      const released = await allocationsOf(order);

      await send(order);

      expect(await variant(shirt, warehouse.id, 'red')).toEqual({ variant: 'red', on_hand: 3, reserved: 0, orderable: 3 });
      expect(await variant(shirt, warehouse.id, 'blue')).toEqual({ variant: 'blue', on_hand: 0, reserved: 0, orderable: 0 });
      expect(await allocationsOf(order)).toEqual(released);
      expect(released.every((allocation) => allocation.released_at !== null && allocation.consumed_at === null)).toBe(true);
      expect(await consumeOf(order)).toMatchObject({ completed: true, result: { consumed: 0, units: 0 } });
    });
  });

  describe('the stock of each variant in the admin', () => {
    const read = (shirt: Shirt, cookies: Record<string, string> = ADMIN) =>
      h.app.inject({ method: 'GET', url: `/api/v1/admin/inventory/products/${shirt.id}/variant-levels`, cookies });

    it('names each variant, its stock in every warehouse, and the reservations a first quantity would move', async () => {
      const { warehouse, shirt } = await shelf(9);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const before = await read(shirt);
      expect(before.statusCode, before.body).toBe(200);
      const parsed = productVariantLevelsResponseSchema.parse(before.json()).data;
      expect(parsed).toMatchObject({ productId: shirt.id, stockMode: 'shared', movableReserved: 2 });
      expect(parsed.variants.map(({ variantId, sku, levels: own }) => ({ variantId, sku, own }))).toEqual([
        { variantId: shirt.blue, sku: `${shirt.sku}-B`, own: [] },
        { variantId: shirt.red, sku: `${shirt.sku}-R`, own: [] },
      ]);
      await setStock(shirt, warehouse.id, shirt.blue, 4);
      const after = productVariantLevelsResponseSchema.parse((await read(shirt)).json()).data;
      expect(after).toMatchObject({ stockMode: 'per_variant', movableReserved: 0 });
      expect(after.variants.map((variant) => variant.levels)).toEqual([
        // Issue #3841 — and how many of the reserved pieces are of orders already sent: none here.
        [{ warehouseId: warehouse.id, onHand: 4, reserved: 0, reservedNotSent: 0, reservedSent: 0, available: 4 }],
        [{ warehouseId: warehouse.id, onHand: 0, reserved: 2, reservedNotSent: 2, reservedSent: 0, available: -2 }],
      ]);
    });

    it('is refused to a customer and unknown for a product that does not exist', async () => {
      const shirt = await createShirt();
      expect((await read(shirt, CUSTOMER)).statusCode).toBeGreaterThanOrEqual(401);
      expect((await read({ ...shirt, id: randomUUID() })).statusCode).toBe(404);
      expect((await read({ ...shirt, id: 'nonsense' })).statusCode).toBe(404);
    });
  });

  describe('every variant its own stock, by an operator', () => {
    it('writes the quantities of all variants at once, 0 where none is given, and moves the reservations', async () => {
      const { warehouse, shirt } = await shelf(9);
      const left = await createWarehouse();
      await setStock(shirt, left.id, null, 4);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const response = await split(shirt, [
        { variantId: shirt.red, warehouseId: warehouse.id, onHand: 5 },
        { variantId: shirt.blue, warehouseId: warehouse.id, onHand: 3 },
      ]);
      expect(response.statusCode, response.body).toBe(200);
      expect(splitProductStockResponseSchema.parse(response.json()).data).toEqual({
        productId: shirt.id,
        stockMode: 'per_variant',
        zeroedWarehouses: [{ id: left.id, code: left.code, name: `Shared ${left.code}` }],
      });
      expect(await levels(shirt, warehouse.id)).toEqual([
        { variant: 'product', on_hand: 9, reserved: 0 },
        { variant: 'red', on_hand: 5, reserved: 2 },
        { variant: 'blue', on_hand: 3, reserved: 0 },
      ]);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 8 });
      const [entry] = await audit(shirt, 'stock_level.split_product_stock');
      expect(entry?.state_before).toMatchObject({ countedPerVariant: false });
      expect(entry?.state_after).toMatchObject({ countedPerVariant: true, productSku: shirt.sku });
    });

    it('never counts an old quantity of a variant that is not given again', async () => {
      const { warehouse, shirt } = await shelf(5);
      const other = await createWarehouse();
      await setStock(shirt, other.id, shirt.red, 9);
      await share(shirt, [{ warehouseId: warehouse.id, onHand: 5 }]);
      await sql(`update stock_levels set on_hand = 9 where product_id = ? and variant_id = ?`, [shirt.id, shirt.red]);
      const response = await split(shirt, [shirt.red, shirt.blue].map((variantId) => ({ variantId, warehouseId: warehouse.id, onHand: 1 })));
      expect(response.statusCode, response.body).toBe(200);
      expect((await roster(shirt)).cumulativeOnHand).toBe(2);
    });

    it('lets one of two operators switch the product, and tells the other', async () => {
      const { warehouse, shirt } = await shelf(9);
      const give = (onHand: number) => split(shirt, [shirt.red, shirt.blue].map((variantId) => ({ variantId, warehouseId: warehouse.id, onHand })));
      const answers = await Promise.all([give(1), give(2)]);
      expect(answers.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
      const refused = answers.find((answer) => answer.statusCode === 409)!;
      expect(refused.json()).toMatchObject({ error: { code: ERROR_CODES.STOCK_MODE_CHANGED, details: { stockMode: 'per_variant' } } });
      const won = answers[0]!.statusCode === 200 ? 1 : 2;
      expect((await levels(shirt)).slice(1).map((level) => level.on_hand)).toEqual([won, won]);
    });

    it.each([
      ['created', (shirt: Shirt) => createMinimumVariant(h.em(), shirt.id, `${shirt.sku}-G`)],
      ['deleted', (shirt: Shirt) => sql(`delete from product_variants where id = ?`, [shirt.blue])],
    ])('changes nothing when a variant is %s while the quantities are on their way', async (_name, change) => {
      const { warehouse, shirt } = await shelf(9);
      const release = await holdProduct(shirt);
      const answer = split(shirt, [shirt.red, shirt.blue].map((variantId) => ({ variantId, warehouseId: warehouse.id, onHand: 1 })));
      // An injected request is sent once somebody waits for it.
      const refused = answer.then((response) => response);
      await someoneWaits();
      await change(shirt);
      await release();
      expect((await refused).statusCode).toBe(409);
      expect((await refused).json()).toMatchObject({ error: { code: ERROR_CODES.STOCK_VARIANTS_CHANGED } });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 9, reserved: 0 }]);
      expect((await roster(shirt)).stockMode).toBe('shared');
    });

    it('refuses a list without one of the variants, a foreign variant, an unknown warehouse and a customer', async () => {
      const { warehouse, shirt } = await shelf(9);
      const red = { variantId: shirt.red, warehouseId: warehouse.id, onHand: 1 };
      const blue = { ...red, variantId: shirt.blue };
      const missing = await split(shirt, [red]);
      expect(missing.statusCode).toBe(422);
      // The administrator may not be allowed to see the product: the refusal names none of its variants.
      expect(missing.body).toContain('some are missing');
      expect(missing.body).not.toContain(shirt.sku);
      expect((await split(shirt, [red, blue, { ...red, variantId: randomUUID() }])).statusCode).toBe(422);
      expect((await split(shirt, [red, { ...blue, warehouseId: randomUUID() }])).statusCode).toBe(404);
      expect((await split(shirt, [red, red, blue])).statusCode).toBe(400);
      expect((await split({ ...shirt, id: randomUUID() }, [red, blue])).statusCode).toBe(404);
      expect((await split(shirt, [red, blue], CUSTOMER)).statusCode).toBeGreaterThanOrEqual(401);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'shared', cumulativeOnHand: 9 });
      expect(await levels(shirt)).toHaveLength(1);
    });
  });

  describe('a write that says how it saw the product count its stock', () => {
    const write = (shirt: Shirt, warehouseId: string, variantId: string | null, expectedStockMode: string) =>
      h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/inventory/levels',
        cookies: ADMIN,
        payload: { productId: shirt.id, warehouseId, onHand: 1, expectedStockMode, ...(variantId ? { variantId } : {}) },
      });

    it('is refused when somebody changed that meanwhile, in both directions, and changes nothing', async () => {
      const { warehouse, shirt } = await shelf(9);
      const early = await write(shirt, warehouse.id, shirt.red, 'per_variant');
      expect(early.statusCode, early.body).toBe(409);
      expect(early.json()).toMatchObject({ error: { code: ERROR_CODES.STOCK_MODE_CHANGED, details: { stockMode: 'shared' } } });
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 9, reserved: 0 }]);

      await setStock(shirt, warehouse.id, shirt.red, 3);
      for (const variantId of [null, shirt.red]) expect((await write(shirt, warehouse.id, variantId, 'shared')).statusCode).toBe(409);
      expect((await levels(shirt)).map((level) => level.on_hand)).toEqual([9, 3]);
    });

    it('goes through when it still holds, also for the first quantity of a variant', async () => {
      const { warehouse, shirt } = await shelf(9);
      expect((await write(shirt, warehouse.id, null, 'shared')).statusCode).toBe(200);
      expect((await write(shirt, warehouse.id, shirt.red, 'shared')).statusCode).toBe(200);
      expect((await write(shirt, warehouse.id, shirt.red, 'per_variant')).statusCode).toBe(200);
      expect(await roster(shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 1 });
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

    it.each([
      ['the return comes first', true],
      ['the variant comes first', false],
    ])('loses no quantity of a variant written at the same time: %s', async (_name, returnFirst) => {
      const { warehouse, shirt } = await shelf(5);
      await setStock(shirt, warehouse.id, shirt.red, 3);
      const release = await holdProduct(shirt);
      const back = () => share(shirt, [{ warehouseId: warehouse.id, onHand: 5 }]);
      const write = () => putStock(shirt, warehouse.id, shirt.red, 8);
      const first = (returnFirst ? back : write)();
      await someoneWaits();
      const second = (returnFirst ? write : back)();
      await new Promise((resolve) => setTimeout(resolve, 200));
      await release();
      for (const response of await Promise.all([first, second])) expect(response.statusCode, response.body).toBe(200);
      const now = await roster(shirt);
      const red = (await levels(shirt)).find((level) => level.variant === 'red')!;
      // Whichever came last holds: the variant's own 8 counts, or the shared 5 does and nothing hides beside it.
      if (returnFirst) {
        expect(now).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 8 });
        expect(red.on_hand).toBe(8);
      } else {
        expect(now).toMatchObject({ stockMode: 'shared', cumulativeOnHand: 5 });
        expect(red.on_hand).toBe(0);
      }
    });

    it('releases a reservation where it is after going back and switching again', async () => {
      const { warehouse, shirt } = await shelf(10);
      await setStock(shirt, warehouse.id, shirt.red, 5);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      await share(shirt, [{ warehouseId: warehouse.id, onHand: 9 }]);
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      expect(await available(shirt, shirt.blue, warehouse.id)).toBe(6);
      await setStock(shirt, warehouse.id, shirt.red, 4);
      expect((await levels(shirt)).map((level) => level.reserved)).toEqual([0, 3]);
      await release(shirt);
      expect((await levels(shirt)).map((level) => level.reserved)).toEqual([0, 0]);
      expect(await available(shirt, shirt.red, warehouse.id)).toBe(4);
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

  describe('low-stock alerts', () => {
    /** A product with the threshold 4, and the e-mails sent about it. */
    async function watched(onHand: number) {
      const { warehouse, shirt } = await shelf(onHand);
      await sql(`update products set low_stock_threshold = 4, manage_stock = true where id = ?`, [shirt.id]);
      const mailer = { send: vi.fn().mockResolvedValue(undefined) };
      const alerts = new LowStockAlertService(h.em, mailer as never, new CatalogProductReadService(h.em));
      const fired = vi.spyOn(alerts as unknown as { fireEmail: () => Promise<void> }, 'fireEmail').mockResolvedValue(undefined);
      return { warehouse, shirt, alerts, fired };
    }
    const events = async (name: string, action: () => Promise<unknown>): Promise<Array<Record<string, unknown>>> => {
      const seen: Array<Record<string, unknown>> = [];
      const off = h.eventBus.on(name, (payload) => void seen.push(payload as unknown as Record<string, unknown>));
      await action();
      if (typeof off === 'function') (off as () => void)();
      return seen;
    };

    it('compares the total before the switch with what the variants have after it', async () => {
      const { warehouse, shirt, alerts, fired } = await watched(20);
      const [event] = await events('inventory.adjusted.v1', () => setStock(shirt, warehouse.id, shirt.red, 0));
      expect(event).toMatchObject({ before: 0, after: 0, cumulativeBefore: 20 });
      await alerts.handleAdjusted(event as never);
      expect(fired).toHaveBeenCalledTimes(1);
      const [next] = await events('inventory.adjusted.v1', () => setStock(shirt, warehouse.id, shirt.blue, 2));
      await alerts.handleAdjusted(next as never);
      expect(fired).toHaveBeenCalledTimes(1);
    });

    it('reads the total before the switch under the lock, not as it was when the write began', async () => {
      const { warehouse, shirt } = await watched(20);
      const letGo = await holdProduct(shirt);
      const [event] = await events('inventory.adjusted.v1', async () => {
        const write = setStock(shirt, warehouse.id, shirt.red, 1);
        await someoneWaits();
        await sql(`update stock_levels set on_hand = 3 where product_id = ? and variant_id is null`, [shirt.id]);
        await letGo();
        await write;
      });
      expect(event).toMatchObject({ after: 1, cumulativeBefore: 3 });
    });

    it('compares the total before with the quantities given to all variants', async () => {
      const { warehouse, shirt, alerts, fired } = await watched(20);
      const [event] = await events('inventory.product_stock_split.v1', () =>
        split(shirt, [shirt.red, shirt.blue].map((variantId) => ({ variantId, warehouseId: warehouse.id, onHand: 1 }))),
      );
      expect(event).toMatchObject({ productId: shirt.id, cumulativeBefore: 20 });
      await alerts.handleProductStockModeChanged(event as never);
      expect(fired).toHaveBeenCalledTimes(1);
    });

    it('checks the shared quantity on the way back', async () => {
      const { warehouse, shirt, alerts, fired } = await watched(20);
      await setStock(shirt, warehouse.id, shirt.red, 9);
      const [event] = await events('inventory.product_stock_shared.v1', () => share(shirt, [{ warehouseId: warehouse.id, onHand: 3 }]));
      expect(event).toMatchObject({ cumulativeBefore: 9 });
      await alerts.handleProductStockModeChanged(event as never);
      expect(fired).toHaveBeenCalledTimes(1);
    });

    it('compares each warehouse with what it had, when the thresholds are per warehouse (issue #4013)', async () => {
      const { warehouse: west, shirt, alerts, fired } = await watched(20);
      const east = await createWarehouse();
      await useWarehouses([west.id, east.id]);
      await setStock(shirt, east.id, null, 30);
      await sql(`update products set low_stock_threshold_mode = 'per_warehouse', low_stock_threshold = 999 where id = ?`, [shirt.id]);
      for (const { id } of [west, east]) {
        await sql(
          `insert into product_warehouse_low_stock_thresholds (product_id, warehouse_id, threshold, created_at, updated_at) values (?, ?, 4, now(), now())`,
          [shirt.id, id],
        );
      }
      const named = (): string[][] =>
        (fired.mock.calls as unknown as Array<[{ warehouses: Array<{ warehouseId: string }> }]>).map(([row]) => row.warehouses.map((one) => one.warehouseId));

      // The first quantity of a variant: East loses its 30 too.
      const [switched] = await events('inventory.adjusted.v1', () => setStock(shirt, west.id, shirt.red, 15));
      expect(switched).toMatchObject({ warehousesBefore: expect.arrayContaining([{ warehouseId: west.id, onHand: 20 }, { warehouseId: east.id, onHand: 30 }]) });
      await alerts.handleAdjusted(switched as never);
      // East has the product's own row only, which counts nowhere now.
      expect(named()).toEqual([[east.id]]);

      const [shared] = await events('inventory.product_stock_shared.v1', () => share(shirt, [{ warehouseId: west.id, onHand: 3 }, { warehouseId: east.id, onHand: 9 }]));
      await alerts.handleProductStockModeChanged(shared as never);
      expect(named().slice(1)).toEqual([[west.id]]);

      const [given] = await events('inventory.product_stock_split.v1', () =>
        split(shirt, [
          { variantId: shirt.red, warehouseId: west.id, onHand: 2 },
          { variantId: shirt.blue, warehouseId: east.id, onHand: 1 },
        ]),
      );
      await alerts.handleProductStockModeChanged(given as never);
      expect(named().slice(2)).toEqual([[east.id]]);
    });
  });

  describe('back-in-stock notices, by what an order can take (#377)', () => {
    /** One waiting request each for red, for blue and for no variant; `told` answers whose was answered. */
    async function waiting(shirt: Shirt) {
      const requests = new Map<string, string>();
      for (const [name, variantId] of [['red', shirt.red], ['blue', shirt.blue], ['any', null]] as const) {
        const id = randomUUID();
        await sql(
          `insert into availability_notifications (id, product_id, variant_id, email, status, sales_channel_id, language_code, requested_at)
           values (?, ?, ?, ?, 'queued', ?, 'pl-PL', now())`,
          [id, shirt.id, variantId, `${id}@example.test`, channelId],
        );
        requests.set(id, name);
      }
      const told = async (): Promise<string[]> =>
        (await sql<{ id: string }>(`select id from availability_notifications where product_id = ? and status = 'notified'`, [shirt.id]))
          .map(({ id }) => requests.get(id)!)
          .sort();
      return { told, toldSoon: (names: string[]) => vi.waitFor(async () => expect(await told()).toEqual(names), { timeout: 15_000, interval: 100 }) };
    }
    const cradle = () =>
      h.container.cradle as never as {
        inventory: { handle: { availabilityWorker: AvailabilityWorker } };
        inventoryReservationApplyPort: InventoryReservationApplyPort;
      };
    const worker = () => cradle().inventory.handle.availabilityWorker;
    const orderIdOf = async (shirt: Shirt) =>
      (await sql<{ order_id: string }>(`select order_id from order_items where product_id = ?`, [shirt.id]))[0]!.order_id;

    it('tells whoever waits for any variant when the shared stock returns', async () => {
      const { warehouse, shirt } = await shelf(0);
      const { toldSoon } = await waiting(shirt);
      await setStock(shirt, warehouse.id, null, 5);
      await toldSoon(['any', 'blue', 'red']);
    });

    it('tells nobody while new pieces only cover what is reserved, and everybody once one is free', async () => {
      const { warehouse, shirt } = await shelf(7);
      await sql(`update stock_levels set reserved = 9 where product_id = ?`, [shirt.id]);
      const { told, toldSoon } = await waiting(shirt);
      await setStock(shirt, warehouse.id, null, 9);
      expect(await worker().tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
      expect(await told()).toEqual([]);
      await setStock(shirt, warehouse.id, null, 10);
      await toldSoon(['any', 'blue', 'red']);
    });

    it('tells them when a cancelled order gives its pieces back', async () => {
      const { shirt } = await shelf(2);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const { told, toldSoon } = await waiting(shirt);
      expect(await worker().tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
      expect(await told()).toEqual([]);
      const { released } = await releaseOrderAllocations(h.em, cradle().inventoryReservationApplyPort, await orderIdOf(shirt));
      expect(released).toBe(1);
      await toldSoon(['any', 'blue', 'red']);
    });

    it('tells them when a stock synchronisation frees reservations and changes no quantity', async () => {
      const { warehouse, shirt } = await shelf(2);
      await order(shirt, [{ variantId: shirt.red, quantity: 2 }]);
      const { toldSoon } = await waiting(shirt);
      const done = await (await stockSync(shirt, warehouse, 2)).complete();
      expect(done.statusCode, done.body).toBe(200);
      expect(await levels(shirt)).toEqual([{ variant: 'product', on_hand: 2, reserved: 0 }]);
      await toldSoon(['any', 'blue', 'red']);
    });

    it('stays silent when an order is sent: on hand and reserved fall together', async () => {
      const { warehouse, shirt } = await shelf(7);
      await sql(`update stock_levels set reserved = 7 where product_id = ?`, [shirt.id]);
      const { told } = await waiting(shirt);
      await sql(`update stock_levels set on_hand = 4, reserved = 4 where product_id = ?`, [shirt.id]);
      await worker().handleAdjusted({ productId: shirt.id, warehouseId: warehouse.id, variantId: null, before: 7, after: 4 });
      expect(await worker().tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
      expect(await told()).toEqual([]);
    });

    it('tells only those whose variant can be ordered when each has its own stock', async () => {
      const { warehouse, shirt } = await shelf(0);
      const { toldSoon } = await waiting(shirt);
      await split(shirt, [
        { variantId: shirt.red, warehouseId: warehouse.id, onHand: 0 },
        { variantId: shirt.blue, warehouseId: warehouse.id, onHand: 2 },
      ]);
      await toldSoon(['any', 'blue']);
      expect(await worker().tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
      await setStock(shirt, warehouse.id, shirt.red, 1);
      await toldSoon(['any', 'blue', 'red']);
    });

    it('tells nobody of pieces in a warehouse their channel does not sell from', async () => {
      const { shirt } = await shelf(0);
      const { told } = await waiting(shirt);
      await setStock(shirt, (await createWarehouse()).id, null, 4);
      expect(await worker().tellWhoCanOrder(shirt.id)).toEqual({ notified: 0 });
      expect(await told()).toEqual([]);
    });
  });

  describe('the upgrade', () => {
    const upgrade = async (): Promise<string[]> => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const migration = new Migration20261227T170500InventorySharedVariantStock(h.orm.em.getDriver() as never, {} as never);
      await migration.up();
      for (const query of migration.getQueries()) await sql(String(query));
      const printed = warn.mock.calls.map(([line]) => String(line));
      warn.mockRestore();
      return printed;
    };
    /** The release that began to record stock files was installed `minutes` ago; undefined: not known. */
    const filesRecordedSince = async (minutes?: number): Promise<void> => {
      await sql(`delete from mikro_orm_migrations where name = 'Migration20260818T081243InventoryStockAllocationOrderItemFk'`);
      if (minutes === undefined) return;
      await sql(
        `insert into mikro_orm_migrations (name, executed_at)
         values ('Migration20260818T081243InventoryStockAllocationOrderItemFk', now() - ? * interval '1 minute')`,
        [minutes],
      );
    };
    beforeEach(() => filesRecordedSince(600));

    /** A variant row as an earlier release stored it, `minutes` ago. */
    const oldRow = (shirt: Shirt, variantId: string, warehouseId: string, onHand: number, minutes: number) =>
      sql(
        `insert into stock_levels (id, product_id, variant_id, warehouse_id, on_hand, reserved, created_at, updated_at)
         values (gen_random_uuid(), ?, ?, ?, ?, 0, now() - ? * interval '1 minute', now())`,
        [shirt.id, variantId, warehouseId, onHand, minutes],
      );
    /** A product with a backorder of red made `minutes` ago, which opened the row of red. */
    async function backordered(minutes: number): Promise<{ warehouse: { id: string }; shirt: Shirt }> {
      const { warehouse, shirt } = await shelf(5);
      await order(shirt, [{ variantId: shirt.red, quantity: 1 }]);
      await sql(
        `update stock_allocations set stock_level_id = null, variant_id = null, created_at = now() - ? * interval '1 minute'
          where order_item_id in (select id from order_items where product_id = ?)`,
        [minutes, shirt.id],
      );
      await oldRow(shirt, shirt.red, warehouse.id, 0, minutes);
      return { warehouse, shirt };
    }
    const modeOf = async (shirt: Shirt): Promise<string> => (await roster(shirt)).stockMode;

    it('shares a product whose variant rows were all made by reservations, and keeps every other', async () => {
      const plain = await shelf(5);
      const reserved = await backordered(10);
      // The quantity of the product itself was changed since; that entry names no variant either.
      await setStock(reserved.shirt, reserved.warehouse.id, null, 6);
      const oneCounted = await backordered(10);
      await oldRow(oneCounted.shirt, oneCounted.shirt.blue, oneCounted.warehouse.id, 0, 20);
      const written = await backordered(10);
      await sql(
        `insert into audit_log_entries (id, action, object_type, object_id, state_after, acted_at)
         values (gen_random_uuid(), 'stock_level.adjust', 'stock_level', ?, '{"onHand": 0}', now())`,
        [`${written.shirt.id}:${written.warehouse.id}`],
      );
      const later = await shelf(5);
      await oldRow(later.shirt, later.shirt.red, later.warehouse.id, 0, 60);
      const deletedOnly = await shelf(5);
      await oldRow(deletedOnly.shirt, randomUUID(), deletedOnly.warehouse.id, 4, 60);

      const printed = await upgrade();
      expect(await modeOf(plain.shirt)).toBe('shared');
      expect(await roster(reserved.shirt)).toMatchObject({ stockMode: 'shared', cumulativeOnHand: 6 });
      expect(await modeOf(oneCounted.shirt)).toBe('per_variant');
      expect(await modeOf(written.shirt)).toBe('per_variant');
      expect(await modeOf(later.shirt)).toBe('per_variant');
      // Somebody counted its variants, although they are gone; their quantity counts nowhere.
      expect(await roster(deletedOnly.shirt)).toMatchObject({ stockMode: 'per_variant', cumulativeOnHand: 0 });
      expect(printed).toEqual([expect.stringMatching(/^\[inventory\] \d+ product\(s\) count stock per variant/)]);
    });

    // Until 2026-08-17 a stock file could set a variant and left no entry in the audit log.
    it.each([
      ['older than the release that records stock files', 5],
      ['of a database that does not say when that was', undefined],
    ])('keeps a product per variant when the row is %s', async (_, minutes) => {
      await filesRecordedSince(minutes);
      const { shirt } = await backordered(10);
      await upgrade();
      expect(await modeOf(shirt)).toBe('per_variant');
    });

    it('is not put in doubt by a warehouse file, which never writes to a variant', async () => {
      const { warehouse, shirt } = await backordered(10);
      await sql(
        `insert into audit_log_entries (id, action, object_type, object_id, state_after, acted_at)
         values (gen_random_uuid(), 'stock_level.bulk_import', 'bulk_operation', ?, ?::jsonb, now())`,
        [randomUUID(), JSON.stringify({ warehouseId: warehouse.id, rowsProcessed: 1 })],
      );
      await upgrade();
      expect(await modeOf(shirt)).toBe('shared');
    });

    it('does not count deleted products in the line it prints, as the query of the upgrade note does not', async () => {
      const count = (printed: string[]): number => Number(/\d+/.exec(printed[0] ?? '0')![0]);
      const { warehouse, shirt } = await shelf(5);
      await oldRow(shirt, shirt.red, warehouse.id, 2, 60);
      const before = count(await upgrade());
      await sql(`update products set deleted_at = now() where id = ?`, [shirt.id]);
      expect(count(await upgrade())).toBe(before - 1);
    });

    it.each([
      ['its warehouse', 'per_variant', (id: string) => ({ rows: 1, warehouseIds: [randomUUID(), id] })],
      ['a warehouse its entry does not name', 'per_variant', () => ({ rows: 1 })],
      ['another warehouse', 'shared', () => ({ rows: 1, warehouseIds: [randomUUID()] })],
    ])('after a stock file wrote to %s, the product is %s', async (_, mode, state) => {
      // The files of the other cases are out of the way: one that names no warehouse counts for all.
      await sql(`delete from audit_log_entries where action = 'inventory.stock_levels.import'`);
      const { warehouse, shirt } = await backordered(10);
      await sql(
        `insert into audit_log_entries (id, action, object_type, object_id, state_after, acted_at)
         values (gen_random_uuid(), 'inventory.stock_levels.import', 'stock_level', ?, ?::jsonb, now())`,
        [randomUUID(), JSON.stringify(state(warehouse.id))],
      );
      await upgrade();
      expect(await modeOf(shirt)).toBe(mode);
    });
  });
});
