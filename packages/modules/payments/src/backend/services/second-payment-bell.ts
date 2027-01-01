import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort, OrderReadPort } from '@endora-commerce/contracts';
import type { Payment } from '../entities/payment.entity.js';

export const SECOND_PAYMENT_BELL_KIND = 'payments.second_payment';

/** Why a payment that has just arrived needs a person. */
export type UnexpectedPayment =
  /** Another payment of the order holds money. */
  | 'second'
  /** The order was cancelled before. */
  | 'cancellation'
  /** The order was refunded before. */
  | 'refund'
  /** An operator had marked the order as paid; the mark holds no sum. */
  | 'marked_paid';

/**
 * Issue #3807 — an order is never paid twice unnoticed. The entry is written in the transaction that
 * records the payment, so there is one for each such payment, and none for a repeated report of it.
 * It is for those who may record payments; with the bell off, the order's payment tab still says so.
 */
export interface SecondPaymentBell {
  /** The number the entry names the order by. Read before the settlement's transaction, on a connection of its own. */
  orderNumber(orderId: string): Promise<string | null>;
  ring(em: EntityManager, payment: Payment, why: UnexpectedPayment, orderNumber: string | null): void;
}

const TEXT: Record<UnexpectedPayment, { key: string; title: (order: string) => string; body: (amount: string) => string }> = {
  second: {
    key: 'notifications.secondPayment',
    title: (order) => `Order ${order}: another payment received`,
    body: (amount) => `${amount} arrived although the order was already paid. One payment is to be given back to the customer.`,
  },
  cancellation: {
    key: 'notifications.paidAfterCancellation',
    title: (order) => `Order ${order}: paid after the cancellation`,
    body: (amount) => `${amount} arrived although the order is cancelled. It is to be given back to the customer.`,
  },
  refund: {
    key: 'notifications.paidAfterRefund',
    title: (order) => `Order ${order}: paid after the refund`,
    body: (amount) => `${amount} arrived although the order was already refunded. It is to be given back to the customer.`,
  },
  marked_paid: {
    key: 'notifications.paidByHandToo',
    title: (order) => `Order ${order}: marked as paid by hand and paid through the gateway`,
    body: (amount) => `${amount} arrived although an operator had marked the order as paid. Check whether the customer paid twice.`,
  },
};

export function createSecondPaymentBell(deps: {
  readonly isPresent: () => boolean;
  readonly orderRead: Pick<OrderReadPort, 'findById'>;
  readonly notifications: AdminNotificationRecordPort<EntityManager>;
}): SecondPaymentBell {
  return {
    async orderNumber(orderId) {
      return deps.isPresent() ? ((await deps.orderRead.findById(orderId))?.businessId ?? null) : null;
    },
    ring(em, payment, why, orderNumber) {
      if (!deps.isPresent()) return;
      const order = orderNumber ?? payment.orderId.slice(0, 8);
      const amount = `${payment.amount} ${payment.currency}`;
      const text = TEXT[why];
      deps.notifications.recordWithin(em, {
        audience: 'all_admins',
        requiredPermission: 'payments:write',
        kind: SECOND_PAYMENT_BELL_KIND,
        subjectType: 'order',
        subjectId: payment.orderId,
        sourceModuleId: 'payments',
        title: text.title(order),
        body: text.body(amount),
        linkPath: `/orders/${payment.orderId}`,
        titleMessage: { scope: 'payments', key: `${text.key}.title`, params: { order } },
        bodyMessage: { scope: 'payments', key: `${text.key}.body`, params: { amount } },
      });
    },
  };
}
