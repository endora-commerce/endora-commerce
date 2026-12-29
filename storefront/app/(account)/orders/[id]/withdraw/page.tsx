import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { WithdrawalForm, WithdrawalUnavailable } from '../../../../../components/returns/WithdrawalForm';
import { WithdrawalNotYours } from '../../../../../components/returns/WithdrawalNotYours';
import { getShopInfo } from '../../../../../lib/api/shop';
import { tForLocale } from '../../../../../lib/i18n/messages';
import { withdrawalPage } from '../../../../../lib/returns/withdrawal-page';
import { getServerContext } from '../../../../../lib/server-context';
import { pageTitle } from '../../../../../lib/seo/page-title';

/** Not indexed: a signed-in, transactional surface. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.withdraw.heading'), robots: { index: false, follow: false } };
}

/** The withdrawal function of one order (issue #905): where the confirmation e-mail's link leads. */
export default async function WithdrawPage({ params }: { params: Promise<{ id: string }> }): Promise<ReactNode> {
  const { id } = await params;
  const { availability, draft } = await withdrawalPage(id);
  const { locale, ctx } = await getServerContext();
  if (!availability) return <WithdrawalNotYours locale={locale} />;
  const asksShop =
    availability.reason === 'not_consumer' ||
    availability.reason === 'period_ended' ||
    (availability.reason === 'nothing_to_withdraw' && availability.lines.some((line) => line.underComplaintQty));
  const shop = asksShop ? await getShopInfo(ctx) : null;
  return (
    <div className="b2b-auth b2b-stacked max-w-[720px]">
      <h1>{tForLocale(locale)('account.withdraw.heading')}</h1>
      {availability.available ? (
        <WithdrawalForm orderId={id} availability={availability} draft={draft} locale={locale} />
      ) : (
        <WithdrawalUnavailable
          orderId={id}
          availability={availability}
          locale={locale}
          {...(shop ? { contact: { email: shop.supportEmail || shop.contactEmail, phone: shop.phone } } : {})}
        />
      )}
    </div>
  );
}
