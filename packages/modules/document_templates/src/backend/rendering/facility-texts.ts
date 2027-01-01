import {
  documentSectionTexts,
  type DocumentSectionTexts,
  type TranslateOptions,
  type TranslationLanguage,
} from '@endora-commerce/contracts';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';

/**
 * The facility's own document texts — the *Position* column label, the
 * *Other items* heading and the item count of the Line items table — in the
 * document's language (issue #2582).
 *
 * They are read from this module's bundle through `_i18n`, so every enabled
 * translation language and the wording an operator set on the Translations
 * screen reach the PDF, as `invoicesProse` does for an invoice. The block that
 * prints them draws synchronously, so they are read here, once per render,
 * before it runs. The English/Polish table in `@endora-commerce/contracts`
 * (`documentSectionTexts`, and {@link POSITION_LABELS} below) is the answer
 * when the bundle cannot give one: no translator, the key's placeholder, or a
 * read that fails.
 *
 * `options.channel` is the document's sales channel (`null`: none), so a
 * channel's own wording applies and the words do not depend on who triggers
 * the render — an administrator's preview and a buyer's download read alike.
 */

/**
 * `_i18n`'s `adminI18nService`, bound to this module's bundle. Each method
 * answers `document_templates.<key>` for a key no bundle carries.
 */
export interface DocumentTemplatesTranslator {
  translate(key: string, language: TranslationLanguage, options?: TranslateOptions): Promise<string>;
  translatePlural(
    baseKey: string,
    count: number,
    language: TranslationLanguage,
    params?: Record<string, string | number>,
    options?: TranslateOptions,
  ): Promise<string>;
}

/** The built-in *Position* label, per primary language subtag (153 contract §1). */
export const POSITION_LABELS: Readonly<Record<string, string>> = { en: 'No.', pl: 'Lp.' };

const POSITION_KEY = 'itemsTable.position';
const OTHER_ITEMS_KEY = 'itemsTable.otherItems';
const ITEM_COUNT_KEY = 'itemsTable.itemCount';

/** One lookup; `null` when the bundle cannot answer. A switched-off owner is not absorbed. */
async function bundleText(key: string, read: () => Promise<string>): Promise<string | null> {
  try {
    const text = await read();
    return text === `document_templates.${key}` ? null : text;
  } catch (error) {
    rethrowIfModuleDisabled(error);
    // The built-in table is the answer to an unreadable bundle.
    return null;
  }
}

/** One message lookup, with the options only when there are any. */
function translate(
  translator: DocumentTemplatesTranslator,
  key: string,
  language: TranslationLanguage,
  options: TranslateOptions | undefined,
): Promise<string> {
  return options ? translator.translate(key, language, options) : translator.translate(key, language);
}

function builtInPositionLabel(language: string): string {
  const primary = language.split('-')[0]?.toLowerCase() ?? 'en';
  return POSITION_LABELS[primary] ?? POSITION_LABELS['en']!;
}

/** The *Position* column label of a document in `language` (a content-language tag). */
export async function positionLabelIn(
  translator: DocumentTemplatesTranslator | undefined,
  language: string,
  options?: TranslateOptions,
): Promise<string> {
  const text = translator
    ? await bundleText(POSITION_KEY, () => translate(translator, POSITION_KEY, messageLanguageOf(language), options))
    : null;
  return text ?? builtInPositionLabel(language);
}

/**
 * The section texts of a document in `language`, with the item count read for
 * each of `counts` — the sizes of the sections the table prints. A count not
 * read here answers from the built-in table.
 */
export async function documentSectionTextsIn(
  translator: DocumentTemplatesTranslator | undefined,
  language: string,
  counts: Iterable<number>,
  options?: TranslateOptions,
): Promise<DocumentSectionTexts> {
  const builtIn = documentSectionTexts(language);
  if (!translator) return builtIn;
  const bundleLanguage = messageLanguageOf(language);
  // One lookup at a time: each is a read of `_i18n`'s bundle table.
  const otherItems = await bundleText(OTHER_ITEMS_KEY, () => translate(translator, OTHER_ITEMS_KEY, bundleLanguage, options));
  const itemCounts = new Map<number, string>();
  for (const count of new Set(counts)) {
    const text = await bundleText(ITEM_COUNT_KEY, () =>
      options
        ? translator.translatePlural(ITEM_COUNT_KEY, count, bundleLanguage, { count: formatCount(count, language) }, options)
        : translator.translatePlural(ITEM_COUNT_KEY, count, bundleLanguage, { count: formatCount(count, language) }),
    );
    if (text !== null) itemCounts.set(count, text);
  }
  return {
    otherItems: otherItems ?? builtIn.otherItems,
    itemCount: (count) => itemCounts.get(count) ?? builtIn.itemCount(count),
  };
}

/** The count as the document's language writes a number, as the built-in table does. */
function formatCount(count: number, language: string): string {
  try {
    return new Intl.NumberFormat(language || 'en-US').format(count);
  } catch {
    // A language code Intl does not accept: the plain number.
    return String(count);
  }
}
