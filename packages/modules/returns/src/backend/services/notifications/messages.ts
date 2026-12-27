/**
 * The variables of the four e-mails of `specs/180-off-platform-complaints/`
 * (contracts/settings-emails-events.md §2, research R-5) — pure builders over what
 * a job read, so the wording rules are testable with nothing composed.
 *
 * E-mail *content* is the template's (`module-i18n.md`): what is built here is
 * values — the reference, a kind label in the channel's language, the product
 * list, a date and two links. An empty string is what a template's `{{if}}` reads
 * as absent, so a link that cannot be built is `''`, never a broken URL.
 */

import { pickOperatorText, translationLanguageOf, type TranslationLanguage } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * This module's bundle read in a translation language — `_i18n`'s resolver, which
 * answers `returns.<key>` for a key it cannot find.
 */
export type ReturnsBundle = (key: string, language: TranslationLanguage) => Promise<string>;

const ENGLISH_KIND_LABELS: Record<'return' | 'complaint', string> = { return: 'Return', complaint: 'Complaint' };

/**
 * The language a value of the e-mail is read in (issue #2457): the tag itself
 * while its primary language is an enabled translation language, else English —
 * the language the e-mail's body is then sent in.
 */
function readerLanguage(language: string): string {
  return messageLanguageOf(language) === translationLanguageOf(language) ? language : 'en';
}

/**
 * `Return` / `Complaint` in the e-mail's language (issue #2457): this module's
 * bundle in the language's primary subtag while it is enabled, else English, so
 * an operator's translation applies. The English label without a bundle, or when
 * it has no entry or fails.
 */
export async function kindLabel(
  kind: 'return' | 'complaint',
  language: string,
  bundle?: ReturnsBundle,
): Promise<string> {
  const english = ENGLISH_KIND_LABELS[kind];
  if (!bundle) return english;
  const key = `notifications.kind.${kind}`;
  try {
    const text = await bundle(key, messageLanguageOf(language));
    return text && text !== key && text !== `returns.${key}` ? text : english;
  } catch {
    return english;
  }
}

/** `2 × Widget, 1 × Gadget`. */
export function productList(lines: ReadonlyArray<{ productName: string; quantity: number }>): string {
  return lines.map((l) => `${l.quantity} × ${l.productName}`).join(', ');
}

/** The filing moment, as a date and a time in the shop's zone and the e-mail's language. */
export function formatSubmittedAt(at: Date, language: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeStyle: 'short', timeZone }).format(at);
  } catch {
    return at.toISOString();
  }
}

/**
 * The moment a withdrawal statement was received, with the zone it is stated in (issue #905;
 * Directive 2011/83 art. 11a(4) asks for the date and the time): `13 Nov 2026, 10:30 CET`.
 */
export function formatReceivedAt(at: Date, language: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(language, {
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
      timeZoneName: 'short',
      timeZone,
    }).format(at);
  } catch {
    return at.toISOString();
  }
}

/** The calendar day `at` falls on in the shop's zone, in the e-mail's language: `27 Nov 2026`. */
export function formatDay(at: Date, language: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat(language, { dateStyle: 'medium', timeZone }).format(at);
  } catch {
    return at.toISOString().slice(0, 10);
  }
}

/** `<base>/returns/<id>`, or `''` without a base. */
export function caseLink(base: string | null | undefined, returnCaseId: string): string {
  const trimmed = (base ?? '').trim().replace(/\/+$/, '');
  return trimmed === '' ? '' : `${trimmed}/returns/${returnCaseId}`;
}

/**
 * A status's name in the e-mail's language, in the operator-text order (issue
 * #2457, `pickOperatorText`): the exact tag, then a name of the same primary
 * language, then the default name, then the English name, then the code. A
 * language that is not enabled is read as English.
 */
export function statusNameIn(
  status: { code: string; name: Record<string, string>; defaultName: string },
  language: string,
): string {
  return pickOperatorText(status.name, readerLanguage(language), status.defaultName.trim()).trim() || status.code;
}
