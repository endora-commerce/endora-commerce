import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentTemplateContentSchema } from '@endora-commerce/contracts';
import { ModuleDisabledError, registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { BUILT_IN_TEXTS, layoutTextsIn } from './built-in-layout.js';
import { createComparisonDocumentType } from './comparison-document-type.js';
import { sampleComparisonData } from './sample-comparison.js';

/** Issue #2520 — the built-in layout's labels come from this module's bundle, at the document's channel. */

const BUNDLES: Record<string, Record<string, string>> = { en, pl };

/** The bundles as `_i18n` reads them: a language, then English, then the placeholder. */
function bundleTranslate(overrides: Record<string, string> = {}) {
  return vi.fn(
    async (key: string, language: string, params?: Record<string, string | number>, options?: { channel?: string | null; englishFallback?: boolean }) => {
      const text =
        overrides[`${options?.channel ?? ''}:${language}:${key}`] ??
        overrides[`:${language}:${key}`] ??
        BUNDLES[language]?.[key] ??
        (options?.englishFallback === false ? undefined : BUNDLES['en']![key]) ??
        `comparisons.${key}`;
      return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
    },
  );
}

/** Every label of the document in German, as an operator sets them on the Translations screen. */
const GERMAN = Object.fromEntries(
  [...Object.keys(BUILT_IN_TEXTS['en-US']).map((field) => `documentLayout.${field}`), 'pdf.price.net', 'pdf.price.gross'].map((key) => [
    `:de:${key}`,
    `DE ${key}`,
  ]),
);

const shape = (value: unknown): unknown =>
  Array.isArray(value)
    ? value.map(shape)
    : value && typeof value === 'object'
      ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, shape(inner)]))
      : typeof value;

describe('the comparison PDF’s built-in layout, worded by the bundle', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it.each(['en-US', 'pl-PL'] as const)('is the layout delivered so far, to the letter (%s)', async (language) => {
    const type = createComparisonDocumentType({ translate: bundleTranslate() });
    const content = await type.builtInContentIn!(language, { salesChannelId: null });
    expect(content!.languages[language]).toEqual(type.defaultContent().languages[language]);
    expect(await layoutTextsIn(bundleTranslate(), language)).toEqual(BUILT_IN_TEXTS[language]);
  });

  it('a wording set for a sales channel prints there and nowhere else', async () => {
    const type = createComparisonDocumentType({ translate: bundleTranslate({ 'ch-a:pl:documentLayout.title': 'Zestawienie' }) });
    const at = async (salesChannelId: string | null) => JSON.stringify(await type.builtInContentIn!('pl-PL', { salesChannelId }));
    expect(await at('ch-a')).toContain('"Zestawienie"');
    expect(await at('ch-b')).toContain('"Porównanie produktów"');
  });

  it('gives a German layout of the same structure once every label has German', async () => {
    const type = createComparisonDocumentType({ translate: bundleTranslate(GERMAN) });
    const content = documentTemplateContentSchema.parse(await type.builtInContentIn!('de-DE', { salesChannelId: null }));
    expect(Object.keys(content.languages)).toEqual(['de-DE']);
    const text = JSON.stringify(content);
    for (const field of Object.keys(BUILT_IN_TEXTS['en-US'])) expect(text).toContain(`"DE documentLayout.${field}"`);
    expect(shape(content.languages['de-DE'])).toEqual(shape(type.defaultContent().languages['en-US']));
  });

  it.each(['documentLayout.hiddenNoteText', 'pdf.price.net'])('has no German layout while %s has no German', async (key) => {
    const { [`:de:${key}`]: _missing, ...others } = GERMAN;
    const type = createComparisonDocumentType({ translate: bundleTranslate(others) });
    expect(await type.builtInContentIn!('de-DE', { salesChannelId: null })).toBeNull();
  });

  it('the words beside a price take the wording of the document’s sales channel too', async () => {
    const type = createComparisonDocumentType({ translate: bundleTranslate({ 'ch-a:pl:pdf.price.net': 'bez VAT' }) });
    const at = async (salesChannelId: string) =>
      (await type.prepareRender!(sampleComparisonData('pl-PL'), {
        placedBlocks: new Set(),
        preview: false,
        language: 'pl-PL',
        salesChannelId,
      })).priceWords.net;
    expect(await at('ch-a')).toBe('bez VAT');
    expect(await at('ch-b')).toBe('netto');
  });

  it('keeps the placeholder the table fills in', async () => {
    const texts = await layoutTextsIn(bundleTranslate({ ':de:documentLayout.hiddenNoteText': 'Nicht verfügbar: {count}.' }), 'de-DE');
    expect(texts.hiddenNoteText).toBe('Nicht verfügbar: {{hiddenCount}}.');
  });

  it('an empty or unreadable text is the built-in one; a switched-off module is not absorbed', async () => {
    expect((await layoutTextsIn(bundleTranslate({ ':pl:documentLayout.title': ' ' }), 'pl-PL')).title).toBe('Porównanie produktów');
    expect(await layoutTextsIn(async () => Promise.reject(new Error('down')), 'pl-PL')).toEqual(BUILT_IN_TEXTS['pl-PL']);
    await expect(
      layoutTextsIn(async () => Promise.reject(new ModuleDisabledError('_i18n')), 'pl-PL'),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('counts the labels a language lacks (#4011)', async () => {
    const missing = (language: string, overrides: Record<string, string>) =>
      createComparisonDocumentType({ translate: bundleTranslate(overrides) }).missingBuiltInTextsIn!(language, { salesChannelId: null });
    expect(await missing('de', GERMAN)).toBe(0);
    expect(await missing('de', Object.fromEntries(Object.entries(GERMAN).slice(2)))).toBe(2);
    expect(await missing('pl', {})).toBe(0);
  });
});
