/**
 * The copy of Settings → Translations that is keyed by a value: a plural
 * category's field label, a validation finding's sentence, a status, a count.
 * Every key is in `_i18n`'s bundle, which the admin serves as `core`.
 */
import { pluralCategoryOf, type TranslationFinding, type TranslationShape } from '@endora-commerce/contracts';

export type Translate = (key: string, params?: Record<string, string | number>) => string;

/** A plural category's field label; a message's one field is "Text". */
export function formLabel(t: Translate, shape: TranslationShape, category: string): string {
  return shape === 'message' ? t('translations.editor.form.message') : t(`translations.editor.form.${category}`);
}

/** `{a}, {b}` — tokens shown as written, or "none". */
function tokenList(t: Translate, tokens: readonly string[]): string {
  return tokens.length === 0 ? t('translations.finding.none') : tokens.join(', ');
}

export interface FindingContext {
  readonly shape: TranslationShape;
  /** The placeholders the key offers (`count` included for a plural group). */
  readonly placeholders: readonly string[];
  /** The default's tags, one per occurrence. */
  readonly tags: readonly string[];
}

/**
 * One finding as a sentence, prefixed with its field for a plural group
 * ("Many: …"), so an operator knows which of four fields to fix.
 */
export function findingMessage(t: Translate, finding: TranslationFinding, context: FindingContext): string {
  const sentence = t(`translations.finding.${finding.code}`, {
    placeholder: finding.placeholder === undefined ? '' : `{${finding.placeholder}}`,
    tag: finding.tag ?? '',
    allowed: tokenList(t, context.placeholders.map((name) => `{${name}}`)),
    tags: tokenList(t, [...new Set(context.tags)].map((tag) => `<${tag}>`)),
  });
  if (context.shape !== 'plural' || finding.form === undefined) return sentence;
  return `${formLabel(t, context.shape, finding.form)}: ${sentence}`;
}

/**
 * A counted sentence from a `.one`/`.few`/`.many`/`.other` group.
 *
 * **Seam — WP-5 (#2421).** The kit's `tPlural` replaces this: it selects the
 * form with the rules of the language that actually answers and falls back by
 * group. Until it lands, the form is chosen with the admin language's rules
 * through the shared toolkit, which is what every admin plural site does today.
 */
export function countLabel(t: Translate, base: string, count: number, language: string): string {
  return t(`${base}.${pluralCategoryOf(count, language)}`, { count: new Intl.NumberFormat(language).format(count) });
}

/** A share `0`–`1` as a whole percentage in the admin's language. */
export function formatPercent(value: number, language: string): string {
  return new Intl.NumberFormat(language, { style: 'percent', maximumFractionDigits: 0 }).format(value);
}
