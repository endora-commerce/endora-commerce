import type { EntityManager } from '@mikro-orm/postgresql';
import type { AdminNotificationRecordPort, RefundAnomaly } from '@endora-commerce/contracts';
import { ModuleDisabledError } from '@endora-commerce/platform/kernel';
import { reasonForRecords } from '../domain/refund-anomalies.js';
import type { Payment } from '../entities/payment.entity.js';

/** What tells the staff of refund anomalies an attempt did not have before. */
export interface RefundAnomalyAnnouncer {
  announce(payment: Pick<Payment, 'id' | 'orderId'>, anomalies: readonly RefundAnomaly[]): Promise<void>;
}

const TITLE = 'A refund reported by the payment provider needs checking';
const BODY = "Compare the payment in the order with the provider's panel, then mark it as checked.";

/**
 * Issue #4036 — one bell entry per new refund anomaly, for the administrators who may see payments; it
 * opens the order's payments. Called after the payment was written: what the provider reported is kept
 * whether or not the bell takes the entry, and a webhook is never refused for it. The entry names no
 * amount and no provider text: the order does.
 */
export class RefundAnomalyNotifier implements RefundAnomalyAnnouncer {
  constructor(
    /** `null` while `admin_notifications` is off. */
    private readonly bell: () => AdminNotificationRecordPort | null,
    private readonly log: { warn(details: object, message: string): void },
  ) {}

  async announce(payment: Pick<Payment, 'id' | 'orderId'>, anomalies: readonly RefundAnomaly[]): Promise<void> {
    if (anomalies.length === 0) return;
    const bell = this.bell();
    if (bell === null) return;
    for (const anomaly of anomalies) {
      try {
        await bell.record({
          audience: 'all_admins',
          requiredPermission: 'payments:read',
          sourceModuleId: 'payments',
          kind: 'payments.refund_anomaly',
          subjectType: 'payment',
          subjectId: payment.id,
          title: TITLE,
          titleMessage: { scope: 'payments', key: 'notifications.refundAnomaly.title' },
          body: BODY,
          bodyMessage: { scope: 'payments', key: 'notifications.refundAnomaly.body' },
          linkPath: `/orders/${payment.orderId}?tab=payment`,
        });
      } catch (error) {
        this.log.warn(
          { paymentId: payment.id, orderId: payment.orderId, reason: reasonForRecords(anomaly.reason), error },
          'payments: the bell entry about a refund to check was not written; the order still shows it',
        );
      }
    }
  }

  /**
   * Nothing of this payment is left to check: its entries go, for every administrator, with the
   * caller's Command. An entry for all of them has a read mark per person and none for everyone.
   * `admin_notifications` may go off after it was looked up: the check counts, and nobody sees the
   * bell then. Anything else that fails takes the check back with it.
   */
  async withdrawWithin(em: EntityManager, paymentId: string): Promise<void> {
    try {
      await this.bell()?.removeBySubjectWithin(em, {
        subjectType: 'payment',
        subjectId: paymentId,
        sourceModuleId: 'payments',
        includeBroadcasts: true,
      });
    } catch (error) {
      if (!(error instanceof ModuleDisabledError && error.moduleId === 'admin_notifications')) throw error;
    }
  }
}
