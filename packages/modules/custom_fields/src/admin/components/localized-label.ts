import type { ContentLanguageOffer } from '@endora-commerce/admin-kit/components';
import type { LocalizedLabel } from '@endora-commerce/contracts';

/**
 * The page's language offer for one text (issue #2599): the offered languages,
 * then the ones `stored` holds that are not offered — switched off since — so
 * their text stays editable and is kept on save. A page asks for the languages
 * once and every row widens that answer by its own texts.
 */
export function offerFor(offer: ContentLanguageOffer, stored: readonly string[]): ContentLanguageOffer {
  const known = new Set(offer.editable.map((code) => code.toLowerCase()));
  const extra = [...new Set(stored)].filter((code) => code !== '' && !known.has(code.toLowerCase()));
  return extra.length === 0 ? offer : { ...offer, editable: [...offer.editable, ...extra] };
}

/**
 * The same offer without its status line, for a repeated set of fields under
 * one that already says it; `null` while the languages load, when there is
 * nothing to draw yet.
 */
export function withoutStatus(offer: ContentLanguageOffer): ContentLanguageOffer | null {
  return offer.degraded === 'loading' ? null : { ...offer, degraded: null };
}

/** `texts` with one language changed; emptied, it is taken out, so a text typed and deleted again is no change. */
export function withText(texts: Readonly<Record<string, string>>, language: string, text: string): Record<string, string> {
  const next = { ...texts, [language]: text };
  if (text === '') delete next[language];
  return next;
}

/** `set` with one member in or out. */
export function withMember<T>(set: ReadonlySet<T>, member: T, present: boolean): ReadonlySet<T> {
  if (set.has(member) === present) return set;
  const next = new Set(set);
  if (present) next.add(member);
  else next.delete(member);
  return next;
}

/** Whether two labels hold the same text for every language. */
export function sameLabel(a: LocalizedLabel, b: LocalizedLabel): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  return [...keys].every((key) => a[key] === b[key]);
}
