import type { ReactNode } from 'react';
import type { OrderSummary } from '../../lib/api/orders';
import { amountLabel } from '../../lib/i18n/amount-label';
import { tForLocale } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';
import { orderTotalRows, percentIn, type OrderAmounts } from '../../lib/orders/total-rows';
import { FOLDED_WHEN_NARROW, FoldingTable } from '../account/FoldingTable';
import { TableScroll } from '../TableScroll';
import { OrderItemRows } from './OrderItemRows';

/**
 * The *Items* table of an order with its totals: on the buyer's order and on an
 * order the Organization pays for.
 *
 * Issue #3222 — a line stores its unit price net and its total gross, whatever
 * the shop shows its prices in, so its columns are headed net and gross.
 *
 * Issue #904 — the totals follow the buyer's display: net rows and the VAT per
 * rate, or gross rows with the VAT they include under the total.
 */
export function OrderItemsTable(props: {
  order: Pick<OrderSummary, 'items' | 'itemGroups' | 'currency'> & OrderAmounts;
  locale: string;
  /** The side the shop shows this buyer prices on. */
  side?: 'net' | 'gross';
}): ReactNode {
  const { order, locale, side = 'net' } = props;
  const t = tForLocale(locale);
  const money = (amount: number): string => formatMoney(amount, order.currency, locale);
  const totals = orderTotalRows(order, { side, t, percent: percentIn(locale) });
  return (
    <FoldingTable>
      <TableScroll label={t('account.common.items')}>
        <table className="b2b-account__table">
          <thead>
            <tr>
              <th>{t('account.common.product')}</th>
              <th className={FOLDED_WHEN_NARROW}>{t('account.common.quantity')}</th>
              <th className={FOLDED_WHEN_NARROW}>{amountLabel(t, 'account.order.items.unitPrice', 'net')}</th>
              <th className="text-right">{amountLabel(t, 'account.order.items.lineTotal', 'gross')}</th>
            </tr>
          </thead>
          <tbody>
            <OrderItemRows order={order} locale={locale} />
          </tbody>
          <tfoot>
            {totals.map((row) => {
              const amount = `${row.kind === 'discount' ? '−' : ''}${money(row.amount)}`;
              return (
                <tr key={row.key}>
                  <th colSpan={3} className="text-right">{row.kind === 'total' ? <strong>{row.label}</strong> : row.label}</th>
                  <td className="text-right">{row.kind === 'total' ? <strong>{amount}</strong> : amount}</td>
                </tr>
              );
            })}
          </tfoot>
        </table>
      </TableScroll>
    </FoldingTable>
  );
}
