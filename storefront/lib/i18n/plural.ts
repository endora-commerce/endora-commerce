/**
 * The catalogue's plural forms (issue #85).
 *
 * The catalogue has no plural engine: a counted sentence is keyed once per form
 * — `<key>.one`, `<key>.few`, `<key>.many`, `<key>.other`, the pattern
 * `lineGroups.summary.items.*` set — and the form is chosen here with
 * `Intl.PluralRules`. Polish needs all four (1 pozycja · 2–4 pozycje ·
 * 5–21 pozycji, 12–14 included · 1,5 pozycji); English uses `one` and `other`
 * and writes the same sentence under `few` and `many`.
 *
 * A form a language has beyond these four (`zero`, `two`) falls back to
 * `other`, so a key is never missing.
 *
 * **Superseded** by `t.plural(base, count)`; the remaining call sites move in #2436.
 * Prefer `t.plural(base, count)` (`./messages`, spec 206): it selects the form
 * with the rules of the language whose group answers — the page's, or English
 * when the page's language has no text for the group — so forms are never mixed
 * across languages (FR-015). `pluralKey` selects with the reader's rules and
 * then falls back key by key, which is right only for a language the catalogue
 * ships whole.
 */
export type PluralForm = 'one' | 'few' | 'many' | 'other';

export function pluralForm(count: number, locale: string): PluralForm {
  let form: Intl.LDMLPluralRule;
  try {
    form = new Intl.PluralRules(locale).select(count);
  } catch {
    form = new Intl.PluralRules('en-US').select(count);
  }
  return form === 'one' || form === 'few' || form === 'many' ? form : 'other';
}

/** The catalogue key of `base`'s form for `count` — `pluralKey('commerce.cart.subheading', 3, 'pl-PL')`. */
export function pluralKey<B extends string>(base: B, count: number, locale: string): `${B}.${PluralForm}` {
  return `${base}.${pluralForm(count, locale)}`;
}
