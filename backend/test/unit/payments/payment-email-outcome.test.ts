// Issue #78 — the payment-status notifier used to throw the send outcome away.
//
// `notify` answered `void`. Four situations reached that same `void`: no sender
// wired, no order behind the id, no address on the customer, and a bare `catch`
// that absorbed everything the send raised — and, once `send` learned to report
// (issue #67), three more, because `deactivated`, `no_transport` and
// `no_definition` were dropped on the floor with the rest. The subscriber that
// calls this cannot look at a result, so the log is what carries the answer;
// the result is what a test and any future caller read.

import { describe, expect, it } from 'vitest';
import type {
  CustomerAccountReadPort,
  CustomerAccountRecord,
  OrderReadPort,
  OrderRecord,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
  TransactionalSendOutcome,
} from '@endora-commerce/contracts';
import {
  PaymentEmailNotifier,
  type PaymentEmailNotifierDeps,
} from '../../../../packages/modules/payments/src/backend/services/payment-email-notifier.js';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';

const ORDER_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const CHANNEL_ID = 'aaaaaaaa-0000-4000-8000-0000000000aa';

interface Logged {
  message: string;
  context: Record<string, unknown>;
}

class CapturingSender implements TransactionalEmailSender {
  readonly sent: TransactionalEmailSendInput[] = [];
  constructor(private readonly outcome: TransactionalSendOutcome = { status: 'sent' }) {}
  async send(input: TransactionalEmailSendInput): Promise<TransactionalSendOutcome> {
    this.sent.push(input);
    return this.outcome;
  }
}

/**
 * Feature 075 Phase C — the notifier's `EntityManager` refuses every entity but
 * `SalesChannel`.
 *
 * The order and the buyer used to come out of `em.findOne(Order, …)` and
 * `em.findOne(CustomerAccount, …)`: two of somebody else's tables, queried on
 * this module's connection, answering rows whatever state their owner was in.
 * They come from `orderReadPort` and `customerAccountReadPort` now, so the only
 * entity left is the kernel's `SalesChannel`.
 *
 * The refusal is the assertion. A stub that quietly returned `null` for a
 * foreign entity would let the read creep back and be read as "no such order".
 */
function fakeEmFactory(channel: unknown): PaymentEmailNotifierDeps['emFactory'] {
  return () =>
    ({
      async findOne(entity: { name: string }) {
        if (entity.name !== 'SalesChannel') {
          throw new Error(
            `payments queried '${entity.name}' directly — it belongs to another module, ` +
              'and its owner publishes a port for it (feature 075, FR-012).',
          );
        }
        return channel;
      },
    }) as unknown as ReturnType<PaymentEmailNotifierDeps['emFactory']>;
}

function orderReadPort(order: OrderRecord | null): OrderReadPort {
  return {
    findById: async () => order,
    findByIdForCustomer: async () => order,
    findByIds: async () => (order ? [order] : []),
    listAll: async () => (order ? [order] : []),
    listItems: async () => [],
    findIdsByBusinessIdLike: async () => [],
    salesChannelIdsForCustomer: async () => [],
    findStatusDefinition: async () => null,
    isTerminal: async () => false,
    listPurchasesOfProductForCustomer: async () => [],
  };
}

function customerAccountReadPort(customer: CustomerAccountRecord | null): CustomerAccountReadPort {
  return {
    findById: async () => customer,
    findByIds: async () => (customer ? [customer] : []),
  } as unknown as CustomerAccountReadPort;
}

function notifier(
  sender: TransactionalEmailSender | undefined,
  logged: Logged[],
  rows: {
    order?: OrderRecord | null;
    customer?: CustomerAccountRecord | null;
    channel?: unknown;
    /** The order's payment status at send time; `paid` unless a case says otherwise. */
    paymentStatus?: string;
  } = {},
): PaymentEmailNotifier {
  const order = {
    id: ORDER_ID,
    businessId: 'ORD-1',
    salesChannelId: CHANNEL_ID,
    placedByCustomerAccountId: 'customer-1',
    paymentStatus: rows.paymentStatus ?? 'paid',
  } as unknown as OrderRecord;
  const customer = {
    id: 'customer-1',
    email: 'buyer@example.com',
  } as unknown as CustomerAccountRecord;
  return new PaymentEmailNotifier({
    emFactory: fakeEmFactory(
      'channel' in rows ? rows.channel : { id: CHANNEL_ID, defaultLanguage: 'en-US' },
    ),
    orderRead: orderReadPort('order' in rows ? (rows.order ?? null) : order),
    customerAccountRead: customerAccountReadPort(
      'customer' in rows ? (rows.customer ?? null) : customer,
    ),
    getTransactionalEmailSender: () => sender,
    translator: { translate: async (...asked) => JSON.stringify(asked) },
    log: (message, context) => logged.push({ message, context }),
  });
}

describe('payments — the payment-status notifier reports what happened (#78)', () => {
  it('reports a delivered e-mail and logs nothing', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();

    await expect(notifier(sender, logged).notify(ORDER_ID, 'paid', null)).resolves.toEqual({
      sent: true,
    });
    expect(sender.sent).toHaveLength(1);
    expect(logged).toHaveLength(0);
  });

  it("words the status in the e-mail's language, with the order's channel's wording (#3109)", async () => {
    const sender = new CapturingSender();
    await notifier(sender, [], { channel: { id: CHANNEL_ID, defaultLanguage: 'pl-PL' } }).notify(ORDER_ID, 'paid', null);
    expect(sender.sent[0]!.language).toBe('pl-PL');
    expect((sender.sent[0]!.variables['payment'] as { statusLabel: string }).statusLabel).toBe(
      JSON.stringify(['payments', 'email.paymentStatus.paid', 'pl', null, { channel: CHANNEL_ID }]),
    );
  });

  it('reports the e-mail the operator switched off, instead of looking delivered', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender({ status: 'deactivated' });

    await expect(notifier(sender, logged).notify(ORDER_ID, 'paid', null)).resolves.toEqual({
      sent: false,
      reason: 'deactivated',
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: 'deactivated' });
  });

  it('reports a composition with no transport', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender({ status: 'no_transport' }), logged, { paymentStatus: 'failed' }).notify(
        ORDER_ID,
        'failed',
        'card declined',
      ),
    ).resolves.toEqual({ sent: false, reason: 'no_transport' });
    expect(logged[0]!.context).toMatchObject({ reason: 'no_transport' });
  });

  it('reports the absence of a sender rather than a silent return', async () => {
    const logged: Logged[] = [];

    await expect(notifier(undefined, logged).notify(ORDER_ID, 'paid', null)).resolves.toEqual({
      sent: false,
      reason: 'no_sender',
    });
    expect(logged).toHaveLength(1);
  });

  it('separates "no recipient" from a delivered message', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender(), logged, {
        customer: { id: 'customer-1', email: null } as unknown as CustomerAccountRecord,
      }).notify(
        ORDER_ID,
        'paid',
        null,
      ),
    ).resolves.toEqual({ sent: false, reason: 'no_recipient' });
    expect(logged[0]!.context).toMatchObject({ reason: 'no_recipient' });
  });

  it('contains a throwing send but names it in the result and the log', async () => {
    const logged: Logged[] = [];
    const throwing: TransactionalEmailSender = {
      async send(): Promise<TransactionalSendOutcome> {
        throw new Error('smtp down');
      },
    };

    await expect(notifier(throwing, logged).notify(ORDER_ID, 'paid', null)).resolves.toEqual({
      sent: false,
      reason: 'failed',
    });
    expect(String(logged[0]!.context['error'])).toContain('smtp down');
  });

  /**
   * Issue #1574 (OQ-2) — the events stay true about the Payment row, but the
   * buyer is told only what the order says. A late decline on an order an
   * operator already marked paid is refused on the order's money axis, and an
   * e-mail saying "payment failed" would contradict the order the buyer sees.
   */
  it.each([
    ['failed', 'paid'],
    ['paid', 'refunded'],
    ['paid', 'awaiting_payment'],
  ] as const)('does not announce %s while the order is %s (#1574)', async (announced, current) => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();

    await expect(
      notifier(sender, logged, { paymentStatus: current }).notify(ORDER_ID, announced, null),
    ).resolves.toEqual({ sent: false, reason: 'payment_status_differs' });
    expect(sender.sent).toHaveLength(0);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: 'payment_status_differs' });
  });

  it('announces a decline while the order is failed (#1574)', async () => {
    const sender = new CapturingSender();

    await expect(
      notifier(sender, [], { paymentStatus: 'failed' }).notify(ORDER_ID, 'failed', 'card declined'),
    ).resolves.toEqual({ sent: true });
    expect(sender.sent).toHaveLength(1);
  });

  it('lets a switched-off module through the tolerance', async () => {
    const logged: Logged[] = [];
    const disabled: TransactionalEmailSender = {
      async send(): Promise<TransactionalSendOutcome> {
        throw new ModuleDisabledError('transactional_emails');
      },
    };

    // A presence answer is about the whole operation, not this one message:
    // absorbing it would report "nothing was sent" where the truthful answer is
    // "this capability is off".
    await expect(notifier(disabled, logged).notify(ORDER_ID, 'paid', null)).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
  });
});
