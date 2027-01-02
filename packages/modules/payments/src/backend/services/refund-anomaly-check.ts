import { LockMode } from '@mikro-orm/core';
import { ERROR_CODES, isUuidShape, type OrderReadPort } from '@endora-commerce/contracts';
import type { CommandBus } from '@endora-commerce/platform/commands';
import { HttpError } from '@endora-commerce/platform/http';
import { checkRefundAnomaly, reasonForRecords } from '../domain/refund-anomalies.js';
import { Payment } from '../entities/payment.entity.js';
import { paymentsErrorCodes } from '../../manifest.js';
import type { RefundAnomalyNotifier } from './refund-anomaly-notifier.js';

/**
 * Issue #4036 — a member of staff compared a reported refund with the provider and marks it as
 * checked: it is no longer shown as open, and it stays on the payment. Nothing else about the payment
 * changes. Who did it, and when, is the audit entry's; it names ids and a known
 * reason, and neither an amount nor a module's own text (`specs/conventions/audit-state.md`).
 */
export class RefundAnomalyCheckService {
  constructor(
    private readonly orderRead: OrderReadPort,
    private readonly commandBus: () => CommandBus,
    private readonly notifier: Pick<RefundAnomalyNotifier, 'withdrawWithin'>,
  ) {}

  async check(orderId: string, paymentId: string, anomalyId: string, seenCount?: number): Promise<Payment> {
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
        const count = checked.anomaly.reportedCount ?? 1;
        if (seenCount !== undefined && count > seenCount) {
          throw new HttpError(
            409,
            paymentsErrorCodes.PAYMENT_REFUND_REPORTED_AGAIN,
            'This refund was reported again since it was shown; compare it once more.',
            { seen: seenCount, current: count },
          );
        }
        payment.providerDetails = checked.details;
        await em.flush();
        if (checked.open === 0) await this.notifier.withdrawWithin(em, payment.id);
        const state = { refundAnomalyId: checked.anomaly.id, reason: reasonForRecords(checked.anomaly.reason) };
        return { result: payment, before: { ...state, checked: false }, after: { ...state, checked: true } };
      },
    });
  }
}
