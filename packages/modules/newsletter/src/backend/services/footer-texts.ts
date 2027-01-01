import type { AdminI18nTranslatePort } from '@endora-commerce/contracts';
import type { EmailLayoutTexts } from '@endora-commerce/email-components/defaults/layout-texts';
import { NEWSLETTER_LAYOUT_TEXT_KEYS } from '@endora-commerce/email-components/defaults/newsletter-footer';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/** The default footer's texts of a message written in `language` and sent for `salesChannelId`. */
export type NewsletterFooterTexts = (
  language: string | undefined,
  salesChannelId: string | null,
) => Promise<EmailLayoutTexts>;

/**
 * Reads the texts of a newsletter's default footer from the `core` bundle (issue #2520), so every
 * enabled language and a wording set on the Translations screen reach the e-mail. A text the bundle
 * cannot give is left out and the built-in one stands; so does a language that is not switched on.
 * The link's address is not part of them.
 */
export function newsletterFooterTexts(i18n: Pick<AdminI18nTranslatePort, 'translate'>): NewsletterFooterTexts {
  return async (language, salesChannelId) => {
    const bundleLanguage = messageLanguageOf(language);
    if (language && bundleLanguage !== language.split('-')[0]?.toLowerCase()) return {};
    const texts: { footerReason?: string; footerUnsubscribe?: string } = {};
    for (const field of ['footerReason', 'footerUnsubscribe'] as const) {
      const key = NEWSLETTER_LAYOUT_TEXT_KEYS[field];
      try {
        const text = await i18n.translate('core', key, bundleLanguage, undefined, { channel: salesChannelId });
        if (text.trim() !== '' && text !== `core.${key}`) texts[field] = text;
      } catch (error) {
        rethrowIfModuleDisabled(error);
        // The built-in text is the answer to an unreadable bundle: a mailing goes out with it.
      }
    }
    return texts;
  };
}
