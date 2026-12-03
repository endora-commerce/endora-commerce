import type { ReactNode } from 'react';
import {
  NewsletterConsentRequiredError,
  getNewsletterConsents,
  getNewsletterStatus,
  subscribeNewsletter,
} from '../../lib/api/newsletter';
import { localeRedirect } from '../../lib/i18n/navigation';
import { tForLocale } from '../../lib/i18n/messages';
import { NewsletterConsentList } from './NewsletterConsentList';
import { newsletterConsentCodes } from './consent-codes';

/**
 * Reusable newsletter signup form (feature 048, US1). Server-action form that
 * subscribes the entered email on the given sales channel, attaching any
 * preset tags (e.g. a "Promotions" footer form passes `tags={['promotions']}`).
 * Renders nothing when the newsletter module is disabled. Redirects to a
 * thank-you page reflecting the opt-in outcome.
 *
 * `locale` is the page language (issue #85): the form's words, and the default
 * `title`, are the catalogue's in that language.
 *
 * Feature 194 (`specs/194-newsletter-consents/` FR-019): the newsletter's consent definitions for
 * the channel are offered, the required ones required, and the ticked codes are sent with the page
 * language; a refusal for missing required consents lands on `?status=error&reason=consent`.
 */
export async function NewsletterSignup({
  channelCode,
  tags,
  title,
  locale,
}: {
  channelCode: string;
  tags?: string[];
  title?: string;
  locale: string;
}): Promise<ReactNode> {
  const t = tForLocale(locale);
  const status = await getNewsletterStatus(channelCode);
  if (!status.enabled) return null;
  const consents = await getNewsletterConsents({ salesChannelCode: channelCode, locale });

  async function action(formData: FormData): Promise<void> {
    'use server';
    const email = String(formData.get('email') ?? '').trim();
    if (!email) return await localeRedirect('/newsletter/subscribed?status=error');
    const codes = newsletterConsentCodes(formData.getAll('consents'));
    let status: 'pending' | 'active' = 'pending';
    try {
      const res = await subscribeNewsletter({
        email,
        channelCode,
        ...(tags ? { tags } : {}),
        source: 'storefront',
        ...(codes.length > 0 ? { consents: codes } : {}),
        language: locale,
      });
      status = res.status;
    } catch (err) {
      if (err instanceof NewsletterConsentRequiredError) {
        return await localeRedirect('/newsletter/subscribed?status=error&reason=consent');
      }
      return await localeRedirect('/newsletter/subscribed?status=error');
    }
    return await localeRedirect(`/newsletter/subscribed?status=${status}`);
  }

  return (
    <form action={action} className="newsletter-signup flex flex-col gap-2">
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
      <button type="submit" className="rounded bg-primary px-4 py-2 text-sm font-medium text-primary-foreground">
        {t('content.newsletter.signup.submit')}
      </button>
      </div>
      <NewsletterConsentList consents={consents} name="consents" required="browser" idPrefix="newsletter-signup-consent" />
    </form>
  );
}
