import type { ReactNode } from 'react';
import type { OrderAmountDue } from '@endora-commerce/contracts';
import { formatMoney } from '@endora-commerce/admin-kit/lib';
import { Alert, AlertDescription } from '@endora-commerce/admin-kit/ui';
import { useTranslation } from '@endora-commerce/admin-kit/i18n';

/**
 * Issue #3757 — returns of an order with no recorded payment paid nothing out;
 * they lowered what the customer has to pay. The order's total stays.
 */
export function AmountDueRows({ amountDue, currency }: { amountDue: OrderAmountDue; currency: string }): ReactNode {
  const t = useTranslation('orders');
  const rows = [
    { key: 'lowered', amount: `−${formatMoney(amountDue.lowered, currency)}`, className: 'font-medium text-muted-foreground' },
    { key: 'due', amount: formatMoney(amountDue.due, currency), className: 'font-semibold' },
  ];
  return rows.map((row) => (
    <tr key={row.key}>
      <th colSpan={4} className={`text-right ${row.className}`}>
        {t(`amountDue.${row.key}`)}
      </th>
      <td className={`text-right tabular-nums ${row.key === 'due' ? 'font-semibold' : ''}`}>{row.amount}</td>
    </tr>
  ));
}

/** Said before the order is marked as paid: how much is to have arrived. */
export function AmountDueBeforePaid({ amountDue, total, currency }: { amountDue: OrderAmountDue; total: number; currency: string }): ReactNode {
  const t = useTranslation('orders');
  const amounts = {
    lowered: formatMoney(amountDue.lowered, currency),
    due: formatMoney(amountDue.due, currency),
    total: formatMoney(total, currency),
  };
  return (
    <Alert variant="warning">
      <AlertDescription>{t('amountDue.beforePaid', amounts)}</AlertDescription>
    </Alert>
  );
}

/** A payment took more than was left to pay, so the difference is the customer's. */
export function OverpaidNotice({ overpaid, currency }: { overpaid: NonNullable<OrderAmountDue['overpaid']>; currency: string }): ReactNode {
  const t = useTranslation('orders');
  return (
    <Alert variant="warning" className="mb-4">
      <AlertDescription>
        {t('amountDue.overpaid', { paid: formatMoney(overpaid.paid, currency), owed: formatMoney(overpaid.owed, currency) })}
      </AlertDescription>
    </Alert>
  );
}
