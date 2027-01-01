import { isOrderOverForPayment, isRestPayableOnline, unmatchedPaymentsOf, type OrderAmountDue, type PaymentAdapterRegistryPort } from '@endora-commerce/contracts';
import type { Order } from '../entities/order.entity.js';
import type { OrderRefundMarkFacts } from './order-refund-mark-service.js';

/** Issue #3886 — whether the account reading an order may pay online what a return left to pay. */
export class OrderRestPayable {
  constructor(
    private readonly deps: {
      readonly payments: OrderRefundMarkFacts['payments'];
      readonly adapters: () => PaymentAdapterRegistryPort | null;
      readonly isTerminal: (status: string) => Promise<boolean>;
    },
  ) {}

  async byCustomer(order: Order, customerAccountId: string, amountDue: OrderAmountDue): Promise<boolean> {
    // The retry belongs to the account that placed the order, and to `payments`.
    const payments = this.deps.payments();
    if (!payments || order.placedByCustomerAccountId !== customerAccountId) return false;
    const { kind, adapter } = order.paymentMethodSnapshot;
    return isRestPayableOnline({
      paymentStatus: order.paymentStatus,
      orderOver: isOrderOverForPayment(order.status, await this.deps.isTerminal(order.status)),
      hasPayer: order.payerOrganizationId != null,
      methodKind: kind,
      due: amountDue.due,
      takesAmountDue: adapter ? this.deps.adapters()?.get(adapter)?.takesAmountDue : undefined,
      hasUnmatchedPayments: unmatchedPaymentsOf(await payments.listByOrderId(order.id)).length > 0,
    });
  }
}
