import type { ReactNode } from 'react';
import type { OrderTransferDetails } from '@endora-commerce/contracts';
import { format } from '../../lib/i18n/format';
import { tForLocale } from '../../lib/i18n/messages';
import { formatMoney } from '../../lib/i18n/money';
import { TableScroll } from '../TableScroll';

/**
 * What a buyer who chose a bank transfer does next (issue #3291): on the page after checkout and on
 * the order's page. A proforma is named only when one is ready; else the shop's account is shown,
 * with the order's number as the title; else the page says that the shop sends the details.
 */
export function TransferDetails({ details, total, lowered = false, currency, locale }: {
  details: OrderTransferDetails;
  /** What the order comes to, less what returns took off it (issue #3757). */
  total: number;
  /** A return lowered `total`, which a proforma issued before it does not say (issue #3765). */
  lowered?: boolean;
  currency: string;
  locale: string;
}): ReactNode {
  const t = tForLocale(locale);
  if (details.kind !== 'account') {
    return (
      <p>
        {details.kind === 'proforma'
          ? format(t('checkout.transfer.proforma'), { number: details.number })
          : t('checkout.transfer.sentByShop')}{' '}
        {lowered && details.kind === 'proforma'
          ? `${format(t('checkout.transfer.lowered'), { amount: formatMoney(total, currency, locale) })} `
          : null}
        {t('checkout.transfer.afterwards')}
      </p>
    );
  }
  const rows: ReadonlyArray<readonly [string, string]> = [
    [t('checkout.transfer.bankAccount'), details.bankAccount],
    [t('checkout.transfer.bankName'), details.bankName],
    [t('checkout.transfer.swift'), details.swift],
    [t('checkout.transfer.title'), details.title],
    [t('checkout.transfer.amount'), formatMoney(total, currency, locale)],
  ];
  return (
    <div className="mb-6">
      <p>{t('checkout.transfer.account')}</p>
      <TableScroll label={t('checkout.transfer.heading')}>
        <table className="b2b-account__table">
          <tbody>
            {rows.map(([label, value]) =>
              value ? (
                <tr key={label}>
                  <th scope="row">{label}</th>
                  <td className="[overflow-wrap:anywhere]">{value}</td>
                </tr>
              ) : null,
            )}
          </tbody>
        </table>
      </TableScroll>
      <p className="b2b-auth__hint">{t('checkout.transfer.afterwards')}</p>
    </div>
  );
}
