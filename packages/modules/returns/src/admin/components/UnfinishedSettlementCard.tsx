import { useState, type ReactNode } from 'react';
import { ApiError, formatDateTime, formatMoney } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { SettlementDecisionView, SettlementPrefill, SettlementResult, SettlementRequest } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { StatementForm } from './ClosedCaseRefundCard.js';
import { FinishWithoutCorrection } from './CorrectionReplacement.js';
import { NO_REFUND_MADE, NotMadeRefused, OtherPaymentsReported, OtherStatedMadeWarning, RefundMadeFields, completeRefundMade, type RefundMade } from './RefundStatements.js';

/** Takes the focus when the operator comes back to it from the form. */
export const UNFINISHED_SETTLEMENT_CARD_ID = 'unfinished-settlement';

/**
 * A settlement that was started and not finished (issue #2903). What it
 * decided is shown, not offered for change — the money may have moved and its
 * documents may be issued — and the one action sends it back as it was
 * decided, which finishes the case without paying a second time.
 */
export function UnfinishedSettlementCard({
  caseId,
  prefill,
  decision,
  methodLabel,
  onFinished,
  onFailed,
  onRefundNotMade,
  onSettleAnew,
  onTakenBack,
  onReread,
}: {
  caseId: string;
  prefill: SettlementPrefill;
  decision: SettlementDecisionView;
  /** A payment method's name; its id when the list does not hold it. */
  methodLabel: (id: string) => string;
  onFinished: (settled: SettlementResult) => Promise<void>;
  /** The attempt was refused, which can have taken the started settlement back. */
  onFailed: (message: string, err: unknown) => Promise<void>;
  /** The operator states that the unconfirmed refund was not made: the case is settled anew. */
  onRefundNotMade: () => void;
  /** Issue #3757 — it pays nothing out, so the case can be settled with other choices. */
  onSettleAnew: () => void;
  /** The settlement was taken back with that statement, and the case stays open (issue #3342). */
  onTakenBack: () => Promise<void>;
  /** Taking it back was refused, so what is known has moved. */
  onReread: (message: string) => Promise<void>;
}): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** What the operator states of a refund that was made; `null` until they open the form. */
  const [made, setMade] = useState<RefundMade | null>(null);
  const [takingBack, setTakingBack] = useState(false);
  const money = (amount: number): string => formatMoney(amount, prefill.currency, language);
  const productOf = new Map(prefill.items.map((it) => [it.returnCaseItemId, it.productName]));

  const finish = async (statements: Pick<SettlementRequest, 'refundMade' | 'withoutCorrectiveInvoice'> = {}): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const settled = await returnsClient.settle(caseId, {
        resolutionType: decision.resolutionType,
        lines: decision.items.map((it) => ({
          returnCaseItemId: it.returnCaseItemId,
          approvedRefundAmount: it.approvedRefundAmount,
          ...(it.deduction ? { deductionKind: it.deduction.kind } : {}),
        })),
        ...(decision.refundPaymentMethodId ? { refundPaymentMethodId: decision.refundPaymentMethodId } : {}),
        deliveryRefundAmount: decision.deliveryRefundAmount,
        surchargeRefundAmount: decision.surchargeRefundAmount,
        createCorrectiveInvoice: decision.createCorrectiveInvoice,
        ...statements,
      });
      await onFinished(settled);
    } catch (err) {
      const message = err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed');
      setError(message);
      await onFailed(message, err);
    } finally {
      setBusy(false);
    }
  };

  const finishAsMade = (): void => {
    const complete = made && completeRefundMade(made);
    if (complete) void finish({ refundMade: complete });
    else setError(tr('detail.refundMade.missing'));
  };

  const charges = [
    ['returns.detail.settlement.charge.delivery', decision.deliveryRefundAmount],
    ['returns.detail.settlement.charge.surcharge', decision.surchargeRefundAmount],
  ] as const;

  return (
    <Card id={UNFINISHED_SETTLEMENT_CARD_ID} tabIndex={-1} className="focus:outline-none">
      <CardHeader>
        <CardTitle>{t('returns.detail.settlement.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Alert variant="warning">
          <AlertDescription>{
              // Issue #3757 — no money is to move, so none went out.
              decision.lowersAmountDue
                ? tr('detail.paymentMissing.unfinished')
                : tr(`detail.unfinishedSettlement.${decision.moneyState}.${decision.resolutionType}`)
            }</AlertDescription>
        </Alert>
        <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-sm">
          <dt className="text-muted-foreground">{tr('detail.unfinishedSettlement.decidedAt')}</dt>
          <dd>{formatDateTime(decision.decidedAt, language)}</dd>
          <dt className="text-muted-foreground">{t('returns.detail.settlement.resolution')}</dt>
          <dd>{t(`returns.detail.resolution.${decision.resolutionType}`)}</dd>
          {decision.refundPaymentMethodId && (
            <>
              <dt className="text-muted-foreground">{t('returns.detail.settlement.paymentMethodId')}</dt>
              <dd className="break-all">{methodLabel(decision.refundPaymentMethodId)}</dd>
            </>
          )}
          {charges.map(([label, amount]) =>
            amount > 0 ? (
              <div key={label} className="contents">
                <dt className="text-muted-foreground">{t(label)}</dt>
                <dd className="tabular-nums">{money(amount)}</dd>
              </div>
            ) : null,
          )}
          <dt className="text-muted-foreground">{tr('detail.unfinishedSettlement.total')}</dt>
          <dd className="font-medium tabular-nums">{money(decision.totalRefundAmount)}</dd>
          {decision.lowersAmountDue && (
            <>
              <dt className="text-muted-foreground">{tr('detail.paymentMissing.label')}</dt>
              <dd>
                <span className="tabular-nums">{money(decision.totalRefundAmount)}</span>
                <p className="text-xs text-muted-foreground">{tr('detail.paymentMissing.done')}</p>
              </dd>
            </>
          )}
          {decision.creditDebt && (
            <>
              <dt className="text-muted-foreground">{tr('detail.creditDebt.label')}</dt>
              <dd>
                {tr(`detail.creditDebt.done.${decision.resolutionType}`, {
                  lowered: money(decision.creditDebt.lowered),
                  rest: money(decision.creditDebt.rest),
                })}
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">{t('returns.detail.correctiveInvoice.title')}</dt>
          <dd>{tr(`detail.unfinishedSettlement.correction.${decision.createCorrectiveInvoice ? 'yes' : 'no'}`)}</dd>
        </dl>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('returns.detail.col.product')}</TableHead>
              <TableHead className="text-right">{t('returns.detail.col.approved')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {decision.items.map((it) => (
              <TableRow key={it.returnCaseItemId}>
                <TableCell>
                  {productOf.get(it.returnCaseItemId) ?? it.returnCaseItemId}
                  {it.deduction && (
                    <p className="text-xs text-muted-foreground">
                      {tr(`detail.deduction.${it.deduction.kind}`, {
                        amount: money(it.deduction.amount),
                        reason: it.deduction.reason ?? '—',
                      })}
                    </p>
                  )}
                </TableCell>
                <TableCell className="text-right tabular-nums">{money(it.approvedRefundAmount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        <p className="text-xs text-muted-foreground">{tr('detail.unfinishedSettlement.blocks')}</p>
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
        <Button size="sm" disabled={busy} aria-busy={busy} onClick={() => void finish()}>
          {tr('detail.unfinishedSettlement.finish')}
        </Button>
        {decision.lowersAmountDue && (
          <div className="space-y-2 border-t pt-3">
            <p id="settleAnewHint" className="text-sm">{tr('detail.paymentMissing.anew.hint')}</p>
            <Button size="sm" variant="outline" disabled={busy} aria-describedby="settleAnewHint" onClick={onSettleAnew}>
              {tr('detail.paymentMissing.anew')}
            </Button>
          </div>
        )}
        <FinishWithoutCorrection
          prefill={prefill}
          decision={decision}
          busy={busy}
          onFinish={(statements) => void finish(statements)}
          onIncomplete={setError}
        />
        {prefill.refundUnconfirmed && (
          <div className="space-y-4 border-t pt-3">
            <OtherPaymentsReported payments={prefill.refundUnconfirmed.reportedOnOtherPayments} />
            <div className="space-y-2">
              <p id="refundMadeHint" className="text-sm">{tr('detail.refundMade.check')}</p>
              {made ? (
                <form
                  className="space-y-3"
                  noValidate
                  onSubmit={(e) => {
                    e.preventDefault();
                    finishAsMade();
                  }}
                >
                  <RefundMadeFields value={made} onChange={setMade} />
                  <Button size="sm" type="submit" variant="outline" disabled={busy} aria-busy={busy}>
                    {tr('detail.refundMade.finish')}
                  </Button>
                </form>
              ) : (
                <Button
                  size="sm"
                  variant="outline"
                  disabled={busy}
                  aria-describedby="refundMadeHint"
                  onClick={() => setMade(NO_REFUND_MADE)}
                >
                  {tr('detail.refundMade.open')}
                </Button>
              )}
            </div>
            <div className="space-y-2">
              {prefill.refundUnconfirmed.notMade === 'allowed' ? (
                <>
                  <OtherStatedMadeWarning prefill={prefill} />
                  <p id="refundUnconfirmedHint" className="text-sm">{tr('detail.refundUnconfirmed.check')}</p>
                  <Button size="sm" variant="outline" disabled={busy} aria-describedby="refundUnconfirmedHint" onClick={onRefundNotMade}>
                    {tr('detail.refundUnconfirmed.settleAnew')}
                  </Button>
                  {takingBack ? (
                    <StatementForm
                      caseId={caseId}
                      outcome="not_made"
                      refund={{ amount: prefill.refundUnconfirmed.amount, reported: prefill.refundUnconfirmed.reported, currency: prefill.currency }}
                      effect={
                        <div className="space-y-2 text-sm">
                          <p>{tr('detail.takeBack.effect')}</p>
                          {decision.creditDebt && decision.creditDebt.lowered > 0 && (
                            <p>{tr('detail.takeBack.debt', { lowered: money(decision.creditDebt.lowered) })}</p>
                          )}
                          <p className="font-medium">{tr('detail.takeBack.risk')}</p>
                        </div>
                      }
                      submitLabel={tr('detail.takeBack.submit')}
                      onCancel={() => setTakingBack(false)}
                      onReread={(_, message) => void onReread(message)}
                      onStated={() => void onTakenBack()}
                    />
                  ) : (
                    <div className="space-y-2 pt-2">
                      <p id="takeBackHint" className="text-sm">{tr('detail.takeBack.check')}</p>
                      <Button size="sm" variant="outline" disabled={busy} aria-describedby="takeBackHint" onClick={() => setTakingBack(true)}>
                        {tr('detail.takeBack.open')}
                      </Button>
                    </div>
                  )}
                </>
              ) : (
                <NotMadeRefused prefill={prefill} />
              )}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
