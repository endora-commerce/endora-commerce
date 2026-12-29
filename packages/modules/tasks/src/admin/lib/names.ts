import type { ContentLanguageOffer } from '@endora-commerce/admin-kit/components';

/**
 * The name of a Task status or priority, written in every enabled translation
 * language (issue #2583, owner ruling of 2026-12-15) — the returns status and
 * reason editors' model (#2713).
 *
 * The form starts from the whole stored map, so a language the Languages
 * screen no longer enables is drawn (the offer lists it after the enabled
 * ones) and sent back. The update replaces the stored map with what is sent,
 * so a cleared field is a language no longer named.
 */

/** The language the default name and the code of a new record come from, required. */
export const DEFAULT_NAME_LANGUAGE = 'en';

/** The map to send: every language the form holds, trimmed, a cleared one dropped. */
export function namesToSave(draft: Readonly<Record<string, string>>): Record<string, string> {
  const names: Record<string, string> = {};
  for (const [language, value] of Object.entries(draft)) {
    const trimmed = value.trim();
    if (trimmed !== '') names[language] = trimmed;
  }
  return names;
}

/** Whether two name maps name the same languages the same way. */
export function sameNames(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const languages = Object.keys(a);
  return languages.length === Object.keys(b).length && languages.every((language) => a[language] === b[language]);
}

/**
 * The offer with English first: it is the required field, so the set's refusal
 * is said at it, and the code of a new record follows it. English is always
 * enabled; a degraded offer is left as it is.
 */
export function englishFirst(offer: ContentLanguageOffer): ContentLanguageOffer {
  if (offer.degraded !== null) return offer;
  return {
    ...offer,
    editable: [DEFAULT_NAME_LANGUAGE, ...offer.editable.filter((language) => language !== DEFAULT_NAME_LANGUAGE)],
  };
}
