import { randomUUID } from 'crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';

/**
 * Issue #3841 — the sold pieces of an order leave the stock when the order is sent.
 *
 * Asserted against the database through the real routes: the status transition, its follow-ups
 * (`stock.consume`, `stock.release`) and `inventory`'s tables. A second order of the same product
 * keeps its stock throughout, so `reserved` stays above zero and a doubled decrement cannot hide
 * behind the clamp.
 */

const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };
const BUYER = { cookies: { b2b_session: 'stub-customer-session' } };
const ON_HAND = 1000;

describe('taking sent pieces off the stock (issue #3841)', () => {
  let h: BackendServerHandle;

  beforeAll(async () => {
    h = await setupBackendServer();
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const rows = async <T>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await h.em().getConnection().execute(sql, params)) as T[];

  async function setSetting(code: string, value: unknown): Promise<void> {
    await rows(`update "settings" set "global_value" = ?::jsonb where "code" = ?`, [JSON.stringify(value), code]);
    await h.settings.cache.invalidate(code);
  }

  beforeEach(async () => {
    await rows(`update "stock_levels" set "on_hand" = ? where "product_id" = ?`, [ON_HAND, SEED_PRODUCT_101_ID]);
    await setSetting('orders.stock.consume_on_sent', true);
    await setSetting('orders.stock.sent_status', 'shipment_sent');
    await rows(`delete from "stock_sync_sources"`);
  });

  async function place(quantity: number): Promise<string> {
    const add = await h.app.inject({
      method: 'POST',
      url: '/api/v1/cart/items',
      payload: { productId: SEED_PRODUCT_101_ID, quantity },
      ...BUYER,
    });
    expect(add.statusCode).toBe(200);
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        billingAddressId: SEED_ADDRESS_BILLING_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
      },
      ...BUYER,
    });
    expect(placed.statusCode, placed.body).toBe(201);
    return (placed.json() as { data: { id: string } }).data.id;
  }

  async function move(orderId: string, to: string): Promise<void> {
    const res = await h.app.inject({
      method: 'POST',
      url: `/api/v1/admin/orders/${orderId}/status`,
      payload: { to },
      ...ADMIN,
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  /** `on_hold` has an edge to every status, so it is the shortest way to any of them. */
  async function send(orderId: string, to = 'shipment_sent'): Promise<void> {
    await move(orderId, 'on_hold');
    await move(orderId, to);
  }

  /** An order sent before this release: the status written as an older version left it. */
  async function sentBeforeTheUpgrade(orderId: string, status = 'shipment_sent'): Promise<void> {
    await rows(`update "orders" set "status" = ?, "sent_at" = null where "id" = ?`, [status, orderId]);
  }

  const stock = async (): Promise<{ onHand: number; reserved: number }> => {
    const [row] = await rows<{ on_hand: number; reserved: number }>(
      `select coalesce(sum("on_hand"), 0)::int as "on_hand", coalesce(sum("reserved"), 0)::int as "reserved"
         from "stock_levels" where "product_id" = ?`,
      [SEED_PRODUCT_101_ID],
    );
    return { onHand: row!.on_hand, reserved: row!.reserved };
  };

  const allocations = (orderId: string) =>
    rows<{ warehouse_id: string; released: boolean; consumed: boolean; same_instant: boolean }>(
      `select a."warehouse_id", (a."released_at" is not null) as "released", (a."consumed_at" is not null) as "consumed",
              (a."consumed_at" is not distinct from a."released_at") as "same_instant"
         from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id"
        where oi."order_id" = ? order by a."id"`,
      [orderId],
    );

  const effects = (orderId: string) =>
    rows<{ effect: string; reason: string; completed: boolean; blocked_on: string | null; result: Record<string, unknown> | null }>(
      `select "effect", "reason", ("completed_at" is not null) as "completed", "blocked_on", "result"
         from "order_transition_effects" where "order_id" = ? order by "created_at", "effect"`,
      [orderId],
    );

  const sentAt = async (orderId: string): Promise<string | null> =>
    (await rows<{ sent_at: string | null }>(`select "sent_at"::text from "orders" where "id" = ?`, [orderId]))[0]!.sent_at;

  const adminOrder = async (
    orderId: string,
  ): Promise<{ stockOnCancel?: { lines: Array<{ orderItemId: string; units: number }>; unlisted?: boolean } }> => {
    const res = await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}`, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: { stockOnCancel?: { lines: Array<{ orderItemId: string; units: number }>; unlisted?: boolean } } }).data;
  };

  const sweep = (): Promise<unknown> =>
    withSystemScope('issue 3841 test — one sweep pass', () =>
      (h.container.resolve('orderTransitionEffectService') as { sweep(now: Date): Promise<unknown> }).sweep(
        new Date(Date.now() + 2 * 60 * 60 * 1000),
      ),
    );

  it('takes on hand and reserved down once when the order is sent, and leaves what can be ordered alone', async () => {
    await place(2); // keeps its stock throughout
    const orderId = await place(3);
    const before = await stock();

    await send(orderId);

    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: true, same_instant: true })]);
    expect(await sentAt(orderId)).not.toBeNull();
    expect(await effects(orderId)).toEqual([
      expect.objectContaining({ effect: 'stock.consume', reason: 'order_sent', completed: true, result: expect.objectContaining({ consumed: 1, units: 3 }) }),
    ]);
  });

  it('takes nothing again when the order goes back from sent and is sent again, or completed', async () => {
    await place(2);
    const orderId = await place(3);
    await send(orderId);
    const firstSentAt = await sentAt(orderId);
    const afterSending = await stock();

    await move(orderId, 'on_hold');
    await move(orderId, 'shipment_sent');
    await move(orderId, 'completed');

    expect(await stock()).toEqual(afterSending);
    expect(await sentAt(orderId)).toEqual(firstSentAt);
    // The entry from on_hold owes a consume again, and it finds nothing left to take.
    expect((await effects(orderId)).filter((e) => e.effect === 'stock.consume').map((e) => e.result)).toEqual([
      expect.objectContaining({ consumed: 1, units: 3 }),
      expect.objectContaining({ consumed: 0, units: 0 }),
    ]);
  });

  it('gives nothing back when a sent order is cancelled, also after it went back from sent', async () => {
    await place(2);
    const orderId = await place(3);
    await send(orderId);
    await move(orderId, 'on_hold');
    const afterSending = await stock();

    const view = await adminOrder(orderId);
    expect(view.stockOnCancel?.lines.map((line) => line.units)).toEqual([3]);

    await move(orderId, 'cancelled');

    expect(await stock()).toEqual(afterSending);
    const release = (await effects(orderId)).find((e) => e.effect === 'stock.release');
    expect(release).toMatchObject({ completed: true, result: { released: 0 } });
  });

  // The coordinator's ruling B: the consume is owed only when an order enters a sent status from one
  // that is not. An order sent before the upgrade is left to the settling of #3898.
  it('takes nothing when an order sent before the upgrade moves on to completed, and leaves it unstamped', async () => {
    await place(2);
    const orderId = await place(4);
    await sentBeforeTheUpgrade(orderId);
    const before = await stock();

    await move(orderId, 'completed');

    expect(await stock()).toEqual(before);
    expect(await sentAt(orderId)).toBeNull();
    expect(await effects(orderId)).toEqual([]);
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: false, consumed: false })]);
  });

  it('releases, as on master, an order sent before the upgrade and cancelled from its sent status, and says so in one sentence', async () => {
    await place(2);
    const orderId = await place(4);
    await sentBeforeTheUpgrade(orderId);
    const before = await stock();

    expect((await adminOrder(orderId)).stockOnCancel).toEqual({ lines: [], unlisted: true });

    await move(orderId, 'cancelled');

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 4 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: false })]);
    expect((await effects(orderId)).map((e) => e.effect)).toEqual(['stock.release']);
  });

  it('consumes, once, an order sent before the upgrade that goes back to a status that is not sent and is sent again', async () => {
    await place(2);
    const orderId = await place(4);
    await sentBeforeTheUpgrade(orderId);
    const before = await stock();

    // The seeded graph leads from shipment_sent back to on_hold, not to processing.
    await move(orderId, 'on_hold');
    expect(await stock()).toEqual(before);
    expect(await sentAt(orderId)).toBeNull();
    await move(orderId, 'shipment_sent');
    expect(await stock()).toEqual({ onHand: before.onHand - 4, reserved: before.reserved - 4 });
    expect(await sentAt(orderId)).not.toBeNull();

    await move(orderId, 'completed');
    expect(await stock()).toEqual({ onHand: before.onHand - 4, reserved: before.reserved - 4 });
    expect((await effects(orderId)).filter((e) => e.effect === 'stock.consume')).toHaveLength(1);
  });

  it.each([
    ['moves on to completed', 'completed'],
    ['is cancelled', 'cancelled'],
  ] as const)('takes nothing from an order sent while the switch was off when, the switch on again, it %s; a cancel releases', async (_label, to) => {
    await place(2);
    await setSetting('orders.stock.consume_on_sent', false);
    const orderId = await place(3);
    await send(orderId);
    await setSetting('orders.stock.consume_on_sent', true);
    const before = await stock();
    expect((await adminOrder(orderId)).stockOnCancel).toEqual({ lines: [], unlisted: true });

    await move(orderId, to);

    expect(await stock()).toEqual(to === 'cancelled' ? { onHand: before.onHand, reserved: before.reserved - 3 } : before);
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: to === 'cancelled', consumed: false })]);
    expect((await effects(orderId)).filter((e) => e.effect === 'stock.consume').map((e) => e.result)).toEqual([
      { consumed: 0, switchedOff: true },
    ]);
  });

  it('releases, as before, an order sent before the upgrade and moved back before it is cancelled', async () => {
    await place(2);
    const orderId = await place(4);
    await sentBeforeTheUpgrade(orderId, 'processing');
    const before = await stock();

    expect((await adminOrder(orderId)).stockOnCancel).toBeUndefined();
    await move(orderId, 'cancelled');

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 4 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: false })]);
  });

  it('consumes before it releases when a cancellation waits behind a consume while inventory is off', async () => {
    await place(2);
    const orderId = await place(3);
    const before = await stock();

    await withModuleOff('inventory', 'deactivated', async () => {
      await send(orderId);
      // The coordinator's review: with inventory off, a sent order carries no follow-up warning for
      // its waiting consume, and its cancel dialog lists nothing (Principle XVII).
      const view = (await (
        await h.app.inject({ method: 'GET', url: `/api/v1/admin/orders/${orderId}`, ...ADMIN })
      ).json()) as { data: { pendingEffects?: unknown[]; stockOnCancel?: unknown } };
      expect(view.data.pendingEffects).toBeUndefined();
      expect(view.data.stockOnCancel).toBeUndefined();
      expect((await effects(orderId)).map((e) => [e.effect, e.blocked_on, e.completed])).toEqual([['stock.consume', 'inventory', false]]);
      await move(orderId, 'cancelled');
      expect(await stock()).toEqual(before);
      expect((await effects(orderId)).map((e) => [e.effect, e.blocked_on, e.completed])).toEqual(
        expect.arrayContaining([
          ['stock.consume', 'inventory', false],
          ['stock.release', 'inventory', false],
        ]),
      );
    });

    await sweep();

    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 });
    expect((await effects(orderId)).every((e) => e.completed)).toBe(true);
  });

  it('takes nothing while the switch is off, and a cancellation then gives the reservation back', async () => {
    await setSetting('orders.stock.consume_on_sent', false);
    await place(2);
    const orderId = await place(3);
    const before = await stock();

    await send(orderId);
    expect(await stock()).toEqual(before);
    expect((await effects(orderId))[0]).toMatchObject({ effect: 'stock.consume', completed: true, result: { consumed: 0, switchedOff: true } });
    expect((await adminOrder(orderId)).stockOnCancel).toBeUndefined();

    await move(orderId, 'cancelled');
    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 3 });
  });

  // The coordinator's condition (a): with the switch off a cancellation releases exactly as before
  // the switch existed — `reserved` down, on hand untouched — whatever `sent_at` says and whatever
  // status the order is cancelled from.
  it.each([
    ['sent while the switch was off, cancelled from the sent status', 'sent-here', 'shipment_sent'],
    ['sent while the switch was off, moved back before the cancel', 'sent-here', 'on_hold'],
    ['sent before the upgrade, cancelled from the sent status', 'before-upgrade', 'shipment_sent'],
    ['sent before the upgrade, moved back before the cancel', 'before-upgrade', 'processing'],
  ] as const)('releases as before with the switch off: %s', async (_label, how, cancelledFrom) => {
    await setSetting('orders.stock.consume_on_sent', false);
    await place(2);
    const orderId = await place(3);
    const before = await stock();

    if (how === 'sent-here') {
      await send(orderId);
      if (cancelledFrom !== 'shipment_sent') await move(orderId, cancelledFrom);
      expect(await sentAt(orderId)).not.toBeNull();
    } else {
      await sentBeforeTheUpgrade(orderId, cancelledFrom);
      expect(await sentAt(orderId)).toBeNull();
    }
    expect(await stock()).toEqual(before);
    expect((await adminOrder(orderId)).stockOnCancel).toBeUndefined();

    await move(orderId, 'cancelled');

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 3 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: false })]);
    expect((await effects(orderId)).find((e) => e.effect === 'stock.release')).toMatchObject({
      completed: true,
      result: { released: 1 },
    });
  });

  it('refuses cancelled as the sent status when the setting is saved', async () => {
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/orders.stock.sent_status/value',
      payload: { scope: 'all', value: 'cancelled' },
      ...ADMIN,
    });
    expect(res.statusCode, res.body).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('VALIDATION_FAILED');
  });

  it('follows the configured sent status, and completed always counts', async () => {
    await setSetting('orders.stock.sent_status', 'shipment_ready');
    await place(2);
    const first = await place(1);
    const before = await stock();

    await send(first, 'shipment_ready');
    expect(await stock()).toEqual({ onHand: before.onHand - 1, reserved: before.reserved - 1 });

    // A code the lifecycle does not have: only completed takes stock off.
    await setSetting('orders.stock.sent_status', 'no_such_status');
    const second = await place(1);
    const beforeSecond = await stock();
    await send(second, 'shipment_sent');
    expect(await stock()).toEqual(beforeSecond);
    await move(second, 'completed');
    expect(await stock()).toEqual({ onHand: beforeSecond.onHand - 1, reserved: beforeSecond.reserved - 1 });
  });

  it('leaves an allocation to the stock run of the ERP that confirmed the order and synchronises its warehouse', async () => {
    await place(2);
    const orderId = await place(3);
    const warehouseId = (await allocations(orderId))[0]!.warehouse_id;
    const [order] = await rows<{ organization_id: string }>(`select "organization_id" from "orders" where "id" = ?`, [orderId]);
    await rows(
      `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "reference", "state")
       values (?, ?, ?, 'erp', 'ERP-1', 'synced')`,
      [randomUUID(), order!.organization_id, orderId],
    );
    await rows(
      `insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
       values ('erp', ?, now(), now())`,
      [warehouseId],
    );
    const before = await stock();

    await send(orderId);

    expect(await stock()).toEqual(before);
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: false, consumed: false })]);
    expect((await effects(orderId))[0]!.result).toMatchObject({ consumed: 0, leftToStockRun: 1 });
    // Nothing to list, but the dialog still says the order was sent.
    expect((await adminOrder(orderId)).stockOnCancel).toEqual({ lines: [], unlisted: true });
  });

  /** An order the ERP `erp` confirmed, in a warehouse whose stock `erp` synchronises. */
  async function confirmedByAnErpOfItsWarehouse(orderId: string): Promise<void> {
    const warehouseId = (await allocations(orderId))[0]!.warehouse_id;
    const [order] = await rows<{ organization_id: string }>(`select "organization_id" from "orders" where "id" = ?`, [orderId]);
    await rows(
      `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "reference", "state")
       values (?, ?, ?, 'erp', ?, 'synced')`,
      [randomUUID(), order!.organization_id, orderId, `ERP-${randomUUID().slice(0, 8)}`],
    );
    await rows(
      `insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
       values ('erp', ?, now(), now()) on conflict do nothing`,
      [warehouseId],
    );
  }

  // The coordinator's condition (b): the ERP's own figure already lacks the pieces, so a cancel
  // neither consumes nor releases the allocation; it stays held, as the send left it, until the
  // ERP's next run releases it (`backend/test/contract/inventory/stock-sync.contract.test.ts`).
  it('neither consumes nor releases, on a cancel, what an ERP-confirmed order left to the run', async () => {
    await place(2);
    const orderId = await place(3);
    await confirmedByAnErpOfItsWarehouse(orderId);
    const before = await stock();

    await send(orderId);
    expect(await stock()).toEqual(before);
    // The dialog lists nothing to add by hand, since nothing was taken off here; it says in one
    // sentence that the order was sent.
    expect((await adminOrder(orderId)).stockOnCancel).toEqual({ lines: [], unlisted: true });

    await move(orderId, 'cancelled');

    expect(await stock()).toEqual(before);
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: false, consumed: false })]);
    expect((await effects(orderId)).find((e) => e.effect === 'stock.release')).toMatchObject({
      completed: true,
      result: { released: 0, leftToStockRun: 1 },
    });
  });

  it('releases, as on master, an ERP-confirmed order sent before the upgrade when it is cancelled', async () => {
    await place(2);
    const orderId = await place(3);
    await confirmedByAnErpOfItsWarehouse(orderId);
    await sentBeforeTheUpgrade(orderId);
    const before = await stock();

    expect((await adminOrder(orderId)).stockOnCancel).toEqual({ lines: [], unlisted: true });
    await move(orderId, 'cancelled');

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 3 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: false })]);
  });

  it('still releases, on a cancel with the switch off, an ERP-confirmed sent order as before', async () => {
    await place(2);
    const orderId = await place(3);
    await confirmedByAnErpOfItsWarehouse(orderId);
    await setSetting('orders.stock.consume_on_sent', false);
    const before = await stock();

    await send(orderId);
    await move(orderId, 'cancelled');

    expect(await stock()).toEqual({ onHand: before.onHand, reserved: before.reserved - 3 });
    expect(await allocations(orderId)).toEqual([expect.objectContaining({ released: true, consumed: false })]);
  });

  it('consumes an ERP-confirmed order whose warehouse that ERP does not synchronise', async () => {
    await place(2);
    const orderId = await place(3);
    const [order] = await rows<{ organization_id: string }>(`select "organization_id" from "orders" where "id" = ?`, [orderId]);
    await rows(
      `insert into "order_external_references" ("id", "organization_id", "order_id", "system", "reference", "state")
       values (?, ?, ?, 'erp', 'ERP-2', 'synced')`,
      [randomUUID(), order!.organization_id, orderId],
    );
    // The ERP synchronises another warehouse only.
    const [other] = await rows<{ id: string }>(
      `insert into "warehouses" ("id", "name", "code", "active", "created_at", "updated_at")
       values (?, 'Issue 3841 other', ?, true, now(), now()) returning "id"`,
      [randomUUID(), `wh3841-${randomUUID().slice(0, 8)}`],
    );
    await rows(
      `insert into "stock_sync_sources" ("source_system", "warehouse_id", "first_completed_at", "last_completed_at")
       values ('erp', ?, now(), now())`,
      [other!.id],
    );
    const before = await stock();

    await send(orderId);

    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 });
  });

  it('announces one inventory.adjusted.v1 for the product, with what counted before', async () => {
    await place(2);
    const orderId = await place(3);
    const before = await stock();
    const seen: Array<{ productId: string; cumulativeBefore?: number; before: number; after: number }> = [];
    const off = h.eventBus.on('inventory.adjusted.v1' as never, (payload: unknown) => {
      seen.push(payload as (typeof seen)[number]);
    });
    try {
      await send(orderId);
      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      off();
    }
    expect(seen).toEqual([
      expect.objectContaining({ productId: SEED_PRODUCT_101_ID, cumulativeBefore: before.onHand, warehousesBefore: [{ warehouseId: expect.any(String), onHand: before.onHand }], before: before.onHand, after: before.onHand - 3 }),
    ]);
  });

  it('settles sendings, cancellations and a placement of one product at the same time without a deadlock', async () => {
    const sent = [await place(1), await place(2)];
    const cancelled = [await place(3), await place(4)];
    for (const orderId of [...sent, ...cancelled]) await move(orderId, 'on_hold');
    const before = await stock();

    await Promise.all([
      ...sent.map((orderId) => move(orderId, 'shipment_sent')),
      ...cancelled.map((orderId) => move(orderId, 'cancelled')),
      place(5),
    ]);

    // Sent: 1 + 2 off both counters. Cancelled: 3 + 4 off reserved only. Placed: 5 onto reserved.
    expect(await stock()).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 - 7 + 5 });
  });

  it('holds consumed_at to released_at in the schema, and takes the new effect and reason', async () => {
    const orderId = await place(1);
    const [allocation] = await rows<{ id: string }>(
      `select a."id" from "stock_allocations" a join "order_items" oi on oi."id" = a."order_item_id" where oi."order_id" = ?`,
      [orderId],
    );
    await expect(
      rows(`update "stock_allocations" set "consumed_at" = now(), "released_at" = null where "id" = ?`, [allocation!.id]),
    ).rejects.toMatchObject({ code: '23514' });
    const [order] = await rows<{ organization_id: string }>(`select "organization_id" from "orders" where "id" = ?`, [orderId]);
    await expect(
      rows(
        `insert into "order_transition_effects" ("id", "organization_id", "order_id", "effect", "reason", "origin", "created_at", "updated_at")
         values (?, ?, ?, 'stock.consume', 'order_sent', 'transition', now(), now())`,
        [randomUUID(), order!.organization_id, orderId],
      ),
    ).resolves.toBeDefined();
  });
});
