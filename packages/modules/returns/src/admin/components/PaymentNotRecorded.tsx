import type { ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import { formatDateTime, formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import { paymentNotRecordedChoiceSchema, type PaymentNotRecordedChoice, type UnmatchedPayment } from '@endora-commerce/contracts';
import { ResolutionRadioGroup } from './ResolutionRadioGroup.js';

const LOWERED: ReadonlySet<string> = new Set(['amount_due_lowered']);
const NONE: ReadonlySet<string> = new Set();

/**
 * Issue #3757 — the order has no recorded payment. The operator says whether
 * nothing is paid out and the amount to pay goes down, or the money did arrive;
 * a credit is possible only with the second.
 */
export function PaymentNotRecorded({
  resolution,
  value,
  onChange,
  lowered,
  orderHref,
  missing,
  statedReceivedBy,
  unmatched,
  focusRef,
}: {
  resolution: 'refund' | 'credit';
  value: PaymentNotRecordedChoice | null;
  onChange: (choice: PaymentNotRecordedChoice) => void;
  /** What the return lowers the amount to pay by; `null` until it is worked out. */
  lowered: string | null;
  /** The order's page, for an operator who may open it. */
  orderHref: string | null;
  /** Settling was pressed without a choice. */
  missing: boolean;
  /** The other return of the order that was settled as paid for, so this one is too (issue #3765). */
  statedReceivedBy: string | null;
  /** Money a provider reported that matched no amount due (issue #3765). */
  unmatched: readonly UnmatchedPayment[];
  focusRef: Ref<HTMLInputElement>;
}): ReactNode {
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  return (
    <div className="space-y-2">
      <Alert variant="warning">
        <AlertDescription>
          {tr('detail.paymentMissing.warning')}
          {orderHref && (
            <>
              {' '}
              <Link to={orderHref} className="underline underline-offset-2">
                {tr('detail.paymentMissing.openOrder')}
              </Link>
            </>
          )}
          {unmatched.length > 0 && (
            <>
              <p className="mt-2">{tr('detail.paymentMissing.unmatched')}</p>
              <ul className="mt-1 list-disc pl-5">
                {unmatched.map((payment) => (
                  <li key={`${payment.reportedAt}-${payment.amount}`}>
                    {tr('detail.paymentMissing.unmatchedRow', {
                      amount: payment.amount === null ? payment.currency : `${payment.amount} ${payment.currency}`,
                      at: formatDateTime(payment.reportedAt, language),
                    })}
                  </li>
                ))}
              </ul>
            </>
          )}
        </AlertDescription>
      </Alert>
      <ResolutionRadioGroup<PaymentNotRecordedChoice>
        name="paymentNotRecorded"
        legend={tr('detail.paymentMissing.legend')}
        options={paymentNotRecordedChoiceSchema.options}
        value={value}
        onChange={onChange}
        label={(option) => tr(`detail.paymentMissing.${option}`)}
        hint={(option) =>
          option === 'payment_received'
            ? tr('detail.paymentMissing.payment_received.hint')
            : resolution === 'refund' && lowered !== null && !statedReceivedBy
              ? tr('detail.paymentMissing.amount_due_lowered.hint', { amount: lowered })
              : undefined
        }
        closed={resolution === 'credit' || statedReceivedBy ? LOWERED : NONE}
        closedReason={
          statedReceivedBy ? tr('detail.paymentMissing.statedReceived', { reference: statedReceivedBy }) : tr('detail.paymentMissing.onlyRefund')
        }
        required
        focusRef={focusRef}
        {...(missing ? { invalid: true, describedBy: 'paymentNotRecordedMissing' } : {})}
      />
      {missing && (
        <p id="paymentNotRecordedMissing" role="alert" className="text-sm text-destructive">
          {tr('detail.paymentMissing.choose')}
        </p>
      )}
    </div>
  );
}
