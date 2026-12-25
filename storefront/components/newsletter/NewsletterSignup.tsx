import type { ReactNode } from 'react';
import {
  NewsletterConsentRequiredError,
  getNewsletterConsents,
  subscribeNewsletter,
} from '../../lib/api/newsletter';
import type { RequestContext } from '../../lib/api/client';
import { getServerContext } from '../../lib/server-context';
import { localeRedirect } from '../../lib/i18n/navigation';
import { tForLocale } from '../../lib/i18n/messages';
import { CartSubmitButton } from '../CartSubmitButton';
import { NewsletterConsentList } from './NewsletterConsentList';
import { newsletterConsentCodes } from './consent-codes';

/**
 * Reusable newsletter signup form (feature 048, US1). Server-action form that
 * subscribes the entered email on the given sales channel, attaching any
 * preset tags (e.g. a "Promotions" footer form passes `tags={['promotions']}`).
 * Rendered only where `offersNewsletterSignup` says so. Redirects to a
 * thank-you page reflecting the opt-in outcome. When the consents cannot be read it says that
 * signing up is not possible at the moment instead of standing without them (issue #3178).
 *
 * `locale` is the page language (issue #85): the form's words, and the default
 * `title`, are the catalogue's in that language.
 *
 * Feature 196 (`specs/196-newsletter-consents/` FR-019): the newsletter's consent definitions for
 * the channel are offered, the required ones required, and the ticked codes are sent with the page
 * language. A refusal for missing required consents comes back to the form, on the page it sits on
 * (`returnTo`), as `?newsletter=error&reason=consent&missing=<codes>#newsletter-signup` — the
 * vocabulary of the `newsletter.Signup` block — and the page hands those parameters back as
 * `outcome`, so each missing box is marked, as the account page does.
 *
 * `place="footer"` is the form at the foot of every page: the same sign-up in the footer's dark
 * column. The footer has no address of its own to come back to, so its refusal comes back
 * to the form on the outcome page.
 */
export async function NewsletterSignup({
  channelCode,
  ctx,
  tags,
  title,
  locale,
  returnTo,
  outcome,
  place = 'page',
}: {
  channelCode: string;
  /** The page's context: a closed channel answers the consents to the buyer's session only. */
  ctx: RequestContext;
  tags?: string[];
  title?: string;
  locale: string;
  /** The in-site path (query allowed) of the page the form sits on: a consent refusal comes back there. */
  returnTo: string;
  /** The page's `newsletter`, `reason` and `missing` search parameters. */
  outcome?: { newsletter?: string; reason?: string; missing?: string };
  place?: 'page' | 'footer';
}): Promise<ReactNode> {
  const t = tForLocale(locale);
  const consents = await getNewsletterConsents({ ...ctx, salesChannelCode: channelCode, locale });
  if (consents === null) {
    return <p className={place === 'footer' ? 'text-[13px] text-[#a1a1aa]' : 'text-sm text-muted-foreground'}>{t('newsletter.signup.unavailable')}</p>;
  }
  const refused = outcome?.newsletter === 'error' && outcome.reason === 'consent';
  const missing = refused ? newsletterConsentCodes((outcome.missing ?? '').split(',')) : [];
  // A missing code this form does not show: the consents changed since it was rendered.
  const unknownMissing = refused && (missing.length === 0 || missing.some((code) => !consents.some((c) => c.code === code)));

  async function action(formData: FormData): Promise<void> {
    'use server';
    const email = String(formData.get('email') ?? '').trim();
    if (!email) return await localeRedirect('/newsletter/subscribed?status=error');
    const codes = newsletterConsentCodes(formData.getAll('consents'));
    let status: 'pending' | 'active' = 'pending';
    const { ctx: requestCtx, anonymousAccess } = await getServerContext();
    try {
      const res = await subscribeNewsletter({
        email,
        channelCode,
        ...(tags ? { tags } : {}),
        source: 'storefront',
        ...(codes.length > 0 ? { consents: codes } : {}),
        language: locale,
      }, anonymousAccess ? {} : { sessionCookie: requestCtx.viewerSession });
      status = res.status;
    } catch (err) {
      if (err instanceof NewsletterConsentRequiredError) {
        return await localeRedirect(consentRefusalPath(returnTo, newsletterConsentCodes(err.missingConsentCodes)));
      }
      return await localeRedirect('/newsletter/subscribed?status=error');
    }
    return await localeRedirect(`/newsletter/subscribed?status=${status}`);
  }

  if (place === 'footer') {
    return (
      <form action={action} className="newsletter-signup">
        <input
          className="mb-2 w-full rounded-md border border-white/12 bg-white/4 px-2.5 py-2 text-[13px] text-white placeholder:text-[#a1a1aa]"
          type="email"
          name="email"
          placeholder={t('chrome.footer.newsletter.placeholder')}
          aria-label={t('content.newsletter.signup.emailLabel')}
          autoComplete="email"
          required
        />
        <NewsletterConsentList
          consents={consents}
          name="consents"
          required="browser"
          idPrefix="footer-newsletter-consent"
          className="newsletter-consents mb-3 flex flex-col gap-2 text-[12px] text-[#a1a1aa] [&_a]:text-[#d4d4d8] [&_a]:underline [&_a:hover]:text-white"
        />
        <CartSubmitButton className="btn btn--primary btn--block btn--sm" label={t('chrome.footer.newsletter.submit')} />
      </form>
    );
  }

  return (
    <form id={SIGNUP_ANCHOR} action={action} className="newsletter-signup flex flex-col gap-2">
      <div className="flex flex-col gap-2 sm:flex-row">
      <label className="sr-only" htmlFor="newsletter-email">
        {t('content.newsletter.signup.emailLabel')}
      </label>
      <input
        id="newsletter-email"
        type="email"
        name="email"
        required
        placeholder={t('content.newsletter.signup.emailPlaceholder')}
        aria-label={title ?? t('content.newsletter.signup.title')}
        className="flex-1 rounded border px-3 py-2 text-sm"
      />
      <CartSubmitButton
        className="btn btn--primary"
        label={t('content.newsletter.signup.submit')}
      />
      </div>
      <NewsletterConsentList
        consents={consents}
        name="consents"
        required="browser"
        idPrefix="newsletter-signup-consent"
        missing={missing}
        errorText={t('content.newsletter.signup.consentMissing')}
      />
      {unknownMissing ? (
        <p role="alert" className="text-sm text-destructive">
          {t('content.newsletter.signup.consentReload')}
        </p>
      ) : null}
    </form>
  );
}

/** The form's fragment, so a refusal lands on it rather than at the top of the page. */
const SIGNUP_ANCHOR = 'newsletter-signup';

/** The query keys a refusal owns on the page it comes back to. */
const OUTCOME_KEYS = ['newsletter', 'reason', 'missing'] as const;

/** `returnTo` (an in-site path, else `/`) without an earlier outcome, with this refusal on it. */
function consentRefusalPath(returnTo: string, missing: readonly string[]): string {
  const base = 'http://storefront.invalid';
  const inSite = returnTo.startsWith('/') && !returnTo.startsWith('//') && !returnTo.startsWith('/\\');
  const target = new URL(inSite ? returnTo : '/', base);
  for (const key of OUTCOME_KEYS) target.searchParams.delete(key);
  target.searchParams.set('newsletter', 'error');
  target.searchParams.set('reason', 'consent');
  target.searchParams.set('missing', missing.join(','));
  return `${target.pathname}${target.search}#${SIGNUP_ANCHOR}`;
}
