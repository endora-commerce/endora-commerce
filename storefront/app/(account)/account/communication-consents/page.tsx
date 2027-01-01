import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import type { CommunicationConsentProofKeeping, MyCommunicationConsent } from '@endora-commerce/contracts';
import { CartSubmitButton } from '../../../../components/CartSubmitButton';
import { FocusOnFragment } from '../../../../components/account/FocusOnFragment';
import { FocusOnMount } from '../../../../components/account/FocusOnMount';
import { getOwnConsents } from '../../../../lib/api/communication-consents';
import { CONSENTS_HEADING_ID, CONSENTS_PATH, CONSENTS_SIGN_IN_PATH } from '../../../../lib/consent/withdraw-landing';
import { format } from '../../../../lib/i18n/format';
import { LocalizedLink } from '../../../../lib/i18n/localized-link';
import { tForLocale } from '../../../../lib/i18n/messages';
import { localeRedirect } from '../../../../lib/i18n/navigation';
import { getServerContext } from '../../../../lib/server-context';
import { getSessionCookie } from '../../../../lib/session';
import { withdrawOwnConsentAction } from './actions';
import { formatDay } from '../../../../lib/i18n/moment';
import { pageTitle } from '../../../../lib/seo/page-title';

/** Not indexed: one customer's own record. */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('communicationConsents.list.heading'), robots: { index: false, follow: false } };
}

/**
 * *E-mail consents* (`specs/215-product-reviews/` contracts/communication-consents.md §7): the
 * customer's active consents, each with the text they agreed to and a button that withdraws it. The
 * page belongs to no module that can be switched off, and a consent whose module is off is listed all
 * the same, without its name.
 */
export default async function CommunicationConsentsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; consent?: string }>;
}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect(CONSENTS_SIGN_IN_PATH);
  const [{ status, consent: answeredFor }, { locale, ctx, timeZone }] = await Promise.all([searchParams, getServerContext()]);
  const t = tForLocale(locale);
  const list = await getOwnConsents(session, ctx.salesChannelCode, ctx.locale).catch(() => null);
  const withdrawn = status === 'withdrawn';

  return (
    <>
      {/* The margin keeps the heading clear of the sticky header when it takes the focus. */}
      <h1 id={CONSENTS_HEADING_ID} tabIndex={-1} className="scroll-mt-32 focus:outline-none">
        {t('communicationConsents.list.heading')}
      </h1>
      <FocusOnFragment targetId={CONSENTS_HEADING_ID} />
      <div role="status" className="text-fg-soft [&:not(:empty)]:mt-3">
        {/* Keyed by what was withdrawn, so the next withdrawal in a row is announced and focused too. */}
        {withdrawn ? <span key={String(answeredFor)}>{t('communicationConsents.list.withdrawn')}</span> : ''}
      </div>
      {withdrawn ? <FocusOnMount key={String(answeredFor)} targetId={CONSENTS_HEADING_ID} /> : null}
      {status === 'error' ? (
        <p key={String(answeredFor)} role="alert" className="mt-3 rounded-sm border border-line bg-surface-alt px-[12px] py-[8px]">
          {t('communicationConsents.withdraw.unavailable')}
        </p>
      ) : null}
      {list === null ? (
        <div role="alert" className="mt-4 grid gap-2">
          <p className="m-0">{t('communicationConsents.list.loadError')}</p>
          <p className="m-0">
            <LocalizedLink href={CONSENTS_PATH} className="btn btn--outline btn--sm min-h-[44px]">
              {t('communicationConsents.list.retry')}
            </LocalizedLink>
          </p>
        </div>
      ) : list.consents.length === 0 ? (
        <p className="mt-4">{t('communicationConsents.list.empty')}</p>
      ) : (
        <>
          <p className="mt-2 text-fg-soft">{t('communicationConsents.list.intro')}</p>
          {list.proofKeeping ? (
            <p data-testid="consent-proof-notice" className="mt-2 text-[13px] text-fg-soft">
              {proofKeepingNotice(list.proofKeeping, t)}
            </p>
          ) : null}
          <ul className="mt-4 grid list-none gap-3 p-0">
            {list.consents.map((consent) => (
              <ConsentRow key={consent.id} consent={consent} locale={locale} timeZone={timeZone} t={t} />
            ))}
          </ul>
        </>
      )}
    </>
  );
}

function ConsentRow({
  consent,
  locale,
  timeZone,
  t,
}: {
  consent: MyCommunicationConsent;
  locale: string;
  timeZone: string;
  t: ReturnType<typeof tForLocale>;
}): ReactNode {
  const textId = `consent-${consent.id}`;
  const date = formatDay(consent.grantedAt, locale, timeZone);
  return (
    <li className="grid justify-items-start gap-2 rounded-sm border border-line px-[14px] py-[12px]">
      {consent.label ? <h2 className="m-0 text-[15px] font-semibold">{consent.label}</h2> : null}
      {consent.shopName ? <p className="m-0 text-[13px] text-fg-soft">{format(t('communicationConsents.list.shop'), { shop: consent.shopName })}</p> : null}
      <p id={textId} className="m-0 whitespace-pre-line break-words">
        {consent.text}
      </p>
      <p className="m-0 text-[13px] text-fg-soft">{format(t(GRANTED[consent.source] ?? 'communicationConsents.list.granted'), { date })}</p>
      <form action={withdrawOwnConsentAction}>
        <input type="hidden" name="consentId" value={consent.id} />
        <CartSubmitButton
          className="btn btn--outline btn--sm min-h-[44px]"
          describedBy={textId}
          label={t('communicationConsents.list.withdraw')}
          {...(consent.label ? { accessibleLabel: withdrawNameOf(consent.label, consent.shopName, t) } : {})}
          pendingLabel={t('communicationConsents.withdraw.pending')}
        />
      </form>
    </li>
  );
}

/**
 * What is kept of the consents once the account is deleted (issue #3755), for the period and with the address
 * the backend states. An older backend states neither, and then the page says nothing.
 */
function proofKeepingNotice(keeping: CommunicationConsentProofKeeping, t: ReturnType<typeof tForLocale>): string {
  return [
    t(keeping.addressKept ? 'communicationConsents.list.proofKept.address' : 'communicationConsents.list.proofKept.noAddress'),
    t.plural('communicationConsents.list.proofKept.period', keeping.years),
    t('communicationConsents.list.proofKept.access'),
  ].join(' ');
}

/** Names the button after its consent, and after the shop, since one consent can be given in each. */
function withdrawNameOf(label: string, shop: string | null, t: ReturnType<typeof tForLocale>): string {
  return shop === null
    ? format(t('communicationConsents.list.withdrawNamed'), { label })
    : format(t('communicationConsents.list.withdrawNamedShop'), { label, shop });
}

/** Where the consent was given. A source this storefront does not know is not named. */
const GRANTED: Partial<Record<string, 'communicationConsents.list.grantedCheckout' | 'communicationConsents.list.grantedAccount'>> = {
  checkout: 'communicationConsents.list.grantedCheckout',
  account: 'communicationConsents.list.grantedAccount',
};
