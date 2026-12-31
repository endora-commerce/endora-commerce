import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort, OrderReadPort } from '@endora-commerce/contracts';
import type { Payment } from '../entities/payment.entity.js';

export const SECOND_PAYMENT_BELL_KIND = 'payments.second_payment';

/** Tells the operators about a payment received for an order that had been paid already. */
export type SecondPaymentBell = (em: EntityManager, payment: Payment) => Promise<void>;

/**
 * Issue #3807 — an order is never paid twice unnoticed. The entry is written in the transaction that
 * records the payment, so there is one for each such payment, and none for a repeated report of it.
 * It is for those who may record payments; with the bell off, the order's Payment tab still says so.
 */
export function createSecondPaymentBell(deps: {
  readonly isPresent: () => boolean;
  readonly orderRead: Pick<OrderReadPort, 'findById'>;
  readonly notifications: AdminNotificationRecordPort<EntityManager>;
}): SecondPaymentBell {
  return async (em, payment) => {
    if (!deps.isPresent()) return;
    const order = (await deps.orderRead.findById(payment.orderId))?.businessId ?? payment.orderId.slice(0, 8);
    const amount = `${payment.amount} ${payment.currency}`;
    deps.notifications.recordWithin(em, {
      audience: 'all_admins',
      requiredPermission: 'payments:write',
      kind: SECOND_PAYMENT_BELL_KIND,
      subjectType: 'order',
      subjectId: payment.orderId,
      sourceModuleId: 'payments',
      title: `Order ${order}: another payment received`,
      body: `${amount} arrived although the order was already paid. One payment is to be given back to the customer.`,
      linkPath: `/orders/${payment.orderId}`,
      titleMessage: { scope: 'payments', key: 'notifications.secondPayment.title', params: { order } },
      bodyMessage: { scope: 'payments', key: 'notifications.secondPayment.body', params: { amount } },
    });
  };
}
