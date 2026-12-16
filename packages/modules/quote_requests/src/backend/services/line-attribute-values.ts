import { localized } from '../document/texts.js';

/**
 * `specs/208-quote-line-editing/` T009 (A-12) — what a quote line's product
 * attributes read as, in one place: the PDF's line attributes (`document/`)
 * and the admin line catalogue build on it.
 *
 * - **Merge.** A line's values are its product's, overlaid by its variant's
 *   own: the variant's value wins where it has one (data-builder rule).
 * - **Display.** A stored value as a reader of `language` sees it: option
 *   labels resolved, per-locale values picked (with the default-locale
 *   fallback attributes already use), several values joined with `, `,
 *   booleans as yes/no, numbers in the language's format; nothing → `''`.
 *
 * Pure: no I/O.
 */

/** An attribute option as the catalogue answers it. */
export interface AttributeValueOption {
  readonly value: string;
  readonly label: Record<string, string>;
  readonly labelDefault: string;
}

const BOOLEAN_TEXT: Readonly<Record<'en' | 'pl', readonly [string, string]>> = { en: ['Yes', 'No'], pl: ['Tak', 'Nie'] };

function booleanText(value: boolean, language: string): string {
  const pair = language.split('-')[0]?.toLowerCase() === 'pl' ? BOOLEAN_TEXT.pl : BOOLEAN_TEXT.en;
  return value ? pair[0] : pair[1];
}

/** The product's attribute values, overlaid by the variant's own; `{}` for a product the catalogue no longer has. */
export function mergedAttributeValues(
  product: { readonly attributeValues?: Readonly<Record<string, unknown>> | null } | null | undefined,
  variant?: { readonly variantAttributeValues?: Readonly<Record<string, unknown>> | null } | null,
): Record<string, unknown> {
  if (!product) return {};
  return { ...(product.attributeValues ?? {}), ...(variant?.variantAttributeValues ?? {}) };
}

/** A stored value as a reader of `language` should see it — option labels resolved, per-locale values picked. */
export function displayAttributeValue(raw: unknown, options: readonly AttributeValueOption[], language: string): string {
  if (raw === null || raw === undefined) return '';
  const optionLabel = (value: string): string => {
    const option = options.find((candidate) => candidate.value === value);
    return option ? localized(option.label, language, option.labelDefault || value) : value;
  };
  if (Array.isArray(raw)) {
    return raw
      .map((entry) => displayAttributeValue(entry, options, language))
      .filter((text) => text !== '')
      .join(', ');
  }
  if (typeof raw === 'boolean') return booleanText(raw, language);
  if (typeof raw === 'number') return Number.isFinite(raw) ? new Intl.NumberFormat(language).format(raw) : '';
  if (typeof raw === 'string') return optionLabel(raw);
  if (typeof raw === 'object') {
    // A language-scoped value: `{ 'pl-PL': '…', 'en-US': '…' }`.
    const values = raw as Record<string, unknown>;
    const strings = Object.fromEntries(
      Object.entries(values).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
    );
    if (Object.keys(strings).length === 0) return '';
    return optionLabel(localized(strings, language, Object.values(strings)[0] ?? ''));
  }
  return '';
}
