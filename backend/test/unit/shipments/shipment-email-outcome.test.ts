// Issue #78 — the shipment-created notifier used to throw the send outcome away.
//
// `notify` answered `void`, and so a parcel whose customer was never told read
// exactly like one whose customer was. The subscriber that calls this has no
// result to inspect, so the log carries the answer for the operator and the
// return value carries it for a caller and for this test.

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
  ShipmentEmailNotifier,
} from '../../../../packages/modules/shipments/src/backend/services/shipment-email-notifier.js';
import { ModuleDisabledError } from '../../../src/kernel/lifecycle/plugin-helpers.js';

const ORDER_ID = 'bbbbbbbb-0000-4000-8000-000000000001';
const SHIPMENT_ID = 'bbbbbbbb-0000-4000-8000-000000000002';
const CHANNEL_ID = 'bbbbbbbb-0000-4000-8000-0000000000aa';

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
    /** `shipments.created_email_recipients`. */
    recipients?: string[];
  } = {},
): ShipmentEmailNotifier {
  const order = {
    id: ORDER_ID,
    businessId: 'ORD-2',
    salesChannelId: CHANNEL_ID,
    placedByCustomerAccountId: 'customer-1',
  } as unknown as OrderRecord;
  const customer = { id: 'customer-1', email: 'buyer@example.com' } as unknown as CustomerAccountRecord;
  return new ShipmentEmailNotifier({
    emailLanguage: { languageOf: async () => 'en-US' },
    orderRead: orderReadPort('order' in rows ? (rows.order ?? null) : order),
    customerAccountRead: customerAccountReadPort(
      'customer' in rows ? (rows.customer ?? null) : customer,
    ),
    getTransactionalEmailSender: () => sender,
    settings: { get: (async () => rows.recipients ?? []) as never },
    log: (message, context) => logged.push({ message, context }),
  });
}

describe('shipments — the shipment-created notifier reports what happened (#78)', () => {
  it('reports a delivered e-mail and logs nothing', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();

    await expect(notifier(sender, logged).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({
      sent: true,
    });
    expect(sender.sent).toHaveLength(1);
    expect(logged).toHaveLength(0);
  });

  /**
   * Issue #250 — the send that must not happen. A `pending_manual` shipment is
   * one no carrier was ever asked for, so "your order has shipped" would name
   * a parcel nobody is carrying. The sender is a working one here on purpose:
   * the refusal has to come from the shipment's state, not from the plumbing
   * being absent, or the test would pass for the wrong reason.
   */
  it('sends nothing for a shipment no carrier was asked for, and says which reason it was', async () => {
    const logged: Logged[] = [];
    const sender = new CapturingSender();

    await expect(
      notifier(sender, logged).notify(ORDER_ID, SHIPMENT_ID, 'pending_manual'),
    ).resolves.toEqual({ sent: false, reason: 'carrier_not_contacted' });
    expect(sender.sent).toHaveLength(0);
    expect(logged[0]!.context).toMatchObject({
      orderId: ORDER_ID,
      shipmentId: SHIPMENT_ID,
      reason: 'carrier_not_contacted',
    });
  });

  it('reports the e-mail the operator switched off', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender({ status: 'deactivated' }), logged).notify(ORDER_ID, SHIPMENT_ID, 'pending'),
    ).resolves.toEqual({ sent: false, reason: 'deactivated' });
    expect(logged[0]!.context).toMatchObject({
      orderId: ORDER_ID,
      shipmentId: SHIPMENT_ID,
      reason: 'deactivated',
    });
  });

  it('reports a composition with no transport', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender({ status: 'no_transport' }), logged).notify(
        ORDER_ID,
        SHIPMENT_ID,
        'pending',
      ),
    ).resolves.toEqual({ sent: false, reason: 'no_transport' });
    expect(logged).toHaveLength(1);
  });

  it('reports the absence of a sender rather than a silent return', async () => {
    const logged: Logged[] = [];

    await expect(notifier(undefined, logged).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({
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
      }).notify(ORDER_ID, SHIPMENT_ID, 'pending'),
    ).resolves.toEqual({ sent: false, reason: 'no_recipient' });
  });

  it('reports an order the read port cannot find', async () => {
    const logged: Logged[] = [];

    await expect(
      notifier(new CapturingSender(), logged, { order: null }).notify(ORDER_ID, SHIPMENT_ID, 'pending'),
    ).resolves.toEqual({ sent: false, reason: 'order_not_found' });
  });

  it('lets a switched-off order module refuse rather than reading its table', async () => {
    const logged: Logged[] = [];
    const refusing: OrderReadPort = {
      findById: async () => {
        throw new ModuleDisabledError('orders');
      },
      findByIdForCustomer: async () => {
        throw new ModuleDisabledError('orders');
      },
      findByIds: async () => [],
      listAll: async () => [],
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

    const subject = new ShipmentEmailNotifier({
      emailLanguage: { languageOf: async () => 'en-US' },
      orderRead: refusing,
      customerAccountRead: customerAccountReadPort(null),
      getTransactionalEmailSender: () => new CapturingSender(),
      settings: { get: (async () => []) as never },
      log: (message, context) => logged.push({ message, context }),
    });

    await expect(subject.notify(ORDER_ID, SHIPMENT_ID, 'pending')).rejects.toBeInstanceOf(ModuleDisabledError);
    // Not logged as `failed`: a capability that is off is not a send that broke.
    expect(logged).toHaveLength(0);
  });

  it('contains a throwing send but names it in the result and the log', async () => {
    const logged: Logged[] = [];
    const throwing: TransactionalEmailSender = {
      async send(): Promise<TransactionalSendOutcome> {
        throw new Error('smtp down');
      },
    };

    await expect(notifier(throwing, logged).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({
      sent: false,
      reason: 'failed',
    });
    expect(String(logged[0]!.context['error'])).toContain('smtp down');
  });

  it('lets a switched-off module through the tolerance', async () => {
    const logged: Logged[] = [];
    const disabled: TransactionalEmailSender = {
      async send(): Promise<TransactionalSendOutcome> {
        throw new ModuleDisabledError('transactional_emails');
      },
    };

    await expect(
      notifier(disabled, logged).notify(ORDER_ID, SHIPMENT_ID, 'pending'),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});

describe('shipments — the copies of the shipment e-mail (#3121)', () => {
  const OFFICE = ['office@shop.example'];
  const to = (sender: CapturingSender) => sender.sent.map((message) => message.to);

  it('go to the listed addresses after the customer, with the same content', async () => {
    const sender = new CapturingSender();
    await expect(notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({ sent: true });
    expect(to(sender)).toEqual(['buyer@example.com', 'office@shop.example']);
    expect(sender.sent[1]!.variables).toEqual(sender.sent[0]!.variables);
    expect(sender.sent[1]!.language).toBe(sender.sent[0]!.language);
  });

  it('go out also when the customer has no address, or their own message fails', async () => {
    const none = new CapturingSender();
    await expect(notifier(none, [], { recipients: OFFICE, customer: null }).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({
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
    await expect(notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, SHIPMENT_ID, 'pending')).resolves.toEqual({
      sent: false,
      reason: 'failed',
    });
    expect(refused).toEqual(['buyer@example.com', 'office@shop.example']);
  });

  it('go to nobody when the e-mail is switched off', async () => {
    const sender = new CapturingSender({ status: 'deactivated' });
    await notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, SHIPMENT_ID, 'pending');
    expect(to(sender)).toEqual(['buyer@example.com']);
  });

  it('sends no copy of a shipment no carrier was asked for', async () => {
    const sender = new CapturingSender();
    await notifier(sender, [], { recipients: OFFICE }).notify(ORDER_ID, SHIPMENT_ID, 'pending_manual');
    expect(sender.sent).toEqual([]);
  });
});
