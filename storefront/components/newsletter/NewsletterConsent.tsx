import type { ReactNode } from 'react';
import type { RequestContext } from '../../lib/api/client';
import { getNewsletterConsents, getNewsletterStatus } from '../../lib/api/newsletter';
import { tForLocale } from '../../lib/i18n/messages';
import { NewsletterConsentGuard } from './NewsletterConsentGuard';
import { NewsletterConsentList } from './NewsletterConsentList';

/**
 * The registration form's newsletter consents (feature 048; `specs/196-newsletter-consents/` US6,
 * FR-019): one checkbox per consent definition that applies to the request's channel, with its text
 * in the page language, read from the newsletter (`getNewsletterConsents`) — no longer the
 * `newsletter_consent` CMS block, so the CMS being off changes nothing here.
 *
 * Each box posts its code as `newsletterConsents`. None is `required` to the browser: registration
 * never waits on the newsletter. A ticked box asks for every required one too
 * (`NewsletterConsentGuard`); the action subscribes only when at least one is ticked. Renders nothing
 * while the newsletter is disabled or offers no consent.
 */
export async function NewsletterConsent({
  channelCode,
  ctx,
}: {
  channelCode: string;
  ctx: RequestContext;
}): Promise<ReactNode> {
  const status = await getNewsletterStatus(channelCode);
  if (!status.enabled) return null;
  const consents = await getNewsletterConsents(ctx);
  if (consents === null || consents.length === 0) return null;
  const t = tForLocale(ctx.locale ?? '');
  return (
    <fieldset className="b2b-auth__consent">
      <legend className="sr-only">{t('auth.registerCustomer.newsletterLegend')}</legend>
      <NewsletterConsentList
        consents={consents}
        name="newsletterConsents"
        required="data"
        idPrefix="register-newsletter-consent"
        className="b2b-auth__consent-list"
      />
      <NewsletterConsentGuard message={t('auth.registerCustomer.newsletterPartial')} />
    </fieldset>
  );
}
