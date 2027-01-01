import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { enterSystemScope } from '../../../src/kernel/scope.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { sentStockFixture, type SentStockFixture } from '../../helpers/sent-stock-settlement-fixture.js';
import { stockSettlement } from '../../../../packages/modules/orders/dist/backend/cli/stock-settlement.js';
import { OrderStockSettlementPreviewService } from '../../../../packages/modules/orders/dist/backend/services/order-stock-settlement-preview-service.js';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import { effectiveState } from '@endora-commerce/platform/kernel';
import { anyReasonId } from '../returns/helpers.js';

/**
 * Issue #3898, part 1 — `orders stock-settlement` prepares a stored preview of settling the stock of
 * orders sent without their pieces being taken off: which orders it selects, when it takes each to
 * have been sent, what it stores, and that it writes no stock (design §2, §3; §5 C2, C3, off states).
 *
 * The selection is per allocation: an open allocation of an order in a sent status, which no
 * completed `stock.consume` took. Most orders here are made as an older version left them: placed
 * through the storefront, so that they hold their allocations, then moved to a sent status by
 * writing the row, with `sent_at` unset. An audited sending is the `order.status_transition` entry
 * such a version recorded. The others are sent through the admin route, and their follow-up run by
 * a sweep, as this version sends them.
 *
 * The command body is driven as the host drives it: with a `ModuleContext` whose cradle is the
 * composed container's, inside the system scope the host's dispatcher opens around every command.
 */
const MINUTE = 60_000;
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

interface SettlementRow {
  id: string;
  status: string;
  as_of: Date;
  totals: {
    orders: number;
    allocations: number;
    byOutcome: Record<string, { allocations: number; units: number }>;
    products: Array<{ productId: string; orderableBefore: number; orderableAfter: number; onHandBefore: number; onHandAfter: number }>;
  };
}

describe('orders stock-settlement: the stored preview (issue #3898) [integration]', () => {
  let h: BackendServerHandle;
  let f: SentStockFixture;

  beforeAll(async () => {
    h = await setupBackendServer();
    f = await sentStockFixture(h);
  });

  afterAll(async () => {
    if (h) await teardownBackendServer(h);
  });

  async function setSetting(code: string, value: unknown): Promise<void> {
    await f.sql(`update "settings" set "global_value" = ?::jsonb where "code" = ?`, [JSON.stringify(value), code]);
    await h.settings.cache.invalidate(code);
  }

  /** The orders this file made, and the settlements standing before the case. */
  const made: string[] = [];
  let earlier: string[] = [];

  beforeEach(async () => {
    await setSetting('orders.stock.consume_on_sent', true);
    await setSetting('orders.stock.sent_status', 'shipment_sent');
    // Each case prepares its own preview from the orders it makes: the earlier cases' orders leave
    // the selection by leaving the sent statuses, and their settlements are closed.
    if (made.length > 0) {
      await f.sql(`update "orders" set "status" = 'on_hold' where "id" = any(?::uuid[])`, [`{${made.join(',')}}`]);
    }
    await f.sql(`update "order_stock_settlements" set "status" = 'abandoned' where "status" in ('previewing', 'previewed', 'applying')`);
    earlier = (await f.sql<{ id: string }>(`select "id" from "order_stock_settlements"`)).map((row) => row.id);
  });

  /** The command, as the host runs it: the composed cradle, and no tenant context. */
  async function cli(...argv: string[]): Promise<{ exit: number; out: string[] }> {
    const out: string[] = [];
    const ctx = { cradle: () => h.container.cradle } as unknown as ModuleContext;
    const exit = await enterSystemScope('cli: orders stock-settlement', () =>
      stockSettlement({ ctx, argv, out: (line) => out.push(line), err: (line) => out.push(line) }),
    );
    return { exit, out };
  }

  async function place(productId: string, quantity: number): Promise<string> {
    const orderId = await f.place(productId, [{ variantId: null, quantity }]);
    made.push(orderId);
    return orderId;
  }

  /** An order of `quantity` pieces, sent the way an older version left it, with an audited sending at `sentAt`. */
  async function sentOrder(input: { warehouseId: string; productId: string; quantity: number; status?: string; sentAt?: Date | null }): Promise<string> {
    const orderId = await place(input.productId, input.quantity);
    await f.sql(`update "orders" set "status" = ?, "sent_at" = null where "id" = ?`, [input.status ?? 'shipment_sent', orderId]);
    if (input.sentAt !== null) {
      await f.audit({
        action: 'order.status_transition',
        objectType: 'order',
        objectId: orderId,
        stateAfter: { status: input.status ?? 'shipment_sent' },
        actedAt: input.sentAt ?? new Date(Date.now() - 60 * MINUTE),
      });
    }
    return orderId;
  }

  /** Sends an order through the admin route, as this version does, and runs its follow-up. */
  async function sendNow(orderId: string): Promise<void> {
    for (const to of ['on_hold', 'shipment_sent']) {
      const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, payload: { to }, ...ADMIN });
      expect(res.statusCode, res.body).toBe(200);
    }
    await withSystemScope('issue 3898 test — one sweep pass', () =>
      (h.container.resolve('orderTransitionEffectService') as { sweep(now: Date): Promise<unknown> }).sweep(
        new Date(Date.now() + 2 * 60 * 60 * 1000),
      ),
    );
  }

  /** The settlements this case made, oldest first. */
  const settlements = async () =>
    (await f.sql<SettlementRow>(`select "id", "status", "as_of", "totals" from "order_stock_settlements" order by "created_at"`)).filter(
      (row) => !earlier.includes(row.id),
    );
  const items = (settlementId: string) =>
    f.sql<{ order_id: string; allocation_id: string; product_id: string; units: number; outcome: string; reason: string; state: string }>(
      `select "order_id", "allocation_id", "product_id", "units", "outcome", "reason", "state"
         from "order_stock_settlement_items" where "settlement_id" = ? order by "allocation_id"`,
      [settlementId],
    );
  const stockOf = async (productIds: string[]) =>
    f.sql(`select "product_id", "variant_id", "warehouse_id", "on_hand", "reserved" from "stock_levels"
            where "product_id" = any(?::uuid[]) order by "product_id", "warehouse_id", "variant_id" nulls first`, [`{${productIds.join(',')}}`]);
  const openAllocations = async (orderIds: string[]) =>
    Number(
      (
        await f.sql<{ n: number }>(
          `select count(*)::int as "n" from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id"
            where oi."order_id" = any(?::uuid[]) and a."released_at" is null`,
          [`{${orderIds.join(',')}}`],
        )
      )[0]!.n,
    );

  it('prepares and prints a stored preview of the sent orders, and writes no stock', async () => {
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    // A consume: nothing written since the sending.
    const w1 = await f.warehouse();
    const p1 = await f.product();
    await f.setOnHand(p1.id, null, w1, 10);
    const consumed = await sentOrder({ warehouseId: w1, productId: p1.id, quantity: 3, sentAt: hourAgo });
    const completed = await sentOrder({ warehouseId: w1, productId: p1.id, quantity: 1, status: 'completed', sentAt: hourAgo });
    // Not sent: left out.
    const notSent = await place(p1.id, 1);

    // A free: the ERP counted the shelf after the parcel left.
    const w2 = await f.warehouse();
    const p2 = await f.product();
    await f.setOnHand(p2.id, null, w2, 10);
    const freed = await sentOrder({ warehouseId: w2, productId: p2.id, quantity: 4, sentAt: hourAgo });
    await f.setOnHand(p2.id, null, w2, 6);
    await f.run(w2, { snapshotAt: new Date(hourAgo.getTime() + 10 * MINUTE), completedAt: new Date(hourAgo.getTime() + 11 * MINUTE) });

    // A listed one: counted by hand after the sending.
    const w3 = await f.warehouse();
    const p3 = await f.product();
    await f.setOnHand(p3.id, null, w3, 10);
    const listed = await sentOrder({ warehouseId: w3, productId: p3.id, quantity: 2, sentAt: hourAgo });
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${p3.id}:${w3}`, stateAfter: { onHand: 8 }, actedAt: new Date(hourAgo.getTime() + 5 * MINUTE) });

    const stockBefore = await stockOf([p1.id, p2.id, p3.id]);
    const all = [consumed, completed, notSent, freed, listed];
    const openBefore = await openAllocations(all);

    const { exit, out } = await cli();

    expect(exit, out.join('\n')).toBe(0);
    expect(await stockOf([p1.id, p2.id, p3.id])).toEqual(stockBefore);
    expect(await openAllocations(all)).toBe(openBefore);

    const [settlement] = await settlements();
    expect(settlement).toMatchObject({ status: 'previewed' });
    const stored = await items(settlement!.id);
    expect(new Set(stored.map((item) => item.order_id))).toEqual(new Set([consumed, completed, freed, listed]));
    expect(stored.every((item) => item.state === 'pending')).toBe(true);
    const outcomeOf = (orderId: string) => stored.filter((item) => item.order_id === orderId).map((item) => [item.outcome, item.reason, item.units]);
    expect(outcomeOf(consumed)).toEqual([['consume', 'nothing_since_sent', 3]]);
    expect(outcomeOf(completed)).toEqual([['consume', 'nothing_since_sent', 1]]);
    expect(outcomeOf(freed)).toEqual([['free', 'run_snapshot_after_sent', 4]]);
    expect(outcomeOf(listed)).toEqual([['listed', 'counted_by_hand_after_sent', 2]]);
    expect(stored.map((item) => item.allocation_id)).toEqual([...stored.map((item) => item.allocation_id)].sort());

    expect(settlement!.totals).toMatchObject({
      orders: 4,
      allocations: 4,
      byOutcome: {
        consume: { allocations: 2, units: 4 },
        free: { allocations: 1, units: 4 },
        left_to_run: { allocations: 0, units: 0 },
        listed: { allocations: 1, units: 2 },
      },
    });
    const product = (id: string) => settlement!.totals.products.find((p) => p.productId === id);
    // Freeing raises what can be ordered by the freed pieces; consuming leaves it.
    expect(product(p2.id)).toMatchObject({ onHandBefore: 6, onHandAfter: 6, orderableBefore: 2, orderableAfter: 6 });
    expect(product(p1.id)).toMatchObject({ orderableBefore: product(p1.id)!.orderableAfter });
    expect(product(p3.id)).toMatchObject({ onHandBefore: 10, onHandAfter: 10, orderableBefore: 8, orderableAfter: 8 });

    expect(out[0]).toContain(`settlement ${settlement!.id} previewed`);
    expect(out).toContain('[orders stock-settlement] consume: 2 allocation(s), 4 piece(s)');
    expect(out).toContain('[orders stock-settlement] free reservation only: 1 allocation(s), 4 piece(s)');
    expect(out).toContain('[orders stock-settlement] listed: 1 allocation(s), 2 piece(s)');
    expect(out).toContain(`[orders stock-settlement] product ${p2.id}: on hand 6 -> 6, reserved 4 -> 0, can be ordered 2 -> 6 (+4)`);
    expect(out.some((line) => line.includes(`(${listed})`) && line.includes('counted_by_hand_after_sent'))).toBe(true);
    expect(out.at(-1)).toContain('preview only: no stock was written');

    const audits = (await h.auditLogService.query({ action: 'order.stock_settlement.preview' })) as Array<{ objectId: string; stateAfter: Record<string, unknown> }>;
    expect(audits).toEqual([
      expect.objectContaining({
        objectId: settlement!.id,
        stateAfter: expect.objectContaining({ status: 'previewed', orderCount: 4, itemCount: 4 }),
      }),
    ]);
  });

  it('takes the earliest audited entry into a sent status as the sending, and a window when there is none', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 20);
    const first = new Date(Date.now() - 120 * MINUTE);
    const again = new Date(Date.now() - 30 * MINUTE);
    // Sent, moved back, and sent again: the run read the stock between the two, so whether it saw the
    // pieces cannot be told — the sending is the window from the first to the last.
    const twice = await sentOrder({ warehouseId, productId: p.id, quantity: 2, sentAt: first });
    await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: twice, stateAfter: { status: 'on_hold' }, actedAt: new Date(first.getTime() + MINUTE) });
    await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: twice, stateAfter: { status: 'shipment_sent' }, actedAt: again });
    await f.run(warehouseId, { snapshotAt: new Date(Date.now() - 60 * MINUTE), completedAt: new Date(Date.now() - 59 * MINUTE) });
    // Placed straight into the sent status: its placement is the sending.
    const placedSent = await sentOrder({ warehouseId, productId: p.id, quantity: 1, sentAt: null });
    await f.audit({ action: 'order.place', objectType: 'order', objectId: placedSent, stateAfter: { status: 'shipment_sent' }, actedAt: first });
    // Nothing recorded, placed long before stock files were: may have left before the audit floor.
    // In a warehouse of its own, which no run has read.
    const unread = await f.warehouse();
    await f.setOnHand(p.id, null, unread, 20);
    const unrecorded = await sentOrder({ warehouseId: unread, productId: p.id, quantity: 1, sentAt: null });
    await f.sql(`update "orders" set "placed_at" = '2020-01-01T00:00:00Z', "created_at" = '2020-01-01T00:00:00Z' where "id" = ?`, [unrecorded]);

    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);

    const [settlement] = await settlements();
    const stored = await items(settlement!.id);
    const outcomeOf = (orderId: string) => stored.filter((item) => item.order_id === orderId).map((item) => [item.outcome, item.reason]);
    expect(outcomeOf(twice)).toEqual([['listed', 'run_snapshot_in_sent_window']]);
    expect(outcomeOf(placedSent)).toEqual([['free', 'run_snapshot_after_sent']]);
    expect(outcomeOf(unrecorded)).toEqual([['listed', 'history_before_audit']]);
  });

  it('selects per allocation: sent with the switch off at its sent_at, a partly consumed order for its open line, neither a consumed one nor one whose consume is owed', async () => {
    // In a warehouse of its own, so that the run below reads it only.
    const offWarehouse = await f.warehouse();
    const simple = await f.product();
    await f.setOnHand(simple.id, null, offWarehouse, 20);

    // Sent after the upgrade while the switch was off: the sending stamped sent_at and took nothing.
    const offSent = await place(simple.id, 2);
    await setSetting('orders.stock.consume_on_sent', false);
    await sendNow(offSent);
    await setSetting('orders.stock.consume_on_sent', true);
    const [{ sent_at: stamped } = { sent_at: null }] = await f.sql<{ sent_at: Date | null }>(`select "sent_at" from "orders" where "id" = ?`, [offSent]);
    expect(stamped).not.toBeNull();
    // A run that read the shelf a second before sent_at and completed a second after: before the
    // sending, at the moment sent_at says, so a consume. A window from the placement would hold the
    // snapshot, and list it.
    const sentAtMs = new Date(stamped!).getTime();
    await f.run(offWarehouse, { snapshotAt: new Date(sentAtMs - 1000), completedAt: new Date(sentAtMs + 1000) });

    const warehouseId = await f.warehouse();
    await f.setOnHand(simple.id, null, warehouseId, 20);
    const shared = await f.product(2);
    const [first, second] = shared.variants as [string, string];
    await f.setOnHand(shared.id, null, warehouseId, 20);

    // Sent after the upgrade with the switch on: the consume took it all.
    const consumedAfter = await place(simple.id, 1);
    await sendNow(consumedAfter);
    expect(await openAllocations([consumedAfter])).toBe(0);

    // Two lines, the consume took the first only: the second's allocation is kept out of it by
    // ending it for the moment of the sending, and put back, its reservation untouched.
    const partly = await f.place(shared.id, [
      { variantId: first, quantity: 1 },
      { variantId: second, quantity: 2 },
    ]);
    made.push(partly);
    const lines = await f.items(partly);
    const secondLine = lines.find((line) => line.variantId === second)!.orderItemId;
    await f.sql(`update "stock_allocations" set "released_at" = now() where "order_item_id" = ? and "released_at" is null`, [secondLine]);
    await sendNow(partly);
    await f.sql(`update "stock_allocations" set "released_at" = null where "order_item_id" = ? and "consumed_at" is null`, [secondLine]);
    expect(await openAllocations([partly])).toBe(1);

    // A sending whose consume is still owed: the follow-up is in charge of it, so it is left out.
    const owed = await sentOrder({ warehouseId, productId: simple.id, quantity: 1 });
    await f.sql(
      `insert into "order_transition_effects" ("id", "organization_id", "order_id", "effect", "reason", "origin", "created_at", "updated_at")
       select gen_random_uuid(), "organization_id", "id", 'stock.consume', 'order_sent', 'transition', now(), now() from "orders" where "id" = ?`,
      [owed],
    );

    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    // The owed follow-up is not this case's to run: closed, so that no later sweep takes it.
    await f.sql(`update "order_transition_effects" set "completed_at" = now() where "order_id" = ? and "completed_at" is null`, [owed]);

    const [settlement] = await settlements();
    const stored = await items(settlement!.id);
    expect(new Set(stored.map((item) => item.order_id))).toEqual(new Set([offSent, partly]));
    const outcomeOf = (orderId: string) => stored.filter((item) => item.order_id === orderId).map((item) => [item.outcome, item.reason, item.units]);
    expect(outcomeOf(offSent)).toEqual([['consume', 'run_snapshot_before_sent', 2]]);
    expect(outcomeOf(partly)).toEqual([['consume', 'nothing_since_sent', 2]]);
    expect(settlement!.totals).toMatchObject({ orders: 2, allocations: 2 });
  });

  it('refuses a second preview while one is open, and prepares a new one once it is abandoned', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 10);
    await sentOrder({ warehouseId, productId: p.id, quantity: 1 });

    expect((await cli()).exit).toBe(0);
    const [open] = await settlements();

    const again = await cli();
    expect(again.exit).toBe(1);
    expect(again.out).toEqual([
      `[orders stock-settlement] settlement ${open!.id} is open (previewed): abandon it with --abandon before preparing another.`,
    ]);
    expect(await settlements()).toHaveLength(1);

    // The schema holds it too, whoever writes.
    await expect(
      f.sql(`insert into "order_stock_settlements" ("id", "status", "as_of") values (gen_random_uuid(), 'previewing', now())`),
    ).rejects.toThrow(/order_stock_settlements_one_open/);

    const abandoned = await cli('--abandon');
    expect(abandoned.exit, abandoned.out.join('\n')).toBe(0);
    expect(abandoned.out).toEqual([`[orders stock-settlement] settlement ${open!.id} abandoned: nothing was written to the stock.`]);
    expect((await settlements())[0]).toMatchObject({ id: open!.id, status: 'abandoned' });
    expect(await h.auditLogService.query({ action: 'order.stock_settlement.abandon' })).toEqual([
      expect.objectContaining({ objectId: open!.id, stateAfter: expect.objectContaining({ status: 'abandoned' }) }),
    ]);

    expect((await cli('--abandon')).out).toEqual(['[orders stock-settlement] no open settlement to abandon.']);

    const fresh = await cli();
    expect(fresh.exit, fresh.out.join('\n')).toBe(0);
    expect((await settlements()).map((s) => s.status)).toEqual(['abandoned', 'previewed']);
  });

  it('refuses while orders.stock.consume_on_sent is off, and writes nothing', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 10);
    await sentOrder({ warehouseId, productId: p.id, quantity: 1 });
    await setSetting('orders.stock.consume_on_sent', false);

    const { exit, out } = await cli();

    expect(exit).toBe(1);
    expect(out).toEqual([
      '[orders stock-settlement] orders.stock.consume_on_sent is off: sent orders keep their stock, so there is nothing to settle. Nothing was written.',
    ]);
    expect(await settlements()).toEqual([]);
  });

  it('refuses while inventory is switched off, and writes nothing', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 10);
    await sentOrder({ warehouseId, productId: p.id, quantity: 1 });

    const { exit, out } = await withModuleOff('inventory', 'deactivated', () => cli());

    expect(exit).toBe(1);
    expect(out).toEqual([
      "[orders stock-settlement] inventory is switched off: its stock cannot be settled. Switch it on and run this again. Nothing was written.",
    ]);
    expect(await settlements()).toEqual([]);
  });

  it('prepares an empty preview when no sent order holds stock', async () => {
    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    const [settlement] = await settlements();
    expect(settlement).toMatchObject({ status: 'previewed', totals: { orders: 0, allocations: 0 } });
    expect(out[0]).toContain('orders=0 allocations=0');
  });

  /** The service as the cradle composes it, with batches of `orders` orders, and `inventory` as given. */
  function serviceOf(orders: number, reservationApply?: () => InventoryReservationApplyPort): OrderStockSettlementPreviewService {
    const cradle = h.container.cradle as Record<string, unknown>;
    return new OrderStockSettlementPreviewService({
      emFactory: cradle['emFactory'] as never,
      commandBus: cradle['commandBus'] as never,
      history: cradle['auditLogService'] as never,
      stockSettings: cradle['orderStockSettings'] as never,
      isPresent: (moduleId: string) => effectiveState.isPresent(moduleId),
      reservationApply: reservationApply ?? (() => h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort),
      batch: { orders, lines: 2000 },
    });
  }
  const inScope = <T>(run: () => Promise<T>): Promise<T> => enterSystemScope('issue 3898 test — preview', run);

  it("settles a product counted per variant end to end: split through the admin route, a variant's line consumed off its own row", async () => {
    const warehouseId = await f.warehouse();
    const product = await f.product(2);
    const [red, blue] = product.variants as [string, string];
    const split = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/inventory/products/${product.id}/split-stock`,
      payload: { levels: [{ variantId: red, warehouseId, onHand: 6 }, { variantId: blue, warehouseId, onHand: 4 }] },
      ...ADMIN,
    });
    expect(split.statusCode, split.body).toBe(200);
    const orderId = await f.place(product.id, [{ variantId: red, quantity: 2 }]);
    made.push(orderId);
    // Sent after the split, as an older version recorded it.
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
    await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: orderId, stateAfter: { status: 'shipment_sent' }, actedAt: new Date() });

    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    const [settlement] = await settlements();
    expect((await items(settlement!.id)).map((item) => [item.order_id, item.outcome, item.reason, item.units])).toEqual([
      [orderId, 'consume', 'nothing_since_sent', 2],
    ]);
    expect(settlement!.totals.products).toEqual([
      expect.objectContaining({ productId: product.id, onHandBefore: 10, onHandAfter: 8, orderableBefore: 8, orderableAfter: 8 }),
    ]);
  });

  it('selects a partly cancelled order for the lines that still hold stock, and a partly returned one for all of them', async () => {
    const warehouseId = await f.warehouse();
    const product = await f.product(2);
    const [red, blue] = product.variants as [string, string];
    await f.setOnHand(product.id, null, warehouseId, 20);
    const lineOf = async (orderId: string, variantId: string) => (await f.items(orderId)).find((line) => line.variantId === variantId)!;

    // One line released, as a cancellation of that line releases it, through inventory's port.
    const partlyCancelled = await f.place(product.id, [{ variantId: red, quantity: 1 }, { variantId: blue, quantity: 2 }]);
    made.push(partlyCancelled);
    const cancelledLine = await lineOf(partlyCancelled, red);
    await h.em().transactional((tx) =>
      (h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort).releaseForOrderItems(tx, { items: [cancelledLine] }),
    );
    await f.sql(`update "orders" set "status" = 'completed', "sent_at" = null where "id" = ?`, [partlyCancelled]);

    // One line returned by the buyer: a return writes no stock and releases nothing.
    const partlyReturned = await f.place(product.id, [{ variantId: red, quantity: 1 }, { variantId: blue, quantity: 2 }]);
    made.push(partlyReturned);
    await f.sql(`update "orders" set "status" = 'completed', "completed_at" = now(), "payment_status" = 'paid', "sent_at" = null where "id" = ?`, [partlyReturned]);
    // As a returnable product's lines record it.
    await f.sql(`update "order_items" set "returnable_at_purchase" = true where "order_id" = ?`, [partlyReturned]);
    const returned = await h.app.inject({
      method: 'POST',
      url: '/api/v1/returns',
      cookies: { b2b_session: 'stub-customer-session' },
      payload: { orderId: partlyReturned, kind: 'return', lines: [{ orderItemId: (await lineOf(partlyReturned, red)).orderItemId, quantity: 1, reasonId: await anyReasonId(h.em()) }] },
    });
    expect(returned.statusCode, returned.body).toBe(201);

    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    const [settlement] = await settlements();
    const stored = await items(settlement!.id);
    const unitsOf = (orderId: string) => stored.filter((item) => item.order_id === orderId).map((item) => item.units).sort();
    expect(unitsOf(partlyCancelled)).toEqual([2]);
    expect(unitsOf(partlyReturned)).toEqual([1, 2]);
  });

  it('builds a preview in batches, and resumes one that broke off from where it stopped', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 30);
    const orders = [await sentOrder({ warehouseId, productId: p.id, quantity: 1 }), await sentOrder({ warehouseId, productId: p.id, quantity: 2 }), await sentOrder({ warehouseId, productId: p.id, quantity: 3 })];

    // A run of one order a batch that breaks off at its second batch.
    const real = h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort;
    let calls = 0;
    const breaking = serviceOf(1, () => ({
      classifySentBeforeUpgrade: async (em, input) => {
        calls += 1;
        if (calls === 2) throw new Error('broke off');
        return real.classifySentBeforeUpgrade(em, input);
      },
      totalSentBeforeUpgrade: (em, input) => real.totalSentBeforeUpgrade(em, input),
    }) as Partial<InventoryReservationApplyPort> as InventoryReservationApplyPort);
    await expect(inScope(() => breaking.preview())).rejects.toThrow('broke off');
    const [broken] = await settlements();
    expect(broken).toMatchObject({ status: 'previewing' });
    expect(await items(broken!.id)).toHaveLength(1);

    // Running it again carries on: not refused, not started anew, nothing recorded twice.
    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    const [finished, ...others] = await settlements();
    expect(others).toEqual([]);
    expect(finished).toMatchObject({ id: broken!.id, status: 'previewed', totals: { orders: 3, allocations: 3 } });
    expect(new Set((await items(broken!.id)).map((item) => item.order_id))).toEqual(new Set(orders));
    const audits = (await h.auditLogService.query({ action: 'order.stock_settlement.preview' })) as Array<{ objectId: string }>;
    expect(audits.filter((entry) => entry.objectId === broken!.id)).toHaveLength(1);
  });

  it('abandons a preview that broke off, so that a new one can be prepared', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 10);
    await sentOrder({ warehouseId, productId: p.id, quantity: 1 });
    await sentOrder({ warehouseId, productId: p.id, quantity: 1 });
    const real = h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort;
    const breaking = serviceOf(1, () => ({
      classifySentBeforeUpgrade: (em, input) => real.classifySentBeforeUpgrade(em, input),
      totalSentBeforeUpgrade: async () => {
        throw new Error('broke off');
      },
    }) as Partial<InventoryReservationApplyPort> as InventoryReservationApplyPort);
    await expect(inScope(() => breaking.preview())).rejects.toThrow('broke off');

    const abandoned = await cli('--abandon');
    expect(abandoned.exit, abandoned.out.join('\n')).toBe(0);
    const fresh = await cli();
    expect(fresh.exit, fresh.out.join('\n')).toBe(0);
    expect((await settlements()).map((row) => row.status)).toEqual(['abandoned', 'previewed']);
  });

  it('shares one preview between two runs at the same time: one settlement, every allocation once', async () => {
    const warehouseId = await f.warehouse();
    const p = await f.product();
    await f.setOnHand(p.id, null, warehouseId, 30);
    const orders: string[] = [];
    for (let n = 0; n < 5; n += 1) orders.push(await sentOrder({ warehouseId, productId: p.id, quantity: 1 }));

    const service = serviceOf(1);
    const [one, two] = await Promise.all([inScope(() => service.preview()), inScope(() => service.preview())]);

    expect(one).toMatchObject({ settlementId: expect.any(String) });
    expect(two).toMatchObject({ settlementId: (one as { settlementId: string }).settlementId });
    const [settlement, ...others] = await settlements();
    expect(others).toEqual([]);
    expect(settlement).toMatchObject({ status: 'previewed', totals: { orders: 5, allocations: 5 } });
    const stored = await items(settlement!.id);
    expect(stored).toHaveLength(5);
    expect(new Set(stored.map((item) => item.order_id))).toEqual(new Set(orders));
    const audits = (await h.auditLogService.query({ action: 'order.stock_settlement.preview' })) as Array<{ objectId: string }>;
    expect(audits.filter((entry) => entry.objectId === settlement!.id)).toHaveLength(1);
  });
});
