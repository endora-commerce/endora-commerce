import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentTemplateContentSchema } from '@endora-commerce/contracts';
import { ModuleDisabledError, registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { BUILT_IN_TEXTS, layoutTextsIn } from './built-in-layout.js';
import { createComparisonDocumentType } from './comparison-document-type.js';

/** Issue #2520 — the built-in layout's labels come from this module's bundle, at the document's channel. */

const BUNDLES: Record<string, Record<string, string>> = { en, pl };

/** The bundles as `_i18n` reads them: a language, then English, then the placeholder. */
function bundleTranslate(overrides: Record<string, string> = {}) {
  return vi.fn(
    async (key: string, language: string, params?: Record<string, string | number>, options?: { channel?: string | null }) => {
      const text =
        overrides[`${options?.channel ?? ''}:${language}:${key}`] ??
        overrides[`:${language}:${key}`] ??
        BUNDLES[language]?.[key] ??
        BUNDLES['en']![key] ??
        `comparisons.${key}`;
      return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
    },
  );
}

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
    expect(content.languages[language]).toEqual(type.defaultContent().languages[language]);
    expect(await layoutTextsIn(bundleTranslate(), language)).toEqual(BUILT_IN_TEXTS[language]);
  });

  it('a wording set for a sales channel prints there and nowhere else', async () => {
    const type = createComparisonDocumentType({ translate: bundleTranslate({ 'ch-a:pl:documentLayout.title': 'Zestawienie' }) });
    const at = async (salesChannelId: string | null) => JSON.stringify(await type.builtInContentIn!('pl-PL', { salesChannelId }));
    expect(await at('ch-a')).toContain('"Zestawienie"');
    expect(await at('ch-b')).toContain('"Porównanie produktów"');
  });

  it('gives a German layout of the same structure, English where the bundle has no German', async () => {
    const type = createComparisonDocumentType({ translate: bundleTranslate({ ':de:documentLayout.title': 'Produktvergleich' }) });
    const content = documentTemplateContentSchema.parse(await type.builtInContentIn!('de-DE', { salesChannelId: null }));
    expect(Object.keys(content.languages)).toEqual(['de-DE']);
    const text = JSON.stringify(content);
    expect(text).toContain('"Produktvergleich"');
    expect(text).toContain('"All attributes"');
    expect(shape(content.languages['de-DE'])).toEqual(shape(type.defaultContent().languages['en-US']));
  });

  it('keeps the placeholder the table fills in', async () => {
    const texts = await layoutTextsIn(bundleTranslate({ ':de:documentLayout.hiddenNoteText': 'Nicht verfügbar: {count}.' }), 'de-DE');
    expect(texts.hiddenNoteText).toBe('Nicht verfügbar: {{hiddenCount}}.');
  });

  it('an empty or unreadable text is the built-in one; a switched-off module is not absorbed', async () => {
    expect((await layoutTextsIn(bundleTranslate({ ':pl:documentLayout.title': ' ' }), 'pl-PL')).title).toBe('Porównanie produktów');
    expect(await layoutTextsIn(async () => Promise.reject(new Error('down')), 'pl-PL')).toEqual(BUILT_IN_TEXTS['pl-PL']);
    await expect(
      layoutTextsIn(async () => Promise.reject(new ModuleDisabledError('_i18n', 'adminI18nService')), 'pl-PL'),
    ).rejects.toBeInstanceOf(ModuleDisabledError);
  });
});
