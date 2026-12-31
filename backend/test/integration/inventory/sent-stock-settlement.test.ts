import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  InventoryReservationApplyPort,
  SentStockSettlementAnswer,
  SentStockSettlementOrder,
} from '@endora-commerce/mod-inventory/ports';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { sentStockFixture, type SentStockFixture } from '../../helpers/sent-stock-settlement-fixture.js';

/**
 * Issue #3898 — `inventoryReservationApplyPort.settleSentBeforeUpgrade` in preview mode: what
 * settling an order sent without its pieces being taken off would do with each open allocation,
 * read from the count history of the row and the warehouse's last stock synchronisation (design
 * §3, the cases of §5 C3 a preview can show).
 *
 * Every case has a warehouse and a product of its own, so that one case's count history is no
 * other's; the one entry that names every warehouse is removed by its own case.
 */
const MINUTE = 60_000;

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

  async function preview(
    orderId: string,
    options: { window?: { from: Date; to: Date }; syncedSystems?: string[] } = {},
  ): Promise<SentStockSettlementAnswer> {
    const order: SentStockSettlementOrder = {
      orderId,
      items: await f.items(orderId),
      syncedSystems: options.syncedSystems ?? [],
      sentWindow: options.window ?? { from: sentAt, to: sentAt },
    };
    return port().settleSentBeforeUpgrade(h.em(), { mode: 'preview', orders: [order] });
  }

  const outcomes = (answer: SentStockSettlementAnswer) =>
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
    expect(answer.changes).toEqual([]);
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
    const answer = await port().settleSentBeforeUpgrade(h.em(), {
      mode: 'preview',
      orders: await Promise.all(
        [one.orderId, two.orderId].map(async (orderId) => ({
          orderId,
          items: await f.items(orderId),
          syncedSystems: [],
          sentWindow: { from: sentAt, to: sentAt },
        })),
      ),
    });
    const ids = answer.items.map((item) => item.allocationId);
    expect(ids).toHaveLength(2);
    expect(ids).toEqual([...ids].sort());
  });
});
