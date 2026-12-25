import type { ReactNode } from 'react';
import type { OrderSummary } from '../../lib/api/orders';
import { amountLabel } from '../../lib/i18n/amount-label';
import { tForLocale } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';
import { TableScroll } from '../TableScroll';
import { FOLDED_ON_PHONE, OrderItemRows } from './OrderItemRows';

/**
 * The *Items* table of an order with its totals: on the buyer's order and on an
 * order the Organization pays for.
 *
 * Issue #3222 — an order stores the unit price and the subtotal net, and the
 * line total and the total gross, whatever the shop shows its prices in. The
 * last column is therefore headed gross, and the subtotal, the one net amount
 * in it, says so on its row. The discount and the delivery come off and onto
 * the gross.
 */
export function OrderItemsTable(props: {
  order: Pick<
    OrderSummary,
    'items' | 'itemGroups' | 'currency' | 'subtotal' | 'taxTotal' | 'discountTotal' | 'deliveryTotal' | 'total'
  >;
  locale: string;
}): ReactNode {
  const { order, locale } = props;
  const t = tForLocale(locale);
  const money = (amount: number): string => formatMoney(amount, order.currency, locale);
  const row = (label: ReactNode, amount: ReactNode): ReactNode => (
    <tr>
      <th colSpan={3} className="text-right">{label}</th>
      <td className="text-right">{amount}</td>
    </tr>
  );
  return (
    <TableScroll label={t('account.common.items')}>
      <table className="b2b-account__table">
        <thead>
          <tr>
            <th>{t('account.common.product')}</th>
            <th className={FOLDED_ON_PHONE}>{t('account.common.quantity')}</th>
            <th className={FOLDED_ON_PHONE}>{amountLabel(t, 'account.order.items.unitPrice', 'net')}</th>
            <th className="text-right">{amountLabel(t, 'account.order.items.lineTotal', 'gross')}</th>
          </tr>
        </thead>
        <tbody>
          <OrderItemRows order={order} locale={locale} />
        </tbody>
        <tfoot>
          {row(amountLabel(t, 'account.order.totals.subtotal', 'net'), money(order.subtotal))}
          {row(t('account.order.totals.tax'), money(order.taxTotal))}
          {order.discountTotal > 0 ? row(t('account.order.totals.discount'), `−${money(order.discountTotal)}`) : null}
          {row(t('account.order.totals.delivery'), money(order.deliveryTotal))}
          {row(<strong>{amountLabel(t, 'account.common.total', 'gross')}</strong>, <strong>{money(order.total)}</strong>)}
        </tfoot>
      </table>
    </TableScroll>
  );
}
