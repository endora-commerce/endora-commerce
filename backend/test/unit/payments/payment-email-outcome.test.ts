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

function orderReadPort(order: OrderRecord | null): OrderReadPort {
  return {
    findById: async () => order,
    findByIdForCustomer: async () => order,
    findByIds: async () => (order ? [order] : []),
    listAll: async () => (order ? [order] : []),
    listItems: async () => [],
    listItemsForOrders: async () => [],
    findIdsByBusinessIdLike: async () => [],
    findIdsByBusinessId: async () => [],
    salesChannelIdsForCustomer: async () => [],
    findStatusDefinition: async () => null,
    listStatusDefinitions: async () => [],
    isTerminal: async () => false,
    listPurchasesOfProductForCustomer: async () => [],
    listSentLines: async () => [],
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
    /** What `orders` answers for the order's e-mails. */
    language?: string;
    /** The order's payment status at send time; `paid` unless a case says otherwise. */
    paymentStatus?: string;
    total?: string;
    /** `payments.status_email_recipients`. */
    recipients?: string[];
  } = {},
): PaymentEmailNotifier {
  const order = {
    id: ORDER_ID,
    businessId: 'ORD-1',
    salesChannelId: CHANNEL_ID,
    placedByCustomerAccountId: 'customer-1',
    paymentStatus: rows.paymentStatus ?? 'paid',
    total: rows.total ?? '10.00',
  } as unknown as OrderRecord;
  const customer = {
    id: 'customer-1',
    email: 'buyer@example.com',
  } as unknown as CustomerAccountRecord;
  return new PaymentEmailNotifier({
    orderRead: orderReadPort('order' in rows ? (rows.order ?? null) : order),
    emailLanguage: { languageOf: async () => rows.language ?? 'en-US' },
    customerAccountRead: customerAccountReadPort(
      'customer' in rows ? (rows.customer ?? null) : customer,
    ),
    getTransactionalEmailSender: () => sender,
    settings: { get: (async () => rows.recipients ?? []) as never },
    translator: { translate: async (...asked) => JSON.stringify(asked) },
    log: (message, context) => logged.push({ message, context }),
  });
}

describe('payments — the payment-status notifier reports what happened (#78)', () => {
  it('reports a delivered e-mail and logs nothing', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();

    await expect(notifier(sender, logged).notify(ORDER_ID, 'paid')).resolves.toEqual({
      sent: true,
    });
    expect(sender.sent).toHaveLength(1);
    expect(logged).toHaveLength(0);
  });

  it("words the status in the e-mail's language, with the order's channel's wording (#3109)", async () => {
    const sender = new CapturingSender();
    await notifier(sender, [], { language: 'pl-PL' }).notify(ORDER_ID, 'paid');
    expect(sender.sent[0]!.language).toBe('pl-PL');
    expect((sender.sent[0]!.variables['payment'] as { statusLabel: string }).statusLabel).toBe(
      JSON.stringify(['payments', 'email.paymentStatus.paid', 'pl', null, { channel: CHANNEL_ID }]),
    );
  });

  it('reports the e-mail the operator switched off, instead of looking delivered', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender({ status: 'deactivated' });

    await expect(notifier(sender, logged).notify(ORDER_ID, 'paid')).resolves.toEqual({
      sent: false,
      reason: 'deactivated',
    });
    expect(logged).toHaveLength(1);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: 'deactivated' });
  });

  it('tells nobody of a payment for an order with nothing to pay (#3575)', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();
    await expect(notifier(sender, logged, { total: '0.00' }).notify(ORDER_ID, 'paid')).resolves.toEqual({
      sent: false,
      reason: 'nothing_to_pay',
    });
    expect(sender.sent).toHaveLength(0);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: 'nothing_to_pay' });
  });

  it('reports a composition with no transport', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender({ status: 'no_transport' }), logged, { paymentStatus: 'failed' }).notify(
        ORDER_ID,
        'failed',
      ),
    ).resolves.toEqual({ sent: false, reason: 'no_transport' });
    expect(logged[0]!.context).toMatchObject({ reason: 'no_transport' });
  });

  it('reports the absence of a sender rather than a silent return', async () => {
    const logged: Logged[] = [];

    await expect(notifier(undefined, logged).notify(ORDER_ID, 'paid')).resolves.toEqual({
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

    await expect(notifier(throwing, logged).notify(ORDER_ID, 'paid')).resolves.toEqual({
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
      notifier(sender, logged, { paymentStatus: current }).notify(ORDER_ID, announced),
    ).resolves.toEqual({ sent: false, reason: 'payment_status_differs' });
    expect(sender.sent).toHaveLength(0);
    expect(logged[0]!.context).toMatchObject({ orderId: ORDER_ID, reason: 'payment_status_differs' });
  });

  it('announces a decline while the order is failed (#1574)', async () => {
    const sender = new CapturingSender();

    await expect(
      notifier(sender, [], { paymentStatus: 'failed' }).notify(ORDER_ID, 'failed'),
    ).resolves.toEqual({ sent: true });
    expect(sender.sent).toHaveLength(1);
  });

  it("tells the customer of a decline in the shop's own words, in the e-mail's language", async () => {
    const sender = new CapturingSender();
    await notifier(sender, [], { paymentStatus: 'failed', language: 'pl-PL' }).notify(ORDER_ID, 'failed');
    expect((sender.sent[0]!.variables['payment'] as { failureReason: string }).failureReason).toBe(
      JSON.stringify(['payments', 'email.paymentFailureReason', 'pl', null, { channel: CHANNEL_ID }]),
    );
    await notifier(sender, []).notify(ORDER_ID, 'paid');
    expect((sender.sent[1]!.variables['payment'] as { failureReason: string }).failureReason).toBe('');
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
    await expect(notifier(disabled, logged).notify(ORDER_ID, 'paid')).rejects.toBeInstanceOf(
      ModuleDisabledError,
    );
  });
});

describe('payments — the copies of the payment e-mail (#3121)', () => {
  const OFFICE = ['office@shop.example'];
  const to = (sender: CapturingSender) => sender.sent.map((message) => message.to);

  it('go to the listed addresses after the customer, with the same content', async () => {
    const sender = new CapturingSender();
    await expect(notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, 'paid')).resolves.toEqual({ sent: true });
    expect(to(sender)).toEqual(['buyer@example.com', 'office@shop.example']);
    expect(sender.sent[1]!.variables).toEqual(sender.sent[0]!.variables);
    expect(sender.sent[1]!.language).toBe(sender.sent[0]!.language);
  });

  it('go out also when the customer has no address, or their own message fails', async () => {
    const none = new CapturingSender();
    await expect(notifier(none, [], { recipients: OFFICE, customer: null }).notify(ORDER_ID, 'paid')).resolves.toEqual({
      sent: false,
      reason: 'no_recipient',
    });
    expect(to(none)).toEqual(OFFICE);

    const refused: string[] = [];
    const sender: TransactionalEmailSender = {
      send: async (input) => {
        refused.push(input.to);
        if (input.to === 'buyer@example.com') throw new Error('refused');
        return { status: 'sent' };
      },
    };
    await expect(notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, 'paid')).resolves.toEqual({
      sent: false,
      reason: 'failed',
    });
    expect(refused).toEqual(['buyer@example.com', 'office@shop.example']);
  });

  it('go to nobody when the e-mail is switched off', async () => {
    const sender = new CapturingSender({ status: 'deactivated' });
    await notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, 'paid');
    expect(to(sender)).toEqual(['buyer@example.com']);
  });

  it("sends no copy when the order's payment status differs", async () => {
    const sender = new CapturingSender();
    await notifier(sender, [], { recipients: OFFICE, paymentStatus: 'failed' }).notify(ORDER_ID, 'paid');
    expect(sender.sent).toEqual([]);
  });
});
