import type { DocumentTemplateContent, TranslateOptions } from '@endora-commerce/contracts';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import type { SampleTranslate } from './sample-comparison.js';

/**
 * The comparison PDF's built-in layout — today's fixed layout (title, the
 * display-mode caption, a table of image, name and price per product) as a
 * Page Builder tree, in every language the platform ships (owner Q5, FR-064).
 *
 * The printed texts are this module's bundle's (`documentLayout.*`), so any
 * enabled language and a wording set on the Translations screen reach the PDF
 * (issue #2520, {@link layoutTextsIn}). The one map below is their last answer,
 * for when the bundle cannot give one, and the only place Polish prose sits in
 * this module's code; `built-in-layout.test.ts` holds it equal to the bundle.
 */

interface LayoutTexts {
  readonly title: string;
  readonly dateLabel: string;
  readonly modeLabelAll: string;
  readonly modeLabelCommon: string;
  readonly modeLabelDifferences: string;
  readonly pricedForOrganizationText: string;
  readonly pricedForChannelText: string;
  readonly attributeColumnLabel: string;
  readonly availableText: string;
  readonly unavailableText: string;
  readonly hiddenNoteText: string;
}

export const BUILT_IN_TEXTS: Readonly<Record<'en-US' | 'pl-PL', LayoutTexts>> = {
  'en-US': {
    title: 'Product comparison',
    dateLabel: 'Date:',
    modeLabelAll: 'All attributes',
    modeLabelCommon: 'Common attributes only',
    modeLabelDifferences: 'Differences only',
    pricedForOrganizationText: 'Prices for your organisation.',
    pricedForChannelText: 'Catalogue prices.',
    attributeColumnLabel: 'Attribute',
    availableText: 'Available',
    unavailableText: 'Unavailable',
    hiddenNoteText: '{{hiddenCount}} product(s) of this comparison are not available to you.',
  },
  'pl-PL': {
    title: 'Porównanie produktów',
    dateLabel: 'Data:',
    modeLabelAll: 'Wszystkie atrybuty',
    modeLabelCommon: 'Tylko wspólne atrybuty',
    modeLabelDifferences: 'Tylko różnice',
    pricedForOrganizationText: 'Ceny dla Twojej organizacji.',
    pricedForChannelText: 'Ceny katalogowe.',
    attributeColumnLabel: 'Atrybut',
    availableText: 'Dostępny',
    unavailableText: 'Niedostępny',
    hiddenNoteText: 'Liczba produktów z tego porównania niedostępnych dla Ciebie: {{hiddenCount}}.',
  },
};

function treeFor(texts: LayoutTexts) {
  return {
    root: { props: {} },
    content: [
      {
        type: 'comparisons.ComparisonHeader',
        props: {
          id: 'comparison-header',
          title: texts.title,
          showDate: true,
          dateLabel: texts.dateLabel,
          showDisplayMode: true,
          modeLabelAll: texts.modeLabelAll,
          modeLabelCommon: texts.modeLabelCommon,
          modeLabelDifferences: texts.modeLabelDifferences,
          showPricedFor: true,
          pricedForOrganizationText: texts.pricedForOrganizationText,
          pricedForChannelText: texts.pricedForChannelText,
        },
      },
      {
        type: 'comparisons.ComparisonTable',
        props: {
          id: 'comparison-table',
          showImages: true,
          showName: true,
          showSku: false,
          showPrice: true,
          showAvailability: false,
          availableText: texts.availableText,
          unavailableText: texts.unavailableText,
          attributeColumnLabel: texts.attributeColumnLabel,
          showHiddenNote: true,
          hiddenNoteText: texts.hiddenNoteText,
        },
      },
    ],
  };
}

/** A fresh envelope per call: callers may mutate what they get. */
export function comparisonBuiltInLayout(): DocumentTemplateContent {
  return {
    schemaVersion: 1,
    languages: {
      'en-US': treeFor(BUILT_IN_TEXTS['en-US']),
      'pl-PL': treeFor(BUILT_IN_TEXTS['pl-PL']),
    },
  } as DocumentTemplateContent;
}

/** The map's texts of a language: Polish for a Polish tag, else English. */
function builtInLayoutTexts(language: string): LayoutTexts {
  return BUILT_IN_TEXTS[language.split('-')[0]?.toLowerCase() === 'pl' ? 'pl-PL' : 'en-US'];
}

/**
 * How many labels of the layout this module has no wording for in `language`, shipped or overridden. One that is
 * missing leaves the document in the delivered English, its dates and numbers included: labels in two
 * languages on one document are worse than a document in English. English and Polish are delivered.
 */
export async function missingLayoutTextsIn(
  translate: SampleTranslate | undefined,
  language: string,
  salesChannelId: string | null,
): Promise<number> {
  const bundleLanguage = messageLanguageOf(language);
  if (bundleLanguage === 'en' || bundleLanguage === 'pl') return 0;
  const keys = [...Object.keys(BUILT_IN_TEXTS['en-US']).map((field) => `documentLayout.${field}`), 'pdf.price.net', 'pdf.price.gross'];
  if (!translate) return keys.length;
  let missing = 0;
  for (const key of keys) {
    const text = await translate(key, bundleLanguage, undefined, { channel: salesChannelId, englishFallback: false });
    if (!text.trim() || text === key || text === `comparisons.${key}`) missing += 1;
  }
  return missing;
}

/** The layout's texts in `language` from this module's bundle; the map's for a key it cannot give. */
export async function layoutTextsIn(
  translate: SampleTranslate | undefined,
  language: string,
  options?: TranslateOptions,
): Promise<LayoutTexts> {
  const builtIn = builtInLayoutTexts(language);
  const bundleLanguage = messageLanguageOf(language);
  // A language that is not switched on keeps the map's wording.
  if (!translate || bundleLanguage !== language.split('-')[0]?.toLowerCase()) return builtIn;
  const texts: Record<string, string> = { ...builtIn };
  for (const field of Object.keys(builtIn)) {
    const key = `documentLayout.${field}`;
    try {
      // The table block puts the number in for `{{hiddenCount}}`, so the placeholder is handed through.
      const text = await translate(key, bundleLanguage, { count: '{{hiddenCount}}' }, options);
      if (text.trim() && text !== key && text !== `comparisons.${key}`) texts[field] = text;
    } catch (error) {
      rethrowIfModuleDisabled(error);
      // The map is the answer to an unreadable bundle.
    }
  }
  return texts as unknown as LayoutTexts;
}

/** The built-in layout in one language, worded by `texts`. */
export function comparisonBuiltInLayoutIn(language: string, texts: LayoutTexts): DocumentTemplateContent {
  return { schemaVersion: 1, languages: { [language]: treeFor(texts) } } as DocumentTemplateContent;
}
