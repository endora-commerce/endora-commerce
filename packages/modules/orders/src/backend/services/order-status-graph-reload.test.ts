import { describe, expect, it, vi } from 'vitest';
import { buildDefaultGraph, OrderStatusGraph, type OrderStatusDef } from '../domain/order-status-graph.js';
import { OrderStatus } from '../entities/order-status.entity.js';
import { OrderStatusTransition } from '../entities/order-status-transition.entity.js';
import { OrderStatusGraphService } from './order-status-graph-service.js';
import { applyStatusAsOutcome, type OrderStatusOutcomeDeps } from './order-status-outcome.js';
import { OrderReadService } from './order-read-port.js';
import { OrderService } from './order-service.js';
import type { OrderEventBus, OrderServiceNeighbourPorts } from './order-service.js';

/**
 * Issue #3976 (review) — a false note that stays.
 *
 * `OrderStatusGraphService` caches the graph per process, and nothing carries
 * a change made in one process to another: the platform's cross-process
 * invalidation is a Redis channel per cache, and the order-status graph has
 * none. So a worker that has not seen a status an operator just added in the
 * server process would refuse a payment's move into it and write, for good,
 * that the status "does not exist".
 *
 * The rule under test: **when a status or an edge seems missing, the graph is
 * read again, once, before anything is refused, noted or answered 422.**
 */

const ORDER_ID = '00000000-0000-4000-8000-0000000000ab';

const seeded = buildDefaultGraph();
const AWAITING: OrderStatusDef = {
  code: 'awaiting_transfer',
  name: { en: 'Awaiting transfer', pl: 'Czeka na przelew' },
  defaultName: 'Awaiting transfer',
  isInitial: false,
  isTerminal: false,
  isSystem: false,
  weight: 15,
  color: '#64748b',
};
/** The graph another process has just written: `new → awaiting_transfer` included. */
const fresh = new OrderStatusGraph(
  [...seeded.statuses, AWAITING],
  [...seeded.transitions, { fromStatusCode: 'new', toStatusCode: 'awaiting_transfer', isSystem: false }],
);

/** A graph service whose cache is stale: the first read misses the new status, a reload sees it. */
function staleGraphService(reloaded: OrderStatusGraph = fresh) {
  return {
    loadGraph: vi.fn(async () => seeded),
    reloadGraph: vi.fn(async () => reloaded),
  };
}

describe('OrderStatusGraphService.reloadGraph (#3976)', () => {
  it('reads the statuses again, past the cached graph, and keeps what it read', async () => {
    let statuses: OrderStatusDef[] = [...seeded.statuses];
    const em = {
      find: async (entity: unknown) =>
        entity === OrderStatus ? statuses : entity === OrderStatusTransition ? seeded.transitions : [],
    };
    const service = new OrderStatusGraphService(() => em as never);
    expect((await service.loadGraph()).has('awaiting_transfer')).toBe(false);

    statuses = [...statuses, AWAITING]; // written by another process
    expect((await service.loadGraph()).has('awaiting_transfer')).toBe(false);
    expect((await service.reloadGraph()).has('awaiting_transfer')).toBe(true);
    expect((await service.loadGraph()).has('awaiting_transfer')).toBe(true);
  });
});

describe('applyStatusAsOutcome — a stale graph is read again before a refusal (#3976)', () => {
  function deps(
    graph: ReturnType<typeof staleGraphService>,
    transactional = vi.fn(async () => undefined),
    status = 'new',
  ) {
    const order = { id: ORDER_ID, status, paymentMethodSnapshot: null, deliveryMethodSnapshot: null };
    const apply = vi.fn(async () => undefined);
    const d: OrderStatusOutcomeDeps = {
      emFactory: () => ({ findOne: async () => order, transactional }) as never,
      transitions: () => ({ apply }) as never,
      graph: () => graph as never,
    };
    return { d, apply, transactional };
  }

  const input = {
    orderId: ORDER_ID,
    to: 'awaiting_transfer',
    actor: { kind: 'system' as const },
    reason: null,
    caller: { source: 'payment' },
  };

  it('moves the order into a status another process added, and writes no note', async () => {
    const graph = staleGraphService();
    const { d, apply, transactional } = deps(graph);
    const outcome = await applyStatusAsOutcome(d, input);
    expect(outcome).toEqual({ applied: true, from: 'new', to: 'awaiting_transfer' });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(transactional).not.toHaveBeenCalled();
    expect(graph.reloadGraph).toHaveBeenCalledTimes(1);
  });

  it('follows an edge another process added', async () => {
    const withStatusNoEdge = new OrderStatusGraph([...seeded.statuses, AWAITING], seeded.transitions);
    const graph = { loadGraph: vi.fn(async () => withStatusNoEdge), reloadGraph: vi.fn(async () => fresh) };
    const { d } = deps(graph);
    expect(await applyStatusAsOutcome(d, input)).toMatchObject({ applied: true });
    expect(graph.reloadGraph).toHaveBeenCalledTimes(1);
  });

  it('still refuses — and notes — a status that is missing after the reload, reading once', async () => {
    const graph = staleGraphService(seeded);
    const { d, apply, transactional } = deps(graph);
    const outcome = await applyStatusAsOutcome(d, input);
    expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status' });
    expect(apply).not.toHaveBeenCalled();
    expect(transactional).toHaveBeenCalledTimes(1);
    expect(graph.reloadGraph).toHaveBeenCalledTimes(1);
  });

  // A provider repeats its callback: an order that is terminal, or already further on
  // than the status asked, is refused from the cached graph without reading it again.
  it('does not read again when the order stands in a terminal status', async () => {
    const graph = { loadGraph: vi.fn(async () => seeded), reloadGraph: vi.fn(async () => seeded) };
    const { d, apply, transactional } = deps(graph, undefined, 'cancelled');
    const outcome = await applyStatusAsOutcome(d, { ...input, to: 'paid' });
    expect(outcome).toMatchObject({ applied: false, reason: 'not_permitted', from: 'cancelled' });
    expect(graph.reloadGraph).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(transactional).not.toHaveBeenCalled();
  });

  it('does not read again when the order has already moved past the status asked', async () => {
    const graph = { loadGraph: vi.fn(async () => seeded), reloadGraph: vi.fn(async () => seeded) };
    const { d, apply, transactional } = deps(graph, undefined, 'shipment_sent');
    const outcome = await applyStatusAsOutcome(d, { ...input, to: 'paid' });
    expect(outcome).toMatchObject({ applied: false, reason: 'not_permitted', from: 'shipment_sent' });
    expect(graph.reloadGraph).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
    expect(transactional).not.toHaveBeenCalled();
  });

  it('does not read again when the order is terminal, even for a status the cached graph lacks', async () => {
    const graph = staleGraphService();
    const { d, transactional } = deps(graph, undefined, 'completed');
    const outcome = await applyStatusAsOutcome(d, input);
    expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status', from: 'completed' });
    expect(graph.reloadGraph).not.toHaveBeenCalled();
    expect(transactional).not.toHaveBeenCalled();
  });

  it('does not read again when the cached graph already allows the move', async () => {
    const graph = { loadGraph: vi.fn(async () => fresh), reloadGraph: vi.fn(async () => fresh) };
    const { d } = deps(graph);
    expect(await applyStatusAsOutcome(d, input)).toMatchObject({ applied: true });
    expect(graph.reloadGraph).not.toHaveBeenCalled();
  });
});

describe('OrderReadService.listStatusDefinitions — what a method save is checked against (#3976)', () => {
  it('answers a status another process added, not the cached graph', async () => {
    const graph = staleGraphService();
    const port = new OrderReadService(() => ({}) as never, {} as never, () => graph as never);
    const codes = (await port.listStatusDefinitions()).map((s) => s.code);
    expect(codes).toContain('awaiting_transfer');
  });
});

describe('OrderService — the pending status a payment method names, on a stale graph (#3976)', () => {
  it('reads the graph again before it falls back to the initial status', async () => {
    const statusGraph = vi.fn(async (options?: { reload?: boolean }) => (options?.reload ? fresh : seeded));
    const service = new OrderService(
      () => {
        throw new Error('this test resolves no EntityManager');
      },
      {} as unknown as OrderEventBus,
      undefined,
      undefined,
      undefined,
      { neighbours: { customerAccountRead: {} } as unknown as OrderServiceNeighbourPorts, statusGraph },
    ) as unknown as { resolvePendingStatus(ref: string | undefined): Promise<string | undefined> };
    expect(await service.resolvePendingStatus('awaiting_transfer')).toBe('awaiting_transfer');
    expect(statusGraph).toHaveBeenCalledTimes(2);
  });
});
