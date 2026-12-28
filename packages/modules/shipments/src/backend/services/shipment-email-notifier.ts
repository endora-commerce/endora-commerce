// Feature 047 — shipment_created transactional email. A net-new email: subscribes
// to shipment.created.v1 and sends the admin-editable template to the order's
// customer. Best-effort; event-bus dispatch isolates handler errors.

import type {
  CustomerAccountReadPort,
  OrderEmailLanguagePort,
  OrderReadPort,
  ShipmentStatus,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import {
  rethrowIfModuleDisabled,
  sendOfficeEmailCopies,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';

/** The addresses that get a copy of the shipment e-mail (issue #3121). */
export const SHIPMENT_CREATED_EMAIL_RECIPIENTS_SETTING = 'shipments.created_email_recipients';

/**
 * Why the shipment-created e-mail did — or did not — go out (issue #78).
 *
 * `notify` answered `void`, so a parcel whose customer was never told read
 * exactly like one whose customer was: no sender wired, no order behind the id,
 * no address on the customer, the three outcomes `send` reports since issue
 * #67, and anything the bare `catch` absorbed all produced that same `void`.
 */
export type ShipmentEmailNotSentReason =
  /**
   * The shipment opened `pending_manual`: no carrier was asked for it, so
   * there is no carrier, no label and no tracking number to tell the customer
   * about (issue #250). Telling a buyer their order has shipped when nothing
   * has been handed to anyone is worse than telling them nothing, and it is
   * not recoverable — the correcting message is one nobody sends.
   */
  | 'carrier_not_contacted'
  /** No transactional sender is wired in this composition. */
  | 'no_sender'
  /** The event named an order this process cannot load. */
  | 'order_not_found'
  /** The customer account carries no address to send to. */
  | 'no_recipient'
  /** The operator switched the `shipment_created` e-mail off. */
  | 'deactivated'
  /** No mailer is wired behind the sender. */
  | 'no_transport'
  /** No `shipment_created` template exists yet. */
  | 'no_definition'
  /** No mail server is configured: the message was only written to the log (issue #186). */
  | 'logged'
  /** The send raised, and the shipment stays created. */
  | 'failed';

/** Answers about the e-mail itself, which hold for a copy of it too. */
const NOBODY_GETS_IT: ReadonlySet<ShipmentEmailNotSentReason> = new Set(['deactivated', 'no_transport', 'no_definition']);

export type ShipmentEmailResult =
  | { sent: true }
  | { sent: false; reason: ShipmentEmailNotSentReason };

/**
 * Where a send that did not happen is reported. Injectable so a test can read
 * it; defaults to `console.warn`, which is what the rest of this layer uses.
 */
export type ShipmentEmailLog = (message: string, context: Record<string, unknown>) => void;

export interface ShipmentEmailNotifierDeps {
  /**
   * Feature 075 Phase C — the order and its buyer come from the ports their
   * owners publish, not from `Order` and `CustomerAccount`. Both fail closed
   * when their owner is off, and that is the right answer for a notification:
   * an e-mail addressed from data the platform will not read is worse than no
   * e-mail. `notify`'s `catch` re-throws `ModuleDisabledError` first, so the
   * refusal reaches the subscriber rather than being logged as `failed`.
   */
  orderRead: OrderReadPort;
  /** The language of the order's confirmation (issue #3109). */
  emailLanguage: OrderEmailLanguagePort;
  customerAccountRead: CustomerAccountReadPort;
  getTransactionalEmailSender: () => TransactionalEmailSender | undefined;
  /** Reads who gets a copy of the e-mail (issue #3121). */
  settings: Pick<SettingsReadPort, 'get'>;
  log?: ShipmentEmailLog;
}

export class ShipmentEmailNotifier {
  private readonly log: ShipmentEmailLog;

  constructor(private readonly deps: ShipmentEmailNotifierDeps) {
    this.log = deps.log ?? ((message, context): void => console.warn(message, context));
  }

  /**
   * Public since feature 072 (T124), and `attach(eventBus)` is gone with it.
   * That method subscribed to the raw bus, which is how a shipment-created
   * e-mail went out while this module was switched off; the module now
   * subscribes through `ctx.subscribe`, which stops with it.
   *
   * **Best-effort, and now audible.** The subscriber that calls this has no
   * result to inspect, so every non-sent path is written to the log as well as
   * named in the return value; a shipment must not be un-created because the
   * notification failed.
   */
  async notify(
    orderId: string,
    shipmentId: string,
    status: ShipmentStatus,
  ): Promise<ShipmentEmailResult> {
    // First, and before any plumbing is consulted: this is a decision about the
    // shipment, not about the mail. A `pending_manual` row is one no carrier
    // was ever asked for, so "your order has shipped" would be false.
    if (status === 'pending_manual') {
      return this.notSent(orderId, shipmentId, 'carrier_not_contacted');
    }
    const sender = this.deps.getTransactionalEmailSender();
    if (!sender) return this.notSent(orderId, shipmentId, 'no_sender');
    try {
      const order = await this.deps.orderRead.findById(orderId);
      if (!order) return this.notSent(orderId, shipmentId, 'order_not_found');
      const customer = await this.deps.customerAccountRead.findById(
        order.placedByCustomerAccountId,
      );
      const message = {
        code: 'shipment_created',
        salesChannelId: order.salesChannelId,
        language: await this.deps.emailLanguage.languageOf(order),
        messageId: `shipment_created:${shipmentId}`,
        variables: { order: { businessId: order.businessId } },
        meta: { orderId: order.id, shipmentId, kind: 'shipment_created' },
      };
      const customerEmail = customer?.email || null;
      const result = await this.toCustomer(sender, orderId, shipmentId, message, customerEmail);
      // The office gets its copies also when the customer has no address, or their message failed;
      // nobody gets one of an e-mail that is switched off (issue #3121).
      if (result.sent || !NOBODY_GETS_IT.has(result.reason)) {
        await sendOfficeEmailCopies({
          sender,
          settings: this.deps.settings,
          settingCode: SHIPMENT_CREATED_EMAIL_RECIPIENTS_SETTING,
          message,
          customerEmail,
          notSent: (reason, error) =>
            this.logNotSent('a copy of the shipment-created e-mail was not sent', orderId, shipmentId, reason, error),
        });
      }
      return result;
    } catch (error) {
      // A switched-off module is a presence answer about the whole operation,
      // not a message that failed to render; absorbing it would report "sent
      // nothing" where the truthful answer is "this capability is off".
      rethrowIfModuleDisabled(error);
      // Everything else is contained: the shipment exists and must not be
      // undone because the message did not go out. It is named, though.
      return this.notSent(orderId, shipmentId, 'failed', error);
    }
  }

  private async toCustomer(
    sender: TransactionalEmailSender,
    orderId: string,
    shipmentId: string,
    message: Omit<TransactionalEmailSendInput, 'to'>,
    to: string | null,
  ): Promise<ShipmentEmailResult> {
    if (to === null) return this.notSent(orderId, shipmentId, 'no_recipient');
    try {
      const outcome = await sender.send({ ...message, to });
      return outcome.status === 'sent' ? { sent: true } : this.notSent(orderId, shipmentId, outcome.status);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return this.notSent(orderId, shipmentId, 'failed', error);
    }
  }

  private notSent(
    orderId: string,
    shipmentId: string,
    reason: ShipmentEmailNotSentReason,
    error?: unknown,
  ): ShipmentEmailResult {
    this.logNotSent('the shipment-created e-mail was not sent', orderId, shipmentId, reason, error);
    return { sent: false, reason };
  }

  private logNotSent(what: string, orderId: string, shipmentId: string, reason: string, error?: unknown): void {
    this.log(`[shipments] ${what}`, {
      orderId,
      shipmentId,
      reason,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : error }),
    });
  }
}
