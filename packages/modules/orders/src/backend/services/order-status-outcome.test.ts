import { describe, expect, it, vi } from 'vitest';
import { buildDefaultGraph } from '../domain/order-status-graph.js';
import { applyStatusAsOutcome, type OrderStatusOutcomeDeps } from './order-status-outcome.js';

/**
 * Issue #3976 — the internal note a refused automatic move leaves is written
 * after the money has been recorded (the payment commits before
 * `applyStatus` runs). A note that cannot be written must therefore never turn
 * into an exception: out of the port it would reach the payment or shipment
 * handler, and from there a provider's webhook retry — which would repeat a
 * settlement to write a comment.
 */
const ORDER_ID = '00000000-0000-4000-8000-0000000000aa';

function deps(transactional: () => Promise<unknown>, warn = vi.fn()): OrderStatusOutcomeDeps {
  const order = {
    id: ORDER_ID,
    status: 'new',
    paymentMethodSnapshot: { code: 'transfer', name: 'Bank transfer', kind: 'bank_transfer' },
    deliveryMethodSnapshot: { code: 'courier', name: 'Courier', cost: 0 },
  };
  return {
    emFactory: () => ({ findOne: async () => order, transactional }) as never,
    transitions: () => ({ apply: vi.fn() }) as never,
    graph: () => ({ loadGraph: async () => buildDefaultGraph(), reloadGraph: async () => buildDefaultGraph() }),
    log: { warn },
  };
}

const input = (source: string | undefined) => ({
  orderId: ORDER_ID,
  to: 'no_such_status',
  actor: { kind: 'system' as const },
  reason: null,
  caller: source === undefined ? {} : { source },
});

describe('applyStatusAsOutcome — the note of a refused automatic move (#3976)', () => {
  it('answers the refusal and logs, when the note cannot be written', async () => {
    const warn = vi.fn();
    const outcome = await applyStatusAsOutcome(
      deps(async () => {
        throw new Error('the database went away');
      }, warn),
      input('payment'),
    );
    expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status', from: 'new' });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('does not try to write a note for a caller that is not automatic', async () => {
    const transactional = vi.fn(async () => undefined);
    const outcome = await applyStatusAsOutcome(deps(transactional), input(undefined));
    expect(outcome).toMatchObject({ applied: false, reason: 'unknown_status' });
    expect(transactional).not.toHaveBeenCalled();
  });
});
