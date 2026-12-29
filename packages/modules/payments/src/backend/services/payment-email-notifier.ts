// Feature 047 — payment_status_changed transactional email. A net-new email
// (no legacy builder): subscribes to payment.received/failed and sends the
// admin-editable template to the order's customer. Best-effort; event-bus
// dispatch isolates handler errors.

import { compareDecimals } from '@endora-commerce/contracts';
import type {
  AdminI18nTranslatePort,
  CustomerAccountReadPort,
  OrderEmailLanguagePort,
  OrderReadPort,
  TransactionalEmailSendInput,
  TransactionalEmailSender,
} from '@endora-commerce/contracts';
import {
  messageLanguageOf,
  rethrowIfModuleDisabled,
  sendOfficeEmailCopies,
  type SettingsReadPort,
} from '@endora-commerce/platform/kernel';

/** The addresses that get a copy of the payment e-mail (issue #3121). */
export const PAYMENT_STATUS_EMAIL_RECIPIENTS_SETTING = 'payments.status_email_recipients';

/**
 * Why the payment-status e-mail did — or did not — go out (issue #78).
 *
 * `notify` answered `void`, and `void` covered seven situations: no sender
 * wired, no order behind the id, no address on the customer, the three outcomes
 * `send` reports since issue #67, and anything the bare `catch` absorbed. A
 * payment was recorded and nothing anywhere said whether the customer had been
 * told.
 */
export type PaymentEmailNotSentReason =
  /** No transactional sender is wired in this composition. */
  | 'no_sender'
  /** The event named an order this process cannot load. */
  | 'order_not_found'
  /** The customer account carries no address to send to. */
  | 'no_recipient'
  /**
   * The order's payment status is not the one the e-mail would announce
   * (issue #1574): the order refused the settlement's move, so telling the
   * buyer "paid" or "failed" would contradict the order they see.
   */
  | 'payment_status_differs'
  /** The order's total is 0: nobody paid anything, so there is no payment to tell of (issue #3575). */
  | 'nothing_to_pay'
  /** The operator switched the `payment_status_changed` e-mail off. */
  | 'deactivated'
  /** No mailer is wired behind the sender. */
  | 'no_transport'
  /** No `payment_status_changed` template exists yet. */
  | 'no_definition'
  /** No mail server is configured: the message was only written to the log (issue #186). */
  | 'logged'
  /** The send raised, and the payment stays recorded. */
  | 'failed';

/** Answers about the e-mail itself, which hold for a copy of it too. */
const NOBODY_GETS_IT: ReadonlySet<PaymentEmailNotSentReason> = new Set(['deactivated', 'no_transport', 'no_definition']);

export type PaymentEmailResult = { sent: true } | { sent: false; reason: PaymentEmailNotSentReason };

/**
 * Where a send that did not happen is reported. Injectable so a test can read
 * it; defaults to `console.warn`, which is what the rest of this layer uses.
 */
export type PaymentEmailLog = (message: string, context: Record<string, unknown>) => void;

export interface PaymentEmailNotifierDeps {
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
  /** Words the status in the e-mail's language, with the order's channel's own wording (issue #3109). */
  translator: Pick<AdminI18nTranslatePort, 'translate'>;
  /** Reads who gets a copy of the e-mail (issue #3121). */
  settings: Pick<SettingsReadPort, 'get'>;
  log?: PaymentEmailLog;
}

export class PaymentEmailNotifier {
  private readonly log: PaymentEmailLog;

  constructor(private readonly deps: PaymentEmailNotifierDeps) {
    this.log = deps.log ?? ((message, context): void => console.warn(message, context));
  }

  /**
   * Public since feature 072 (T126), and `attach(eventBus)` is gone with it.
   * That method subscribed to the raw bus, which is how a payment-status
   * e-mail went out while this module was switched off; the module now
   * subscribes through `ctx.subscribe`, which stops with it.
   *
   * **Best-effort, and now audible.** The subscriber that calls this has no
   * result to inspect, so every non-sent path is written to the log as well as
   * named in the return value; a payment must not be un-recorded because the
   * notification failed.
   */
  async notify(
    orderId: string,
    status: 'paid' | 'failed',
  ): Promise<PaymentEmailResult> {
    const sender = this.deps.getTransactionalEmailSender();
    if (!sender) return this.notSent(orderId, 'no_sender');
    try {
      const order = await this.deps.orderRead.findById(orderId);
      if (!order) return this.notSent(orderId, 'order_not_found');
      // Read at send time, through the owner's port: `failed` only while the
      // order is `failed`, `paid` only while it is `paid`. The event that
      // brought us here is true about the Payment row, not necessarily about
      // the order (a late decline on an order already marked paid).
      if (order.paymentStatus !== status) return this.notSent(orderId, 'payment_status_differs');
      if (status === 'paid' && compareDecimals(order.total, 0) === 0) return this.notSent(orderId, 'nothing_to_pay');
      const customer = await this.deps.customerAccountRead.findById(
        order.placedByCustomerAccountId,
      );
      const language = await this.deps.emailLanguage.languageOf(order);
      const words = (key: string): Promise<string> =>
        this.deps.translator.translate('payments', key, messageLanguageOf(language), undefined, {
          channel: order.salesChannelId,
        });
      const statusLabel = await words(`email.paymentStatus.${status}`);
      // What the gateway reported is a code or a sentence for the shop, kept on the payment for the
      // operator. The customer reads our own words, in a template the shop saved itself too.
      const failureReason = status === 'failed' ? await words('email.paymentFailureReason') : '';
      const message = {
        code: 'payment_status_changed',
        salesChannelId: order.salesChannelId,
        language,
        messageId: `payment_status_changed:${order.id}:${status}`,
        variables: {
          order: { businessId: order.businessId },
          payment: { status, statusLabel, failureReason },
        },
        meta: { orderId: order.id, kind: 'payment_status_changed', status },
      };
      const customerEmail = customer?.email || null;
      const result = await this.toCustomer(sender, orderId, message, customerEmail);
      // The office gets its copies also when the customer has no address, or their message failed;
      // nobody gets one of an e-mail that is switched off (issue #3121).
      if (result.sent || !NOBODY_GETS_IT.has(result.reason)) {
        await sendOfficeEmailCopies({
          sender,
          settings: this.deps.settings,
          settingCode: PAYMENT_STATUS_EMAIL_RECIPIENTS_SETTING,
          message,
          customerEmail,
          notSent: (reason, error) => this.logNotSent('a copy of the payment-status e-mail was not sent', orderId, reason, error),
        });
      }
      return result;
    } catch (error) {
      // A switched-off module is a presence answer about the whole operation,
      // not a message that failed to render; absorbing it would report "sent
      // nothing" where the truthful answer is "this capability is off".
      rethrowIfModuleDisabled(error);
      // Everything else is contained: the payment is recorded and must not be
      // undone because the message did not go out. It is named, though.
      return this.notSent(orderId, 'failed', error);
    }
  }

  private async toCustomer(
    sender: TransactionalEmailSender,
    orderId: string,
    message: Omit<TransactionalEmailSendInput, 'to'>,
    to: string | null,
  ): Promise<PaymentEmailResult> {
    if (to === null) return this.notSent(orderId, 'no_recipient');
    try {
      const outcome = await sender.send({ ...message, to });
      return outcome.status === 'sent' ? { sent: true } : this.notSent(orderId, outcome.status);
    } catch (error) {
      rethrowIfModuleDisabled(error);
      return this.notSent(orderId, 'failed', error);
    }
  }

  private notSent(
    orderId: string,
    reason: PaymentEmailNotSentReason,
    error?: unknown,
  ): PaymentEmailResult {
    this.logNotSent('the payment-status e-mail was not sent', orderId, reason, error);
    return { sent: false, reason };
  }

  private logNotSent(what: string, orderId: string, reason: string, error?: unknown): void {
    this.log(`[payments] ${what}`, {
      orderId,
      reason,
      ...(error === undefined ? {} : { error: error instanceof Error ? error.message : error }),
    });
  }
}
