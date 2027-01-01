import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { orderRefundMarkSchema, type OrderRefundMark } from '@endora-commerce/contracts';
import { ApiError, apiClient, formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button } from '@endora-commerce/admin-kit/ui';
import type { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * The *refunded* mark an operator sets by hand (issue #2904): the figures it is
 * judged against before it is set, and its withdrawal afterwards. The mark says
 * that the whole amount received was given back, and an invoice is refused on
 * the strength of it — so what a return kept, and goods the customer still has,
 * are said before it is confirmed.
 */
const pathOf = (orderId: string): string => `/api/v1/admin/orders/${orderId}/refund-mark`;

interface RefundMarkState {
  readonly mark: OrderRefundMark | null;
  readonly failed: boolean;
  readonly retry: () => void;
}

function useRefundMark(orderId: string): RefundMarkState {
  const [mark, setMark] = useState<OrderRefundMark | null>(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setFailed(false);
    apiClient
      .get<{ data: unknown }>(pathOf(orderId))
      .then((response) => {
        if (current) setMark(orderRefundMarkSchema.parse(response.data));
      })
      .catch(() => {
        if (current) setFailed(true);
      });
    return (): void => {
      current = false;
    };
  }, [orderId, attempt]);
  const retry = useCallback((): void => setAttempt((n) => n + 1), []);
  return { mark, failed, retry };
}

function LoadFailed({ message, retry }: { message: string; retry: () => void }): ReactNode {
  const t = useTranslation('core');
  return (
    <Alert variant="warning" live="polite">
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        {message}
        <Button type="button" variant="outline" size="sm" onClick={retry}>
          {t('common.action.retry')}
        </Button>
      </AlertDescription>
    </Alert>
  );
}

/** What the order received and gave back, inside the confirm step of the mark. */
export function RefundMarkFigures({ orderId }: { orderId: string }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('orders');
  const { mark, failed, retry } = useRefundMark(orderId);
  if (failed) return <LoadFailed message={t('refundMark.loadFailed')} retry={retry} />;
  if (!mark) {
    return (
      <p role="status" className="text-muted-foreground">
        {t('refundMark.loading')}
      </p>
    );
  }

  const isZero = (amount: string): boolean => Number(amount) === 0;
  const rows: { key: string; amount: string; strong?: boolean }[] = [
    { key: 'received', amount: mark.received },
    { key: 'refunded', amount: mark.refunded },
    ...(isZero(mark.keptDamages) ? [] : [{ key: 'keptDamages', amount: mark.keptDamages }]),
    ...(isZero(mark.keptFees) ? [] : [{ key: 'keptFees', amount: mark.keptFees }]),
    { key: 'markAdds', amount: mark.markAdds, strong: true },
  ];
  const kept = !isZero(mark.keptDamages) || !isZero(mark.keptFees);

  return (
    <>
      <dl className="space-y-1 rounded-md border border-border p-3">
        {rows.map((row) => (
          <div key={row.key} className={row.strong ? 'flex justify-between gap-4 font-medium' : 'flex justify-between gap-4'}>
            <dt>{t(`refundMark.figure.${row.key}`)}</dt>
            <dd className="tabular-nums">{formatMoney(Number(row.amount), mark.currency, language)}</dd>
          </div>
        ))}
      </dl>
      {kept || mark.goodsKept ? (
        <Alert variant="warning" live="polite">
          <AlertDescription>
            <ul className="space-y-1">
              {kept ? <li>{t('refundMark.warning.kept')}</li> : null}
              {mark.goodsKept ? <li>{t('refundMark.warning.goodsKept')}</li> : null}
            </ul>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );
}

/** Takes back a mark an operator set; renders nothing when a payment record says the money went back. */
export function RefundMarkWithdrawal({
  orderId,
  confirm,
  onWithdrawn,
}: {
  orderId: string;
  confirm: ReturnType<typeof useConfirmDialog>['confirm'];
  onWithdrawn: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('orders');
  const { mark, failed, retry } = useRefundMark(orderId);
  if (failed) return <LoadFailed message={t('refundMark.withdraw.loadFailed')} retry={retry} />;
  if (!mark?.withdrawable) return null;
  // Issue #3952 — the gateway gave its payment back; whoever confirms says that the one marked by hand is still here.
  const said = mark.otherPaymentByHand ? 'refundMark.otherPayment' : 'refundMark.withdraw';

  const withdraw = async (): Promise<void> => {
    const withdrawn = await confirm({
      title: t(`${said}.title`),
      message: t(`${said}.message`),
      confirmLabel: t(mark.otherPaymentByHand ? 'refundMark.otherPayment.confirm' : 'refundMark.withdraw.action'),
      action: () => apiClient.delete(pathOf(orderId)),
      describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : t('refundMark.withdraw.error')),
    });
    if (withdrawn) await onWithdrawn();
  };

  return (
    <div className="md:col-start-2">
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-11 max-w-full whitespace-normal py-1.5 text-left sm:min-h-8" onClick={(): void => void withdraw()}>
        {t(`${said}.action`)}
      </Button>
      <p className="mt-1 text-xs text-muted-foreground">{t(`${said}.hint`)}</p>
    </div>
  );
}
