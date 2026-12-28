import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, type OrderPaymentStatusRefusalDetails, type PaymentStatus } from '@endora-commerce/contracts';
import type { Command } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { Order } from '../entities/order.entity.js';

/** The audit action of an operator taking back a *refunded* mark. */
export const ORDER_REFUND_MARK_WITHDRAW_ACTION = 'order.refund_mark_withdraw';

/**
 * `order.refund_mark_withdraw` (issue #2904) — an order marked refunded by
 * mistake is paid again.
 *
 * Decided on the **locked** row, and the payment records are read under that
 * lock: settlement takes it before it writes `refunded`, so a full refund the
 * gateway reports meanwhile is either seen here and refused, or written after
 * this Command and stands. An order already `paid` records nothing.
 *
 * It owes no follow-up: marking an order refunded gives no credit back and takes
 * none, so neither does this.
 */
export function makeOrderRefundMarkWithdrawCommand(
  deps: { readonly refundIsRecorded: (orderId: string) => Promise<boolean> },
  orderId: string,
): Command<{ readonly order: Order; readonly from: PaymentStatus }> {
  return {
    action: ORDER_REFUND_MARK_WITHDRAW_ACTION,
    objectType: 'order',
    objectId: orderId,
    run: async ({ em }) => {
      const order = await em.findOne(Order, { id: orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE, refresh: true });
      if (!order) throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
      const from = order.paymentStatus;
      if (from === 'paid') return { result: { order, from }, skipAudit: true };
      if (from !== 'refunded') throw refused('payment_not_refunded', from);
      if (await deps.refundIsRecorded(order.id)) throw refused('payment_refund_recorded', from);
      order.paymentStatus = 'paid';
      return { result: { order, from }, before: { paymentStatus: from }, after: { paymentStatus: 'paid' } };
    },
  };
}

function refused(code: OrderPaymentStatusRefusalDetails['code'], from: PaymentStatus): HttpError {
  return new HttpError(
    409,
    ERROR_CODES.ORDER_PAYMENT_STATUS_TRANSITION_NOT_ALLOWED,
    'The refunded mark of this order cannot be withdrawn.',
    { code, from, to: 'paid' } satisfies OrderPaymentStatusRefusalDetails,
  );
}
