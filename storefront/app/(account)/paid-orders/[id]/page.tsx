import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getSessionCookie } from '../../../../lib/session';
import { getServerContext } from '../../../../lib/server-context';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { tForLocale } from '../../../../lib/i18n/messages';
import { format } from '../../../../lib/i18n/format';
import { getPaidOrder } from '../../../../lib/api/related-payers';
import { readAmountSide } from '../../../../lib/orders/amount-side';
import { PaidOrderDetailView } from '../../../../components/account/PaidOrders';
import { recordTitle } from '../../../../lib/seo/page-title';

/** Not indexed: an authenticated surface (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010). */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }): Promise<Metadata> {
  const { id } = await params;
  const title = await recordTitle(async () => {
    const [session, { ctx }] = await Promise.all([getSessionCookie(), getServerContext()]);
    const order = session ? await getPaidOrder(session, ctx, id) : null;
    return order ? ['account.paidOrders.heading.detail', { number: order.businessId }] : null;
  }, 'account.paidOrders.heading');
  return { title, robots: { index: false, follow: false } };
}

/**
 * `specs/182-related-payers/` FR-071 — one order billed to this Organization, read-only, with
 * its invoices (RP-13). Any order that does not name the caller's Organization as payer is not
 * found, exactly as one that does not exist (FR-072).
 */
export default async function PaidOrderPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactNode> {
  const { id } = await params;
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(`/login?next=/paid-orders/${id}`);
  const { locale, ctx, modules, timeZone } = await getServerContext();
  if (!modules.isPresent('related_payers')) notFound();
  const order = await getPaidOrder(session, ctx, id);
  if (!order) notFound();
  const t = tForLocale(locale);

  return (
    <div className="b2b-auth max-w-[820px]">
      <h1>{format(t('account.paidOrders.heading.detail'), { number: order.businessId })}</h1>
      <PaidOrderDetailView order={order} locale={locale} timeZone={timeZone} side={await readAmountSide(order.items, ctx)} />
    </div>
  );
}
