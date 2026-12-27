/**
 * Feature 155 (D3/D4, research R10) — a per-language JSONB value (a product's
 * `name`) in one language: the one picker every minimum refusal names a product
 * with, so the name is in the language the refusal's sentence is written in.
 *
 * The caller passes the language the response is answered in — on a request,
 * `request.responseLanguage()` from `@endora-commerce/platform/http` — never a tag
 * parsed out of `Accept-Language` on its own.
 *
 * Tries, skipping empty values:
 *   1. the exact key (`pl`, or `pl-PL` when that is what was asked for);
 *   2. the first key of the same primary language (`pl` → `pl-PL`, `pl-PL` → `pl`);
 *   3. `en-US`, then `en`;
 *   4. the first value;
 *   5. the empty string.
 *
 * Pure and dependency-free.
 */
export function pickLocalized(
  field: Readonly<Record<string, string>> | null | undefined,
  language: string | null | undefined,
): string {
  if (!field) return '';
  if (language) {
    const exact = field[language];
    if (exact) return exact;
    const primary = language.split('-', 1)[0]!.toLowerCase();
    for (const [key, value] of Object.entries(field)) {
      if (!value) continue;
      const lowered = key.toLowerCase();
      if (lowered === primary || lowered.startsWith(`${primary}-`)) return value;
    }
  }
  if (field['en-US']) return field['en-US'];
  if (field['en']) return field['en'];
  for (const value of Object.values(field)) {
    if (value) return value;
  }
  return '';
}

/**
 * Issue #2437 — operator content stored per language (a status's `name`, a
 * custom field's `label`, a clause's `text`) read for `language`, any enabled
 * translation language. Tries, skipping blank values:
 *   1. the exact key;
 *   2. a key of the same primary language (`de` → `de-AT`, `de-AT` → `de`);
 *   3. `en`, then a key of primary language `en`.
 * Answers the key that answered, so a snapshot can record the language actually
 * shown, or `null`. Never a third language: unlike {@link pickLocalized} there is
 * no "first value" rung. For a record with a default of its own, use
 * {@link pickOperatorText}, which puts that default before English.
 */
export function operatorTextIn(
  texts: Readonly<Record<string, string>> | null | undefined,
  language: string,
): { readonly language: string; readonly text: string } | null {
  return inLanguage(texts, language) ?? inLanguage(texts, 'en');
}

/**
 * {@link operatorTextIn}'s order with the record's own default (`labelDefault`,
 * `defaultName`) between the reader's language and English (#2437 ruling Q2): the
 * default is text the operator chose, usually in the shop's main language, so a
 * reader of a language the operator wrote nothing in reads it before English.
 * The empty string when nothing fits.
 */
export function pickOperatorText(
  texts: Readonly<Record<string, string>> | null | undefined,
  language: string,
  recordDefault: string | null | undefined,
): string {
  const own = inLanguage(texts, language);
  if (own) return own.text;
  if (recordDefault && recordDefault.trim()) return recordDefault;
  return inLanguage(texts, 'en')?.text ?? '';
}

/**
 * A delivery or payment method's `lang → label` name for `language`: the
 * language itself (`pl` and `pl-PL` count as one), then the record's `default`
 * key, then English, then any value. Checkout, the buyer's preferences and
 * placement all read it here, so an order keeps the name its buyer picked
 * (issue #3287).
 */
export function pickMethodName(
  name: Readonly<Record<string, string>>,
  language: string | null | undefined,
): string {
  return pickOperatorText(name, language ?? '', name['default']) || pickLocalized(name, null);
}

function inLanguage(
  texts: Readonly<Record<string, string>> | null | undefined,
  language: string,
): { readonly language: string; readonly text: string } | null {
  if (!texts) return null;
  const exact = texts[language];
  if (exact && exact.trim()) return { language, text: exact };
  const primary = language.split('-', 1)[0]!.toLowerCase();
  for (const [key, value] of Object.entries(texts)) {
    if (!value || !value.trim()) continue;
    const lowered = key.toLowerCase();
    if (lowered === primary || lowered.startsWith(`${primary}-`)) return { language: key, text: value };
  }
  return null;
}
