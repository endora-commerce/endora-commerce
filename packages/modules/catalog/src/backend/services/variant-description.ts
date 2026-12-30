import type { CatalogAttributeView, CatalogVariantDescription } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';
import { resolveLabel } from './label-resolver.js';
import { isMissing } from './variant-values.js';

/** What a label is made of; `position` is the attribute's place in the product's attribute set. */
export interface DescribedAttribute
  extends Pick<CatalogAttributeView, 'key' | 'label' | 'labelDefault' | 'options'> {
  readonly position: number;
}

export interface YesNo {
  readonly yes: string;
  readonly no: string;
}

export interface DescribedVariant {
  readonly id: string;
  readonly sku: string;
  readonly variantAttributeValues: Readonly<Record<string, unknown>>;
}

/**
 * Issue #3558 — a variant as a buyer reads it: "Colour: Red · Size: M", in each language, its
 * attributes in the order of the attribute set. A value whose attribute is gone keeps its key. A
 * variant without a single value is named by its SKU, so a label is never empty.
 */
export function describeVariant(
  variant: DescribedVariant,
  attributes: ReadonlyMap<string, DescribedAttribute>,
  languages: ReadonlyMap<string, YesNo>,
): CatalogVariantDescription {
  const entries = Object.entries(variant.variantAttributeValues ?? {}).filter(([, value]) => !isMissing(value));
  const rankOf = (key: string): number => attributes.get(key)?.position ?? Number.MAX_SAFE_INTEGER;
  entries.sort(([a], [b]) => rankOf(a) - rankOf(b) || a.localeCompare(b));
  const labels: Record<string, string> = {};
  for (const [language, yesNo] of languages) {
    const parts = entries.map(([key, value]) => {
      const attribute = attributes.get(key);
      const name = attribute ? textIn(attribute.label, attribute.labelDefault || key, language) : key;
      return `${name}: ${valueText(value, attribute, language, yesNo)}`;
    });
    labels[language] = parts.length > 0 ? parts.join(' · ') : variant.sku;
  }
  return { variantId: variant.id, sku: variant.sku, labels };
}

/** The text for the language, else for another region of it, else the default one. */
export function textIn(label: Readonly<Record<string, string>> | undefined, fallback: string, language: string): string {
  const exact = resolveLabel(label, '', language);
  if (exact) return exact;
  const base = messageLanguageOf(language);
  return Object.entries(label ?? {}).find(([tag, text]) => text && messageLanguageOf(tag) === base)?.[1] ?? fallback;
}

function valueText(value: unknown, attribute: DescribedAttribute | undefined, language: string, yesNo: YesNo): string {
  if (Array.isArray(value)) return value.map((entry) => valueText(entry, attribute, language, yesNo)).join(', ');
  if (typeof value === 'boolean') return value ? yesNo.yes : yesNo.no;
  if (typeof value === 'object') return JSON.stringify(value);
  const option = attribute?.options.find((candidate) => candidate.value === String(value));
  if (option) return textIn(option.label, option.labelDefault || option.value, language);
  return typeof value === 'number' ? new Intl.NumberFormat(language, { maximumFractionDigits: 20 }).format(value) : String(value);
}
