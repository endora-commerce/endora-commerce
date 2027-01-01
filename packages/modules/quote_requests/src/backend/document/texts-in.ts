import type { TranslateOptions, TranslationLanguage } from '@endora-commerce/contracts';
import { messageLanguageOf, rethrowIfModuleDisabled } from '@endora-commerce/platform/kernel';
import {
  quoteBooleanTexts,
  quoteDocumentTextKey,
  quoteDocumentTexts,
  type QuoteBooleanTexts,
  type QuoteDocumentTexts,
} from '../../document/texts.js';

/**
 * The quote PDF's own texts in a document's language, read from this module's
 * bundle through `_i18n` (issue #2582): every enabled translation language,
 * and the wording an operator set on the Translations screen, reach the PDF,
 * as `invoicesProse` does for an invoice. The blocks draw synchronously, so the
 * texts are read here, once per render, before they run. The built-in
 * English/Polish table (`src/document/texts.ts`) answers a text the bundle
 * cannot give: no translator, the key's placeholder, or a read that fails.
 *
 * `options.channel` is the quote's sales channel, so a channel's own wording
 * applies whoever asks for the PDF — an administrator or the buyer.
 */

/** `_i18n`'s `adminI18nService.translate`, bound to this module's bundle. */
export type QuoteDocumentTranslate = (
  key: string,
  language: TranslationLanguage,
  params?: Record<string, string | number>,
  options?: TranslateOptions,
) => Promise<string>;

/** One lookup; `null` when the bundle cannot answer. A switched-off owner is not absorbed. */
async function bundleText(
  translate: QuoteDocumentTranslate,
  key: string,
  language: TranslationLanguage,
  options: TranslateOptions | undefined,
): Promise<string | null> {
  try {
    const text = await translate(key, language, undefined, options);
    return text === `quote_requests.${key}` ? null : text;
  } catch (error) {
    rethrowIfModuleDisabled(error);
    // The built-in table is the answer to an unreadable bundle.
    return null;
  }
}

/** Every text of {@link QuoteDocumentTexts} in `language` (a content-language tag). */
export async function quoteDocumentTextsIn(
  translate: QuoteDocumentTranslate | undefined,
  language: string,
  options?: TranslateOptions,
): Promise<QuoteDocumentTexts> {
  const builtIn = quoteDocumentTexts(language);
  if (!translate) return builtIn;
  const bundleLanguage = messageLanguageOf(language);
  // One lookup at a time, in the table's order: each answers from `_i18n`'s
  // in-memory snapshot once the first has loaded it.
  const read = async (node: unknown, path: string): Promise<unknown> => {
    if (typeof node === 'string') {
      return (await bundleText(translate, quoteDocumentTextKey(path), bundleLanguage, options)) ?? node;
    }
    const out: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      out[key] = await read(value, path === '' ? key : `${path}.${key}`);
    }
    return out;
  };
  return (await read(builtIn, '')) as QuoteDocumentTexts;
}

/**
 * How many texts of `paths` (in {@link QuoteDocumentTexts}) this module has no wording for in
 * `language`, shipped or overridden. English and Polish are delivered.
 */
export async function missingQuoteDocumentTextsIn(
  translate: QuoteDocumentTranslate | undefined,
  language: string,
  paths: readonly string[],
  salesChannelId: string | null,
): Promise<number> {
  const bundleLanguage = messageLanguageOf(language);
  if (bundleLanguage === 'en' || bundleLanguage === 'pl') return 0;
  if (!translate) return paths.length;
  let missing = 0;
  for (const path of paths) {
    const key = quoteDocumentTextKey(path);
    const text = await bundleText(translate, key, bundleLanguage, { channel: salesChannelId, englishFallback: false });
    if (!text?.trim()) missing += 1;
  }
  return missing;
}

/** Yes and no in `language`, as a boolean value prints. */
export async function quoteBooleanTextsIn(
  translate: QuoteDocumentTranslate | undefined,
  language: string,
  options?: TranslateOptions,
): Promise<QuoteBooleanTexts> {
  const [yes, no] = quoteBooleanTexts(language);
  if (!translate) return [yes, no];
  const bundleLanguage = messageLanguageOf(language);
  return [
    (await bundleText(translate, 'documentTexts.booleans.yes', bundleLanguage, options)) ?? yes,
    (await bundleText(translate, 'documentTexts.booleans.no', bundleLanguage, options)) ?? no,
  ];
}
