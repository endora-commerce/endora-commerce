import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { productVariantLevelsResponseSchema, stockLevelRowSchema } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { SEED_PRODUCT_101_ID, SEED_PRODUCT_101_SKU } from '../../helpers/seed-catalog.js';
import { OTHER_TEST_ORGANIZATION_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { seedCrmOrder, seedCrmSalesRep } from '../../helpers/seed-crm.js';
import { OrderItem } from '../../helpers/package-entities.js';
import { buyerChannelIds, createMinimumProduct, createMinimumVariant, minimumFixtureRun } from '../../helpers/order-minimum-fixture.js';

/**
 * Admin inventory stock-level routes — feature 010 US2 contract.
 *
 * Replaces the foundation 001 single-bucket test. The new surface is:
 *   - GET  /api/v1/admin/inventory          → landing KPIs
 *   - GET  /api/v1/admin/inventory/levels   → per-product roster
 *   - PUT  /api/v1/admin/inventory/levels   → setOnHand for (product, warehouse)
 *
 * The foundation backward-compat single-bucket PUT (`PUT /api/v1/admin/inventory`)
 * is kept and lives behind `setLegacyStockLevelSchema`; covered by
 * `legacy-stock-audit.test.ts`. That citation used to name `legacy-stock.test.ts`,
 * a file which has never existed — the surface was documented as covered while
 * nothing exercised it (issue #125).
 */
const DEFAULT_WAREHOUSE_ID = '00000000-0000-4000-8000-00000000d017';

describe('Admin inventory stock-level routes (feature 010 US2)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  it('returns landing KPIs', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: '/api/v1/admin/inventory',
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: {
        totalProductsTracked: number;
        totalOnHand: number;
        outOfStockCount: number;
        lowStockCount: number;
        perWarehouseTotals: Array<{ warehouseId: string; warehouseCode: string; onHand: number }>;
      };
    };
    expect(body.data).toBeTruthy();
    expect(body.data.perWarehouseTotals.some((t) => t.warehouseCode === 'default')).toBe(true);
  });

  it('lists per-product roster filtered by productId', async () => {
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/inventory/levels?productId=${SEED_PRODUCT_101_ID}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      items: Array<{
        productId: string;
        cumulativeOnHand: number;
        perWarehouse: Array<{ warehouseId: string; onHand: number }>;
      }>;
    };
    expect(body.items.length).toBeGreaterThan(0);
    expect(body.items[0]?.productId).toBe(SEED_PRODUCT_101_ID);
  });

  it('names each roster row by the product name, not its SKU (issue #1808)', async () => {
    // The catalog port returns the Global name as one string (feature 174); the
    // roster read it as a per-locale map and fell back to the SKU every time.
    const res = await h.app.inject({
      method: 'GET',
      url: `/api/v1/admin/inventory/levels?productId=${SEED_PRODUCT_101_ID}`,
      cookies: { b2b_session: 'stub-admin-session' },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { items: Array<{ productSku: string; productName: string }> };
    expect(body.items[0]?.productSku).toBe(SEED_PRODUCT_101_SKU);
    expect(body.items[0]?.productName).toBe('Example simple product');
  });

  it('sets an absolute on-hand value for (product, warehouse)', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      cookies: { b2b_session: 'stub-admin-session' },
      payload: {
        productId: SEED_PRODUCT_101_ID,
        warehouseId: DEFAULT_WAREHOUSE_ID,
        onHand: 250,
      },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as {
      data: { after: number; productId: string; warehouseId: string };
    };
    expect(body.data.after).toBe(250);
    expect(body.data.productId).toBe(SEED_PRODUCT_101_ID);
    expect(body.data.warehouseId).toBe(DEFAULT_WAREHOUSE_ID);
  });

  /**
   * Issue #3841 — the reserved pieces of a stock row, split into those of orders not sent yet and
   * those already sent or completed, and what can still be ordered. Stock is every organization's,
   * so the figures do not depend on which organizations the administrator sees.
   */
  describe('reserved, sent and not sent (issue #3841)', () => {
    const ADMIN = { b2b_session: 'stub-admin-session' };
    const RUN = minimumFixtureRun();
    let product = '';
    let red = '';
    let warehouse = '';
    let restricted: { cookies: { b2b_session: string }; undo: () => void };
    /** Every order and line id the fixtures made: none may reach an HTTP answer. */
    const internalIds: string[] = [];

    const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
      (await h.em().getConnection().execute(text, params)) as T[];

    /** An order of `organizationId` in `status` holding `quantity` reserved pieces on `row`, or on no recorded row. */
    async function reservation(input: {
      status: string;
      quantity: number;
      organizationId?: string;
      variantId?: string;
      row: string | null;
    }): Promise<void> {
      const em = h.em().fork();
      const order = await seedCrmOrder(em, { status: input.status, organizationId: input.organizationId ?? TEST_ORGANIZATION_ID });
      const item = em.create(OrderItem, {
        orderId: order.id,
        productId: product,
        ...(input.variantId ? { variantId: input.variantId } : {}),
        productSnapshot: { sku: 'SENT', name: 'Sent', primaryAssetUrl: null },
        quantity: input.quantity,
        unitPrice: '10.0000',
        taxRate: '0.2300',
        lineTotal: '10.00',
      });
      await em.persist(item).flush();
      internalIds.push(order.id, item.id);
      await sql(
        `insert into stock_allocations (id, order_item_id, warehouse_id, stock_level_id, variant_id, quantity, is_backorder, created_at)
         values (?, ?, ?, ?, ?, ?, false, now())`,
        [randomUUID(), item.id, warehouse, input.row, input.row === null ? null : (input.variantId ?? null), input.quantity],
      );
      if (input.row) await sql(`update stock_levels set reserved = reserved + ? where id = ?`, [input.quantity, input.row]);
      else
        await sql(
          `update stock_levels set reserved = reserved + ? where product_id = ? and warehouse_id = ? and variant_id is not distinct from ?`,
          [input.quantity, product, warehouse, input.variantId ?? null],
        );
    }

    const roster = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/inventory/levels?productId=${product}`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return stockLevelRowSchema.parse((res.json() as { items: unknown[] }).items[0]);
    };
    const variantLevels = async (cookies: Record<string, string>) => {
      const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/inventory/products/${product}/variant-levels`, cookies });
      expect(res.statusCode, res.body).toBe(200);
      return productVariantLevelsResponseSchema.parse(res.json()).data;
    };

    beforeAll(async () => {
      warehouse = randomUUID();
      await sql(
        `insert into warehouses (id, name, code, active, created_at, updated_at) values (?, ?, ?, true, now(), now())`,
        [warehouse, `Sent ${RUN}`, `sent-${RUN}`],
      );
      product = (
        await createMinimumProduct(h.em(), {
          sku: `SENT-${RUN}`,
          nameEn: `Sent ${RUN}`,
          namePl: `Wysłane ${RUN}`,
          type: 'configurable',
          channelIds: await buyerChannelIds(h.em()),
        })
      ).id;
      red = await createMinimumVariant(h.em(), product, `SENT-${RUN}-R`);
      const put = await h.app.inject({
        method: 'PUT',
        url: '/api/v1/admin/inventory/levels',
        cookies: ADMIN,
        payload: { productId: product, warehouseId: warehouse, onHand: 20 },
      });
      expect(put.statusCode, put.body).toBe(200);
      const [row] = await sql<{ id: string }>(`select id from stock_levels where product_id = ? and variant_id is null`, [product]);

      // Not sent: 3 pieces of a new order. Sent: 2 of this organization's sent order, 4 of another
      // organization's completed one, and 1 of a sent order whose allocation records no stock row.
      await reservation({ status: 'new', quantity: 3, row: row!.id });
      await reservation({ status: 'shipment_sent', quantity: 2, row: row!.id, variantId: red });
      await reservation({ status: 'completed', quantity: 4, row: row!.id, organizationId: OTHER_TEST_ORGANIZATION_ID });
      await reservation({ status: 'shipment_sent', quantity: 1, row: null });

      restricted = await seedCrmSalesRep(h.em(), [TEST_ORGANIZATION_ID], ['inventory:read']);
    });

    afterAll(() => {
      restricted?.undo();
    });

    it('splits reserved into sent and not sent, counting every organization and the allocations that record no row', async () => {
      const row = await roster(ADMIN);
      const level = row.perWarehouse.find((w) => w.warehouseId === warehouse)!;
      expect(level).toMatchObject({ onHand: 20, reserved: 10, reservedNotSent: 3, reservedSent: 7, available: 10 });
      expect(level.reservedSent + level.reservedNotSent).toBe(level.reserved);
      expect(row).toMatchObject({
        cumulativeOnHand: 20,
        cumulativeReserved: 10,
        cumulativeReservedNotSent: 3,
        cumulativeReservedSent: 7,
        cumulativeAvailable: 10,
      });
    });

    it('shows a restricted administrator the same figures as one who sees every organization', async () => {
      const full = await roster(ADMIN);
      const narrow = await roster(restricted.cookies);
      const figures = (r: typeof full) => ({
        perWarehouse: r.perWarehouse.map(({ warehouseId, reserved, reservedNotSent, reservedSent, available }) => ({
          warehouseId,
          reserved,
          reservedNotSent,
          reservedSent,
          available,
        })),
        cumulativeReservedSent: r.cumulativeReservedSent,
        cumulativeReservedNotSent: r.cumulativeReservedNotSent,
        cumulativeAvailable: r.cumulativeAvailable,
      });
      expect(figures(narrow)).toEqual(figures(full));
      expect(await variantLevels(restricted.cookies)).toEqual(await variantLevels(ADMIN));
    });

    it("names the variant's sent pieces by warehouse while the variants share the product's stock", async () => {
      const data = await variantLevels(ADMIN);
      expect(data.stockMode).toBe('shared');
      const variant = data.variants.find((v) => v.variantId === red)!;
      expect(variant.sentByWarehouse).toEqual([{ warehouseId: warehouse, quantity: 2 }]);
      expect(variant.levels).toEqual([]);
    });

    it('answers figures only: no order id and no line id is in either answer', async () => {
      for (const url of [`/api/v1/admin/inventory/levels?productId=${product}`, `/api/v1/admin/inventory/products/${product}/variant-levels`]) {
        const res = await h.app.inject({ method: 'GET', url, cookies: ADMIN });
        expect(res.statusCode, res.body).toBe(200);
        for (const id of internalIds) expect(res.body.toLowerCase()).not.toContain(id.toLowerCase());
      }
    });

    it('never counts more sent than reserved when a counter was corrected by hand', async () => {
      await sql(`update stock_levels set reserved = 5 where product_id = ? and variant_id is null and warehouse_id = ?`, [product, warehouse]);
      const level = (await roster(ADMIN)).perWarehouse.find((w) => w.warehouseId === warehouse)!;
      expect(level).toMatchObject({ reserved: 5, reservedSent: 5, reservedNotSent: 0, available: 15 });
    });

    it('gives the new figures on every roster row', async () => {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/admin/inventory/levels?pageSize=50', cookies: ADMIN });
      expect(res.statusCode, res.body).toBe(200);
      for (const item of (res.json() as { items: unknown[] }).items) {
        const row = stockLevelRowSchema.parse(item);
        for (const level of row.perWarehouse) expect(level.reservedSent + level.reservedNotSent).toBe(level.reserved);
      }
    });
  });
});
