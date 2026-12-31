import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  InventoryReservationApplyPort,
  SentStockSettlementItem,
  SentStockSettlementOrder,
  SentStockSettlementProduct,
} from '@endora-commerce/mod-inventory/ports';
import type { InventoryStockImportPort } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { sentStockFixture, type SentStockFixture } from '../../helpers/sent-stock-settlement-fixture.js';

/**
 * Issue #3898 — `inventoryReservationApplyPort.classifySentBeforeUpgrade` and
 * `totalSentBeforeUpgrade`: what settling an order sent without its pieces being taken off would do
 * with each open allocation, read from the count history of the row and the warehouse's last stock
 * synchronisation (design §3, the cases of §5 C3 a preview can show). Each case classifies its
 * orders and totals them as the preview does, rule 5 applied to the items by the short rows.
 *
 * Every case has a warehouse and a product of its own, so that one case's count history is no
 * other's; the one entry that names every warehouse is removed by its own case.
 */
const MINUTE = 60_000;
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

/** What a preview of the orders answers: the items, the short rows' consumes listed, and the products. */
interface Settled {
  readonly items: SentStockSettlementItem[];
  readonly products: SentStockSettlementProduct[];
}

describe('settling sent orders: the classifier (issue #3898) [integration]', () => {
  let h: BackendServerHandle;
  let f: SentStockFixture;
  /** The moment the case's order was sent, an hour ago: entries are written around it. */
  let sentAt: Date;

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await sentStockFixture(h);
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  const port = (): InventoryReservationApplyPort =>
    h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort;
  const minutes = (n: number): Date => new Date(sentAt.getTime() + n * MINUTE);

  /** A warehouse, a product with `onHand` pieces there, and an order of `quantity` of them. */
  async function sentOrder(onHand = 10, quantity = 3) {
    sentAt = new Date(Date.now() - 60 * MINUTE);
    const warehouseId = await f.warehouse();
    const product = await f.product();
    await f.setOnHand(product.id, null, warehouseId, onHand);
    const orderId = await f.place(product.id, [{ variantId: null, quantity }]);
    return { warehouseId, product, orderId };
  }

  /** Classifies the orders and totals what it found, as the preview's batches and finish do. */
  async function settle(orders: SentStockSettlementOrder[]): Promise<Settled> {
    const { items } = await port().classifySentBeforeUpgrade(h.em(), { orders });
    const total = await port().totalSentBeforeUpgrade(h.em(), {
      moves: items.map((item) => ({
        productId: item.productId,
        countedLevelId: item.countedLevelId,
        reservedLevelId: item.reservedLevelId,
        outcome: item.outcome,
        units: item.units,
      })),
    });
    const short = new Set(total.shortLevelIds);
    return {
      items: items.map((item) =>
        item.outcome === 'consume' && item.countedLevelId !== null && short.has(item.countedLevelId.toLowerCase())
          ? { ...item, outcome: 'listed', reason: 'on_hand_short' }
          : item,
      ),
      products: total.products,
    };
  }

  async function preview(orderId: string, options: { window?: { from: Date; to: Date }; syncedSystems?: string[] } = {}): Promise<Settled> {
    return settle([
      {
        orderId,
        items: await f.items(orderId),
        syncedSystems: options.syncedSystems ?? [],
        sentWindow: options.window ?? { from: sentAt, to: sentAt },
      },
    ]);
  }

  const outcomes = (answer: Settled) =>
    answer.items.map((item) => ({ outcome: item.outcome, reason: item.reason }));

  it('consumes when nothing was written since the sending, and the preview writes no stock', async () => {
    const { warehouseId, product, orderId } = await sentOrder(10, 3);
    const levelsBefore = await f.levels(product.id);
    const allocationsBefore = await f.allocations(orderId);

    const answer = await preview(orderId);

    expect(answer.items).toEqual([
      expect.objectContaining({
        allocationId: allocationsBefore[0]!.id,
        orderId,
        productId: product.id,
        variantId: null,
        warehouseId,
        units: 3,
        outcome: 'consume',
        reason: 'nothing_since_sent',
        state: 'pending',
      }),
    ]);
    expect(answer.products).toEqual([
      { productId: product.id, onHandBefore: 10, onHandAfter: 7, reservedBefore: 3, reservedAfter: 0, orderableBefore: 7, orderableAfter: 7 },
    ]);
    expect(await f.levels(product.id)).toEqual(levelsBefore);
    expect(await f.allocations(orderId)).toEqual(allocationsBefore);
    expect(allocationsBefore).toEqual([expect.objectContaining({ released: false, consumed: false })]);
  });

  it('lists a row adjusted by hand after the sending, and consumes one adjusted before it', async () => {
    const after = await sentOrder();
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${after.product.id}:${after.warehouseId}`, stateAfter: { onHand: 7 }, actedAt: minutes(5) });
    expect(outcomes(await preview(after.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    const before = await sentOrder();
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${before.product.id}:${before.warehouseId}`, stateAfter: { onHand: 10 }, actedAt: minutes(-5) });
    expect(outcomes(await preview(before.orderId))).toEqual([{ outcome: 'consume', reason: 'nothing_since_sent' }]);
  });

  it('lists a row whose warehouse a stock file wrote after the sending, and ignores a file of another warehouse', async () => {
    const written = await sentOrder();
    await f.audit({ action: 'stock_level.bulk_import', objectType: 'bulk_operation', objectId: randomUUID(), stateAfter: { warehouseId: written.warehouseId }, actedAt: minutes(5) });
    expect(outcomes(await preview(written.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    const other = await sentOrder();
    await f.audit({ action: 'stock_level.bulk_import', objectType: 'bulk_operation', objectId: randomUUID(), stateAfter: { warehouseId: written.warehouseId }, actedAt: minutes(6) });
    expect(outcomes(await preview(other.orderId))).toEqual([{ outcome: 'consume', reason: 'nothing_since_sent' }]);
  });

  it('lists a row a stock import named, or one an import without warehouses reached, and ignores an import of another warehouse', async () => {
    const named = await sentOrder();
    await f.audit({ action: 'inventory.stock_levels.import', objectType: 'stock_level', objectId: randomUUID(), stateAfter: { rows: 1, warehouseIds: [named.warehouseId] }, actedAt: minutes(5) });
    expect(outcomes(await preview(named.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    const elsewhere = await sentOrder();
    await f.audit({ action: 'inventory.stock_levels.import', objectType: 'stock_level', objectId: randomUUID(), stateAfter: { rows: 1, warehouseIds: [named.warehouseId] }, actedAt: minutes(5) });
    expect(outcomes(await preview(elsewhere.orderId))).toEqual([{ outcome: 'consume', reason: 'nothing_since_sent' }]);

    // An entry of an older version names no warehouse: it may have written every one.
    const everywhere = await sentOrder();
    const entry = await f.audit({ action: 'inventory.stock_levels.import', objectType: 'stock_level', objectId: randomUUID(), stateAfter: { rows: 1 }, actedAt: minutes(5) });
    try {
      expect(outcomes(await preview(everywhere.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);
    } finally {
      await f.sql(`delete from "audit_log_entries" where "id" = ?`, [entry]);
    }
  });

  it('lists a product whose stock was split or shared after the sending', async () => {
    const split = await sentOrder();
    await f.audit({ action: 'stock_level.split_product_stock', objectType: 'stock_level', objectId: split.product.id, stateAfter: {}, actedAt: minutes(5) });
    expect(outcomes(await preview(split.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    const shared = await sentOrder();
    await f.audit({ action: 'stock_level.share_product_stock', objectType: 'stock_level', objectId: shared.product.id, stateAfter: {}, actedAt: minutes(5) });
    expect(outcomes(await preview(shared.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);
  });

  it('frees the reservation only after a run that read the stock after the pieces left, and shows what can be ordered rise', async () => {
    const { warehouseId, product, orderId } = await sentOrder(10, 3);
    // The ERP counted the shelf after the parcel left: 7, and the order still reserves 3.
    await f.setOnHand(product.id, null, warehouseId, 7);
    await f.run(warehouseId, { snapshotAt: minutes(10), completedAt: minutes(11) });

    const answer = await preview(orderId);

    expect(outcomes(answer)).toEqual([{ outcome: 'free', reason: 'run_snapshot_after_sent' }]);
    expect(answer.products).toEqual([
      { productId: product.id, onHandBefore: 7, onHandAfter: 7, reservedBefore: 3, reservedAfter: 0, orderableBefore: 4, orderableAfter: 7 },
    ]);
  });

  it('consumes after a run that read the stock before the pieces left, and lists one that read it while they may have been leaving', async () => {
    const before = await sentOrder();
    await f.run(before.warehouseId, { snapshotAt: minutes(-10), completedAt: minutes(5) });
    expect(outcomes(await preview(before.orderId))).toEqual([{ outcome: 'consume', reason: 'run_snapshot_before_sent' }]);

    const within = await sentOrder();
    await f.run(within.warehouseId, { snapshotAt: minutes(-10), completedAt: minutes(5) });
    expect(
      outcomes(await preview(within.orderId, { window: { from: minutes(-20), to: minutes(0) } })),
    ).toEqual([{ outcome: 'listed', reason: 'run_snapshot_in_sent_window' }]);
  });

  it('judges only the newest completed run of the warehouse', async () => {
    const { warehouseId, orderId } = await sentOrder();
    await f.run(warehouseId, { snapshotAt: minutes(-30), completedAt: minutes(-29) });
    await f.run(warehouseId, { snapshotAt: minutes(10), completedAt: minutes(11) });
    expect(outcomes(await preview(orderId))).toEqual([{ outcome: 'free', reason: 'run_snapshot_after_sent' }]);
  });

  it('lists an order that may have been sent before stock files were recorded', async () => {
    const { orderId } = await sentOrder();
    const floor = await f.auditFloor();
    expect(
      outcomes(await preview(orderId, { window: { from: new Date(floor.getTime() - 24 * 60 * MINUTE), to: sentAt } })),
    ).toEqual([{ outcome: 'listed', reason: 'history_before_audit' }]);
  });

  it('lists every consume of a row that holds fewer pieces than they take', async () => {
    const { warehouseId, product, orderId } = await sentOrder(10, 3);
    await f.setOnHand(product.id, null, warehouseId, 2);
    expect(outcomes(await preview(orderId))).toEqual([{ outcome: 'listed', reason: 'on_hand_short' }]);
  });

  it('leaves to the run an allocation of an order a system synchronising the warehouse confirmed', async () => {
    const { warehouseId, orderId } = await sentOrder();
    await f.confirmedBy(orderId, 'erp-3898', warehouseId);
    expect(outcomes(await preview(orderId, { syncedSystems: ['erp-3898'] }))).toEqual([
      { outcome: 'left_to_run', reason: 'left_to_stock_run' },
    ]);
    // Confirmed by a system that does not synchronise this warehouse: settled as any other.
    expect(outcomes(await preview(orderId, { syncedSystems: ['another-erp'] }))).toEqual([
      { outcome: 'consume', reason: 'nothing_since_sent' },
    ]);
  });

  it('answers nothing for an allocation already released', async () => {
    const { orderId } = await sentOrder();
    await f.sql(
      `update "stock_allocations" set "released_at" = now() where "order_item_id" in (select "id" from "order_items" where "order_id" = ?)`,
      [orderId],
    );
    const answer = await preview(orderId);
    expect(answer.items).toEqual([]);
    expect(answer.products).toEqual([]);
  });

  it("takes a shared product's variant allocation off the product's on hand and the variant's reserved, so what can be ordered stays", async () => {
    sentAt = new Date(Date.now() - 60 * MINUTE);
    const warehouseId = await f.warehouse();
    const product = await f.product(1);
    const red = product.variants[0]!;
    await f.setOnHand(product.id, null, warehouseId, 9);
    const orderId = await f.place(product.id, [{ variantId: red, quantity: 2 }]);
    // As a release before 0.118.0 left it: reserved on the variant's own row, opened at 0, and
    // naming no row.
    await f.sql(`update "stock_levels" set "reserved" = "reserved" - 2 where "product_id" = ? and "variant_id" is null`, [product.id]);
    await f.sql(
      `insert into "stock_levels" ("id", "product_id", "variant_id", "warehouse_id", "on_hand", "reserved", "created_at", "updated_at")
       values (gen_random_uuid(), ?, ?, ?, 0, 2, now(), now())`,
      [product.id, red, warehouseId],
    );
    await f.sql(`update "stock_allocations" set "stock_level_id" = null where "order_item_id" in (select "id" from "order_items" where "order_id" = ?)`, [orderId]);
    const levelsBefore = await f.levels(product.id);

    const answer = await preview(orderId);

    expect(answer.items).toEqual([expect.objectContaining({ variantId: red, units: 2, outcome: 'consume', reason: 'nothing_since_sent' })]);
    expect(answer.products).toEqual([
      { productId: product.id, onHandBefore: 9, onHandAfter: 7, reservedBefore: 2, reservedAfter: 0, orderableBefore: 7, orderableAfter: 7 },
    ]);
    expect(await f.levels(product.id)).toEqual(levelsBefore);
  });

  it('answers every allocation of several orders in allocation order', async () => {
    const one = await sentOrder();
    const two = await sentOrder();
    const answer = await settle(
      await Promise.all(
        [one.orderId, two.orderId].map(async (orderId) => ({
          orderId,
          items: await f.items(orderId),
          syncedSystems: [],
          sentWindow: { from: sentAt, to: sentAt },
        })),
      ),
    );
    const ids = answer.items.map((item) => item.allocationId);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual([...ids].sort());
  });

  /** A per-variant product of one variant, `onHand` pieces of it here, and an order of `quantity`. */
  async function sentVariantOrder(onHand = 10, quantity = 3) {
    sentAt = new Date(Date.now() - 60 * MINUTE);
    const warehouseId = await f.warehouse();
    const product = await f.product(1);
    const variantId = product.variants[0]!;
    await f.sql(`insert into "inventory_per_variant_products" ("product_id") values (?) on conflict do nothing`, [product.id]);
    await f.setOnHand(product.id, variantId, warehouseId, onHand);
    const orderId = await f.place(product.id, [{ variantId, quantity }]);
    return { warehouseId, product, variantId, orderId };
  }

  it("lists a variant's row counted by hand after the sending, although a later run completed: the run may have left it alone", async () => {
    // On hand 10, reserved 3; sent at t1, counted 7 by hand at t2, and a run that read the shelf
    // before t1 completes at t3 naming only the product's own SKU, which leaves the row at 7.
    const { warehouseId, product, orderId } = await sentVariantOrder(10, 3);
    await f.setOnHand(product.id, product.variants[0]!, warehouseId, 7);
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${product.id}:${warehouseId}`, stateAfter: { onHand: 7 }, actedAt: minutes(5) });
    await f.run(warehouseId, { snapshotAt: minutes(-10), completedAt: minutes(10) });
    expect(outcomes(await preview(orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    // The same history of a product whose variants share stock: the run wrote its row, after the count.
    const shared = await sentOrder(10, 3);
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${shared.product.id}:${shared.warehouseId}`, stateAfter: { onHand: 7 }, actedAt: minutes(5) });
    await f.run(shared.warehouseId, { snapshotAt: minutes(-10), completedAt: minutes(10) });
    expect(outcomes(await preview(shared.orderId))).toEqual([{ outcome: 'consume', reason: 'run_snapshot_before_sent' }]);
  });

  it("lists, rather than frees, a variant's row after a run that read the shelf after the sending", async () => {
    const { warehouseId, orderId } = await sentVariantOrder(10, 3);
    await f.run(warehouseId, { snapshotAt: minutes(10), completedAt: minutes(11) });
    expect(outcomes(await preview(orderId))).toEqual([{ outcome: 'listed', reason: 'run_may_have_left_row' }]);
  });

  it("consumes a variant's own row of a product counted per variant, and leaves what can be ordered", async () => {
    const { product, variantId, orderId } = await sentVariantOrder(10, 3);
    const answer = await preview(orderId);
    expect(answer.items).toEqual([expect.objectContaining({ variantId, outcome: 'consume', reason: 'nothing_since_sent' })]);
    expect(answer.products).toEqual([
      { productId: product.id, onHandBefore: 10, onHandAfter: 7, reservedBefore: 3, reservedAfter: 0, orderableBefore: 7, orderableAfter: 7 },
    ]);
  });

  it('reads the count history the real adjust and import Commands write', async () => {
    // A hand count through the admin route, after the sending.
    const adjusted = await sentOrder(10, 3);
    const put = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/inventory/levels',
      payload: { productId: adjusted.product.id, warehouseId: adjusted.warehouseId, onHand: 8 },
      ...ADMIN,
    });
    expect(put.statusCode, put.body).toBe(200);
    expect(outcomes(await preview(adjusted.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);

    // A stock import naming the warehouse by its code, after the sending.
    const imported = await sentOrder(10, 3);
    const [{ code } = { code: '' }] = await f.sql<{ code: string }>(`select "code" from "warehouses" where "id" = ?`, [imported.warehouseId]);
    const report = await (h.container.resolve('inventoryStockImportPort') as InventoryStockImportPort).importStockLevels([
      { productSku: imported.product.sku, onHand: 9, warehouseCode: code },
    ]);
    expect(report).toMatchObject({ imported: 1, errors: [] });
    expect(outcomes(await preview(imported.orderId))).toEqual([{ outcome: 'listed', reason: 'counted_by_hand_after_sent' }]);
  });

  it('lists a consume whose counted row is missing', async () => {
    const { warehouseId, product, orderId } = await sentOrder(10, 3);
    // The row the allocation names stays; the product row the stock counts is removed.
    const [{ id } = { id: '' }] = await f.sql<{ id: string }>(
      `select "id" from "stock_levels" where "product_id" = ? and "warehouse_id" = ? and "variant_id" is null`,
      [product.id, warehouseId],
    );
    await f.sql(`update "stock_allocations" set "stock_level_id" = null where "stock_level_id" = ?`, [id]);
    await f.sql(`delete from "stock_levels" where "id" = ?`, [id]);
    expect(outcomes(await preview(orderId))).toEqual([{ outcome: 'listed', reason: 'on_hand_short' }]);
  });
});
