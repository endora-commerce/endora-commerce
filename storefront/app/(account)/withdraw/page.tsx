import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { listMyOrders } from '../../../lib/api/orders';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { tForLocale } from '../../../lib/i18n/messages';
import { formatDay } from '../../../lib/i18n/moment';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { withdrawalHref } from '../../../lib/returns/withdrawal';
import { getServerContext } from '../../../lib/server-context';
import { getSessionCookie } from '../../../lib/session';
import { pageTitle } from '../../../lib/seo/page-title';

/** Not indexed: a signed-in, transactional surface. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.withdraw.heading'), robots: { index: false, follow: false } };
}

/**
 * The way in from the footer (issue #905): which order. The page of each order says whether it can
 * still be withdrawn from, so nothing is asked about orders the customer does not mean.
 */
export default async function WithdrawChooseOrderPage(): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/withdraw');
  const [{ locale, timeZone }, all] = await Promise.all([getServerContext(), listMyOrders(session)]);
  const t = tForLocale(locale);
  const orders = all.filter((order) => order.status !== 'cancelled');
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <h1>{t('account.withdraw.heading')}</h1>
      <p>{t('account.withdraw.choose.intro')}</p>
      {orders.length === 0 ? (
        <p>{t('returns.new.noOrders')}</p>
      ) : (
        <>
          <h2>{t('account.withdraw.chooseOrder')}</h2>
          <ul>
            {orders.map((order) => (
              <li key={order.id}>
                <LocalizedLink href={withdrawalHref(order.id)} className="b2b-account__link b2b-account__link--standalone">
                  {order.businessId} — {formatDay(order.placedAt, locale, timeZone)}
                </LocalizedLink>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
