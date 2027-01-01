import { isPolishLocale } from '../render/order-labels.js';

/**
 * The texts of the shared layout every e-mail is drawn in. The default footer is
 * stored in English for every language, so its text is put into the e-mail's
 * language when the e-mail is rendered (issue #3076). Only the untouched default
 * is: a footer an operator wrote is never recognised here and stays as saved.
 */
export const DEFAULT_FOOTER_TEXT =
  'This is an automatic message from our store.\n' +
  '<a href="{{var unsubscribeUrl}}">Unsubscribe</a>';

/**
 * The default until 0.118.0, for reading only: a shop set up before then has it stored, so it is
 * still the untouched default there (issue #3822).
 */
const FORMER_DEFAULT_FOOTER_TEXT =
  'You are receiving this email because of activity related to your account.\n' +
  '<a href="{{var unsubscribeUrl}}">Unsubscribe</a>';

/** The alternative text the default header gives the logo. */
export const DEFAULT_LOGO_ALT = 'Logo';

/** The `core` bundle key of each translated text, as `ORDER_LABEL_KEYS` is for the order labels. */
export const LAYOUT_TEXT_KEYS = {
  footerReason: 'emailComponents.defaultFooter.reason',
  footerUnsubscribe: 'emailComponents.defaultFooter.unsubscribe',
} as const;

/** What a caller resolved itself; a field it supplies wins over the built-in one. */
export interface EmailLayoutTexts {
  footerReason?: string;
  footerUnsubscribe?: string;
  /** Stands for the logo where the default header only says "Logo". */
  shopName?: string;
}

/**
 * A resolved text is words that go into a template: the directives are run over it afterwards, and an
 * unclosed `{{if}}` would take everything after it along, the unsubscribe link included, as an
 * unclosed tag or comment would. Only a whole `{{var …}}` keeps its meaning.
 */
function asWords(text: string): string {
  return text.replace(/</g, '&lt;').replace(/\{(?=\{)(?!\{\s*var\b[^{}]*\}\})/g, '{ ');
}

/** A footer's text in `language` when it is the untouched default, else as it is. */
export function footerTextFor(text: string, language: string, texts: EmailLayoutTexts): string {
  if (text !== DEFAULT_FOOTER_TEXT && text !== FORMER_DEFAULT_FOOTER_TEXT) return text;
  const polish = isPolishLocale(language);
  const reason = asWords(
    texts.footerReason ??
      (polish ? 'To automatyczna wiadomość z naszego sklepu.' : 'This is an automatic message from our store.'),
  );
  const unsubscribe = asWords(texts.footerUnsubscribe ?? (polish ? 'Wypisz się' : 'Unsubscribe'));
  return `${reason}\n<a href="{{var unsubscribeUrl}}">${unsubscribe}</a>`;
}

/** A logo's alternative text: the shop's name in place of the default "Logo", or nothing without one. */
export function logoAlt(alt: string, texts: EmailLayoutTexts): string {
  return alt === DEFAULT_LOGO_ALT ? (texts.shopName ?? '') : alt;
}
