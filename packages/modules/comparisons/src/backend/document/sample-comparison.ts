import type { ComparisonDocumentData, TranslateOptions, TranslationLanguage } from '@endora-commerce/contracts';
import { messageLanguageOf } from '@endora-commerce/platform/kernel';

/**
 * The fictitious comparison the editor's canvas and *Preview PDF* draw
 * (`contracts/comparison-document.md` §1): three products — one unavailable,
 * one missing a value — common and differing rows, one product hidden from
 * the viewer, prices for an organisation, and a placeholder share address.
 * Names are the effective string in the preview's language (feature 174: one name per (C, L)).
 */
/** The sample product's name per preview language (the effective string a reader would get). */
const SAMPLE_NAMES: Readonly<Record<string, (n: number) => string>> = {
  'en-US': (n) => `Sample product ${n}`,
  'pl-PL': (n) => `Przykładowy produkt ${n}`,
};

export function sampleComparisonData(language: string): ComparisonDocumentData {
  const nameOf = language.toLowerCase().startsWith('pl') ? SAMPLE_NAMES['pl-PL']! : SAMPLE_NAMES['en-US']!;
  const at = '2026-10-17T09:00:00.000Z';
  const product = (n: number, over: Partial<ComparisonDocumentData['view']['products'][number]> = {}) => ({
    id: `00000000-0000-4000-8000-00000000c0${n}0`,
    sku: `SAMPLE-${n}00`,
    name: nameOf(n),
    slug: `sample-product-${n}`,
    type: 'simple' as const,
    primaryAssetUrl: null,
    price: { amount: 100 * n + 0.99, currency: 'PLN' },
    priceDisplayMode: 'net_only' as const,
    available: true,
    addedAt: at,
    ...over,
  });
  return {
    view: {
      id: '00000000-0000-4000-8000-00000000c000',
      shareToken: 'sample0token',
      displayMode: 'all',
      maxProducts: 4,
      products: [product(1), product(2, { available: false }), product(3, { price: null })],
      comparableAttributes: [
        {
          key: 'color',
          label: { 'en-US': 'Colour', 'pl-PL': 'Kolor' },
          valueType: 'string',
          values: ['Black', 'Black', 'Black'],
          rowClass: 'common',
        },
        {
          key: 'weight',
          label: { 'en-US': 'Weight', 'pl-PL': 'Waga' },
          valueType: 'string',
          values: ['1.2 kg', '0.9 kg', null],
          rowClass: 'different',
        },
        {
          key: 'warranty',
          label: { 'en-US': 'Warranty', 'pl-PL': 'Gwarancja' },
          valueType: 'string',
          values: ['24 months', '12 months', '36 months'],
          rowClass: 'different',
        },
      ],
      pricedFor: 'organization',
      hiddenProductCount: 1,
      createdAt: at,
      updatedAt: at,
    },
    channelName: 'Sample store',
    customerName: 'Anna Example',
    organizationName: 'Example Ltd.',
    shareUrl: 'https://shop.example.com/compare/share/sample0token',
    hideEmptyRows: false,
    generatedAt: at,
  };
}

/** This module's bundle through `_i18n`: a key in a language; `comparisons.<key>` when it has none. */
export type SampleTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: Record<string, string | number>,
  options?: TranslateOptions,
) => Promise<string>;

/** The sample's attribute rows, in the order of {@link sampleComparisonData}, and their bundle keys. */
const SAMPLE_ATTRIBUTE_KEYS: Readonly<Record<string, string>> = {
  color: 'documentSample.attribute.colour',
  weight: 'documentSample.attribute.weight',
  warranty: 'documentSample.attribute.warranty',
};

/**
 * {@link sampleComparisonData} in the preview's language, any enabled translation language
 * (issue #2605): the product names and the attribute rows' labels read from this module's
 * bundle (`documentSample.*`), so an override from the Translations screen applies. A label is
 * added under the preview's tag beside the en/pl ones. The table's wording stands without
 * `translate`, for a key the bundle lacks, and for a language that is not enabled, which gets no
 * label under its tag.
 */
export async function sampleComparisonDataIn(language: string, translate?: SampleTranslate): Promise<ComparisonDocumentData> {
  const data = sampleComparisonData(language);
  const bundleLanguage = messageLanguageOf(language);
  // A language that is not enabled reads the table: an English bundle label filed under its tag
  // would claim a translation that does not exist (#2732 review).
  if (!translate || bundleLanguage !== language.toLowerCase().split('-')[0]) return data;
  const read = async (key: string, params?: Record<string, string | number>): Promise<string | null> => {
    const text = await translate(key, bundleLanguage, params);
    return text.trim() && text !== key && text !== `comparisons.${key}` ? text : null;
  };
  const products = await Promise.all(
    data.view.products.map(async (product, index) => ({
      ...product,
      name: (await read('documentSample.productName', { number: index + 1 })) ?? product.name,
    })),
  );
  const comparableAttributes = await Promise.all(
    data.view.comparableAttributes.map(async (row) => {
      const key = SAMPLE_ATTRIBUTE_KEYS[row.key];
      const label = key ? await read(key) : null;
      return label === null ? row : { ...row, label: { ...row.label, [language]: label } };
    }),
  );
  return { ...data, view: { ...data.view, products, comparableAttributes } };
}
