import { useId, type ReactNode } from 'react';
import { formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, DateInput, Input, Label } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { RefundUnconfirmed, SettlementPrefill, SettlementRequest } from '@endora-commerce/contracts';

/** What the operator read at the payment provider of a refund it made (issues #2903, #3342). */
export type RefundMade = NonNullable<SettlementRequest['refundMade']>;

export const NO_REFUND_MADE: RefundMade = { reference: '', date: '' };

/** The statement ready to send, or `null` while a part of it is missing. */
export function completeRefundMade(made: RefundMade): RefundMade | null {
  const reference = made.reference.trim();
  return reference && made.date ? { reference, date: made.date } : null;
}

/** The provider's reference and the day of a refund the operator states was made. */
export function RefundMadeFields({ value, onChange }: { value: RefundMade; onChange: (value: RefundMade) => void }): ReactNode {
  const tr = useTranslation('returns');
  const id = useId();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <div className="space-y-1">
        <Label htmlFor={`${id}-reference`}>{tr('detail.refundMade.reference')}</Label>
        <Input
          id={`${id}-reference`}
          value={value.reference}
          maxLength={128}
          autoComplete="off"
          required
          onChange={(e) => onChange({ ...value, reference: e.target.value })}
        />
      </div>
      <div className="space-y-1">
        <Label htmlFor={`${id}-date`}>{tr('detail.refundMade.date')}</Label>
        <DateInput id={`${id}-date`} value={value.date} required onChange={(date) => onChange({ ...value, date })} />
      </div>
    </div>
  );
}

/** Another refund of the payment is known only by an operator's word, so the amounts do not speak for this one. */
export function OtherStatedMadeWarning({ prefill }: { prefill: SettlementPrefill }): ReactNode {
  const tr = useTranslation('returns');
  if (!prefill.refundUnconfirmed?.otherStatedMade) return null;
  return (
    <Alert variant="warning">
      <AlertDescription>{tr('detail.refundUnconfirmed.otherStatedMade')}</AlertDescription>
    </Alert>
  );
}

/** Why the operator cannot state that the unconfirmed refund was not made; nothing while they can. */
export function NotMadeRefused({ prefill }: { prefill: SettlementPrefill }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  const refund = prefill.refundUnconfirmed;
  if (!refund || refund.notMade === 'allowed') return null;
  return (
    <p className="text-sm">
      {tr(`detail.refundUnconfirmed.notMade.${refund.notMade}`, {
        amount: formatMoney(refund.amount, prefill.currency, language),
        reported: formatMoney(refund.reported, prefill.currency, language),
      })}
    </p>
  );
}

/** Refunds the provider reported on other payments of the order; one of them may be this one (issue #3419). */
export function OtherPaymentsReported({ payments }: { payments: RefundUnconfirmed['reportedOnOtherPayments'] }): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  if (!payments?.length) return null;
  return (
    <p className="text-sm">
      {tr('detail.refundUnconfirmed.otherPayments', { amounts: payments.map((p) => formatMoney(p.amount, p.currency, language)).join(', ') })}
    </p>
  );
}
