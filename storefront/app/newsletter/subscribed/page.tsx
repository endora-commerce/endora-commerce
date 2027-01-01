import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { NewsletterSignup } from '../../../components/newsletter/NewsletterSignup';
import { offersNewsletterSignup } from '../../../lib/api/newsletter';
import { LocalizedLink } from '../../../lib/i18n/localized-link';
import { tForLocale } from '../../../lib/i18n/messages';
import { getServerContext } from '../../../lib/server-context';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('content.newsletter.heading'), robots: { index: false, follow: false } };
}

/**
 * Newsletter signup outcome page (feature 048, US1). A sign-up that failed or was
 * refused gets the form again, below the reason, wherever the shop offers one.
 */
export default async function NewsletterSubscribedPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; newsletter?: string; reason?: string; missing?: string }>;
}): Promise<ReactNode> {
  const { status, ...outcome } = await searchParams;
  const { locale, ctx, anonymousAccess, modules } = await getServerContext();
  const t = tForLocale(locale);
  const failed = status === 'error';
  const message =
    status === 'active'
      ? t('content.newsletter.subscribed.active')
      : failed
        ? // Feature 196: the required consents were not all given.
          t(outcome.reason === 'consent' ? 'content.newsletter.subscribed.consent' : 'content.newsletter.subscribed.error')
        : t('content.newsletter.subscribed.pending');
  const channelCode = ctx.salesChannelCode;
  const form =
    failed && channelCode && (await offersNewsletterSignup(ctx, { anonymousAccess, modules }))
      ? await NewsletterSignup({ channelCode, ctx, locale, returnTo: '/newsletter/subscribed?status=error', outcome })
      : null;
  return (
    <div className="mx-auto max-w-lg px-4 py-16 text-center">
      <h1 className="text-2xl font-semibold">{t('content.newsletter.heading')}</h1>
      <p role={failed ? 'alert' : 'status'} className="mt-4 text-muted-foreground">
        {message}
      </p>
      {form ? <div className="mt-6 text-left">{form}</div> : null}
      <p className="mt-6">
        <LocalizedLink href="/" className="underline">
          {t('content.gone.home')}
        </LocalizedLink>
      </p>
    </div>
  );
}
