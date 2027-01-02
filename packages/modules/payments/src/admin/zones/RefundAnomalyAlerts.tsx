import { useRef, useState, type ReactNode } from 'react';
import { REFUND_ANOMALY_REASONS, type RefundAnomaly } from '@endora-commerce/contracts';
import { apiClient, formatDateTime, useAuth } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, AlertTitle, Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/** What these alerts read of a payment attempt. */
export interface RefundAnomalyPayment {
  id: string;
  attemptNo: number;
  refundAnomalies: RefundAnomaly[];
}

interface RefundAnomalyAlertsProps {
  orderId: string;
  payments: readonly RefundAnomalyPayment[];
  /** The attempt as the server answers it once one of its reports was marked as checked. */
  onChecked: (payment: RefundAnomalyPayment) => void;
}

/**
 * Issue #4036 — the refunds a payment provider reported that somebody has to compare with its panel,
 * one alert each, above the payments. An alert goes once somebody marks it as checked; the report
 * stays on the payment, and the audit log says who checked it.
 *
 * The amount is shown as its exact text: 1.005 written as money would read 1.01.
 */
export function RefundAnomalyAlerts({ orderId, payments, onChecked }: RefundAnomalyAlertsProps): ReactNode {
  const t = useTranslation('payments');
  const { language } = useTranslationContext();
  const { hasPermission } = useAuth();
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [done, setDone] = useState('');
  const status = useRef<HTMLParagraphElement>(null);

  const open = payments.flatMap((payment) =>
    payment.refundAnomalies.filter((anomaly) => anomaly.checkedAt === null).map((anomaly) => ({ payment, anomaly })),
  );
  const check = async (payment: RefundAnomalyPayment, anomaly: RefundAnomaly): Promise<void> => {
    setBusy(anomaly.id);
    setFailed(null);
    setDone('');
    try {
      const answer = await apiClient.post<{ data: RefundAnomalyPayment }>(
        `/api/v1/admin/orders/${orderId}/payments/${payment.id}/refund-anomalies/${encodeURIComponent(anomaly.id)}/check`,
      );
      onChecked(answer.data);
      setDone(t('orderPayments.refundAnomaly.checked', { attempt: payment.attemptNo }));
      // The button that had the focus goes with its alert.
      status.current?.focus();
    } catch {
      setFailed(anomaly.id);
    } finally {
      setBusy(null);
    }
  };
  const reasonOf = (reason: string): string =>
    t(`orderPayments.refundAnomaly.reason.${(REFUND_ANOMALY_REASONS as readonly string[]).includes(reason) ? reason : 'other'}`);

  return (
    <>
      {/* A live region has to stand before its text does; without a report there will be none. */}
      {payments.some((payment) => payment.refundAnomalies.length > 0) ? (
        <p ref={status} role="status" tabIndex={-1} className={done ? 'mb-4 text-sm text-muted-foreground' : 'sr-only'}>
          {done}
        </p>
      ) : null}
      {open.map(({ payment, anomaly }) => (
        <Alert key={`${payment.id}-${anomaly.id}`} variant="warning" className="mb-4">
          <AlertTitle>{t('orderPayments.refundAnomaly.title', { attempt: payment.attemptNo })}</AlertTitle>
          <AlertDescription className="space-y-1">
            <p>{reasonOf(anomaly.reason)}</p>
            {anomaly.reportedRefundedAmount !== null ? (
              <p>
                {t('orderPayments.refundAnomaly.amount', {
                  amount: [anomaly.reportedRefundedAmount, anomaly.currency].filter((part) => part !== null).join(' '),
                })}
              </p>
            ) : null}
            {anomaly.externalRefundId !== null ? (
              <p className="break-all">{t('orderPayments.refundAnomaly.reference', { reference: anomaly.externalRefundId })}</p>
            ) : null}
            {anomaly.reportedAt !== null ? (
              <p>{t('orderPayments.refundAnomaly.reportedAt', { date: formatDateTime(anomaly.reportedAt, language) })}</p>
            ) : null}
            <p>{t('orderPayments.refundAnomaly.whatToDo')}</p>
            {failed === anomaly.id ? (
              <p role="alert" className="font-medium">
                {t('orderPayments.refundAnomaly.checkFailed')}
              </p>
            ) : null}
            {hasPermission('payments:write') ? (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mt-2 bg-card"
                disabled={busy !== null}
                onClick={() => void check(payment, anomaly)}
              >
                {t('orderPayments.refundAnomaly.check')}
              </Button>
            ) : null}
          </AlertDescription>
        </Alert>
      ))}
    </>
  );
}
