import type { CmsNewsletterSignupText } from '@endora-commerce/cms-components/components/render-context';
import { tForLocale } from '../i18n/messages';

/**
 * The words `newsletter.Signup` shows that the block's own props may leave
 * unset, in the page's language (feature 169, US7, data-model §5.4): the
 * message for a required subscriber attribute left empty, and (feature 196) the
 * one asking to reload when the consents changed. `CmsPageRenderer`
 * hands these to the render context; the block falls back to English without
 * them. A language the catalogue does not carry reads English.
 */
export function newsletterSignupText(language: string): CmsNewsletterSignupText {
  const t = tForLocale(language);
  return {
    fields: t('newsletter.signup.fields'),
    consentReload: t('newsletter.signup.consentReload'),
    // Feature 200: read after a required topics heading, whose asterisk screen readers skip.
    required: t('newsletter.signup.required'),
    topicsLegend: t('newsletter.signup.topicsLegend'),
    // Feature 200 (US3): the messages a block shows where it keeps its English default or none.
    pending: t('newsletter.signup.pending'),
    active: t('newsletter.signup.active'),
    consent: t('newsletter.signup.consent'),
    email: t('newsletter.signup.email'),
    topics: t('newsletter.signup.topics'),
    unavailable: t('newsletter.signup.unavailable'),
  };
}
