import { useId, useRef, useState, type ReactNode } from 'react';
import { moneySum, type OrderAmountDue, type OrderSecondPayment, type UnmatchedPayment } from '@endora-commerce/contracts';
import type { useConfirmDialog } from '@endora-commerce/admin-kit/components';
import { ApiError, apiClient, formatDate, formatDateTime, formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription, Button, DateInput, DecimalInput, InlineStatus, Label, focusInvalidDecimal, useInlineStatus } from '@endora-commerce/admin-kit/ui';
import { useTranslation, useTranslationContext } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3757 — returns of an order with no recorded payment paid nothing out;
 * they lowered what the customer has to pay. The order's total stays.
 */
export function AmountDueRows({ amountDue, currency, labelSpan }: { amountDue: OrderAmountDue; currency: string; labelSpan: number }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('orders');
  const rows = [
    { key: 'lowered', amount: formatMoney(-amountDue.lowered, currency, language), className: 'font-medium text-muted-foreground' },
    { key: 'due', amount: formatMoney(amountDue.due, currency, language), className: 'font-semibold' },
  ];
  return rows.map((row) => (
    <tr key={row.key}>
      <th colSpan={labelSpan} className={`text-right ${row.className}`}>
        {t(`amountDue.${row.key}`)}
      </th>
      <td className={`text-right tabular-nums ${row.key === 'due' ? 'font-semibold' : ''}`}>{row.amount}</td>
    </tr>
  ));
}

/** Said before the order is marked as paid: money a provider reported that was applied to nothing (issue #3765). */
export function UnmatchedPayments({ payments }: { payments: readonly UnmatchedPayment[] }): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  return (
    <Alert variant="warning">
      <AlertDescription>
        <p>{t('unmatchedPayments.intro')}</p>
        <ul className="mt-1 list-disc pl-5">
          {payments.map((payment) => (
            <li key={`${payment.reportedAt}-${payment.amount}`}>
              {t('unmatchedPayments.row', {
                amount: payment.amount === null ? payment.currency : `${payment.amount} ${payment.currency}`,
                at: formatDateTime(payment.reportedAt, language),
              })}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/** Said before the order is marked as paid: how much is to have arrived. */
export function AmountDueBeforePaid({ amountDue, total, currency }: { amountDue: OrderAmountDue; total: number; currency: string }): ReactNode {
  const { language } = useTranslationContext();
  const t = useTranslation('orders');
  const amounts = {
    lowered: formatMoney(amountDue.lowered, currency, language),
    due: formatMoney(amountDue.due, currency, language),
    total: formatMoney(total, currency, language),
  };
  return (
    <Alert variant="warning">
      <AlertDescription>{t('amountDue.beforePaid', amounts)}</AlertDescription>
    </Alert>
  );
}

/**
 * A payment took more than was left to pay (issue #3765), or more than one payment came in (issue
 * #3807): what is owed to the customer, the form that
 * records it as given back, and the records with their withdrawal.
 */
export function Overpayment({
  orderId,
  amountDue,
  secondPayment,
  currency,
  canWrite,
  confirm,
  onChanged,
}: {
  orderId: string;
  amountDue: OrderAmountDue | undefined;
  secondPayment: OrderSecondPayment | undefined;
  currency: string;
  canWrite: boolean;
  confirm: ReturnType<typeof useConfirmDialog>['confirm'];
  /** Reads the order again and says what was done. */
  onChanged: (done: string) => Promise<void>;
}): ReactNode {
  const t = useTranslation('orders');
  const { language } = useTranslationContext();
  const overpaid = amountDue?.overpaid;
  const overpaymentReturns = amountDue?.overpaymentReturns ?? secondPayment?.returns ?? [];
  // Both at once are given back, and recorded, as one sum.
  const owed = Number(moneySum([overpaid?.owed ?? 0, secondPayment?.owed ?? 0]));
  const box = useRef<HTMLDivElement>(null);
  if (owed === 0 && overpaymentReturns.length === 0) return null;
  const path = `/api/v1/admin/orders/${orderId}/overpayment-returns`;

  // What was pressed is gone once the order is read again, so the focus moves to what is said instead.
  const changed = async (done: string): Promise<void> => {
    await onChanged(done);
    box.current?.focus();
  };

  const withdraw = async (id: string): Promise<void> => {
    const withdrawn = await confirm({
      title: t('overpayment.withdraw.title'),
      message: t('overpayment.withdraw.message'),
      confirmLabel: t('overpayment.withdraw.action'),
      action: () => apiClient.delete(`${path}/${id}`),
      describeError: (err) => (err instanceof ApiError ? err.envelope.error.message : t('overpayment.withdraw.error')),
    });
    if (withdrawn) await changed(t('overpayment.withdraw.done'));
  };

  return (
    <div ref={box} tabIndex={-1} className="mb-4 space-y-3 text-sm focus:outline-none">
      {overpaid ? (
        <Alert variant="warning">
          <AlertDescription>
            {t('amountDue.overpaid', { paid: formatMoney(overpaid.paid, currency, language), owed: formatMoney(overpaid.owed, currency, language) })}
          </AlertDescription>
        </Alert>
      ) : null}
      {secondPayment?.owed ? (
        <Alert variant="warning">
          <AlertDescription>
            {t(secondPayment.receivedAfter ? `secondPayment.after_${secondPayment.receivedAfter}` : 'secondPayment.owed', {
              paid: formatMoney(secondPayment.paid, currency, language),
              due: formatMoney(secondPayment.due, currency, language),
              owed: formatMoney(secondPayment.owed, currency, language),
            })}
          </AlertDescription>
        </Alert>
      ) : null}
      {owed > 0 && canWrite ? (
        <OverpaymentReturnForm key={owed} path={path} owed={owed} currency={currency} onRecorded={() => changed(t('overpayment.recorded'))} />
      ) : null}
      {overpaymentReturns.length > 0 ? (
        <ul className="space-y-1">
          {overpaymentReturns.map((row) => {
            const said = t('overpayment.returned', { amount: formatMoney(row.amount, currency, language), date: formatDate(row.returnedOn, language) });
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

function OverpaymentReturnForm({ path, owed, currency, onRecorded }: {
  path: string;
  owed: number;
  currency: string;
  onRecorded: () => Promise<void>;
}): ReactNode {
  const t = useTranslation('orders');
  const id = useId();
  const [amount, setAmount] = useState(String(owed));
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  const status = useInlineStatus();

  const record = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    status.clear();
    try {
      await apiClient.post(path, { amount: Number(amount), returnedOn: day });
      await onRecorded();
    } catch (err) {
      status.show(err instanceof ApiError ? err.envelope.error.message : t('overpayment.error'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (focusInvalidDecimal(e.currentTarget)) return;
        void record();
      }}
    >
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-40 space-y-1">
          <Label htmlFor={`${id}-amount`}>{t('overpayment.amount', { currency })}</Label>
          <DecimalInput
            id={`${id}-amount`}
            places={2}
            min={0.01}
            max={owed}
            required
            value={amount}
            onValueChange={setAmount}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={`${id}-day`}>{t('overpayment.day')}</Label>
          <DateInput id={`${id}-day`} required value={day} onChange={setDay} />
        </div>
        <Button type="submit" size="sm" disabled={busy} aria-busy={busy}>
          {t('overpayment.record')}
        </Button>
      </div>
      <InlineStatus {...status.props} />
    </form>
  );
}
