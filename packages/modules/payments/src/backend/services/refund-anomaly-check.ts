import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, type OrderReadPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { checkRefundAnomaly } from '../domain/refund-anomalies.js';
import { Payment } from '../entities/payment.entity.js';

/**
 * Issue #4036 — a member of staff compared a reported refund with the provider and marks it as
 * checked: it is no longer shown as open, and it stays on the payment. Nothing else about the payment
 * changes. Who did it, and when, is the audit entry's; it names ids and the reason, and no amount
 * (`specs/conventions/audit-state.md`).
 */
export class RefundAnomalyCheckService {
  constructor(
    private readonly orderRead: OrderReadPort,
    private readonly commandBus: () => CommandBus,
  ) {}

  async check(orderId: string, paymentId: string, anomalyId: string): Promise<Payment> {
    // The order is what an administrator's reach is judged by; a payment carries no Organization.
    if (!(await this.orderRead.findById(orderId))) {
      throw new HttpError(404, ERROR_CODES.ORDER_NOT_FOUND, 'Order not found.');
    }
    return this.commandBus().run<Payment>({
      action: 'payment.check_refund_anomaly',
      objectType: 'payment',
      objectId: paymentId,
      run: async ({ em }) => {
        const payment = isUuidShape(paymentId)
          ? await em.findOne(Payment, { id: paymentId, orderId }, { lockMode: LockMode.PESSIMISTIC_WRITE })
          : null;
        const checked = payment && checkRefundAnomaly(payment.providerDetails, anomalyId, new Date());
        if (!payment || !checked) {
          throw new HttpError(404, ERROR_CODES.NOT_FOUND, 'This payment keeps no such refund report.');
        }
        // Somebody else was faster: nothing to write, and nothing to record twice.
        if (!checked.changed) return { result: payment, skipAudit: true };
        payment.providerDetails = checked.details;
        await em.flush();
        const state = { refundAnomalyId: anomalyId, reason: checked.anomaly.reason };
        return { result: payment, before: { ...state, checked: false }, after: { ...state, checked: true } };
      },
    });
  }
}
