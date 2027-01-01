import {
  ERROR_CODES,
  type OrderReturnContext,
  type PaymentMethodReadPort,
  type PaymentRefundRouteReadPort,
} from '@endora-commerce/contracts';
import { HttpError } from '@endora-commerce/platform/http';
import type { ReturnCase } from '../entities/return-case.entity.js';

/**
 * By which payment method a consumer withdrawal may be refunded (issue #905): the means the order
 * was paid with, unless the customer expressly agreed to another (Directive 2011/83 art. 13(1)).
 * The consent is the one given with the withdrawal in the store, or recorded by an operator with
 * its date and source. Two bank transfers are the same means, whatever methods they are set up as.
 */
export class RefundMethodConsent {
  constructor(
    private readonly deps: {
      readonly isPresent: (moduleId: string) => boolean;
      readonly methods: PaymentMethodReadPort;
      readonly routes: PaymentRefundRouteReadPort;
    },
  ) {}

  /** The methods that need no consent, or `null` where none does. */
  async methodsWithoutConsent(rc: ReturnCase, order: OrderReturnContext): Promise<string[] | null> {
    if (!needsConsent(rc)) return null;
    const own = order.paymentMethodId ? [order.paymentMethodId] : [];
    // Without either owner no refund can be settled; the form still opens.
    if (!this.deps.isPresent('payments') || !this.deps.isPresent('payment_methods')) return own;
    if ((await this.deps.routes.findByOrderId(rc.orderId!)) !== 'bank_transfer') return own;
    const transfers = (await this.deps.methods.listAll()).filter((method) => method.kind === 'bank_transfer');
    return [...new Set([...own, ...transfers.map((method) => method.id)])];
  }

  /**
   * Issue #3859 — who sends the money of a refund: the gateway the order was paid with, when it can
   * give the money back, whatever method is named for the refund; a person otherwise.
   */
  async paidOutBy(orderId: string, order: OrderReturnContext): Promise<'gateway' | 'hand'> {
    // An order bought on a credit limit goes back "the same way" too, with no gateway.
    if (order.paymentMethodKind === 'credit_limit') return 'hand';
    return (await this.deps.routes.findByOrderId(orderId)) === 'same_means' ? 'gateway' : 'hand';
  }

  /**
   * Refuses a method that does not exist, a credit limit for a consumer withdrawal from an order not
   * paid by one, and one that needs a consent nobody recorded. The order's
   * own method is accepted also after it was deleted. `paysOut`: money goes to the customer by it.
   */
  async assertAllowed(rc: ReturnCase, order: OrderReturnContext, methodId: string, paysOut: boolean): Promise<void> {
    if (methodId === order.paymentMethodId) return;
    const method = await this.deps.methods.findById(methodId);
    if (!method) {
      throw new HttpError(422, ERROR_CODES.RETURN_REFUND_METHOD_UNKNOWN, 'The payment method chosen for the refund does not exist.');
    }
    // Issue #905 — a credit limit carries no money to a consumer: their withdrawal goes back to one
    // only when the order was bought on it, whatever consent is on record.
    if (rc.consumerWithdrawal === true && method.kind === 'credit_limit' && order.paymentMethodKind !== 'credit_limit') {
      throw new HttpError(
        422,
        ERROR_CODES.RETURN_REFUND_METHOD_CREDIT_LIMIT_UNAVAILABLE,
        'A consumer withdrawal is refunded to a credit limit only when the order was paid by one. Choose another payment method.',
      );
    }
    if (!paysOut) return;
    const allowed = await this.methodsWithoutConsent(rc, order);
    if (allowed && !allowed.includes(methodId)) {
      throw new HttpError(
        422,
        ERROR_CODES.RETURN_REFUND_METHOD_CONSENT_REQUIRED,
        "A consumer withdrawal is refunded the way the order was paid unless the customer has agreed to another. Record the customer's consent first.",
      );
    }
  }
}

function needsConsent(rc: Pick<ReturnCase, 'consumerWithdrawal' | 'refundMethodConsentAt'>): boolean {
  return rc.consumerWithdrawal === true && !rc.refundMethodConsentAt;
}
