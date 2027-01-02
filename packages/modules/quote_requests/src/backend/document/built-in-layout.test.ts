import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentTemplateContentSchema } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { quoteDocumentTextKey } from '../../document/texts.js';
import { QUOTE_LAYOUT_TEXTS } from './built-in-layout.js';
import { createQuoteRequestDocumentType } from './quote-request-document-type.js';

/** Issue #2520 — the built-in layout's own labels come from this module's bundle, at the quote's channel. */

const BUNDLES: Record<string, Record<string, string>> = { en, pl };

const translateWith = (overrides: Record<string, string> = {}) =>
  vi.fn(
    async (key: string, language: string, _params?: unknown, options?: { channel?: string | null; englishFallback?: boolean }) =>
      overrides[`${options?.channel ?? ''}:${language}:${key}`] ??
      overrides[`:${language}:${key}`] ??
      BUNDLES[language]?.[key] ??
      (options?.englishFallback === false ? undefined : BUNDLES['en']![key]) ??
      `quote_requests.${key}`,
  );

const typeWith = (overrides?: Record<string, string>) =>
  createQuoteRequestDocumentType({ attributes: () => undefined, translate: translateWith(overrides) } as never);

/** Every text of the layout in German, as an operator sets them on the Translations screen. */
const GERMAN = Object.fromEntries(QUOTE_LAYOUT_TEXTS.map((path) => [`:de:${quoteDocumentTextKey(path)}`, `DE ${path}`]));

const types = (tree: { content: { type: string }[] }) => tree.content.map((node) => node.type);

describe('the quote PDF’s built-in layout, worded by the bundle', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it.each(['en-US', 'pl-PL'])('is the layout delivered so far, to the letter (%s)', async (language) => {
    const type = typeWith();
    const content = await type.builtInContentIn!(language, { salesChannelId: null });
    expect(content!.languages[language]).toEqual(type.defaultContent().languages[language]);
  });

  it('a wording set for a sales channel prints there and nowhere else', async () => {
    const type = typeWith({ 'ch-a:pl:documentTexts.fields.lineDescription': 'Szczegóły pozycji' });
    const at = async (salesChannelId: string | null) => JSON.stringify(await type.builtInContentIn!('pl-PL', { salesChannelId }));
    expect(await at('ch-a')).toContain('Szczegóły pozycji');
    expect(await at('ch-b')).not.toContain('Szczegóły pozycji');
  });

  it('gives a valid German layout with the blocks of the delivered one, and no label in English', async () => {
    const type = typeWith(GERMAN);
    const content = documentTemplateContentSchema.parse(await type.builtInContentIn!('de-DE', { salesChannelId: null }));
    expect(Object.keys(content.languages)).toEqual(['de-DE']);
    const delivered = type.defaultContent().languages['en-US'];
    expect(types(content.languages['de-DE'] as never)).toEqual(types(delivered as never));
    const labels = (tree: unknown) =>
      [...JSON.stringify(tree).matchAll(/"(?:\w*[lL]abel|\w*[hH]eading|title|emptyText|text)":"([^"]+)"/g)].map((match) => match[1]!);
    expect(labels(delivered).length).toBeGreaterThan(10);
    expect(labels(content.languages['de-DE']).filter((label) => !label.startsWith('DE '))).toEqual([]);
  });

  it.each(['fields.lineDescription', 'fields.lineGross', 'netPricesNote'])(
    'has no German layout while one of its labels is missing (%s)',
    async (path) => {
      const { [`:de:${quoteDocumentTextKey(path)}`]: _missing, ...others } = GERMAN;
      expect(await typeWith(others).builtInContentIn!('de-DE', { salesChannelId: null })).toBeNull();
    },
  );

  it('has one at the sales channel whose own wording completes it', async () => {
    const key = `de:${quoteDocumentTextKey('notes')}`;
    const { [`:${key}`]: notes, ...others } = GERMAN;
    const type = typeWith({ ...others, [`ch-a:${key}`]: notes! });
    expect(await type.builtInContentIn!('de-DE', { salesChannelId: 'ch-a' })).not.toBeNull();
    expect(await type.builtInContentIn!('de-DE', { salesChannelId: 'ch-b' })).toBeNull();
  });

  it('counts the texts a language lacks (#4011)', async () => {
    const missing = (language: string, overrides?: Record<string, string>) =>
      typeWith(overrides).missingBuiltInTextsIn!(language, { salesChannelId: null });
    const two = Object.fromEntries(Object.entries(GERMAN).slice(2));
    expect(await missing('de', GERMAN)).toBe(0);
    expect(await missing('de', two)).toBe(2);
    expect(await missing('de')).toBe(QUOTE_LAYOUT_TEXTS.length);
    expect(await missing('pl')).toBe(0);
  });
});
