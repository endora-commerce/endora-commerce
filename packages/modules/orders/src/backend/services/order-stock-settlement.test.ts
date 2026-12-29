import { describe, expect, it, vi } from 'vitest';
import { settleOrderStock, type OrderStockSettlementDeps } from './order-stock-settlement.js';

/**
 * Issue #3841 — the one handler of an order's two stock follow-ups. What it hands the port, and in
 * which order, measured against a recording port; the locks are measured against PostgreSQL by
 * `backend/test/integration/orders/stock-consume-on-sent.test.ts`.
 */

const ORDER_ID = '00000000-0000-4000-8000-000000003841';
const ITEM = { id: '00000000-0000-4000-8000-0000000038a1', product_id: 'p1', variant_id: null };

function harness(order: { sentAt: Date | null; synced?: string[]; items?: unknown[] }, switchedOn = true) {
  const calls: string[] = [];
  const statements: string[] = [];
  const tx = {
    execute: vi.fn(async (sql: string) => {
      statements.push(sql);
      if (sql.includes('from "orders"')) return [{ sent_at: order.sentAt }];
      if (sql.includes('from "order_items"')) return order.items ?? [ITEM];
      if (sql.includes('from "order_external_references"')) return (order.synced ?? []).map((system) => ({ system }));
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
    releaseForOrderItems: vi.fn(async () => {
      calls.push('release');
      return { released: 0 };
    }),
    announceConsumed: vi.fn(async () => {
      calls.push('announce');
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
    const h = harness({ sentAt: new Date() });

    const result = await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.calls).toEqual(['begin', 'consume', 'release', 'commit', 'announce']);
    expect(result).toMatchObject({ released: 0, consumedFirst: { consumed: 1, units: 2 } });
  });

  it('only releases an order never seen sent', async () => {
    const h = harness({ sentAt: null });

    const result = await settleOrderStock(h.deps, ORDER_ID, 'release');

    expect(h.calls).toEqual(['begin', 'release', 'commit']);
    expect(result).toEqual({ released: 0, consumedFirst: null });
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

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0, consumedFirst: null });
    expect(h.calls).toEqual(['begin', 'release', 'commit']);
    expect(h.reservationApply.consumeForOrderItems).not.toHaveBeenCalled();
  });

  it('touches nothing for an order with no lines', async () => {
    const h = harness({ sentAt: new Date(), items: [] });

    expect(await settleOrderStock(h.deps, ORDER_ID, 'release')).toEqual({ released: 0, consumedFirst: null });
    expect(h.reservationApply.consumeForOrderItems).not.toHaveBeenCalled();
    expect(h.reservationApply.releaseForOrderItems).not.toHaveBeenCalled();
    expect(h.reservationApply.announceConsumed).not.toHaveBeenCalled();
  });
});
