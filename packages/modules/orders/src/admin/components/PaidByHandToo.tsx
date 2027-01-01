import { useId, useRef, useState, type ReactNode } from 'react';
import type { OrderSecondPayment } from '@endora-commerce/contracts';
import { ApiError, apiClient, formatDate, formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, DateInput, InlineStatus, Label, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import type { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3952 — the order was marked as paid by hand and then paid through the gateway. Only the
 * gateway's sum is known, so nothing is called owed: the operator is asked to look, and records the day
 * it was given back another way. Once the gateway gave it back, it says why the order is refunded.
 */
export function PaidByHandToo({
  orderId,
  byHand,
  currency,
  canWrite,
  confirm,
  onChanged,
}: {
  orderId: string;
  byHand: NonNullable<OrderSecondPayment['byHand']>;
  currency: string;
  canWrite: boolean;
  confirm: ReturnType<typeof useConfirmDialog>['confirm'];
  /** Reads the order again and says what was done. */
  onChanged: (done: string) => Promise<void>;
}): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const box = useRef<HTMLDivElement>(null);
  const path = `/api/v1/admin/orders/${orderId}/extra-payment-returns`;
  const paid = formatMoney(byHand.paid, currency, language);

  // What was pressed is gone once the order is read again, so the focus moves to what is said instead.
  const changed = async (done: string): Promise<void> => {
    await onChanged(done);
    box.current?.focus();
  };

  const withdraw = async (id: string): Promise<void> => {
    const withdrawn = await confirm({
      title: t('overpayment.withdraw.title'),
      message: t('paidByHandToo.withdraw.message'),
      confirmLabel: t('overpayment.withdraw.action'),
      action: () => apiClient.delete(`${path}/${id}`),
      describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : t('overpayment.withdraw.error')),
    });
    if (withdrawn) await changed(t('overpayment.withdraw.done'));
  };

  return (
    <div ref={box} tabIndex={-1} className="mb-4 space-y-3 text-sm focus:outline-none">
      {byHand.state === 'returned' ? null : (
        <Alert variant="warning">
          <AlertDescription>{t(`paidByHandToo.${byHand.state}`, { paid })}</AlertDescription>
        </Alert>
      )}
      {byHand.state === 'open' && canWrite ? <ReturnDayForm path={path} onRecorded={() => changed(t('paidByHandToo.recorded'))} /> : null}
      {byHand.returns?.length ? (
        <ul className="space-y-1">
          {byHand.returns.map((row) => {
            const said = t('paidByHandToo.returned', { paid, date: formatDate(row.returnedOn, language) });
            return (
              <li key={row.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>{said}</span>
                {canWrite ? (
                  <Button type="button" size="sm" variant="outline" aria-label={`${t('overpayment.withdraw.action')}: ${said}`} onClick={() => void withdraw(row.id)}>
                    {t('overpayment.withdraw.action')}
                  </Button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}

function ReturnDayForm({ path, onRecorded }: { path: string; onRecorded: () => Promise<void> }): ReactNode {
  const t = useTranslation('orders');
  const id = useId();
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useInlineStatus();

  const record = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    status.clear();
    try {
      await apiClient.post(path, { returnedOn: day });
      await onRecorded();
    } catch (err) {
      status.show(err instanceof ApiError ? err.envelope.error.message : t('paidByHandToo.error'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        void record();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={id}>{t('paidByHandToo.day')}</Label>
          <DateInput id={id} required value={day} onChange={setDay} />
        </div>
        <Button type="submit" size="sm" disabled={busy} aria-busy={busy}>
          {t('paidByHandToo.record')}
        </Button>
      </div>
      <InlineStatus {...status.props} />
    </form>
  );
}
