import { useId, type ReactNode, type Ref } from 'react';
import { ApiError, formatMoney } from '@endora-commerce/admin-kit/lib';
import { Button } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { SettlementMissingCode } from '@endora-commerce/contracts';
import type { SettlementPreviewState } from './useSettlementPreview.js';

const MISSING: Record<SettlementMissingCode, string> = {
  payment_method: 'settlement.sum.missing.payment_method',
  refund_method_consent: 'settlement.sum.missing.refund_method_consent',
  deduction_reason: 'settlement.sum.missing.deduction_reason',
  payment_not_recorded: 'settlement.sum.missing.payment_not_recorded',
  nothing_done_earlier: 'settlement.sum.missing.nothing_done_earlier',
  resolution_note: 'settlement.noteRequired',
  seller_data: 'settlement.sum.missing.seller_data',
};

/**
 * Issue #3859 — what the settlement comes to, beside the button that makes it: what is given back, what
 * is withheld, and where the money goes. The figures are the server's. While they are worked out, or
 * refused, no earlier sum is shown.
 */
export function SettlementSum({
  preview,
  refusal,
  focusRef,
}: {
  preview: SettlementPreviewState;
  /** A refusal in the operator's words. */
  refusal: (error: unknown) => string;
  focusRef: Ref<HTMLElement>;
}): ReactNode {
  const { language } = useTranslationContext();
  const tr = useTranslation('returns');
  const headingId = useId();
  if (preview.status === 'none') return null;
  const { figures, status, error } = preview;
  const money = (amount: number): string => formatMoney(amount, figures!.currency, language);
  const missing = [...new Set((figures?.missing ?? []).map(({ code }) => code))].filter((code) => code in MISSING);
  return (
    <section
      ref={focusRef}
      tabIndex={-1}
      aria-labelledby={headingId}
      aria-busy={status === 'loading'}
      className="max-w-md space-y-2 border-t pt-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <h3 id={headingId} className="font-medium">
        {tr('settlement.sum.title')}
      </h3>
      {figures && (
        <dl className="space-y-1">
          <Row label={tr('settlement.sum.goods')} amount={money(figures.goods)} />
          {figures.delivery > 0 && <Row label={tr('settlement.sum.delivery')} amount={money(figures.delivery)} />}
          {figures.surcharge > 0 && <Row label={tr('settlement.sum.surcharge')} amount={money(figures.surcharge)} />}
          <Row strong label={tr(`settlement.sum.total.${figures.resolutionType}`)} amount={money(figures.total)} />
          {figures.withheld > 0 && <Row label={tr('settlement.sum.withheld')} amount={money(figures.withheld)} />}
          {figures.debtLowered > 0 && <Row label={tr('settlement.sum.debtLowered')} amount={money(figures.debtLowered)} />}
          {figures.amountDueLowered > 0 && (
            <Row label={tr('settlement.sum.amountDueLowered')} amount={money(figures.amountDueLowered)} />
          )}
          {figures.resolutionType === 'credit' ? (
            <Row strong label={tr('settlement.sum.credited')} amount={money(figures.credited)} />
          ) : (
            <Row
              strong
              label={tr(figures.paidOutBy ? `settlement.sum.paidOut.${figures.paidOutBy}` : 'settlement.sum.paidOut.nobody')}
              amount={money(figures.paidOut)}
            />
          )}
        </dl>
      )}
      <div role="status">
        {status === 'loading' && <p className="text-muted-foreground">{tr('settlement.sum.loading')}</p>}
        {status === 'unreadable' && <p>{tr('settlement.sum.unreadable')}</p>}
        {status === 'refused' && <p className="text-destructive">{refusal(error)}</p>}
        {figures && (
          <p className="sr-only">
            {tr('settlement.sum.announced', {
              total: money(figures.total),
              rest: money(figures.resolutionType === 'credit' ? figures.credited : figures.paidOut),
            })}
          </p>
        )}
        {missing.length > 0 && (
          <>
            <p>{tr('settlement.sum.missing')}</p>
            <ul className="list-disc pl-5">
              {missing.map((code) => (
                <li key={code}>{tr(MISSING[code])}</li>
              ))}
            </ul>
          </>
        )}
      </div>
      {status === 'refused' && !(error instanceof ApiError && error.status < 500) && (
        <Button type="button" size="sm" variant="outline" onClick={preview.ask}>
          {tr('settlement.sum.retry')}
        </Button>
      )}
    </section>
  );
}

function Row({ label, amount, strong = false }: { label: string; amount: string; strong?: boolean }): ReactNode {
  return (
    <div className={`flex justify-between gap-4 ${strong ? 'font-medium' : ''}`}>
      <dt>{label}</dt>
      <dd className="whitespace-nowrap tabular-nums">{amount}</dd>
    </div>
  );
}
