import { describe, expect, it, vi } from 'vitest';
import { settleOrderStock, type OrderStockSettlementDeps } from './order-stock-settlement.js';

/**
 * Issue #3841 — the one handler of an order's two stock follow-ups. What it hands the port, and in
 * which order, measured against a recording port; the locks are measured against PostgreSQL by
 * `backend/test/integration/orders/stock-consume-on-sent.test.ts`.
 */

const ORDER_ID = '00000000-0000-4000-8000-000000003841';
const ITEM = { id: '00000000-0000-4000-8000-0000000038a1', product_id: 'p1', variant_id: null };

function harness(
  order: { sentAt: Date | null; synced?: string[]; items?: unknown[]; consumeInCharge?: boolean },
  switchedOn = true,
  released = 0,
) {
  const calls: string[] = [];
  const statements: string[] = [];
  const tx = {
    execute: vi.fn(async (sql: string) => {
      statements.push(sql);
      if (sql.includes('from "orders"')) return [{ sent_at: order.sentAt }];
      if (sql.includes('from "order_items"')) return order.items ?? [ITEM];
      if (sql.includes('from "order_external_references"')) return (order.synced ?? []).map((system) => ({ system }));
      // A `stock.consume` still owed, or one that ran with the switch on.
      if (sql.includes('from "order_transition_effects"')) return order.consumeInCharge ? [{ one: 1 }] : [];
      throw new Error(`unexpected statement: ${sql}`);
    }),
  };
  const em = {
    transactional: async <T>(fn: (t: typeof tx) => Promise<T>): Promise<T> => {
      calls.push('begin');
      const result = await fn(tx);
      calls.push('commit');
      return result;
    },
  };
  const change = { productId: 'p1', warehouseId: 'w1', variantId: null, before: 5, after: 3, cumulativeBefore: 5 };
  const reservationApply = {
    consumeForOrderItems: vi.fn(async (_em: unknown, input: { orders: Array<{ orderId: string; syncedSystems: readonly string[] }> }) => {
      calls.push('consume');
      return {
        orders: input.orders.map((o) => ({ orderId: o.orderId, consumed: 1, units: 2, leftToStockRun: 0, lines: [{ orderItemId: ITEM.id, units: 2 }] })),
        changes: [change],
      };
    }),
    releaseForOrderItems: vi.fn(async (_em: unknown, _input: { items: unknown[]; syncedSystems?: readonly string[] }) => {
      calls.push('release');
      return { released };
    }),
    announceConsumed: vi.fn(async () => {
      calls.push('announce');
    }),
    announceRelease: vi.fn(async () => {
      calls.push('announce-release');
    }),
  };
  const deps: OrderStockSettlementDeps = {
    emFactory: () => em as never,
    reservationApply: reservationApply as never,
    consumeOnSent: async () => switchedOn,
  };
  return { deps, calls, statements, reservationApply, change };
}

describe('settleOrderStock', () => {
  it('consumes a sent order, then announces the change after the commit', async () => {
    const h = harness({ sentAt: new Date() });

    const result = await settleOrderStock(h.deps, ORDER_ID, 'consume');

    expect(result).toEqual({ consumed: 1, units: 2, leftToStockRun: 0, lines: [{ orderItemId: ITEM.id, units: 2 }] });
    expect(h.calls).toEqual(['begin', 'consume', 'commit', 'announce']);
    expect(h.reservationApply.announceConsumed).toHaveBeenCalledWith({ changes: [h.change] });
    // The order row is locked first.
    expect(h.statements[0]).toMatch(/from "orders" where "id" = \? for update/);
  });

  it('consumes before it releases when a sent order is cancelled, whichever follow-up is claimed first', async () => {
    const h = harness({ sentAt: new Date(), consumeInCharge: true });

    const result = await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.calls).toEqual(['begin', 'consume', 'release', 'commit', 'announce']);
    expect(result).toMatchObject({ released: 0, consumedFirst: { consumed: 1, units: 2 } });
  });

  // The coordinator's ruling B: an order whose consume is not owed — sent before the upgrade, sent
  // while the switch was off, or placed straight into a sent status — is released as on master.
  it('only releases a sent order no consume was ever owed for, or ran for with the switch on', async () => {
    // Stamped, as an order sent while the switch was off is; one sent before the upgrade is not.
    const h = harness({ sentAt: new Date(), synced: ['erp'] });

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0 });

    expect(h.calls).toEqual(['begin', 'release', 'commit']);
    expect(h.reservationApply.releaseForOrderItems.mock.calls[0]![1]).toEqual({
      items: [{ orderItemId: ITEM.id, productId: 'p1', variantId: null }],
    });
  });

  it('only releases an order never seen sent', async () => {
    const h = harness({ sentAt: null });

    const result = await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.calls).toEqual(['begin', 'release', 'commit']);
    expect(result).toEqual({ released: 0 });
  });

  it('passes the systems with a synced reference, so inventory can leave their allocations to the run', async () => {
    const h = harness({ sentAt: new Date(), synced: ['erp'] });

    await settleOrderStock(h.deps, ORDER_ID, 'consume');

    expect(h.reservationApply.consumeForOrderItems.mock.calls[0]![1]).toEqual({
      orders: [{ orderId: ORDER_ID, items: [{ orderItemId: ITEM.id, productId: 'p1', variantId: null }], syncedSystems: ['erp'] }],
    });
  });

  it('takes nothing while the switch is off, and a release then gives back what is held', async () => {
    const h = harness({ sentAt: new Date() }, false);

    expect(await settleOrderStock(h.deps, ORDER_ID, 'consume')).toEqual({ consumed: 0, switchedOff: true });
    expect(h.calls).toEqual([]);

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0 });
    expect(h.calls).toEqual(['begin', 'release', 'commit']);
    expect(h.reservationApply.consumeForOrderItems).not.toHaveBeenCalled();
  });

  it('releases, while the switch is off, whatever sentAt says and with no ERP rule, as before the switch existed', async () => {
    for (const sentAt of [new Date(), null]) {
      const h = harness({ sentAt, synced: ['erp'] }, false);

      expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0 });

      expect(h.reservationApply.consumeForOrderItems).not.toHaveBeenCalled();
      expect(h.reservationApply.releaseForOrderItems.mock.calls[0]![1]).toEqual({
        items: [{ orderItemId: ITEM.id, productId: 'p1', variantId: null }],
      });
    }
  });

  it('leaves to the stock run, on the release of a sent order, what it left to the run when consuming', async () => {
    const h = harness({ sentAt: new Date(), synced: ['erp'], consumeInCharge: true });

    await settleOrderStock(h.deps, ORDER_ID, 'release');

    // The release is told the same systems the consume was, so an allocation the ERP's figure
    // already lacks is neither consumed nor released: its next run releases it.
    expect(h.reservationApply.releaseForOrderItems.mock.calls[0]![1]).toEqual({
      items: [{ orderItemId: ITEM.id, productId: 'p1', variantId: null }],
      syncedSystems: ['erp'],
    });
  });

  it('releases an ERP-confirmed order never seen sent as before, with no ERP rule', async () => {
    const h = harness({ sentAt: null, synced: ['erp'] });

    await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.reservationApply.releaseForOrderItems.mock.calls[0]![1]).toEqual({
      items: [{ orderItemId: ITEM.id, productId: 'p1', variantId: null }],
    });
  });

  it('touches nothing for an order with no lines', async () => {
    const h = harness({ sentAt: new Date(), items: [] });

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0 });
    expect(h.reservationApply.consumeForOrderItems).not.toHaveBeenCalled();
    expect(h.reservationApply.releaseForOrderItems).not.toHaveBeenCalled();
    expect(h.reservationApply.announceConsumed).not.toHaveBeenCalled();
  });

  // Issue #377 (#3883) — a cancellation that gives stock back tells whoever waits for the product,
  // after the commit, as `releaseOrderAllocations` does.
  it('tells who waits for a product once a release gave something back, after the commit', async () => {
    const h = harness({ sentAt: null }, true, 1);

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 1 });

    expect(h.calls).toEqual(['begin', 'release', 'commit', 'announce-release']);
    expect(h.reservationApply.announceRelease).toHaveBeenCalledWith({ productIds: ['p1'] });
  });

  it('tells nobody when a release gave nothing back, as when a sent order was consumed first', async () => {
    const h = harness({ sentAt: new Date(), consumeInCharge: true });

    await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.reservationApply.announceRelease).not.toHaveBeenCalled();
  });
});
