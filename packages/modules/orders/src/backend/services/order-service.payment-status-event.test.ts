/**
 * `specs/215-product-reviews/` T035d (review S3, ruling S2; contracts/ports-and-events.md §1d) —
 * `OrderService.transitionPaymentStatus` announces an operator's whole-order payment-status change
 * as `order.payment_status_changed.v1`, once, after `CommandBus.run` returned: the Command has no
 * after-commit step of its own, so a refused or rolled-back change, which makes `run` throw,
 * announces nothing, and a request for the status the order already has announces nothing either.
 *
 * The Command runs on the **real** `CommandBus` over an in-memory EntityManager, as in
 * `commands/order-commands.test.ts`; the commit against PostgreSQL is
 * `backend/test/integration/orders/admin-payment-status-transitions.test.ts`'s.
 */
import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { OrderPaymentStatusChangedEventV1Schema } from '@endora-commerce/contracts';
import { CommandBus } from '@endora-commerce/platform/commands';
import type { RecordAuditInput } from '@endora-commerce/platform/kernel';
import { withSystemScope, withSystemScopeActingFor } from '@endora-commerce/platform/tenancy';
import { Order } from '../entities/order.entity.js';
import { OrderService, type OrderEventBus, type OrderServiceNeighbourPorts } from './order-service.js';

const ADMIN = '00000000-0000-4000-8000-0000000215d1';

type Row = Record<string, unknown>;

class FakeEm {
  readonly orders: Row[] = [];

  async findOne(_entity: unknown, where: Row): Promise<Row | null> {
    return this.orders.find((row) => Object.entries(where).every(([k, v]) => row[k] === v)) ?? null;
  }

  async flush(): Promise<void> {}

  async transactional<T>(fn: (em: FakeEm) => Promise<T>): Promise<T> {
    return fn(this);
  }

  fork(): this {
    return this;
  }
}

function harness(paymentStatus: Order['paymentStatus'], options: { failRecord?: boolean } = {}) {
  const em = new FakeEm();
  const order = Object.assign(new Order(), {
    id: randomUUID(),
    organizationId: randomUUID(),
    placedByCustomerAccountId: randomUUID(),
    salesChannelId: randomUUID(),
    status: 'new',
    paymentStatus,
    paymentMethodSnapshot: { code: 'credit', name: 'Credit', kind: 'credit_limit' },
  });
  em.orders.push(order as unknown as Row);
  const entries: RecordAuditInput[] = [];
  const audit = {
    recordWithin: (_em: unknown, input: RecordAuditInput) => {
      entries.push(structuredClone(input));
      return input as never;
    },
    record: async () => {
      throw new Error('a Command records through recordWithin');
    },
  };
  const emit = vi.fn();
  const events = { run: async <T>(fn: () => Promise<T>) => fn(), emit };
  const commandBus = new CommandBus({ em } as never, audit as never, events as never);
  const transitionEffects = {
    record: vi.fn(async () => {
      if (options.failRecord) throw new Error('the follow-up could not be recorded');
      return 1;
    }),
    drainForOrder: vi.fn(async () => undefined),
  };
  const service = new OrderService(() => em as never, events as unknown as OrderEventBus, undefined, undefined, undefined, {
    neighbours: {} as OrderServiceNeighbourPorts,
    transitionEffects: transitionEffects as never,
    commandBus,
  });
  const announced = () =>
    emit.mock.calls.filter(([name]) => name === 'order.payment_status_changed.v1').map(([, payload]) => payload as Row);
  return { service, order, announced, entries, emit };
}

const asAdmin = <T>(fn: () => Promise<T>): Promise<T> => withSystemScopeActingFor(ADMIN, 'orders payment event test', fn);

describe('order.payment_status_changed.v1 (215 T035d)', () => {
  it('announces awaiting_payment → paid once, after the Command, as the admin', async () => {
    const h = harness('awaiting_payment');
    await asAdmin(() => h.service.transitionPaymentStatus(h.order.id, 'paid'));

    expect(h.announced()).toHaveLength(1);
    const [event] = h.announced();
    expect(event).toMatchObject({
      orderId: h.order.id,
      organizationId: h.order.organizationId,
      salesChannelId: h.order.salesChannelId,
      from: 'awaiting_payment',
      to: 'paid',
      actor: 'admin',
    });
    // The published payload exactly: ids, statuses and the actor kind — no actor id.
    expect(OrderPaymentStatusChangedEventV1Schema.parse(event)).toEqual(event);
    expect(h.entries).toHaveLength(1);
  });

  it('announces paid → refunded once', async () => {
    const h = harness('paid');
    await asAdmin(() => h.service.transitionPaymentStatus(h.order.id, 'refunded'));
    expect(h.announced()).toEqual([expect.objectContaining({ from: 'paid', to: 'refunded', actor: 'admin' })]);
  });

  it('names the system as the actor of a change made under a system scope', async () => {
    const h = harness('deferred');
    await withSystemScope('orders payment event test', () => h.service.transitionPaymentStatus(h.order.id, 'paid'));
    expect(h.announced()).toEqual([expect.objectContaining({ from: 'deferred', to: 'paid', actor: 'system' })]);
  });

  it('announces nothing for the status the order already has', async () => {
    const h = harness('paid');
    await asAdmin(() => h.service.transitionPaymentStatus(h.order.id, 'paid'));
    expect(h.announced()).toEqual([]);
    expect(h.entries).toHaveLength(0);
  });

  it('announces nothing for a refused change', async () => {
    const h = harness('awaiting_payment');
    await expect(asAdmin(() => h.service.transitionPaymentStatus(h.order.id, 'refunded'))).rejects.toMatchObject({
      statusCode: 409,
      code: 'ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED',
    });
    expect(h.announced()).toEqual([]);
  });

  it('announces nothing for a Command that rolls back', async () => {
    const h = harness('awaiting_payment', { failRecord: true });
    await expect(asAdmin(() => h.service.transitionPaymentStatus(h.order.id, 'paid'))).rejects.toThrow(
      'the follow-up could not be recorded',
    );
    expect(h.announced()).toEqual([]);
    expect(h.entries).toHaveLength(0);
  });
});
