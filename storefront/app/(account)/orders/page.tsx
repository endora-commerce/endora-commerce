import type { ReactNode } from 'react';
import { listMyOrders, resolveOrderStatusLabel } from '../../../lib/api/orders';
import { getSessionCookie } from '../../../lib/session';
import { getServerContext } from '../../../lib/server-context';
import { amountLabel } from '../../../lib/i18n/amount-label';
import { formatMoney } from '../../../lib/i18n/money';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { tForLocale } from '../../../lib/i18n/messages';
import { codeLabel } from '../../../lib/account/labels';
import { TableScroll } from '../../../components/TableScroll';
import { formatDay } from '../../../lib/i18n/moment';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.orders.heading'), robots: { index: false, follow: false } };
}

/**
 * Orders list (T159 / FR-053). Backend's `GET /orders` already enforces
 * the access scope — Regular Users see only their own orders, Org Admins
 * see every order on their org. Lives at `/orders` alongside the single
 * order view (`/orders/[id]`); `/account/orders` redirects here.
 */

export default async function OrdersListPage(): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/orders');
  const orders = await listMyOrders(session);
  const { locale, timeZone } = await getServerContext();
  const t = tForLocale(locale);

  if (orders.length === 0) {
    return (
      <div className="b2b-auth max-w-[720px]">
        <h1>{t('account.orders.heading')}</h1>
        <p>{t('returns.new.noOrders')}</p>
        <p>
          <LocalizedLink href="/catalog" className="b2b-account__link b2b-account__link--standalone">{t('account.common.browseCatalog')}</LocalizedLink>
        </p>
      </div>
    );
  }

  return (
    <div className="b2b-auth max-w-[720px]">
      <h1>{t('account.orders.heading')}</h1>
      <TableScroll label={t('account.orders.heading')}>
        <table className="b2b-account__table">
          <thead>
            <tr>
              {/* Issue #662 — the number first: it is what the buyer scans for and
                  quotes to support, and it is the row's one link to the detail, as
                  the name is on the shopping-lists table. Underlined, because a
                  storefront link inherits the text colour. */}
              <th>{t('account.orders.col.order')}</th>
              <th>{t('account.orders.col.placed')}</th>
              <th>{t('account.common.status')}</th>
              <th>{t('account.orders.col.payment')}</th>
              <th className="text-right">{amountLabel(t, 'account.common.total', 'gross')}</th>
            </tr>
          </thead>
          <tbody>
            {orders.map((o) => (
              <tr key={o.id}>
                <td>
                  <LocalizedLink href={`/orders/${o.id}`} className="b2b-account__link">
                    {o.businessId}
                  </LocalizedLink>
                </td>
                <td>{formatDay(o.placedAt, locale, timeZone)}</td>
                <td>{resolveOrderStatusLabel(o, locale)}</td>
                <td>{codeLabel(t, 'account.paymentStatus', o.paymentStatus)}</td>
                <td className="text-right">
                  {formatMoney(o.total, o.currency, locale)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </TableScroll>
    </div>
  );
}
