import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { ERROR_CODES } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { cartWritePortOf, orderServiceNeighbours } from '../../helpers/orders-neighbour-ports.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import {
  buyerChannelIds,
  createMinimumProduct,
  minimumFixtureRun,
  type MinimumProductFixture,
} from '../../helpers/order-minimum-fixture.js';

/**
 * Issue #2898 — order placement takes its `stock_levels` rows with **one**
 * ordered `for update` read, which both the lock-order pass and the planning
 * loop use, instead of one `select … for update` per line and candidate
 * warehouse, twice.
 *
 * Every case runs against warehouses of its own, assigned as the only
 * candidates of the system-default channel, and products of its own, so the
 * counts and the stock figures are this file's alone.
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

interface ErrorBody {
  error: { code: string; message: string; details?: Record<string, unknown> };
}

describe('placement reads its stock rows once (issue #2898) [integration]', () => {
  let h: BackendServerHandle;
  const RUN = minimumFixtureRun();
  let channelId = '';
  let channels: string[] = [];
  let productSeq = 0;

  const sql = async <T = Record<string, unknown>>(text: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(text, params)) as T[];

  async function createWarehouses(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = randomUUID();
      const code = `lock-${RUN}-${randomUUID().slice(0, 6)}`;
      await sql(
        `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at")
         values (?, ?, ?, true, now(), now())`,
        [id, `Lock ${code}`, code],
      );
      ids.push(id);
    }
    return ids;
  }

  /** The named warehouses become the channel's only candidates, the first one its default. */
  async function useWarehouses(warehouseIds: readonly string[]): Promise<void> {
    await sql(`delete from "warehouse_channel_assignments" where "sales_channel_id" = ?`, [channelId]);
    for (const [index, warehouseId] of warehouseIds.entries()) {
      await sql(
        `insert into "warehouse_channel_assignments" ("id", "warehouse_id", "sales_channel_id", "is_default", "sort_order", "created_at")
         values (?, ?, ?, ?, ?, now())`,
        [randomUUID(), warehouseId, channelId, index === 0, index],
      );
    }
  }

  async function createProducts(count: number): Promise<MinimumProductFixture[]> {
    const products: MinimumProductFixture[] = [];
    for (let i = 0; i < count; i += 1) {
      productSeq += 1;
      products.push(
        await createMinimumProduct(h.em(), {
          sku: `LOCK-${RUN}-${productSeq}`,
          nameEn: `Lock product ${RUN} ${productSeq}`,
          namePl: `Produkt blokady ${RUN} ${productSeq}`,
          channelIds: channels,
        }),
      );
    }
    // Ascending by id: the order `stock_levels` rows are locked in.
    return products.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }

  async function setLevel(productId: string, warehouseId: string, onHand: number): Promise<void> {
    await sql(
      `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
       values (gen_random_uuid(), ?, null, ?, ?, 0, now(), now())`,
      [productId, warehouseId, onHand],
    );
  }

  async function level(productId: string, warehouseId: string): Promise<{ on_hand: number; reserved: number } | null> {
    const rows = await sql<{ on_hand: number; reserved: number }>(
      `select "on_hand", "reserved" from "stock_levels"
        where "product_id" = ? and "warehouse_id" = ? and "variant_id" is null`,
      [productId, warehouseId],
    );
    return rows[0] ?? null;
  }

  /** The buyer's basket, one line per entry in this order (never merged). */
  async function basket(lines: Array<{ productId: string; quantity: number }>): Promise<void> {
    await cartWritePortOf(h).replaceItemsForCustomer(
      { ...CTX, salesChannelId: channelId },
      lines.map((l) => ({ productId: l.productId, quantity: l.quantity, unitPrice: '10.00', currency: 'PLN' })),
    );
  }

  const place = () => h.app.inject({ method: 'POST', url: '/api/v1/orders', cookies: CUSTOMER, payload: PLACEMENT });

  /** The SQL text of an `execute` call, whatever shape MikroORM handed it in. */
  function sqlOf(query: unknown): string {
    if (typeof query === 'string') return query;
    if (query && typeof query === 'object') {
      const q = query as { toRaw?: () => { sql: string }; sql?: string };
      if (typeof q.toRaw === 'function') return q.toRaw().sql;
      if (typeof q.sql === 'string') return q.sql;
    }
    return String(query);
  }

  /** Every statement naming `stock_levels` that runs while `run` does. */
  async function stockStatementsOf<T>(run: () => Promise<T>): Promise<{ result: T; statements: string[] }> {
    const connection = h.em().getConnection();
    const spy = vi.spyOn(connection, 'execute');
    try {
      const result = await run();
      const statements = spy.mock.calls.map((call) => sqlOf(call[0])).filter((text) => /\bstock_levels\b/.test(text));
      return { result, statements };
    } finally {
      spy.mockRestore();
    }
  }

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    channels = await buyerChannelIds(h.em());
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  /**
   * The issue's own test: what a placement says to `stock_levels` does not
   * grow with lines × warehouses. Before #2898 a basket of 2 lines over 2
   * warehouses read 2 × 2 rows twice and a basket of 8 over 6 read 8 × 6 twice,
   * one statement each.
   */
  it('reads and locks the stock rows of every line in one statement, whatever the basket size', async () => {
    const measure = async (lineCount: number, warehouseCount: number): Promise<string[]> => {
      const warehouses = await createWarehouses(warehouseCount);
      await useWarehouses(warehouses);
      const products = await createProducts(lineCount);
      for (const product of products) {
        for (const warehouseId of warehouses) await setLevel(product.id, warehouseId, 1000);
      }
      await basket(products.map((p) => ({ productId: p.id, quantity: 2 })));
      const { result, statements } = await stockStatementsOf(place);
      expect(result.statusCode, result.body).toBe(201);
      // Every line reserved, in the default warehouse.
      for (const product of products) expect(await level(product.id, warehouses[0]!)).toEqual({ on_hand: 1000, reserved: 2 });
      return statements;
    };

    const small = await measure(2, 2);
    const large = await measure(8, 6);

    const locking = (statements: string[]) => statements.filter((s) => /for update/i.test(s));
    expect(locking(small), small.join('\n')).toHaveLength(1);
    expect(locking(large), large.join('\n')).toHaveLength(1);
    expect(large.length, `small:\n${small.join('\n')}\nlarge:\n${large.join('\n')}`).toBe(small.length);
    // The reservation writes to the rows the lock read, without reading them again.
    const plainReads = (statements: string[]) => statements.filter((s) => /^\s*select/i.test(s) && !/for update/i.test(s));
    expect(plainReads(large), large.join('\n')).toEqual([]);
  });

  /**
   * Must-stay-true 2: one snapshot is reused for every line, so a second line of
   * the same product and variant must see what the first one reserved — or a
   * basket oversells against itself.
   */
  it('lets a second line of the same product see what the first one reserved', async () => {
    const [warehouse] = (await createWarehouses(1)) as [string];
    await useWarehouses([warehouse]);
    const [product] = (await createProducts(1)) as [MinimumProductFixture];
    await setLevel(product.id, warehouse, 10);

    await basket([
      { productId: product.id, quantity: 6 },
      { productId: product.id, quantity: 6 },
    ]);
    const refused = await place();
    expect(refused.statusCode, refused.body).toBe(409);
    const error = (refused.json() as ErrorBody).error;
    expect(error.code).toBe(ERROR_CODES.STOCK_UNAVAILABLE);
    expect(error.details).toEqual({
      productId: product.id,
      sku: product.sku,
      variantId: null,
      productName: product.nameEn,
      requestedQuantity: 6,
    });
    expect(await level(product.id, warehouse)).toEqual({ on_hand: 10, reserved: 0 });

    await basket([
      { productId: product.id, quantity: 4 },
      { productId: product.id, quantity: 6 },
    ]);
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    expect(await level(product.id, warehouse)).toEqual({ on_hand: 10, reserved: 10 });
  });

  it('places one of two orders of tracked stock from the same basket and tells the other that it is ordered', async () => {
    const [warehouse] = (await createWarehouses(1)) as [string];
    await useWarehouses([warehouse]);
    const [product] = (await createProducts(1)) as [MinimumProductFixture];
    await setLevel(product.id, warehouse, 10);
    await basket([{ productId: product.id, quantity: 4 }]);

    let both: Promise<Array<Awaited<ReturnType<typeof place>>>> | undefined;
    await h.em().fork().transactional(async (holder) => {
      await holder.execute(`select "id" from "stock_levels" where "product_id" = ? for update`, [product.id]);
      both = Promise.all([place(), place()]);
      // Both have read the basket and wait for its stock.
      await vi.waitFor(
        async () => {
          const [{ n } = { n: 0 }] = await sql<{ n: number }>(
            `select count(*)::int as "n" from "pg_stat_activity"
              where "datname" = current_database() and "wait_event_type" = 'Lock' and "query" like '%stock_levels%'`,
          );
          expect(n).toBe(2);
        },
        { timeout: 10_000, interval: 50 },
      );
    });
    const [placed, refused] = (await both!).sort((a, b) => a.statusCode - b.statusCode);
    expect(placed!.statusCode, placed!.body).toBe(201);
    expect(refused!.statusCode, refused!.body).toBe(409);
    expect((refused!.json() as ErrorBody).error).toMatchObject({ code: 'VERSION_CONFLICT', details: { code: 'cart_ordered' } });
    expect(await level(product.id, warehouse)).toEqual({ on_hand: 10, reserved: 4 });
  }, 30_000);

  it('splits a second line of the same product across warehouses by what the first one left', async () => {
    const warehouses = await createWarehouses(2);
    const [first, second] = warehouses as [string, string];
    await useWarehouses(warehouses);
    const [product] = (await createProducts(1)) as [MinimumProductFixture];
    await setLevel(product.id, first, 5);
    await setLevel(product.id, second, 10);

    await basket([
      { productId: product.id, quantity: 4 },
      { productId: product.id, quantity: 4 },
    ]);
    const placed = await place();
    expect(placed.statusCode, placed.body).toBe(201);
    const a = (await level(product.id, first))!;
    const b = (await level(product.id, second))!;
    expect(a.reserved + b.reserved).toBe(8);
    expect(a.reserved).toBeLessThanOrEqual(5);
    expect(b.reserved).toBeLessThanOrEqual(10);
  });

  /**
   * A caller still on the deprecated per-line method locks, reserves, and locks
   * again on one transaction. The locking read refreshes the rows, so it must
   * answer what the reservation before it left, and never drop it.
   */
  it.each(['lockAvailabilityForPlacement', 'lockStockForPlacement'] as const)(
    'keeps a reservation made between two locking reads of one transaction (%s)',
    async (method) => {
      const [stocked, empty] = (await createWarehouses(2)) as [string, string];
      const [product] = (await createProducts(1)) as [MinimumProductFixture];
      await setLevel(product.id, stocked, 10);
      const inventory = orderServiceNeighbours(h.em).inventory();
      if (inventory === null) throw new Error('the rig must hand back a live `inventory` here');
      const port = inventory.reservationApply;
      const line = { productId: product.id, variantId: null };

      await h.em().transactional(async (tx) => {
        const em = tx as EntityManager;
        const available = async (): Promise<Record<string, number>> => {
          const warehouseIds = [stocked, empty];
          const rows =
            method === 'lockStockForPlacement'
              ? await port.lockStockForPlacement(em, { lines: [line], warehouseIds })
              : await port.lockAvailabilityForPlacement(em, { ...line, warehouseIds });
          return Object.fromEntries(rows.map((row) => [row.warehouseId, row.available]));
        };
        const reserve = (warehouseId: string, quantity: number) =>
          port.reserveForPlacement(em, { ...line, allocations: [{ warehouseId, quantity }] });
        expect(await available()).toEqual({ [stocked]: 10, [empty]: 0 });
        // Only an existing row changed: no new row is persisted, so the
        // ORM's auto-flush does not write the change out before the next read.
        await reserve(stocked, 4);
        expect(await available()).toEqual({ [stocked]: 6, [empty]: 0 });
        // A row opened by the reservation.
        await reserve(empty, 1);
        expect(await available()).toEqual({ [stocked]: 6, [empty]: -1 });
        await reserve(stocked, 3);
        await reserve(empty, 1);
      });

      expect(await level(product.id, stocked)).toEqual({ on_hand: 10, reserved: 7 });
      expect(await level(product.id, empty)).toEqual({ on_hand: 0, reserved: 2 });
    },
  );

  /**
   * PostgreSQL reads a `uuid` in either letter case and always answers it in
   * lower case, so a caller's upper-case id must still find the row it locked:
   * not read as zero stock, and not reserved on a second row.
   */
  it.each(['lockAvailabilityForPlacement', 'lockStockForPlacement'] as const)(
    'matches the locked rows whatever the letter case of the ids (%s)',
    async (method) => {
      const [warehouse] = (await createWarehouses(1)) as [string];
      const [product] = (await createProducts(1)) as [MinimumProductFixture];
      await setLevel(product.id, warehouse, 10);
      const inventory = orderServiceNeighbours(h.em).inventory();
      if (inventory === null) throw new Error('the rig must hand back a live `inventory` here');
      const port = inventory.reservationApply;
      const upper = { productId: product.id.toUpperCase(), variantId: null };
      const upperWarehouse = warehouse.toUpperCase();
      expect(upper.productId).not.toBe(product.id);

      await h.em().transactional(async (tx) => {
        const em = tx as EntityManager;
        // Both spellings name one row.
        const warehouseIds = [upperWarehouse, warehouse];
        const rows =
          method === 'lockStockForPlacement'
            ? await port.lockStockForPlacement(em, { lines: [upper, { productId: product.id, variantId: null }], warehouseIds })
            : await port.lockAvailabilityForPlacement(em, { ...upper, warehouseIds });
        // The basket-wide read answers a row once; the per-line one answers
        // every warehouse it was asked for.
        expect(rows.map((row) => row.available)).toEqual(method === 'lockStockForPlacement' ? [10] : [10, 10]);
        await port.reserveForPlacement(em, { ...upper, allocations: [{ warehouseId: upperWarehouse, quantity: 4 }] });
        await port.reserveForPlacement(em, {
          productId: product.id,
          variantId: null,
          allocations: [{ warehouseId: warehouse, quantity: 3 }],
        });
      });

      const stored = await sql(`select "on_hand", "reserved" from "stock_levels" where "product_id" = ?`, [product.id]);
      expect(stored).toEqual([{ on_hand: 10, reserved: 7 }]);
    },
  );

  /**
   * Must-stay-true 1, held deterministically: a placement whose basket lists
   * its lines against the lock order, running into a stock synchronisation's
   * completion of the same warehouse. Before `specs/219-erp-stock-sync/` the
   * placement locked the higher row first and then waited on the lower one the
   * completion takes first and then needs the higher one — a deadlock. Both
   * now take the rows ascending, so the placement waits holding nothing.
   */
  describe('against a stock synchronisation completing at the same time', () => {
    /** An open transaction on its own connection holding `statement`'s locks until `release()`. */
    async function gate(statement: string, params: unknown[]): Promise<{ release: () => Promise<void> }> {
      let taken!: () => void;
      const lockTaken = new Promise<void>((resolve) => (taken = resolve));
      let free!: () => void;
      const freed = new Promise<void>((resolve) => (free = resolve));
      const holder = h
        .em()
        .fork()
        .transactional(async (tem) => {
          await tem.execute(statement, params);
          taken();
          await freed;
        });
      holder.catch(() => undefined);
      await lockTaken;
      return {
        release: async () => {
          free();
          await holder;
        },
      };
    }

    const lockWaiters = async (): Promise<number> =>
      Number(
        (
          await sql<{ n: number }>(
            `select count(*)::int as "n" from pg_stat_activity
              where datname = current_database() and wait_event_type = 'Lock'`,
          )
        )[0]!.n,
      );

    /** Polls `pg_stat_activity` until `n` backends wait on a lock — an observed state, never a sleep. */
    async function untilWaiting(n: number, what: string): Promise<void> {
      const deadline = Date.now() + 10_000;
      while ((await lockWaiters()) < n) {
        if (Date.now() > deadline) throw new Error(`never reached: ${what}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    }

    it('waits on the lowest row holding nothing, so both land and neither deadlocks', async () => {
      const mint = await h.app.inject({
        method: 'POST',
        url: '/api/v1/admin/api-keys',
        payload: { name: `placement lock ${RUN}`, scopes: ['inventory:write'] },
        cookies: ADMIN,
      });
      expect(mint.statusCode, mint.body).toBe(201);
      const token = (mint.json() as { data: { bearerToken: string } }).data.bearerToken;
      const external = (method: 'POST' | 'PUT', url: string, payload: Record<string, unknown>) =>
        h.app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, payload });

      const [warehouse] = (await createWarehouses(1)) as [string];
      await useWarehouses([warehouse]);
      const [low, high] = (await createProducts(2)) as [MinimumProductFixture, MinimumProductFixture];
      await setLevel(low.id, warehouse, 10);
      await setLevel(high.id, warehouse, 10);
      const code = (await sql<{ code: string }>(`select "code" from "warehouses" where "id" = ?`, [warehouse]))[0]!.code;

      const started = await external('POST', STOCK_SYNCS, {
        snapshotAt: new Date(Date.now() - 60_000).toISOString(),
        warehouseCode: code,
      });
      expect(started.statusCode, started.body).toBe(201);
      const syncId = (started.json() as { data: { syncId: string } }).data.syncId;
      const batch = await external('PUT', `${STOCK_SYNCS}/${syncId}/batches/1`, {
        items: [
          { sku: low.sku, quantity: 20 },
          { sku: high.sku, quantity: 30 },
        ],
      });
      expect(batch.statusCode, batch.body).toBe(200);

      // The basket lists the higher row first, against the lock order.
      await basket([
        { productId: high.id, quantity: 3 },
        { productId: low.id, quantity: 2 },
      ]);

      const held = await gate(
        `select 1 from "stock_levels" where "warehouse_id" = ? and "product_id" = ? for update`,
        [warehouse, low.id],
      );
      let completing: ReturnType<typeof external> | null = null;
      let placing: ReturnType<typeof place> | null = null;
      try {
        // The completion waits on the lowest row first, holding no stock row.
        completing = external('POST', `${STOCK_SYNCS}/${syncId}/complete`, { batchCount: 1 });
        await untilWaiting(1, 'the completion waits on the lowest stock row');
        // The placement waits on the same row, and must hold the higher one
        // neither: had it locked in basket order, the completion would block on
        // it next while the placement waits on the lower — a deadlock.
        placing = place();
        await untilWaiting(2, 'the placement waits on the lowest stock row');
      } finally {
        await held.release();
      }

      const [done, placed] = await Promise.all([completing!, placing!]);
      expect(done.statusCode, done.body).toBe(200);
      expect(placed.statusCode, placed.body).toBe(201);
      // The placement planned from the values the completion committed.
      expect(await level(low.id, warehouse)).toEqual({ on_hand: 20, reserved: 2 });
      expect(await level(high.id, warehouse)).toEqual({ on_hand: 30, reserved: 3 });
    });
  });
});
