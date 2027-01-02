import { describe, expect, it, vi } from 'vitest';
import { buildDefaultGraph, OrderStatusGraph } from '../domain/order-status-graph.js';
import { OrderService } from './order-service.js';
import type { OrderEventBus, OrderServiceNeighbourPorts } from './order-service.js';

/**
 * Issue #3976 — the status a new order starts in is the payment method's
 * `statusOnPending`, judged against **this module's own** configured graph.
 *
 * It used to be judged against `payment_methods`' enum-backed registry, which
 * knew only the seeded codes: a status the shop added was "unknown" there, so an
 * order placed with a method pending in it silently started in `new` instead.
 * And a seeded status the shop had deleted was still "known", so the order
 * started in a status that no longer exists.
 */

type PendingView = {
  resolvePendingStatus(ref: string | undefined): Promise<string | undefined>;
};

const neighbours = { customerAccountRead: {} } as unknown as OrderServiceNeighbourPorts;

function serviceWith(graph: OrderStatusGraph): PendingView {
  return new OrderService(
    () => {
      throw new Error('this test resolves no EntityManager');
    },
    {} as unknown as OrderEventBus,
    undefined,
    undefined,
    undefined,
    { neighbours, statusGraph: async () => graph },
  ) as unknown as PendingView;
}

const seeded = buildDefaultGraph();
const withShopStatus = new OrderStatusGraph(
  [
    ...seeded.statuses,
    {
      code: 'awaiting_transfer',
      name: { en: 'Awaiting transfer', pl: 'Czeka na przelew' },
      defaultName: 'Awaiting transfer',
      isInitial: false,
      isTerminal: false,
      isSystem: false,
      weight: 15,
      color: '#64748b',
    },
  ],
  seeded.transitions,
);
const withoutPending = new OrderStatusGraph(
  seeded.statuses.filter((s) => s.code !== 'pending'),
  seeded.transitions.filter((t) => t.fromStatusCode !== 'pending' && t.toStatusCode !== 'pending'),
);

describe('OrderService — the pending status a payment method names (#3976)', () => {
  it('starts the order in a status the shop added', async () => {
    expect(await serviceWith(withShopStatus).resolvePendingStatus('awaiting_transfer')).toBe('awaiting_transfer');
  });

  it('starts it in a seeded status the graph holds', async () => {
    expect(await serviceWith(seeded).resolvePendingStatus('pending')).toBe('pending');
  });

  it('falls back (undefined) for a status the shop deleted, or none at all', async () => {
    expect(await serviceWith(withoutPending).resolvePendingStatus('pending')).toBeUndefined();
    expect(await serviceWith(seeded).resolvePendingStatus('no_such_status')).toBeUndefined();
    expect(await serviceWith(seeded).resolvePendingStatus('')).toBeUndefined();
    expect(await serviceWith(seeded).resolvePendingStatus(undefined)).toBeUndefined();
  });

  // Review point 2 — a method saved before the save refused a final pending
  // status would otherwise place orders straight into it, past the transitions
  // that move stock and credit.
  it('falls back (undefined) for a final status, seeded or the shop’s own', async () => {
    const withShopFinal = new OrderStatusGraph(
      [
        ...seeded.statuses,
        {
          code: 'written_off',
          name: { en: 'Written off' },
          defaultName: 'Written off',
          isInitial: false,
          isTerminal: true,
          isSystem: false,
          weight: 90,
          color: '#64748b',
        },
      ],
      seeded.transitions,
    );
    expect(await serviceWith(seeded).resolvePendingStatus('completed')).toBeUndefined();
    expect(await serviceWith(seeded).resolvePendingStatus('cancelled')).toBeUndefined();
    expect(await serviceWith(withShopFinal).resolvePendingStatus('written_off')).toBeUndefined();
  });

  it('reads the graph at placement, not when the service is built', async () => {
    const statusGraph = vi.fn(async () => seeded);
    const service = new OrderService(
      () => {
        throw new Error('no EntityManager');
      },
      {} as unknown as OrderEventBus,
      undefined,
      undefined,
      undefined,
      { neighbours, statusGraph },
    ) as unknown as PendingView;
    expect(statusGraph).not.toHaveBeenCalled();
    await service.resolvePendingStatus('pending');
    expect(statusGraph).toHaveBeenCalledTimes(1);
  });
});
