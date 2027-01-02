import { randomUUID } from 'crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModuleContext } from '@endora-commerce/platform/kernel';
import { effectiveState } from '@endora-commerce/platform/kernel';
import type { CommandBus } from '@endora-commerce/platform/commands';
import type { InventoryStockImportPort } from '@endora-commerce/contracts';
import type { InventoryReservationApplyPort } from '@endora-commerce/mod-inventory/ports';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { enterSystemScope } from '../../../src/kernel/scope.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { sentStockFixture, type SentStockFixture } from '../../helpers/sent-stock-settlement-fixture.js';
import { stockSettlement } from '../../../../packages/modules/orders/dist/backend/cli/stock-settlement.js';
import { OrderStockSettlementApplyService } from '../../../../packages/modules/orders/dist/backend/services/order-stock-settlement-apply-service.js';
import { OrderStockSettlementPreviewService } from '../../../../packages/modules/orders/dist/backend/services/order-stock-settlement-preview-service.js';
import { runStockSettlementJob } from '../../../../packages/modules/orders/dist/backend/workers/stock-settlement-worker.js';
import { OrderStockSettlementReadService } from '../../../../packages/modules/orders/dist/backend/services/order-stock-settlement-read-service.js';

/**
 * Issue #3898, part 2 — `orders stock-settlement --apply` executes a stored preview: what it writes,
 * that it writes it once however it is run, and that it writes what it finds under the locks rather
 * than what the preview stored (design §2, §3; §5 C1, C2, C3, off states, digest).
 *
 * Orders are made as an older version left them — placed through the storefront, so that they hold
 * their allocations, then moved to a sent status by writing the row, with an audited sending — and
 * the preview is prepared by the command, as an operator prepares it.
 */
const MINUTE = 60_000;
const ADMIN = { cookies: { b2b_session: 'stub-admin-session' } };

interface Applied {
  done: Record<'consume' | 'free', { allocations: number; units: number }>;
  changedSincePreview: { allocations: number; units: number };
  skipped: { allocations: number; units: number };
  products: Record<string, { productId: string; onHandTaken: number; reservedFreed: number; orderableAdded: number }>;
  deltaByOutcome?: Record<'consume' | 'free', { allocations: number; units: number }>;
  differsFromPreview?: boolean;
}

interface SettlementRow {
  id: string;
  status: string;
  digest_sent_at: Date | null;
  last_error: string | null;
  totals: {
    byOutcome: Record<string, { allocations: number; units: number }>;
    products: Array<{ productId: string; onHandBefore: number; onHandAfter: number; reservedBefore: number; reservedAfter: number; orderableBefore: number; orderableAfter: number }>;
    applied?: Applied;
  };
}

describe('orders stock-settlement --apply (issue #3898) [integration]', () => {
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

  const made: string[] = [];

  beforeEach(async () => {
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
    await setSetting('orders.stock.consume_on_sent', true);
    await setSetting('orders.stock.sent_status', 'shipment_sent');
    // Each case settles the orders it makes: the earlier cases' leave the sent statuses, and their
    // settlements are closed.
    if (made.length > 0) {
      await f.sql(`update "orders" set "status" = 'on_hold' where "id" = any(?::uuid[])`, [`{${made.join(',')}}`]);
    }
    await f.sql(`update "order_stock_settlements" set "status" = 'abandoned' where "status" in ('previewing', 'previewed', 'applying')`);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  async function cli(...argv: string[]): Promise<{ exit: number; out: string[] }> {
    const out: string[] = [];
    const ctx = { cradle: () => h.container.cradle } as unknown as ModuleContext;
    const exit = await enterSystemScope('cli: orders stock-settlement', () =>
      stockSettlement({ ctx, argv, out: (line) => out.push(line), err: (line) => out.push(line) }),
    );
    return { exit, out };
  }
  const inScope = <T>(run: () => Promise<T>): Promise<T> => enterSystemScope('issue 3898 test — apply', run);

  /** An order of `quantity` pieces sent the way an older version left it, with an audited sending an hour ago. */
  async function sentOrder(productId: string, quantity: number, options: { sentAt?: Date; stampSentAt?: Date } = {}): Promise<string> {
    const orderId = await f.place(productId, [{ variantId: null, quantity }]);
    made.push(orderId);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = ? where "id" = ?`, [options.stampSentAt ?? null, orderId]);
    await f.audit({
      action: 'order.status_transition',
      objectType: 'order',
      objectId: orderId,
      stateAfter: { status: 'shipment_sent' },
      actedAt: options.sentAt ?? new Date(Date.now() - 60 * MINUTE),
    });
    return orderId;
  }

  /** A product in a warehouse of its own, `onHand` pieces on its row, and a low-stock threshold when given. */
  async function stocked(onHand: number, threshold?: number): Promise<{ productId: string; sku: string; warehouseId: string }> {
    const warehouseId = await f.warehouse();
    const product = await f.product();
    await f.setOnHand(product.id, null, warehouseId, onHand);
    if (threshold !== undefined) {
      await f.sql(`update "products" set "manage_stock" = true, "low_stock_threshold" = ? where "id" = ?`, [threshold, product.id]);
    }
    return { productId: product.id, sku: product.sku, warehouseId };
  }

  async function prepare(): Promise<string> {
    const { exit, out } = await cli();
    expect(exit, out.join('\n')).toBe(0);
    const [row] = await f.sql<{ id: string }>(`select "id" from "order_stock_settlements" where "status" = 'previewed'`);
    return row!.id;
  }

  const settlement = async (id: string) =>
    (await f.sql<SettlementRow>(`select "id", "status", "digest_sent_at", "last_error", "totals" from "order_stock_settlements" where "id" = ?`, [id]))[0]!;
  const items = (id: string) =>
    f.sql<{ order_id: string; allocation_id: string; outcome: string; reason: string; state: string; units: number }>(
      `select "order_id", "allocation_id", "outcome", "reason", "state", "units" from "order_stock_settlement_items" where "settlement_id" = ? order by "allocation_id"`,
      [id],
    );
  const stateOf = async (id: string, orderId: string) => (await items(id)).filter((item) => item.order_id === orderId).map((item) => item.state);
  const row = async (productId: string) => {
    const [level] = await f.levels(productId);
    return { onHand: level!.on_hand, reserved: level!.reserved };
  };
  const repairs = (orderId: string) =>
    f.sql<{ origin: string; completed: boolean; result: Record<string, unknown> }>(
      `select "origin", ("completed_at" is not null) as "completed", "result" from "order_transition_effects"
        where "order_id" = ? and "effect" = 'stock.consume' order by "created_at"`,
      [orderId],
    );
  const sentAtOf = async (orderId: string) => (await f.sql<{ sent_at: Date | null }>(`select "sent_at" from "orders" where "id" = ?`, [orderId]))[0]!.sent_at;
  const digests = () =>
    f.sql<{ kind: string; message_id: string }>(`select "kind", "message_id" from "email_deliveries" where "recipient" = ? order by "created_at"`, [
      process.env['INVENTORY_LOW_STOCK_RECIPIENT']!,
    ]);

  const realPort = () => h.container.resolve('inventoryReservationApplyPort') as InventoryReservationApplyPort;

  /** The apply service as the cradle composes it, with batches of `orders` orders and the port and presence given. */
  function applyOf(
    orders: number,
    overrides: { port?: () => Pick<InventoryReservationApplyPort, 'settleSentBeforeUpgrade' | 'announceSettled' | 'announceRelease'>; isPresent?: (id: string) => boolean; commandBus?: CommandBus } = {},
  ): OrderStockSettlementApplyService {
    const cradle = h.container.cradle as Record<string, unknown>;
    return new OrderStockSettlementApplyService({
      emFactory: cradle['emFactory'] as never,
      commandBus: overrides.commandBus ?? (cradle['commandBus'] as never),
      history: cradle['auditLogService'] as never,
      stockSettings: cradle['orderStockSettings'] as never,
      isPresent: overrides.isPresent ?? ((id: string) => effectiveState.isPresent(id)),
      reservationApply: overrides.port ?? realPort,
      batch: { orders, allocations: 2000 },
    });
  }
  /** The port, with `around` run around each batch. */
  const portAround = (around: (call: number, settle: () => ReturnType<InventoryReservationApplyPort['settleSentBeforeUpgrade']>) => ReturnType<InventoryReservationApplyPort['settleSentBeforeUpgrade']>) => {
    let calls = 0;
    return () => ({
      settleSentBeforeUpgrade: (em: Parameters<InventoryReservationApplyPort['settleSentBeforeUpgrade']>[0], input: Parameters<InventoryReservationApplyPort['settleSentBeforeUpgrade']>[1]) => {
        calls += 1;
        return around(calls, () => realPort().settleSentBeforeUpgrade(em, input));
      },
      announceSettled: (em: Parameters<InventoryReservationApplyPort['announceSettled']>[0], input: Parameters<InventoryReservationApplyPort['announceSettled']>[1]) =>
        realPort().announceSettled(em, input),
      announceRelease: (input: Parameters<InventoryReservationApplyPort['announceRelease']>[0]) => realPort().announceRelease(input),
    });
  };
  /** The port, recording what `announceRelease` was told. */
  const recordingReleases = () => {
    const told: string[][] = [];
    const port = () => ({
      settleSentBeforeUpgrade: realPort().settleSentBeforeUpgrade.bind(realPort()),
      announceSettled: realPort().announceSettled.bind(realPort()),
      announceRelease: async (input: { productIds: readonly string[] }) => {
        told.push([...input.productIds]);
      },
    });
    return { told, port };
  };
  /** The command bus, running `before(call)` ahead of each Command of the apply. */
  const busAround = (before: (call: number) => Promise<void>): CommandBus => {
    const bus = (h.container.cradle as Record<string, unknown>)['commandBus'] as CommandBus;
    let calls = 0;
    return {
      run: async (command: Parameters<CommandBus['run']>[0]) => {
        calls += 1;
        await before(calls);
        return bus.run(command);
      },
    } as unknown as CommandBus;
  };

  async function cancel(orderId: string): Promise<void> {
    const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${orderId}/status`, payload: { to: 'cancelled' }, ...ADMIN });
    expect(res.statusCode, res.body).toBe(200);
    await withSystemScope('issue 3898 test — one sweep pass', () =>
      (h.container.resolve('orderTransitionEffectService') as { sweep(now: Date): Promise<unknown> }).sweep(new Date(Date.now() + 2 * 60 * 60 * 1000)),
    );
  }
  async function handCount(productId: string, warehouseId: string, onHand: number): Promise<void> {
    const put = await h.app.inject({ method: 'PUT', url: '/api/v1/admin/inventory/levels', payload: { productId, warehouseId, onHand }, ...ADMIN });
    expect(put.statusCode, put.body).toBe(200);
  }

  it('writes each outcome as the preview said, once: the stock diff is the preview, a rerun changes nothing', async () => {
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    // Consume: nothing written since the sending.
    const c = await stocked(10);
    const consumed = await sentOrder(c.productId, 3);
    // Already stamped `sent_at` (sent with the switch off): consumed, its `sent_at` kept.
    const stamped = new Date(Date.now() - 50 * MINUTE);
    const keptSentAt = await sentOrder(c.productId, 1, { sentAt: stamped, stampSentAt: stamped });
    // Consume: the run read the stock before the sending.
    const b = await stocked(10);
    const before = await sentOrder(b.productId, 2);
    await f.run(b.warehouseId, { snapshotAt: new Date(hourAgo.getTime() - 5 * MINUTE), completedAt: new Date(hourAgo.getTime() + 5 * MINUTE) });
    // Free: the run read the stock after the parcel left.
    const r = await stocked(10);
    const freed = await sentOrder(r.productId, 4);
    await f.setOnHand(r.productId, null, r.warehouseId, 6);
    await f.run(r.warehouseId, { snapshotAt: new Date(hourAgo.getTime() + 10 * MINUTE), completedAt: new Date(hourAgo.getTime() + 11 * MINUTE) });
    // Listed: counted by hand after the sending.
    const l = await stocked(10);
    const listed = await sentOrder(l.productId, 2);
    await f.audit({ action: 'stock_level.adjust', objectType: 'stock_level', objectId: `${l.productId}:${l.warehouseId}`, stateAfter: { onHand: 8 }, actedAt: new Date(hourAgo.getTime() + 5 * MINUTE) });
    // Left to the ERP's run.
    const e = await stocked(10);
    const leftToRun = await sentOrder(e.productId, 2);
    await f.confirmedBy(leftToRun, `erp-${randomUUID().slice(0, 8)}`, e.warehouseId);

    const id = await prepare();
    const preview = await settlement(id);
    const rows = async () => Promise.all([c, b, r, l, e].map((s) => row(s.productId)));
    const stockBefore = await rows();

    const applied = await cli('--apply', `--settlement=${id}`);
    expect(applied.exit, applied.out.join('\n')).toBe(0);
    expect(applied.out).toContain('[orders stock-settlement] the result equals the preview.');

    // C2: the stock is what the preview said it would be.
    const after = await rows();
    for (const [index, s] of [c, b, r, l, e].entries()) {
      const figures = preview.totals.products.find((product) => product.productId === s.productId);
      if (figures) expect(after[index], s.productId).toEqual({ onHand: figures.onHandAfter, reserved: figures.reservedAfter });
      else expect(after[index]).toEqual(stockBefore[index]);
    }
    expect(after).toEqual([
      { onHand: 6, reserved: 0 },
      { onHand: 8, reserved: 0 },
      { onHand: 6, reserved: 0 },
      { onHand: 10, reserved: 2 },
      { onHand: 10, reserved: 2 },
    ]);

    // C3: each outcome's state, record and `sent_at`.
    expect(await stateOf(id, consumed)).toEqual(['done']);
    expect(await stateOf(id, before)).toEqual(['done']);
    expect(await stateOf(id, freed)).toEqual(['done']);
    expect(await stateOf(id, listed)).toEqual(['skipped']);
    expect(await stateOf(id, leftToRun)).toEqual(['skipped']);
    const [repair] = await repairs(consumed);
    expect(repair).toMatchObject({ origin: 'repair', completed: true, result: { consumed: 1, units: 3, settlementId: id } });
    expect(repair!.result['lines']).toEqual([{ orderItemId: (await f.items(consumed))[0]!.orderItemId, units: 3 }]);
    expect(await repairs(freed)).toMatchObject([{ origin: 'repair', result: { consumed: 0, freed: 1, units: 4 } }]);
    expect(await repairs(listed)).toEqual([]);
    expect(await sentAtOf(consumed)).not.toBeNull();
    expect(await sentAtOf(freed)).not.toBeNull();
    // Its only open allocation is the run's.
    expect(await sentAtOf(leftToRun)).not.toBeNull();
    expect(await sentAtOf(listed)).toBeNull();
    expect(new Date((await sentAtOf(keptSentAt))!).getTime()).toBe(stamped.getTime());
    expect((await f.allocations(consumed)).every((allocation) => allocation.released && allocation.consumed)).toBe(true);
    expect((await f.allocations(listed)).every((allocation) => !allocation.released)).toBe(true);

    const finished = await settlement(id);
    expect(finished.status).toBe('finished');
    expect(finished.totals.applied).toMatchObject({
      done: { consume: { allocations: 3, units: 6 }, free: { allocations: 1, units: 4 } },
      changedSincePreview: { allocations: 0, units: 0 },
      skipped: { allocations: 0, units: 0 },
      differsFromPreview: false,
    });

    // C1: run again, nothing changes.
    const again = await cli('--apply', `--settlement=${id}`);
    expect(again.exit, again.out.join('\n')).toBe(0);
    expect(again.out).toEqual(applied.out);
    expect(await rows()).toEqual(after);
    expect(await repairs(consumed)).toHaveLength(1);
  });

  it('sends one digest at the finish, and none on a rerun; a free alone sends none', async () => {
    const low = await stocked(7, 5);
    const order = await sentOrder(low.productId, 3);
    const id = await prepare();

    await cli('--apply', `--settlement=${id}`);
    const sent = await digests();
    expect(sent).toEqual([{ kind: 'low_stock_digest', message_id: `inventory.low-stock-digest:${id}` }]);
    expect((await settlement(id)).digest_sent_at).not.toBeNull();
    expect(await stateOf(id, order)).toEqual(['done']);

    const again = await cli('--apply', `--settlement=${id}`);
    expect(again.out.at(-1)).toBe('[orders stock-settlement] low-stock digest: sent.');
    expect(await digests()).toHaveLength(1);

    // A free takes nothing off on hand: nothing to announce.
    vi.stubEnv('INVENTORY_LOW_STOCK_RECIPIENT', `stock-${randomUUID()}@example.test`);
    const r = await stocked(10, 5);
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    await sentOrder(r.productId, 4);
    await f.setOnHand(r.productId, null, r.warehouseId, 6);
    await f.run(r.warehouseId, { snapshotAt: new Date(hourAgo.getTime() + 10 * MINUTE), completedAt: new Date(hourAgo.getTime() + 11 * MINUTE) });
    const freeOnly = await prepare();
    await cli('--apply', `--settlement=${freeOnly}`);
    expect(await digests()).toEqual([]);
  });

  it('writes what it finds under the locks: a count after the preview and a cancel are left, and the result says how it differs', async () => {
    const counted = await stocked(10);
    const countedOrder = await sentOrder(counted.productId, 3);
    const cancelled = await stocked(10);
    const cancelledOrder = await sentOrder(cancelled.productId, 2);
    const kept = await stocked(10);
    const keptOrder = await sentOrder(kept.productId, 1);
    const id = await prepare();

    await handCount(counted.productId, counted.warehouseId, 9);
    await cancel(cancelledOrder);
    const afterCancel = await row(cancelled.productId);

    const { exit, out } = await cli('--apply', `--settlement=${id}`);
    expect(exit, out.join('\n')).toBe(0);
    expect(await stateOf(id, countedOrder)).toEqual(['changed_since_preview']);
    expect(await stateOf(id, cancelledOrder)).toEqual(['changed_since_preview']);
    expect(await stateOf(id, keptOrder)).toEqual(['done']);
    expect(await row(counted.productId)).toEqual({ onHand: 9, reserved: 3 });
    expect(await row(cancelled.productId)).toEqual(afterCancel);
    expect(await row(kept.productId)).toEqual({ onHand: 9, reserved: 0 });

    const { totals } = await settlement(id);
    expect(totals.applied).toMatchObject({
      done: { consume: { allocations: 1, units: 1 } },
      changedSincePreview: { allocations: 2, units: 5 },
      deltaByOutcome: { consume: { allocations: -2, units: -5 }, free: { allocations: 0, units: 0 } },
      differsFromPreview: true,
    });
    expect(totals.applied!.products[kept.productId]).toEqual({ productId: kept.productId, onHandTaken: 1, reservedFreed: 1, orderableAdded: 0 });
    expect(totals.applied!.products[counted.productId]).toBeUndefined();
    expect(out).toContain('[orders stock-settlement] consumed: 1 allocation(s), 1 piece(s) (preview -2 allocation(s), -5 piece(s))');
    expect(out).toContain('[orders stock-settlement] changed since preview, left as it is: 2 allocation(s), 5 piece(s)');
    expect(out).toContain('[orders stock-settlement] the result differs from the preview: the figures above are the ones written.');
  });

  it('lists a row whose consumes in different batches take more than it holds, and takes none of them', async () => {
    // Placed while the row held enough; lowered since, with no count recorded.
    const shared = await stocked(10);
    const orders = [await sentOrder(shared.productId, 2), await sentOrder(shared.productId, 2)];
    await f.setOnHand(shared.productId, null, shared.warehouseId, 3);
    // A preview in batches of one order: the guard weighs every batch's consumes together.
    const cradle = h.container.cradle as Record<string, unknown>;
    const preview = new OrderStockSettlementPreviewService({
      emFactory: cradle['emFactory'] as never,
      commandBus: cradle['commandBus'] as never,
      history: cradle['auditLogService'] as never,
      stockSettings: cradle['orderStockSettings'] as never,
      isPresent: (moduleId: string) => effectiveState.isPresent(moduleId),
      reservationApply: realPort,
      batch: { orders: 1, lines: 2000 },
    });
    const prepared = await inScope(() => preview.preview());
    expect('settlementId' in prepared && !('refused' in prepared)).toBe(true);
    const id = (prepared as { settlementId: string }).settlementId;
    expect((await items(id)).map((item) => [item.outcome, item.reason])).toEqual([
      ['listed', 'on_hand_short'],
      ['listed', 'on_hand_short'],
    ]);

    const result = await inScope(() => applyOf(1).apply(id));
    expect('refused' in result).toBe(false);
    expect(await row(shared.productId)).toEqual({ onHand: 3, reserved: 4 });
    for (const orderId of orders) expect(await stateOf(id, orderId)).toEqual(['skipped']);

    // And at the apply: two consumes the row held at the preview, one batch each, and the row lower
    // by then — the second batch finds too few pieces and leaves its item.
    const lowered = await stocked(5);
    const first = await sentOrder(lowered.productId, 2);
    const second = await sentOrder(lowered.productId, 2);
    await f.sql(`update "orders" set "status" = 'on_hold' where "id" = any(?::uuid[])`, [`{${orders.join(',')}}`]);
    const next = await prepare();
    await f.setOnHand(lowered.productId, null, lowered.warehouseId, 3);
    await inScope(() => applyOf(1).apply(next));
    // Batches go by order id: whichever comes first is taken.
    expect([...(await stateOf(next, first)), ...(await stateOf(next, second))].sort()).toEqual(['changed_since_preview', 'done']);
    expect(await row(lowered.productId)).toEqual({ onHand: 1, reserved: 2 });
  });

  it('sees a stock file written during the run: the history kept between batches hides nothing written after it was read', async () => {
    const warehouseId = await f.warehouse();
    const [a, b, untouched] = [await f.product(), await f.product(), await f.product()];
    for (const product of [a, b, untouched]) await f.setOnHand(product.id, null, warehouseId, 10);
    const orders = [await sentOrder(a.id, 1), await sentOrder(b.id, 1)];
    const id = await prepare();
    const [code] = (await f.sql<{ code: string }>(`select "code" from "warehouses" where "id" = ?`, [warehouseId])).map((r) => r.code);

    // After the first batch commits, a stock file of the warehouse, naming neither ordered product.
    const bus = (h.container.cradle as Record<string, unknown>)['commandBus'] as CommandBus;
    let batches = 0;
    const commandBus = {
      run: async (command: Parameters<CommandBus['run']>[0]) => {
        const result = await bus.run(command);
        if (result && typeof result === 'object' && 'items' in result && ++batches === 1) {
          const report = await (h.container.resolve('inventoryStockImportPort') as InventoryStockImportPort).importStockLevels([
            { productSku: untouched.sku, onHand: 7, warehouseCode: code! },
          ]);
          expect(report).toMatchObject({ imported: 1, errors: [] });
        }
        return result;
      },
    } as unknown as CommandBus;
    await inScope(() => applyOf(1, { commandBus }).apply(id));

    expect(batches).toBe(2);
    const states = [...(await stateOf(id, orders[0]!)), ...(await stateOf(id, orders[1]!))];
    expect(states.sort()).toEqual(['changed_since_preview', 'done']);
  });

  it('leaves an order an ERP confirmed between the preview and the apply: its run owns the pieces now', async () => {
    const s = await stocked(10);
    const orderId = await sentOrder(s.productId, 2);
    const id = await prepare();
    expect((await items(id)).map((item) => item.outcome)).toEqual(['consume']);
    await f.confirmedBy(orderId, `erp-${randomUUID().slice(0, 8)}`, s.warehouseId);

    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['changed_since_preview']);
    expect(await row(s.productId)).toEqual({ onHand: 10, reserved: 2 });
  });

  it('sees a confirmation landing between reading the batch and taking its locks', async () => {
    const s = await stocked(10);
    const orderId = await sentOrder(s.productId, 2);
    const id = await prepare();
    // The apply's Commands: its start, then the batch. The confirmation lands after the batch was
    // chosen and before the batch locks the order.
    const commandBus = busAround(async (call) => {
      if (call === 2) await f.confirmedBy(orderId, `erp-${randomUUID().slice(0, 8)}`, s.warehouseId);
    });
    await inScope(() => applyOf(1, { commandBus }).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['changed_since_preview']);
    expect(await row(s.productId)).toEqual({ onHand: 10, reserved: 2 });
  });

  it('leaves an order moved back and sent again between the preview and the apply: its sending is a window now', async () => {
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    const r = await stocked(10);
    const orderId = await sentOrder(r.productId, 4, { sentAt: hourAgo });
    // A run that read the stock after the first sending: a free.
    await f.setOnHand(r.productId, null, r.warehouseId, 6);
    await f.run(r.warehouseId, { snapshotAt: new Date(hourAgo.getTime() + 10 * MINUTE), completedAt: new Date(hourAgo.getTime() + 11 * MINUTE) });
    const id = await prepare();
    expect((await items(id)).map((item) => item.outcome)).toEqual(['free']);

    // Moved back and sent again: the run's snapshot now falls inside the sending's window.
    for (const status of ['on_hold', 'shipment_sent']) {
      await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: orderId, stateAfter: { status }, actedAt: new Date() });
    }
    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['changed_since_preview']);
    expect(await row(r.productId)).toEqual({ onHand: 6, reserved: 4 });
  });

  it('writes the sending to sent_at: the recorded moment, or the end of the window', async () => {
    const sentAt = new Date(Date.now() - 42 * MINUTE);
    const exact = await stocked(10);
    const exactOrder = await sentOrder(exact.productId, 1, { sentAt });
    // No recorded sending: a window from the placement to the upgrade, or to the preview.
    const windowed = await stocked(10);
    const windowOrder = await f.place(windowed.productId, [{ variantId: null, quantity: 1 }]);
    made.push(windowOrder);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [windowOrder]);
    const id = await prepare();

    await inScope(() => applyOf(10).apply(id));
    expect(new Date((await sentAtOf(exactOrder))!).getTime()).toBe(sentAt.getTime());
    const [bounds] = await f.sql<{ upgraded: Date | null; as_of: Date }>(
      `select (select min("executed_at") from "mikro_orm_migrations" where "name" = 'Migration20261229T214530OrdersStockConsumeEffect') as "upgraded",
              (select "as_of" from "order_stock_settlements" where "id" = ?) as "as_of"`,
      [id],
    );
    const asOf = new Date(bounds!.as_of).getTime();
    const bound = bounds!.upgraded ? Math.min(new Date(bounds!.upgraded).getTime(), asOf) : asOf;
    // Never before the placement: here the upgrade predates the order, so the window is its placement.
    const [placed] = await f.sql<{ placed_at: Date }>(`select "placed_at" from "orders" where "id" = ?`, [windowOrder]);
    const end = Math.max(new Date(placed!.placed_at).getTime(), bound);
    expect(new Date((await sentAtOf(windowOrder))!).getTime()).toBe(end);
  });

  it('tells who waits for a product a free made orderable again, once for the settlement; not for a consume', async () => {
    const hourAgo = new Date(Date.now() - 60 * MINUTE);
    const r = await stocked(10);
    await sentOrder(r.productId, 4);
    await f.setOnHand(r.productId, null, r.warehouseId, 6);
    await f.run(r.warehouseId, { snapshotAt: new Date(hourAgo.getTime() + 10 * MINUTE), completedAt: new Date(hourAgo.getTime() + 11 * MINUTE) });
    const c = await stocked(10);
    await sentOrder(c.productId, 2);
    await sentOrder(c.productId, 1);
    const id = await prepare();

    const { told, port } = recordingReleases();
    await inScope(() => applyOf(1, { port }).apply(id));
    expect(told).toEqual([[r.productId]]);
    await inScope(() => applyOf(1, { port }).apply(id));
    expect(told).toHaveLength(1);
  });

  it('runs the CLI and the worker on one settlement at the same moment: every item once, no deadlock', async () => {
    const orders: string[] = [];
    const products = [];
    for (let n = 0; n < 4; n += 1) {
      const product = await stocked(10);
      products.push(product);
      orders.push(await sentOrder(product.productId, 2));
    }
    const id = await prepare();
    const settlements = (h.container.cradle as Record<string, unknown>)['orderStockSettlementApplyService'] as OrderStockSettlementApplyService;
    const log = { info: () => undefined, warn: () => undefined, error: () => undefined };
    const [viaCli, viaWorker] = await Promise.allSettled([
      cli('--apply', `--settlement=${id}`),
      runStockSettlementJob({ settlements, log } as never, { settlementId: id }),
    ]);
    expect(viaCli.status).toBe('fulfilled');
    expect(viaWorker.status).toBe('fulfilled');
    expect((viaCli as PromiseFulfilledResult<{ exit: number }>).value.exit).toBe(0);
    for (const product of products) expect(await row(product.productId)).toEqual({ onHand: 8, reserved: 0 });
    for (const orderId of orders) expect(await repairs(orderId)).toHaveLength(1);
    expect((await settlement(id)).status).toBe('finished');
  });

  it('runs a second worker on a settlement whose first worker is alive but slow: nothing is taken twice (issue #3964)', async () => {
    const orders: string[] = [];
    const products = [];
    for (let n = 0; n < 3; n += 1) {
      const product = await stocked(10);
      products.push(product);
      orders.push(await sentOrder(product.productId, 2));
    }
    const id = await prepare();
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inFirstBatch = new Promise<void>((resolve) => (entered = resolve));
    const slow = applyOf(1, {
      port: portAround(async (call, settle) => {
        if (call === 1) {
          entered();
          await held;
        }
        return settle();
      }),
    });
    const first = inScope(() => slow.apply(id));
    await inFirstBatch;
    // The operator's "Continue applying" while the first job is stuck in its batch: answered at once, as it stands.
    expect(await inScope(() => applyOf(1).begin(id))).toEqual({ settlementId: id, status: 'applying' });
    // And the job it queues, on a second worker, while the first still holds its batch.
    const second = inScope(() => applyOf(1).apply(id));
    setTimeout(release, 300);
    const [a, b] = await Promise.all([first, second]);
    expect('refused' in a).toBe(false);
    expect('refused' in b).toBe(false);
    for (const product of products) expect(await row(product.productId)).toEqual({ onHand: 8, reserved: 0 });
    for (const orderId of orders) expect(await repairs(orderId)).toHaveLength(1);
    expect((await items(id)).map((item) => item.state)).toEqual(['done', 'done', 'done']);
    expect((await settlement(id)).totals.applied).toMatchObject({ done: { consume: { allocations: 3, units: 6 } }, differsFromPreview: false });
  });

  /**
   * Issue #3964 — the screen's read, with every statement it sends recorded: the raw SQL through
   * `execute`, and the entities it finds.
   */
  function watchedReads(): { reads: OrderStockSettlementReadService; sql: string[]; found: string[] } {
    const sql: string[] = [];
    const found: string[] = [];
    const emFactory = (h.container.cradle as Record<string, unknown>)['emFactory'] as () => Record<string | symbol, unknown>;
    const reads = new OrderStockSettlementReadService({
      emFactory: () => {
        const em = emFactory();
        return new Proxy(em, {
          get(target, key) {
            const value = Reflect.get(target, key) as unknown;
            if (typeof value !== 'function') return value;
            if (key === 'execute') {
              return (query: unknown, ...rest: unknown[]) => {
                sql.push(String(query));
                return (value as (...args: unknown[]) => unknown).call(target, query, ...rest);
              };
            }
            if (key === 'find' || key === 'findOne' || key === 'count' || key === 'findAndCount') {
              return (entity: { name?: string } | string, ...rest: unknown[]) => {
                found.push(typeof entity === 'string' ? entity : (entity.name ?? String(entity)));
                return (value as (...args: unknown[]) => unknown).call(target, entity, ...rest);
              };
            }
            return (value as (...args: unknown[]) => unknown).bind(target);
          },
        }) as never;
      },
      productNames: async () => new Map(),
      warehouseNames: async () => new Map(),
      consumeOnSent: async () => true,
      shopTimeZone: async () => 'Europe/Warsaw',
    } as never);
    return { reads, sql, found };
  }

  /** The figures of `id` counted from its items, as a full count gives them. */
  async function fullCount(id: string) {
    const byState = await f.sql<{ state: string; n: number }>(
      `select "state", count(*)::int as "n" from "order_stock_settlement_items" where "settlement_id" = ? group by "state"`,
      [id],
    );
    const of = (state: string) => byState.filter((r) => r.state === state).reduce((t, r) => t + Number(r.n), 0);
    const reasons = await f.sql<{ reason: string; allocations: number }>(
      `select "reason", count(*)::int as "allocations" from "order_stock_settlement_items" where "settlement_id" = ? group by "reason" order by "reason"`,
      [id],
    );
    const sums = await f.sql<{ state: string; outcome: string; allocations: number; units: number }>(
      `select "state", "outcome", count(*)::int as "allocations", coalesce(sum("units"), 0)::int as "units"
         from "order_stock_settlement_items" where "settlement_id" = ? group by "state", "outcome"`,
      [id],
    );
    const sum = (match: (r: (typeof sums)[number]) => boolean) =>
      sums.filter(match).reduce((t, r) => ({ allocations: t.allocations + Number(r.allocations), units: t.units + Number(r.units) }), { allocations: 0, units: 0 });
    return {
      progress: {
        items: byState.reduce((t, r) => t + Number(r.n), 0),
        pending: of('pending'),
        done: of('done'),
        changedSincePreview: of('changed_since_preview'),
        skipped: of('skipped'),
      },
      reasons: reasons.map((r) => ({ reason: r.reason, allocations: Number(r.allocations) })),
      done: { consume: sum((r) => r.state === 'done' && r.outcome === 'consume'), free: sum((r) => r.state === 'done' && r.outcome === 'free') },
      changedSincePreview: sum((r) => r.state === 'changed_since_preview'),
      skipped: sum((r) => r.state === 'skipped' && (r.outcome === 'consume' || r.outcome === 'free')),
    };
  }
  const touchesItems = (sql: readonly string[], found: readonly string[]) =>
    sql.some((query) => /order_stock_settlement_(items|products)/.test(query)) ||
    found.some((name) => /OrderStockSettlement(Item|Product)/.test(name));

  it('reads an apply`s progress from the settlement row alone while it runs, and counts the figures once, at the finish (issue #3964)', async () => {
    const products = [];
    for (let n = 0; n < 3; n += 1) {
      const product = await stocked(10);
      products.push(product);
      await sentOrder(product.productId, 2);
    }
    const id = await prepare();
    const watched = watchedReads();
    const previewed = (await inScope(() => watched.reads.byId(id)))!;
    expect(previewed.progress).toEqual((await fullCount(id)).progress);
    expect(previewed.reasons).toEqual((await fullCount(id)).reasons);
    expect(previewed.lastProgressAt).not.toBeNull();

    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let entered!: () => void;
    const inSecondBatch = new Promise<void>((resolve) => (entered = resolve));
    const slow = applyOf(1, {
      port: portAround(async (call, settle) => {
        if (call === 2) {
          entered();
          await held;
        }
        return settle();
      }),
    });
    const running = inScope(() => slow.apply(id));
    await inSecondBatch;
    watched.sql.length = 0;
    watched.found.length = 0;
    // A poll while the second batch holds its locks: the row, and nothing counted from the items.
    const polled = (await inScope(() => watched.reads.byId(id)))!;
    expect(polled.status).toBe('applying');
    expect(polled.progress).toEqual({ items: 3, pending: 2, done: 1, changedSincePreview: 0, skipped: 0 });
    expect(touchesItems(watched.sql, watched.found), [...watched.sql, ...watched.found].join('\n')).toBe(false);
    const current = (await inScope(() => watched.reads.current()))!;
    expect(current.progress).toEqual(polled.progress);
    expect(touchesItems(watched.sql, watched.found)).toBe(false);
    release();
    await running;

    const full = await fullCount(id);
    const finished = (await inScope(() => watched.reads.byId(id)))!;
    expect(finished.status).toBe('finished');
    expect(finished.progress).toEqual(full.progress);
    expect(finished.reasons).toEqual(full.reasons);
    expect(finished.applied).toMatchObject({ done: full.done, changedSincePreview: full.changedSincePreview, skipped: full.skipped });
  });

  it('keeps the figures equal to a full count in every state: previewing, previewed, after a confirm, abandoned (issue #3964)', async () => {
    const r = await stocked(10);
    await sentOrder(r.productId, 3);
    await handCount(r.productId, r.warehouseId, 7);
    const other = await stocked(10);
    await sentOrder(other.productId, 2);
    const previews = (h.container.cradle as Record<string, unknown>)['orderStockSettlementPreviewService'] as OrderStockSettlementPreviewService;
    const opened = await inScope(() => previews.open());
    expect('refused' in opened).toBe(false);
    const id = (opened as { settlementId: string }).settlementId;
    const { reads } = watchedReads();
    const previewing = (await inScope(() => reads.byId(id)))!;
    expect(previewing.status).toBe('previewing');
    expect(previewing.progress).toEqual((await fullCount(id)).progress);

    await inScope(() => previews.preview());
    const previewed = (await inScope(() => reads.byId(id)))!;
    expect(previewed.progress).toEqual((await fullCount(id)).progress);
    expect(previewed.reasons).toEqual((await fullCount(id)).reasons);
    expect(previewed.reasons.map((reason) => reason.reason)).toContain('counted_by_hand_after_sent');

    await confirmListed(id);
    const confirmed = (await inScope(() => reads.byId(id)))!;
    expect(confirmed.reasons).toEqual((await fullCount(id)).reasons);
    expect(confirmed.reasons.map((reason) => reason.reason)).toContain('operator_confirmed');

    await inScope(() => previews.abandon(id));
    const abandoned = (await inScope(() => reads.byId(id)))!;
    expect(abandoned.status).toBe('abandoned');
    expect(abandoned.progress).toEqual((await fullCount(id)).progress);
    expect(abandoned.reasons).toEqual((await fullCount(id)).reasons);
  });

  /** The listed items of `id` confirmed by the operator, through the preview service. */
  async function confirmListed(id: string): Promise<number> {
    const listed = (await items(id)).filter((item) => item.outcome === 'listed');
    const ids = await f.sql<{ id: string }>(
      `select "id" from "order_stock_settlement_items" where "settlement_id" = ? and "outcome" = 'listed'`,
      [id],
    );
    const previews = (h.container.cradle as Record<string, unknown>)['orderStockSettlementPreviewService'] as OrderStockSettlementPreviewService;
    const confirmed = await inScope(() => previews.confirm(id, ids.map((row) => row.id)));
    expect(confirmed).toEqual({ confirmed: listed.length });
    return listed.length;
  }

  it('frees a listed item the operator confirmed, and takes nothing off on hand', async () => {
    const r = await stocked(10);
    const orderId = await sentOrder(r.productId, 3);
    await handCount(r.productId, r.warehouseId, 7);
    const id = await prepare();
    expect((await items(id)).map((item) => [item.outcome, item.reason])).toEqual([['listed', 'counted_by_hand_after_sent']]);
    expect(await confirmListed(id)).toBe(1);
    expect((await items(id)).map((item) => [item.outcome, item.reason])).toEqual([['free', 'operator_confirmed']]);
    expect((await settlement(id)).totals.byOutcome['free']).toEqual({ allocations: 1, units: 3 });

    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['done']);
    expect(await row(r.productId)).toEqual({ onHand: 7, reserved: 0 });
    const applied = (await settlement(id)).totals.applied!;
    expect(applied.done.free).toEqual({ allocations: 1, units: 3 });
    expect(applied.differsFromPreview).toBe(false);
  });

  /** An order of `quantity` pieces of `variantId` (or the product), in the sent status, with no audit entry. */
  async function sentUnrecorded(productId: string, variantId: string | null, quantity: number): Promise<string> {
    const orderId = await f.place(productId, [{ variantId, quantity }]);
    made.push(orderId);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
    return orderId;
  }
  const sentAudit = (orderId: string, status: string, actedAt: Date) =>
    f.audit({ action: 'order.status_transition', objectType: 'order', objectId: orderId, stateAfter: { status }, actedAt });
  const minutesAgo = (count: number) => new Date(Date.now() - count * MINUTE);

  /**
   * Every reason a line can be listed for, built the way the preview lists it. Each answers the row the
   * line holds its pieces on, and what on hand holds there.
   */
  const LISTED_CASES: ReadonlyArray<readonly [string, () => Promise<{ productId: string; orderId: string; onHand: number }>]> = [
    [
      'counted_by_hand_after_sent',
      async () => {
        const r = await stocked(10);
        const orderId = await sentOrder(r.productId, 3);
        await handCount(r.productId, r.warehouseId, 7);
        return { productId: r.productId, orderId, onHand: 7 };
      },
    ],
    [
      'on_hand_short',
      async () => {
        // Placed while the row held enough; lowered since, with no count recorded.
        const r = await stocked(10);
        const orderId = await sentOrder(r.productId, 4);
        await f.setOnHand(r.productId, null, r.warehouseId, 3);
        return { productId: r.productId, orderId, onHand: 3 };
      },
    ],
    [
      'run_may_have_left_row',
      async () => {
        const warehouseId = await f.warehouse();
        const product = await f.product(1);
        const variantId = product.variants[0]!;
        await f.sql(`insert into "inventory_per_variant_products" ("product_id") values (?) on conflict do nothing`, [product.id]);
        await f.setOnHand(product.id, variantId, warehouseId, 10);
        const orderId = await sentUnrecorded(product.id, variantId, 3);
        await sentAudit(orderId, 'shipment_sent', minutesAgo(60));
        await f.run(warehouseId, { snapshotAt: minutesAgo(50), completedAt: minutesAgo(49) });
        return { productId: product.id, orderId, onHand: 10 };
      },
    ],
    [
      'run_snapshot_in_sent_window',
      async () => {
        // Sent, moved back and sent again, with a run read between the two.
        const r = await stocked(10);
        const orderId = await sentUnrecorded(r.productId, null, 2);
        await sentAudit(orderId, 'shipment_sent', minutesAgo(120));
        await sentAudit(orderId, 'on_hold', minutesAgo(119));
        await sentAudit(orderId, 'shipment_sent', minutesAgo(30));
        await f.run(r.warehouseId, { snapshotAt: minutesAgo(60), completedAt: minutesAgo(59) });
        return { productId: r.productId, orderId, onHand: 10 };
      },
    ],
    [
      'history_before_audit',
      async () => {
        // Nothing recorded, placed long before stock files were, in a warehouse no run has read.
        const r = await stocked(10);
        const orderId = await sentUnrecorded(r.productId, null, 1);
        await f.sql(`update "orders" set "placed_at" = '2020-01-01T00:00:00Z', "created_at" = '2020-01-01T00:00:00Z' where "id" = ?`, [orderId]);
        return { productId: r.productId, orderId, onHand: 10 };
      },
    ],
  ];

  it.each(LISTED_CASES)('frees a line listed as %s once the operator confirmed it, and takes nothing off on hand', async (reason, build) => {
    const { productId, orderId, onHand } = await build();
    const id = await prepare();
    const mine = async () => (await items(id)).filter((item) => item.order_id === orderId);
    expect((await mine()).map((item) => [item.outcome, item.reason])).toEqual([['listed', reason]]);
    const units = (await mine())[0]!.units;

    expect(await confirmListed(id)).toBe(1);
    expect((await mine()).map((item) => [item.outcome, item.reason])).toEqual([['free', 'operator_confirmed']]);
    const [listedFor] = await f.sql<{ listed_reason: string | null }>(
      `select "listed_reason" from "order_stock_settlement_items" where "settlement_id" = ? and "order_id" = ?`,
      [id, orderId],
    );
    expect(listedFor!.listed_reason).toBe(reason);

    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['done']);
    expect(await row(productId)).toEqual({ onHand, reserved: 0 });
    const applied = (await settlement(id)).totals.applied!;
    expect(applied.done.free).toEqual({ allocations: 1, units });
    expect(applied.differsFromPreview).toBe(false);
  });

  it('leaves a confirmed item counted again after the confirmation: the count is the newer answer', async () => {
    const r = await stocked(10);
    const orderId = await sentOrder(r.productId, 3);
    await handCount(r.productId, r.warehouseId, 7);
    const id = await prepare();
    await confirmListed(id);
    // Timestamps are compared to the millisecond: let the count land after the confirmation.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await handCount(r.productId, r.warehouseId, 6);

    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, orderId)).toEqual(['changed_since_preview']);
    expect(await row(r.productId)).toEqual({ onHand: 6, reserved: 3 });
    expect((await settlement(id)).totals.applied!.differsFromPreview).toBe(true);
  });

  it('resumes after a batch failed: the failed batch rolled back whole, and the totals equal a single run', async () => {
    // Each order is placed right after its product: a new warehouse becomes the only one sold from.
    const products = [];
    const orders = [];
    for (let n = 0; n < 3; n += 1) {
      const product = await stocked(10);
      products.push(product);
      orders.push(await sentOrder(product.productId, 2));
    }
    const id = await prepare();

    // The second batch writes, then fails before it commits.
    const failing = applyOf(1, {
      port: portAround(async (call, settle) => {
        const answer = await settle();
        if (call === 2) throw new Error('injected after the write');
        return answer;
      }),
    });
    await expect(inScope(() => failing.apply(id))).rejects.toThrow('injected after the write');
    const states = await Promise.all(orders.map((orderId) => stateOf(id, orderId)));
    expect(states.flat().sort()).toEqual(['done', 'pending', 'pending']);
    const failedProduct = products[states.findIndex((state) => state[0] === 'pending')]!;
    expect(await row(failedProduct.productId)).toEqual({ onHand: 10, reserved: 2 });
    expect((await settlement(id)).last_error).toBe('injected after the write');
    expect((await settlement(id)).status).toBe('applying');

    // Issue #3964 — "Continue applying" answers the start and leaves the failure: it is the queued run
    // that clears it, when it starts and before any batch, so a job that never got queued leaves the
    // failure on the screen; a new failure would be recorded again.
    expect(await inScope(() => applyOf(1).begin(id))).toEqual({ settlementId: id, status: 'applying' });
    expect((await settlement(id)).last_error).toBe('injected after the write');
    expect((await settlement(id)).status).toBe('applying');

    let atFirstBatch: string | null | undefined;
    const resumed = await inScope(() =>
      applyOf(1, {
        port: portAround(async (call, settle) => {
          if (call === 1) atFirstBatch = (await settlement(id)).last_error;
          return settle();
        }),
      }).apply(id),
    );
    expect(atFirstBatch).toBeNull();
    expect('refused' in resumed).toBe(false);
    for (const product of products) expect(await row(product.productId)).toEqual({ onHand: 8, reserved: 0 });
    for (const orderId of orders) expect(await repairs(orderId)).toHaveLength(1);
    expect((await settlement(id)).totals.applied).toMatchObject({ done: { consume: { allocations: 3, units: 6 } }, differsFromPreview: false });
    expect((await settlement(id)).last_error).toBeNull();
  });

  it('clears only the failure it read: one recorded after the read survives the clearing (issue #3964)', async () => {
    await sentOrder((await stocked(10)).productId, 2);
    await sentOrder((await stocked(10)).productId, 2);
    const id = await prepare();
    await inScope(() => applyOf(1).begin(id));
    await f.sql(`update "order_stock_settlements" set "last_error" = 'the failure read' where "id" = ?`, [id]);

    // A run still alive records a failure of its own after this run read the settlement, and before it clears.
    const commandBus = busAround(async (call) => {
      if (call === 1) await f.sql(`update "order_stock_settlements" set "last_error" = 'a newer failure' where "id" = ?`, [id]);
    });
    let atFirstBatch: string | null | undefined;
    await inScope(() =>
      applyOf(1, {
        commandBus,
        port: portAround(async (call, settle) => {
          if (call === 1) atFirstBatch = (await settlement(id)).last_error;
          return settle();
        }),
      }).apply(id),
    );
    expect(atFirstBatch).toBe('a newer failure');
  });

  /** When the settlement's last step was recorded, as the database holds it. */
  const progressAt = async (id: string): Promise<Date | null> =>
    (await f.sql<{ at: string | null }>(`select "last_progress_at"::text as "at" from "order_stock_settlements" where "id" = ?`, [id])).map((r) => (r.at === null ? null : new Date(r.at)))[0]!;
  const LONG_AGO = '2000-01-01T00:00:00.000Z';

  it('records a step just before the preview counts its totals, which writes nothing while it runs (issue #3964)', async () => {
    await sentOrder((await stocked(10)).productId, 2);
    const cradle = h.container.cradle as Record<string, unknown>;
    let failOnce = true;
    let atTotal: Date | null | undefined;
    let settlementId = '';
    const preview = new OrderStockSettlementPreviewService({
      emFactory: cradle['emFactory'] as never,
      commandBus: cradle['commandBus'] as never,
      history: cradle['auditLogService'] as never,
      stockSettings: cradle['orderStockSettings'] as never,
      isPresent: (moduleId: string) => effectiveState.isPresent(moduleId),
      reservationApply: () => ({
        classifySentBeforeUpgrade: realPort().classifySentBeforeUpgrade.bind(realPort()),
        totalSentBeforeUpgrade: async (em: Parameters<InventoryReservationApplyPort['totalSentBeforeUpgrade']>[0], input: Parameters<InventoryReservationApplyPort['totalSentBeforeUpgrade']>[1]) => {
          if (failOnce) {
            failOnce = false;
            throw new Error('injected before the totals');
          }
          atTotal = await progressAt(settlementId);
          return realPort().totalSentBeforeUpgrade(em, input);
        },
      }),
      batch: { orders: 1, lines: 2000 },
    });
    // Every batch recorded, then the totals failed: a preview left with nothing but its totals to count.
    await expect(inScope(() => preview.preview())).rejects.toThrow('injected before the totals');
    settlementId = (await f.sql<{ id: string }>(`select "id" from "order_stock_settlements" where "status" = 'previewing'`))[0]!.id;
    await f.sql(`update "order_stock_settlements" set "last_progress_at" = ? where "id" = ?`, [LONG_AGO, settlementId]);

    const before = Date.now();
    const prepared = await inScope(() => preview.preview());
    expect('refused' in prepared).toBe(false);
    expect(atTotal, 'the moment the totals began to be counted').toBeInstanceOf(Date);
    expect(atTotal!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('records a step just before the apply finishes, which writes nothing while it counts (issue #3964)', async () => {
    const orders = [await sentOrder((await stocked(10)).productId, 2), await sentOrder((await stocked(10)).productId, 2)];
    const id = await prepare();
    // An apply whose every batch is written and whose finish has not run: only the finish is left.
    await inScope(() => applyOf(1).begin(id));
    await f.sql(
      `update "order_stock_settlement_items" set "state" = 'skipped' where "settlement_id" = ? and "order_id" = any(?::uuid[])`,
      [id, `{${orders.join(',')}}`],
    );
    await f.sql(`update "order_stock_settlements" set "last_progress_at" = ? where "id" = ?`, [LONG_AGO, id]);

    // What the finish found when it began: the moment before the Command after which it is finished.
    let atFinish: Date | null | undefined;
    const bus = (h.container.cradle as Record<string, unknown>)['commandBus'] as CommandBus;
    const commandBus = {
      run: async (command: Parameters<CommandBus['run']>[0]) => {
        const at = await progressAt(id);
        const result = await bus.run(command);
        if (atFinish === undefined && (await settlement(id)).status === 'finished') atFinish = at;
        return result;
      },
    } as unknown as CommandBus;
    const before = Date.now();
    await inScope(() => applyOf(1, { commandBus }).apply(id));
    expect((await settlement(id)).status).toBe('finished');
    expect(atFinish, 'the moment the finish began').toBeInstanceOf(Date);
    expect(atFinish!.getTime()).toBeGreaterThanOrEqual(before - 1000);
  });

  it('races a live cancel, a live consume and a stock file on the same rows without taking anything twice or deadlocking', async () => {
    const shared = await stocked(20);
    const settled = await sentOrder(shared.productId, 2);
    const toCancel = await sentOrder(shared.productId, 3);
    const id = await prepare();
    // An order of this version, sent while the batch holds its locks.
    const live = await f.place(shared.productId, [{ variantId: null, quantity: 4 }]);
    made.push(live);

    let entered!: () => void;
    const inside = new Promise<void>((resolve) => (entered = resolve));
    const slow = applyOf(10, {
      port: portAround(async (_call, settle) => {
        const answer = await settle();
        entered();
        // Hold the locks while the others queue on them.
        await new Promise((resolve) => setTimeout(resolve, 400));
        return answer;
      }),
    });
    const [code] = (await f.sql<{ code: string }>(`select "code" from "warehouses" where "id" = ?`, [shared.warehouseId])).map((r) => r.code);
    const racing = inScope(() => slow.apply(id));
    await inside;
    const results = await Promise.allSettled([
      racing,
      cancel(toCancel),
      (async () => {
        for (const to of ['on_hold', 'shipment_sent']) {
          const res = await h.app.inject({ method: 'POST', url: `/api/v1/admin/orders/${live}/status`, payload: { to }, ...ADMIN });
          expect(res.statusCode, res.body).toBe(200);
        }
      })(),
      (h.container.resolve('inventoryStockImportPort') as InventoryStockImportPort).importStockLevels([{ productSku: shared.sku, onHand: 20, warehouseCode: code! }]),
    ]);
    expect(results.filter((result) => result.status === 'rejected')).toEqual([]);
    await withSystemScope('issue 3898 test — one sweep pass', () =>
      (h.container.resolve('orderTransitionEffectService') as { sweep(now: Date): Promise<unknown> }).sweep(new Date(Date.now() + 2 * 60 * 60 * 1000)),
    );

    // Both settlement orders were taken once, by the batch: it held their rows, so the cancel waited
    // for it and then found nothing open to give back.
    expect(await stateOf(id, settled)).toEqual(['done']);
    expect(await stateOf(id, toCancel)).toEqual(['done']);
    expect(await repairs(toCancel)).toHaveLength(1);
    for (const orderId of [settled, toCancel, live]) {
      expect((await f.allocations(orderId)).every((allocation) => allocation.released)).toBe(true);
    }
    expect(await repairs(settled)).toHaveLength(1);
    const [liveConsume] = await repairs(live);
    expect(liveConsume).toMatchObject({ origin: 'transition', completed: true });
    // The file set on hand to 20 after the batch and the live consume, or before the live consume.
    expect((await row(shared.productId)).reserved).toBe(0);
    expect([20, 16]).toContain((await row(shared.productId)).onHand);
  });

  it('a cancel and a hand count between the preview`s last batch and its finish are left by the apply', async () => {
    const counted = await stocked(10);
    const countedOrder = await sentOrder(counted.productId, 3);
    const cancelled = await stocked(10);
    const cancelledOrder = await sentOrder(cancelled.productId, 2);
    const cradle = h.container.cradle as Record<string, unknown>;
    const bus = cradle['commandBus'] as CommandBus;
    let once = false;
    const preview = new OrderStockSettlementPreviewService({
      emFactory: cradle['emFactory'] as never,
      commandBus: {
        run: async (command: Parameters<CommandBus['run']>[0]) => {
          if (command.action === 'order.stock_settlement.preview' && !once && (command as { objectId: string }).objectId) {
            // Only before the finish, which is the step whose totals read every item.
            const pending = await f.sql<{ n: number }>(`select count(*)::int as "n" from "order_stock_settlement_items" where "order_id" = any(?::uuid[])`, [
              `{${countedOrder},${cancelledOrder}}`,
            ]);
            if (pending[0]!.n === 2) {
              once = true;
              await cancel(cancelledOrder);
              await handCount(counted.productId, counted.warehouseId, 9);
            }
          }
          return bus.run(command);
        },
      } as unknown as CommandBus,
      history: cradle['auditLogService'] as never,
      stockSettings: cradle['orderStockSettings'] as never,
      isPresent: (moduleId: string) => effectiveState.isPresent(moduleId),
      reservationApply: realPort,
      batch: { orders: 1, lines: 2000 },
    });
    const prepared = (await inScope(() => preview.preview())) as { settlementId: string };
    expect(once).toBe(true);
    const id = prepared.settlementId;
    expect((await items(id)).map((item) => item.outcome)).toEqual(['consume', 'consume']);
    const cancelledStock = await row(cancelled.productId);

    await inScope(() => applyOf(1).apply(id));
    expect(await stateOf(id, countedOrder)).toEqual(['changed_since_preview']);
    expect(await stateOf(id, cancelledOrder)).toEqual(['changed_since_preview']);
    expect(await row(counted.productId)).toEqual({ onHand: 9, reserved: 3 });
    expect(await row(cancelled.productId)).toEqual(cancelledStock);
    expect((await settlement(id)).totals.applied).toMatchObject({ done: { consume: { allocations: 0, units: 0 } }, differsFromPreview: true });
  });

  it('settles a shared product`s variant line off the product`s row: what can be ordered is unchanged', async () => {
    const warehouseId = await f.warehouse();
    const product = await f.product(2);
    await f.setOnHand(product.id, null, warehouseId, 10);
    const orderId = await f.place(product.id, [{ variantId: product.variants[0]!, quantity: 3 }]);
    made.push(orderId);
    await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
    await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: orderId, stateAfter: { status: 'shipment_sent' }, actedAt: new Date(Date.now() - 60 * MINUTE) });
    const id = await prepare();
    const before = await row(product.id);

    await cli('--apply', `--settlement=${id}`);
    const after = await row(product.id);
    expect(await stateOf(id, orderId)).toEqual(['done']);
    expect(after).toEqual({ onHand: before.onHand - 3, reserved: before.reserved - 3 });
    expect(after.onHand - after.reserved).toBe(before.onHand - before.reserved);
  });

  it('takes a row down to zero: each consume of a batch is weighed against what the ones before it left', async () => {
    // One batch.
    const whole = await stocked(6);
    const orders = [await sentOrder(whole.productId, 2), await sentOrder(whole.productId, 2), await sentOrder(whole.productId, 2)];
    const id = await prepare();
    await cli('--apply', `--settlement=${id}`);
    for (const orderId of orders) expect(await stateOf(id, orderId)).toEqual(['done']);
    expect(await row(whole.productId)).toEqual({ onHand: 0, reserved: 0 });

    // Two batches of two orders: the second starts from what the first left.
    const split = await stocked(8);
    const more: string[] = [];
    for (let n = 0; n < 4; n += 1) more.push(await sentOrder(split.productId, 2));
    const next = await prepare();
    const result = await inScope(() => applyOf(2).apply(next));
    expect(result).toMatchObject({ status: 'finished', differsFromPreview: false, changedSincePreview: { allocations: 0, units: 0 } });
    for (const orderId of more) expect(await stateOf(next, orderId)).toEqual(['done']);
    expect(await row(split.productId)).toEqual({ onHand: 0, reserved: 0 });
  });

  it('takes a variant`s own row down to zero, for a product counted per variant', async () => {
    const warehouseId = await f.warehouse();
    const product = await f.product(2);
    const variantId = product.variants[0]!;
    await f.sql(`insert into "inventory_per_variant_products" ("product_id") values (?) on conflict do nothing`, [product.id]);
    for (const variant of product.variants) await f.setOnHand(product.id, variant, warehouseId, 6);
    const orders: string[] = [];
    for (let n = 0; n < 3; n += 1) {
      const orderId = await f.place(product.id, [{ variantId, quantity: 2 }]);
      made.push(orderId);
      orders.push(orderId);
      await f.sql(`update "orders" set "status" = 'shipment_sent', "sent_at" = null where "id" = ?`, [orderId]);
      await f.audit({ action: 'order.status_transition', objectType: 'order', objectId: orderId, stateAfter: { status: 'shipment_sent' }, actedAt: new Date(Date.now() - 60 * MINUTE) });
    }
    const id = await prepare();

    await cli('--apply', `--settlement=${id}`);
    for (const orderId of orders) expect(await stateOf(id, orderId)).toEqual(['done']);
    const levels = await f.levels(product.id);
    expect(levels.find((level) => level.variant_id === variantId)).toMatchObject({ on_hand: 0, reserved: 0 });
    expect(levels.find((level) => level.variant_id === product.variants[1])).toMatchObject({ on_hand: 6, reserved: 0 });
  });

  it('leaves the consumes a row lowered after the preview no longer holds, within one batch, and never goes below zero', async () => {
    const lowered = await stocked(6);
    const orders = [await sentOrder(lowered.productId, 2), await sentOrder(lowered.productId, 2), await sentOrder(lowered.productId, 2)];
    const id = await prepare();
    // No count is recorded, so only the figure on the row tells.
    await f.setOnHand(lowered.productId, null, lowered.warehouseId, 3);

    await cli('--apply', `--settlement=${id}`);
    const states: string[] = [];
    for (const orderId of orders) states.push(...(await stateOf(id, orderId)));
    expect(states.sort()).toEqual(['changed_since_preview', 'changed_since_preview', 'done']);
    expect(await row(lowered.productId)).toEqual({ onHand: 1, reserved: 4 });
  });

  it('refuses while the switch or inventory is off, and pauses before the next batch when either turns off', async () => {
    const products = [];
    for (let n = 0; n < 2; n += 1) {
      const product = await stocked(10);
      products.push(product);
      await sentOrder(product.productId, 1);
    }
    const id = await prepare();

    await setSetting('orders.stock.consume_on_sent', false);
    const off = await cli('--apply', `--settlement=${id}`);
    expect(off.exit).toBe(1);
    expect(off.out[0]).toMatch(/consume_on_sent is off: sent orders keep their stock/);
    await setSetting('orders.stock.consume_on_sent', true);
    const inventoryOff = await withModuleOff('inventory', 'deactivated', () => cli('--apply', `--settlement=${id}`));
    expect(inventoryOff.exit).toBe(1);
    expect(inventoryOff.out[0]).toMatch(/inventory is switched off/);
    expect((await settlement(id)).status).toBe('previewed');
    for (const product of products) expect(await row(product.productId)).toEqual({ onHand: 10, reserved: 1 });

    // The switch turns off after the first batch.
    const switching = applyOf(1, {
      port: portAround(async (call, settle) => {
        const answer = await settle();
        if (call === 1) await setSetting('orders.stock.consume_on_sent', false);
        return answer;
      }),
    });
    expect(await inScope(() => switching.apply(id))).toEqual({ refused: 'consume_on_sent_off', settlementId: id, paused: true });
    expect((await settlement(id)).status).toBe('applying');
    expect((await items(id)).map((item) => item.state).sort()).toEqual(['done', 'pending']);
    const paused = await cli('--apply', `--settlement=${id}`);
    expect(paused.out[0]).toBe(
      `[orders stock-settlement] orders.stock.consume_on_sent is off: settlement ${id} is paused before its next batch. Switch it on and run --apply again to carry on.`,
    );

    // Inventory turns off: the same pause.
    await setSetting('orders.stock.consume_on_sent', true);
    let present = false;
    expect(await inScope(() => applyOf(1, { isPresent: (moduleId) => (moduleId === 'inventory' ? present : true) }).apply(id))).toEqual({
      refused: 'inventory_off',
      settlementId: id,
      paused: true,
    });
    present = true;
    const carried = await cli('--apply', `--settlement=${id}`);
    expect(carried.exit, carried.out.join('\n')).toBe(0);
    expect((await settlement(id)).status).toBe('finished');
    for (const product of products) expect(await row(product.productId)).toEqual({ onHand: 9, reserved: 0 });
  });
});
