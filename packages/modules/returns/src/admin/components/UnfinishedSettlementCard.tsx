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
import type { SettlementDecisionView, SettlementPrefill, SettlementResult } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';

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
}: {
  caseId: string;
  prefill: SettlementPrefill;
  decision: SettlementDecisionView;
  /** A payment method's name; its id when the list does not hold it. */
  methodLabel: (id: string) => string;
  onFinished: (settled: SettlementResult) => Promise<void>;
  /** The attempt was refused, which can have taken the started settlement back. */
  onFailed: (message: string) => Promise<void>;
  /** The operator states that the unconfirmed refund was not made: the case is settled anew. */
  onRefundNotMade: () => void;
}): ReactNode {
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const money = (amount: number): string => formatMoney(amount, prefill.currency);
  const productOf = new Map(prefill.items.map((it) => [it.returnCaseItemId, it.productName]));

  const finish = async (): Promise<void> => {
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
      });
      await onFinished(settled);
    } catch (err) {
      const message = err instanceof ApiError ? err.envelope.error.message : t('returns.detail.actionFailed');
      setError(message);
      await onFailed(message);
    } finally {
      setBusy(false);
    }
  };

  const charges = [
    ['returns.detail.settlement.charge.delivery', decision.deliveryRefundAmount],
    ['returns.detail.settlement.charge.surcharge', decision.surchargeRefundAmount],
  ] as const;

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('returns.detail.settlement.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <Alert variant="warning">
          <AlertDescription>{tr(`detail.unfinishedSettlement.${decision.moneyState}.${decision.resolutionType}`)}</AlertDescription>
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
        {prefill.refundUnconfirmed && (
          <div className="space-y-2 border-t pt-3">
            <p id="refundUnconfirmedHint" className="text-sm">{tr('detail.refundUnconfirmed.check')}</p>
            <Button size="sm" variant="outline" disabled={busy} aria-describedby="refundUnconfirmedHint" onClick={onRefundNotMade}>
              {tr('detail.refundUnconfirmed.settleAnew')}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
