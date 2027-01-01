import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ApiError, formatDateTime, formatMoney } from '@endora-commerce/admin-kit/lib';
import {
  Alert,
  AlertDescription,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  Checkbox,
  Label,
  Textarea,
} from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';
import type { ClosedCaseRefund } from '@endora-commerce/contracts';
import { returnsClient } from '../api/returns-client.js';
import { NO_REFUND_MADE, OtherPaymentsReported, RefundMadeFields, completeRefundMade } from './RefundStatements.js';
import { useFocusOnceRendered } from './useFocusOnceRendered.js';

/**
 * On a case that has ended: a refund a gateway was asked for and nothing
 * confirms, which the operator states the outcome of once, and what was stated
 * (issue #3419). On an open case, only what was stated when its settlement was
 * taken back. A refund the provider reports after a statement is a warning that
 * stays (issue #3342).
 */
export function ClosedCaseRefundCard({
  caseId,
  settledAs,
  canWrite,
  revision,
  orderId,
}: {
  caseId: string;
  /** Changes when the case was read again; the refund is then read again too. */
  revision?: unknown;
  /** The order whose page shows the payment. */
  orderId?: string | null;
  /** How the case ended, in words. */
  settledAs: string;
  canWrite: boolean;
}): ReactNode {
  const tr = useTranslation('returns');
  const { language } = useTranslationContext();
  const [refund, setRefund] = useState<ClosedCaseRefund | null>(null);
  const [stating, setStating] = useState<'made' | 'not_made' | null>(null);
  const resultRef = useRef<HTMLDivElement>(null);
  const hintId = useId();

  useEffect(() => {
    let live = true;
    // No card, and never an error, when there is nothing to say or it cannot be read.
    returnsClient.closedCaseRefund(caseId).then(
      (read) => live && setRefund(read?.outcome ? read : null),
      () => live && setRefund(null),
    );
    return () => {
      live = false;
    };
  }, [caseId, revision]);

  if (!refund) return null;
  const amount = formatMoney(refund.amount, refund.currency, language);
  const reported = formatMoney(refund.reported, refund.currency, language);
  const { statement } = refund;
  const late = refund.reportedAfterStatement === true;
  return (
    <Card>
      <CardHeader>
        <CardTitle>{tr(refund.outcome === 'settled' ? 'detail.closedRefund.excessTitle' : 'detail.closedRefund.title')}</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        <div ref={resultRef} tabIndex={-1} className="space-y-3">
          {refund.excess && (
            <Alert variant="warning">
              <AlertDescription className="space-y-1">
                <p>
                  {tr('detail.closedRefund.excess', {
                    refunded: formatMoney(refund.excess.refunded, refund.currency, language),
                    accounted: formatMoney(refund.excess.accounted, refund.currency, language),
                  })}
                </p>
                {orderId && (
                  <Link to={`/orders/${orderId}`} className="underline underline-offset-2">
                    {tr('detail.closedRefund.excessLink')}
                  </Link>
                )}
              </AlertDescription>
            </Alert>
          )}
          {refund.outcome === 'settled' ? null : refund.outcome === 'not_made' ? (
            <p className="text-sm">{tr('detail.closedRefund.notMade', { amount })}</p>
          ) : (
            <Alert variant="warning">
              <AlertDescription>
                {late
                  ? tr(refund.open ? 'detail.closedRefund.lateOpen' : 'detail.closedRefund.lateEnded', { amount, reported })
                  : refund.outcome === 'unconfirmed'
                  ? tr('detail.closedRefund.unconfirmed', {
                      amount,
                      askedAt: refund.askedAt ? formatDateTime(refund.askedAt, language) : '—',
                    })
                  : tr('detail.closedRefund.made', { amount, reference: statement?.reference ?? '—', settledAs })}
              </AlertDescription>
            </Alert>
          )}
          {statement && (
            <p className="whitespace-pre-line text-sm text-muted-foreground">
              {tr(statement.reason === null ? 'detail.closedRefund.statedErased' : 'detail.closedRefund.stated', {
                by: statement.by ?? '—',
                at: formatDateTime(statement.at, language),
                reason: statement.reason ?? '',
              })}
            </p>
          )}
        </div>
        {refund.outcome === 'unconfirmed' && (
          <>
            {!late && refund.reported > 0 && <p className="text-sm">{tr('detail.closedRefund.reported', { amount, reported })}</p>}
            {refund.otherStatedMade && <p className="text-sm">{tr('detail.refundUnconfirmed.otherStatedMade')}</p>}
            <OtherPaymentsReported payments={refund.reportedOnOtherPayments} />
            {canWrite && !late && !stating && (
              <>
                <p id={hintId} className="text-sm">{tr('detail.closedRefund.check')}</p>
                <div className="flex flex-wrap gap-2">
                  <Button size="sm" variant="outline" aria-describedby={hintId} onClick={() => setStating('not_made')}>
                    {tr('detail.closedRefund.stateNotMade')}
                  </Button>
                  <Button size="sm" variant="outline" aria-describedby={hintId} onClick={() => setStating('made')}>
                    {tr('detail.closedRefund.stateMade')}
                  </Button>
                </div>
              </>
            )}
            {canWrite && !late && stating && (
              <StatementForm
                key={stating}
                caseId={caseId}
                outcome={stating}
                refund={refund}
                onCancel={() => setStating(null)}
                onReread={(next) => {
                  setRefund(next);
                  // The form goes once the outcome is known, and the message with it: the card says what it is.
                  if (next?.outcome !== 'unconfirmed') requestAnimationFrame(() => resultRef.current?.focus());
                }}
                onStated={(next) => {
                  setRefund(next);
                  setStating(null);
                  requestAnimationFrame(() => resultRef.current?.focus());
                }}
              />
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

/** What the operator states of a refund, always with a reason. */
export function StatementForm({
  caseId,
  outcome,
  refund,
  effect,
  submitLabel,
  onCancel,
  onReread,
  onStated,
}: {
  caseId: string;
  outcome: 'made' | 'not_made';
  refund: Pick<ClosedCaseRefund, 'amount' | 'currency' | 'reported'>;
  /** What the statement does; by default, what it does on a return that has ended. */
  effect?: ReactNode;
  submitLabel?: string;
  onCancel: () => void;
  /** The statement was refused, so what is known has moved. */
  onReread: (refund: ClosedCaseRefund | null, message: string) => void;
  onStated: (refund: ClosedCaseRefund) => void;
}): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('core');
  const tr = useTranslation('returns');
  const id = useId();
  const [made, setMade] = useState(NO_REFUND_MADE);
  const [reason, setReason] = useState('');
  // The amount that was confirmed: another one reported meanwhile has to be confirmed anew.
  const [seen, setSeen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const focusOnceRendered = useFocusOnceRendered();
  const confirmsReported = outcome === 'not_made' && refund.reported > 0;
  const reportedSeen = seen === refund.reported;

  const save = async (): Promise<void> => {
    if (busy) return;
    const complete = completeRefundMade(made);
    const why = reason.trim();
    if (outcome === 'made' && !complete) return setError(tr('detail.refundMade.missing'));
    if (!why) return setError(tr('detail.closedRefund.reasonMissing'));
    if (confirmsReported && !reportedSeen) return setError(tr('detail.closedRefund.reportedMissing'));
    setBusy(true);
    setError(null);
    try {
      onStated(
        await returnsClient.stateClosedCaseRefund(
          caseId,
          outcome === 'made'
            ? { outcome, ...complete!, reason: why }
            : { outcome, reason: why, ...(confirmsReported ? { reportedSeen: refund.reported } : {}) },
        ),
      );
    } catch (err) {
      const refusal = err instanceof ApiError ? err.envelope.error : null;
      const unseen = (refusal?.details as { code?: string } | undefined)?.code === 'partly_reported';
      const message = refusal?.message ?? t('returns.detail.actionFailed');
      // The button that was pressed lost the focus while it was busy.
      focusOnceRendered(() => errorRef.current);
      setError(unseen ? tr('detail.closedRefund.reportedChanged') : message);
      setBusy(false);
      await returnsClient.closedCaseRefund(caseId).then((next) => onReread(next, message), () => undefined);
    }
  };

  return (
    <form
      className="space-y-3"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {effect ?? <p className="text-sm">{tr(outcome === 'made' ? 'detail.closedRefund.madeEffect' : 'detail.closedRefund.notMadeEffect')}</p>}
      {outcome === 'made' && <RefundMadeFields value={made} onChange={setMade} />}
      <div className="space-y-1">
        <Label htmlFor={`${id}-reason`}>{tr('detail.closedRefund.reason')}</Label>
        <Textarea id={`${id}-reason`} value={reason} maxLength={500} rows={2} required onChange={(e) => setReason(e.target.value)} />
      </div>
      {confirmsReported && (
        <label className="flex items-center gap-2 text-sm" htmlFor={`${id}-reported`}>
          <Checkbox id={`${id}-reported`} checked={reportedSeen} onChange={(e) => setSeen(e.target.checked ? refund.reported : null)} />
          {tr('detail.closedRefund.reportedConfirm', {
            amount: formatMoney(refund.amount, refund.currency, language),
            reported: formatMoney(refund.reported, refund.currency, language),
          })}
        </label>
      )}
      <p className="text-xs text-muted-foreground">{tr('detail.closedRefund.once')}</p>
      {error && (
        <div ref={errorRef} tabIndex={-1}>
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        </div>
      )}
      <div className="flex flex-wrap gap-2">
        <Button size="sm" type="submit" disabled={busy} aria-busy={busy}>
          {submitLabel ?? tr(outcome === 'made' ? 'detail.closedRefund.stateMade' : 'detail.closedRefund.stateNotMade')}
        </Button>
        <Button size="sm" type="button" variant="outline" disabled={busy} onClick={onCancel}>
          {t('common.action.cancel')}
        </Button>
      </div>
    </form>
  );
}
