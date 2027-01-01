import { useId, type ReactNode } from 'react';
import type { OrderSummary } from '../../lib/api/orders';
import { tForLocale } from '../../lib/i18n/messages';
import { TableScroll } from '../TableScroll';
import { OrderAddress } from './OrderAddress';

type Order = Pick<OrderSummary, 'paymentMethod' | 'deliveryMethod' | 'deliveryPoint' | 'deliveryAddress' | 'billingAddress'>;

/**
 * How an order is paid and delivered, where to, and whose address its invoice carries (issue #3798):
 * all of it as the order stored it when it was placed, so a method renamed since, or an address
 * changed in the address book, does not change a past order. Where another company pays, the invoice
 * address is that company's.
 */
export function OrderDeliveryAndPayment({ order, locale }: { order: Order; locale: string }): ReactNode {
  const t = tForLocale(locale);
  const id = useId();
  const point = order.deliveryPoint;
  const rows = [
    { label: t('commerce.checkout.paymentMethod'), value: order.paymentMethod.name },
    { label: t('account.paidOrders.deliveryMethod'), value: order.deliveryMethod.name },
    ...(point
      ? [{ label: t('account.order.pickupPoint'), value: [point.label || point.pointId, point.address].filter(Boolean).join(', ') }]
      : []),
  ];
  const addresses = [
    { key: 'delivery', heading: t('account.order.deliveryAddress'), address: order.deliveryAddress },
    { key: 'invoice', heading: t('account.order.invoiceAddress'), address: order.billingAddress },
  ];
  return (
    <>
      <h2 className="mt-10">{t('account.order.deliveryAndPayment')}</h2>
      <TableScroll label={t('account.order.deliveryAndPayment')}>
        <table className="b2b-account__table">
          <tbody>
            {rows.map((row) => (
              <tr key={row.label}>
                <th scope="row">{row.label}</th>
                <td>{row.value}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
      <div className="mt-6 grid gap-6 sm:grid-cols-2">
        {addresses.map(({ key, heading, address }) => (
          <div key={key} role="group" aria-labelledby={`${id}-${key}`} className="min-w-0">
            <h3 id={`${id}-${key}`} className="m-0 mb-1 text-[14px] font-semibold">
              {heading}
            </h3>
            <OrderAddress address={address} locale={locale} withPhone={key === 'delivery'} />
          </div>
        ))}
      </div>
    </>
  );
}
