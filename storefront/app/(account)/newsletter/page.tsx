import type { ReactNode } from 'react';
import { getSessionCookie } from '../../../lib/session';
import {
  NewsletterConsentRequiredError,
  getNewsletterConsents,
  getSelfNewsletter,
  selfSubscribeNewsletter,
  selfUnsubscribeNewsletter,
} from '../../../lib/api/newsletter';
import { getMe, resendVerificationEmail } from '../../../lib/api/account';
import { ResendVerification } from '../../../components/account/EmailAddressRow';
import { NewsletterConsentList } from '../../../components/newsletter/NewsletterConsentList';
import { newsletterConsentCodes } from '../../../components/newsletter/consent-codes';
import type { Metadata } from 'next';
import { localeRedirect } from '../../../lib/i18n/navigation';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import { format } from '../../../lib/i18n/format';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.newsletter.heading'), robots: { index: false, follow: false } };
}

/**
 * Customer account newsletter panel (feature 048, US9). Shows whether the
 * signed-in customer is subscribed and which tags they hold, and lets them
 * subscribe / unsubscribe (with an optional reason).
 *
 * Feature 196 (`specs/196-newsletter-consents/` US6-4, FR-019): subscribing offers the newsletter's
 * consent definitions for the request's channel, in the page language — the required ones required —
 * and sends the ticked codes with the page language on the request's context. A refusal for missing
 * required consents comes back as `?error=consent&missing=<codes>`, shown at each.
 *
 * An account that has not verified its address is told nothing about the address: it is asked to
 * verify first, and its sign-up is a public form's, answered by the opt-in setting alone
 * (`?signup=`). What still goes to an address the account used before can be ended here, without
 * the address being shown; so can the account's own subscription of the address it has to verify,
 * which then takes the place of the sign-up.
 */
export default async function AccountNewsletterPage({
  searchParams,
}: {
  searchParams?: Promise<{ error?: string; missing?: string; signup?: string; verification?: string }>;
} = {}): Promise<ReactNode> {
  const session = await getSessionCookie();
  if (!session) return await localeRedirect('/login?next=/newsletter');

  const status = await getSelfNewsletter(session);
  const { locale, ctx } = await getServerContext();
  const t = tForLocale(locale);
  const sp = (await searchParams) ?? {};
  const consents = status.subscribed ? [] : await getNewsletterConsents(ctx);
  const missing = sp.error === 'consent' ? newsletterConsentCodes((sp.missing ?? '').split(',')) : [];
  // A missing code this page does not show: the consents changed since it was rendered.
  const unknownMissing = sp.error === 'consent' && (missing.length === 0 || missing.some((code) => !(consents ?? []).some((c) => c.code === code)));

  // Whose address it is and whether an operator is looking on: asked only where the page needs it.
  const me = status.canManage ? null : await getMe(session);

  // The page then cannot show the subscription itself.
  const answersSignup = !status.canManage;

  async function subscribe(formData: FormData): Promise<void> {
    'use server';
    const s = await getSessionCookie();
    if (!s) return await localeRedirect('/login?next=/newsletter');
    const { locale: language, ctx: requestCtx } = await getServerContext();
    const codes = newsletterConsentCodes(formData.getAll('consents'));
    let answer: 'pending' | 'active';
    try {
      ({ status: answer } = await selfSubscribeNewsletter(s, { ...(codes.length > 0 ? { consents: codes } : {}), language }, requestCtx));
    } catch (err) {
      if (err instanceof NewsletterConsentRequiredError) {
        const refused = newsletterConsentCodes(err.missingConsentCodes);
        return await localeRedirect(`/newsletter?error=consent&missing=${refused.join(',')}`);
      }
      throw err;
    }
    return await localeRedirect(answersSignup ? `/newsletter?signup=${answer}` : '/newsletter');
  }

  async function unsubscribe(formData: FormData): Promise<void> {
    'use server';
    const s = await getSessionCookie();
    if (!s) return await localeRedirect('/login?next=/newsletter');
    const reason = String(formData.get('reason') ?? '').trim();
    await selfUnsubscribeNewsletter(s, reason ? { reason } : {});
    return await localeRedirect('/newsletter');
  }

  async function endEarlierAddress(): Promise<void> {
    'use server';
    const s = await getSessionCookie();
    if (!s) return await localeRedirect('/login?next=/newsletter');
    await selfUnsubscribeNewsletter(s, { earlierAddress: true });
    return await localeRedirect('/newsletter');
  }

  async function resendVerification(): Promise<void> {
    'use server';
    const s = await getSessionCookie();
    if (!s) return await localeRedirect('/login?next=/newsletter');
    const { ctx: requestCtx } = await getServerContext();
    let asked = true;
    try {
      await resendVerificationEmail(s, requestCtx);
    } catch {
      asked = false;
    }
    // Outside the `try`: `redirect` throws by design.
    return await localeRedirect(`/newsletter?verification=${asked ? 'sent' : 'error'}`);
  }

  return (
    <section className="space-y-4">
      <h1>{t('account.newsletter.heading')}</h1>
      {status.earlierAddress ? (
        <form action={endEarlierAddress} className="flex flex-col gap-2 rounded-lg border border-line p-4 sm:max-w-md">
          <p className="m-0 text-sm">{t('account.newsletter.earlierAddress')}</p>
          <button type="submit" className="btn btn--outline self-start">
            {t('account.newsletter.earlierAddress.end')}
          </button>
        </form>
      ) : null}
      {me ? (
        <div className="flex flex-col gap-2 rounded-lg border border-line p-4 text-sm sm:max-w-md">
          <p className="m-0">{t('account.newsletter.verifyFirst')}</p>
          {me.impersonation === null ? (
            <ResendVerification
              locale={locale}
              email={me.customerAccount.email}
              resendAction={resendVerification}
              sent={sp.verification === 'sent'}
              failed={sp.verification === 'error'}
            />
          ) : null}
          <p className="m-0 text-muted">{t('account.newsletter.verifyFirst.unsubscribe')}</p>
        </div>
      ) : null}
      {status.unverifiedAddress ? (
        <form action={unsubscribe} className="flex flex-col gap-2 sm:max-w-md">
          <p className="m-0 text-sm">{t('account.newsletter.unverifiedAddress')}</p>
          <button type="submit" className="btn btn--outline self-start">
            {t('account.newsletter.unsubscribe')}
          </button>
        </form>
      ) : status.subscribed ? (
        <>
          <p className="text-sm">{t('account.newsletter.subscribed')}</p>
          {status.tags.length > 0 ? (
            <p className="text-sm text-muted">
              {format(t('account.newsletter.tags'), { tags: status.tags.map((tag) => tag.name).join(', ') })}
            </p>
          ) : null}
          <form action={unsubscribe} className="flex flex-col gap-2 sm:max-w-md">
            <textarea name="reason" rows={2} placeholder={t('account.newsletter.reason')} className="rounded border border-line-strong px-3 py-2 text-sm" />
            <button type="submit" className="btn btn--outline self-start">
              {t('account.newsletter.unsubscribe')}
            </button>
          </form>
        </>
      ) : (
        <>
          {status.canManage ? (
            <p className="text-sm">
              {t(status.status === 'pending' ? 'account.newsletter.pending' : 'account.newsletter.notSubscribed')}
            </p>
          ) : sp.signup === 'pending' || sp.signup === 'active' ? (
            <p role="status" className="text-sm">
              {t(`account.newsletter.signedUp.${sp.signup}`)}
            </p>
          ) : null}
          {consents === null ? (
            <p role="status" className="text-sm text-muted">
              {t('newsletter.signup.unavailable')}
            </p>
          ) : (
            <form action={subscribe} className="flex flex-col gap-3 sm:max-w-md">
              <NewsletterConsentList
                consents={consents}
                name="consents"
                required="browser"
                idPrefix="account-newsletter-consent"
                missing={missing}
                errorText={t('account.newsletter.consentMissing')}
              />
              {unknownMissing ? (
                <p role="alert" className="text-sm text-bad">
                  {t('account.newsletter.consentReload')}
                </p>
              ) : null}
              <button type="submit" className="btn btn--primary self-start">
                {t('account.newsletter.subscribe')}
              </button>
            </form>
          )}
        </>
      )}
    </section>
  );
}
