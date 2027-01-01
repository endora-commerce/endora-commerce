import { formatMoment, translationLanguageOf } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * The day a link or a request expires, in the time zone of its sales channel (issue #2991) and in
 * the form of the language the message is sent in: a language with no message texts of its own is
 * sent in English, and so is its date.
 */
export function expiryDay(expiresAt: Date, language: string, timeZone: string): string {
  const reader = messageLanguageOf(language) === translationLanguageOf(language) ? language : 'en';
  return formatMoment(expiresAt, reader, timeZone, { dateStyle: 'long' });
}
