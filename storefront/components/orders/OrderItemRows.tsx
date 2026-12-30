import type { ReactNode } from 'react';
import { GroupedLineRows, orderSectionTotals } from '../line-groups/GroupedLineRows';
import type { OrderSummary } from '../../lib/api/orders';
import { formatMoney } from '../../lib/i18n/money';
import { LocalizedLink } from '../../lib/i18n/localized-link';
import { tForLocale } from '../../lib/i18n/messages';
import { format } from '../../lib/i18n/format';
import { FOLDED_WHEN_NARROW, SHOWN_WHEN_FOLDED } from '../account/FoldingTable';

/**
 * The rows of the order detail's *Items* table, inside its `<tbody>` — feature
 * 159 (FR-031, FR-033, FR-063): grouped read-only when the order has groups,
 * each group with its summary, then *Other items*; exactly the rows the page
 * always rendered when it has none. A server component.
 *
 * A line links by its product's URL key. Without one the product has no page
 * here, so its name stands as text: a link by the product's id answers 404.
 */
export function OrderItemRows(props: {
  order: Pick<OrderSummary, 'items' | 'itemGroups' | 'currency'>;
  locale: string;
}): ReactNode {
  const { order, locale } = props;
  const t = tForLocale(locale);
  return (
    <GroupedLineRows
      groups={order.itemGroups ?? []}
      lines={order.items}
      columnCount={4}
      locale={locale}
      currency={order.currency}
      moneyLocale={locale}
      // Unused: the order's own rule below totals every section.
      totals={orderSectionTotals}
      renderRow={(it) => (
        <tr key={it.id}>
          <td className="[overflow-wrap:anywhere]">
            {it.productSlug ? (
              // A name wrapped into three lines in a narrow table would run into the SKU under the link's own margins.
              <LocalizedLink href={`/p/${encodeURIComponent(it.productSlug)}`} className="b2b-account__link @max-[600px]:my-0">{it.productSnapshot.name}</LocalizedLink>
            ) : (
              it.productSnapshot.name
            )}
            <br />
            {it.variantSnapshot ? <small className="block">{it.variantSnapshot.label}</small> : null}
            <small className="text-subtle">
              {format(t('account.common.sku'), { sku: it.variantSnapshot?.sku ?? it.productSnapshot.sku })}
            </small>
            {/* Issue #3558 — a line placed before the variant was recorded: what it is called now, said as such. */}
            {it.variantSnapshot || it.variantCurrent === undefined ? null : (
              <small className="block text-subtle">
                {it.variantCurrent
                  ? format(t('account.order.items.variantNow'), it.variantCurrent)
                  : t('account.order.items.variantDeleted')}
              </small>
            )}
            <small aria-hidden="true" className={SHOWN_WHEN_FOLDED}>
              {`${it.quantity} × `}
              {format(t('commerce.checkout.lineAmountNet'), { amount: formatMoney(it.unitPrice, order.currency, locale, { unitPrice: true }) })}
            </small>
          </td>
          <td className={FOLDED_WHEN_NARROW}>{it.quantity}</td>
          <td className={FOLDED_WHEN_NARROW}>{formatMoney(it.unitPrice, order.currency, locale, { unitPrice: true })}</td>
          <td className="text-right">{formatMoney(it.lineTotal, order.currency, locale)}</td>
        </tr>
      )}
    />
  );
}
