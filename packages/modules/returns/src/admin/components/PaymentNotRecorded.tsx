import type { ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import { formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';
import { paymentNotRecordedChoiceSchema, type PaymentNotRecordedChoice } from '@endora-commerce/contracts';
import { ResolutionRadioGroup } from './ResolutionRadioGroup.js';

const ONLY_REFUND: ReadonlySet<string> = new Set(['amount_due_lowered']);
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
  total,
  currency,
  orderHref,
  missing,
  focusRef,
}: {
  resolution: 'refund' | 'credit';
  value: PaymentNotRecordedChoice | null;
  onChange: (choice: PaymentNotRecordedChoice) => void;
  /** What the return is settled at now. */
  total: number;
  currency: string;
  /** The order's page, for an operator who may open it. */
  orderHref: string | null;
  /** Settling was pressed without a choice. */
  missing: boolean;
  focusRef: Ref<HTMLInputElement>;
}): ReactNode {
  const tr = useTranslation('returns');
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
            : resolution === 'refund'
              ? tr('detail.paymentMissing.amount_due_lowered.hint', { amount: formatMoney(total, currency) })
              : undefined
        }
        closed={resolution === 'credit' ? ONLY_REFUND : NONE}
        closedReason={tr('detail.paymentMissing.onlyRefund')}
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
