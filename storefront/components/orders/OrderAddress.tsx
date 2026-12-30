import type { ReactNode } from 'react';
import type { OrderAddressSnapshot } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * An address as an order stored it, one line per part. A part the order does not have leaves no
 * line, and a company that is also the recipient is named once.
 */
export function OrderAddress({ address, locale, withPhone = false }: {
  address: { [part in keyof OrderAddressSnapshot]?: OrderAddressSnapshot[part] | undefined };
  locale: string;
  /** The number the courier calls: a delivery's, not an invoice's. */
  withPhone?: boolean;
}): ReactNode {
  const t = tForLocale(locale);
  const lines = [
    address.companyName,
    address.recipientName,
    address.street,
    [address.postalCode, address.city].filter(Boolean).join(' '),
    address.country,
  ]
    .map((line) => line?.trim() ?? '')
    .filter((line, i, all) => line !== '' && all.indexOf(line) === i);
  return (
    <address className="not-italic">
      {lines.map((line) => (
        <span key={line} className="block break-words">
          {line}
        </span>
      ))}
      {withPhone && address.phone ? <span className="block">{address.phone}</span> : null}
      {address.taxId ? <span className="block">{format(t('account.paidOrders.taxId'), { taxId: address.taxId })}</span> : null}
    </address>
  );
}
