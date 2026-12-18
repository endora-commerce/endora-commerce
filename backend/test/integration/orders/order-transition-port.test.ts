import { randomUUID } from 'crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import type { OrderCommandPort, OrderReadPort } from '@endora-commerce/contracts';
import {
  setupBackendServer,
  teardownBackendServer,
  type BackendServerHandle,
} from '../../helpers/test-server.js';
import type { OrderTransitionService } from '../../../../packages/modules/orders/src/backend/services/order-transition-service.js';
// `dist`, not `src`, and it is load-bearing rather than tidy: this file
// *constructs* the veto below and `order-transition-service.ts` compares it
// with `instanceof`. The composed platform holds the package's `dist` copy, so
// a `src` specifier here builds a different class with the same name, the
// comparison is false, and the veto is re-thrown as an unexpected error
// instead of being honoured — a **silent** fail-open, which is batch three's
// `KsefUnavailableError` finding in its third occurrence.
import { OrderTransitionVetoError } from '../../../../packages/modules/orders/dist/backend/events/order-status-events.js';
import { Order } from '../../helpers/package-entities.js';

/**
 * Feature 085 (Phase B) — the order lifecycle write another module runs, first
 * published as `orderTransitionPort` and, since that port's removal in 0.114.0
 * (`specs/186-aggregate-ports/` US12), `orderCommandPort.applyStatus` with
 * `orderReadPort.isTerminal`.
 *
 * Resolved off the composed container by the literal name a consumer will pass
 * to `lazyPort`, so this exercises the registration and its gate rather than a
 * class the test constructed.
 */

async function seedOrder(em: EntityManager): Promise<Order> {
  const order = em.create(Order, {
    organizationId: randomUUID(),
    placedByCustomerAccountId: randomUUID(),
    salesChannelId: randomUUID(),
    deliveryAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    billingAddress: { recipientName: 'A', street: 'S', city: 'C', postalCode: '00-000', country: 'PL' },
    deliveryMethodId: randomUUID(),
    deliveryMethodSnapshot: { code: 'd', name: 'd', cost: 0 },
    paymentMethodId: randomUUID(),
    paymentMethodSnapshot: { code: 'p', name: 'P', kind: 'bank_transfer', adapter: 'bank_transfer' },
    subtotal: '100.00',
    taxTotal: '23.00',
    deliveryTotal: '0.00',
    total: '123.00',
    currency: 'PLN',
    placedAt: new Date(),
  });
  await em.persist(order).flush();
  return order;
}

describe('orderCommandPort.applyStatus', () => {
  let h: BackendServerHandle;
  let port: OrderCommandPort;
  let reads: OrderReadPort;

  const caller = { source: 'payment' };

  beforeAll(async () => {
    h = await setupBackendServer();
    port = h.container.resolve<OrderCommandPort>('orderCommandPort');
    reads = h.container.resolve<OrderReadPort>('orderReadPort');
  });

  afterAll(async () => {
    await teardownBackendServer(h);
  });

  const statusOf = async (id: string): Promise<string> =>
    (await h.em().findOneOrFail(Order, { id })).status;

  it('applies a permitted transition and reports where it came from', async () => {
    const order = await seedOrder(h.em());

    // `new -> paid` is the happy path of every gateway payment, and the edge
    // Phase A added. Through the graph, which is the point of the port.
    const outcome = await port.applyStatus(order.id, { to: 'paid' }, caller);

    expect(outcome).toEqual({ applied: true, from: 'new', to: 'paid' });
    expect(await statusOf(order.id)).toBe('paid');
  });

  it('audits an applied transition exactly once — the thing the bypasses skip', async () => {
    const order = await seedOrder(h.em());

    await port.applyStatus(order.id, { to: 'paid', reason: 'psp settled' }, caller);

    const entries = await h.auditLogService.query({
      action: 'order.status_transition',
      objectId: order.id,
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]?.stateBefore).toEqual({ status: 'new' });
    // The caller's `source` is recorded as the entry's `callerSource` (`specs/186-aggregate-ports/`
    // R-18.2; issue #2672), never as a key of the state — which is what lets the authorship
    // reader fall back to `stateAfter.source` for entries recorded before 0.116.0.
    expect(entries[0]?.stateAfter).toEqual({ status: 'paid' });
    expect(entries[0]?.callerSource).toBe('payment');
  });

  it('reports an order already at the target as already_there, recording nothing', async () => {
    const order = await seedOrder(h.em());

    const outcome = await port.applyStatus(order.id, { to: 'new' }, caller);

    expect(outcome).toEqual({ applied: false, reason: 'already_there', from: 'new' });
    expect(
      await h.auditLogService.query({ action: 'order.status_transition', objectId: order.id }),
    ).toHaveLength(0);
  });

  it('refuses a status the configured lifecycle does not know', async () => {
    const order = await seedOrder(h.em());

    const outcome = await port.applyStatus(order.id, { to: 'no_such_status' }, caller);

    expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status', from: 'new' });
    expect(await statusOf(order.id)).toBe('new');
  });

  it('refuses a transition the graph has no edge for, leaving the status alone', async () => {
    const order = await seedOrder(h.em());

    const outcome = await port.applyStatus(order.id, { to: 'completed' }, caller);

    expect(outcome).toMatchObject({ applied: false, reason: 'not_permitted', from: 'new' });
    expect(await statusOf(order.id)).toBe('new');
  });

  it('refuses to move an order out of a terminal status', async () => {
    const order = await seedOrder(h.em());
    await port.applyStatus(order.id, { to: 'cancelled' }, caller);

    const outcome = await port.applyStatus(order.id, { to: 'paid' }, caller);

    expect(outcome).toMatchObject({ applied: false, reason: 'not_permitted', from: 'cancelled' });
    expect(await statusOf(order.id)).toBe('cancelled');
  });

  /**
   * The discrimination the seam exists to keep honest: `apply` throws one 409
   * for a missing edge and for a veto, so a port that only translated the
   * exception would report both as the same thing. The two answers here differ
   * over the same status pair — the edge is present, and the guard is what
   * refuses.
   */
  /**
   * Issue #242 — `order.cancelled.v1` was declared and documented, and nothing
   * emitted it, so a subscriber written against it never ran. Every committed
   * status change is announced by one function; a cancellation is announced
   * there, after `order.status_changed.v1`, and a subscriber reading the order
   * finds it cancelled.
   */
  it('announces a cancellation as order.cancelled.v1, after the cancelling write committed', async () => {
    const order = await seedOrder(h.em());
    const heard: Array<{ orderId: string; from: string; organizationId: string; statusAtDispatch: string }> = [];
    const off = h.eventBus.on('order.cancelled.v1' as never, (async (payload: {
      orderId: string;
      from: string;
      organizationId: string;
    }) => {
      const row = await h.em().findOneOrFail(Order, { id: payload.orderId }, { filters: false });
      heard.push({
        orderId: payload.orderId,
        from: payload.from,
        organizationId: payload.organizationId,
        statusAtDispatch: row.status,
      });
    }) as never);

    try {
      await h.eventBus.run(async () => {
        expect(await port.applyStatus(order.id, { to: 'cancelled' }, caller)).toEqual({
          applied: true,
          from: 'new',
          to: 'cancelled',
        });
      });
    } finally {
      off();
    }

    expect(heard).toEqual([
      { orderId: order.id, from: 'new', organizationId: order.organizationId, statusAtDispatch: 'cancelled' },
    ]);
  });

  it('tells a guard veto apart from a missing edge, on an edge that exists', async () => {
    const order = await seedOrder(h.em());
    await port.applyStatus(order.id, { to: 'paid' }, caller);

    const transitions = h.container.resolve<() => OrderTransitionService | null>(
      'orderTransitionServiceAccessor',
    )();
    expect(transitions).not.toBeNull();
    const unsubscribe = transitions!.onOrderTransitionGuard({ to: 'processing' }, () => {
      throw new OrderTransitionVetoError('not while the warehouse is closed', 'paid', 'processing');
    });

    try {
      const outcome = await port.applyStatus(order.id, { to: 'processing' }, caller);
      expect(outcome).toMatchObject({ applied: false, reason: 'vetoed', from: 'paid' });
      expect(await statusOf(order.id)).toBe('paid');
    } finally {
      unsubscribe();
    }

    // The same pair applies once the guard is gone, which is what says the
    // refusal was the veto and not the graph.
    expect(
      await port.applyStatus(order.id, { to: 'processing' }, caller),
    ).toEqual({ applied: true, from: 'paid', to: 'processing' });
  });

  it('reports an unknown order as not_found rather than throwing', async () => {
    const outcome = await port.applyStatus(randomUUID(), { to: 'paid' }, caller);

    expect(outcome).toMatchObject({ applied: false, reason: 'not_found', from: null });
  });

  it('answers terminality from the graph, not from a status code it knows', async () => {
    const order = await seedOrder(h.em());
    expect(await reads.isTerminal(order.id)).toBe(false);

    await port.applyStatus(order.id, { to: 'cancelled' }, caller);
    expect(await reads.isTerminal(order.id)).toBe(true);

    expect(await reads.isTerminal(randomUUID())).toBeNull();
  });
});
