import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { documentTemplateContentSchema } from '@endora-commerce/contracts';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };
import { createQuoteRequestDocumentType } from './quote-request-document-type.js';

/** Issue #2520 — the built-in layout's own labels come from this module's bundle, at the quote's channel. */

const BUNDLES: Record<string, Record<string, string>> = { en, pl };

const translateWith = (overrides: Record<string, string> = {}) =>
  vi.fn(
    async (key: string, language: string, _params?: unknown, options?: { channel?: string | null }) =>
      overrides[`${options?.channel ?? ''}:${language}:${key}`] ??
      overrides[`:${language}:${key}`] ??
      BUNDLES[language]?.[key] ??
      BUNDLES['en']![key] ??
      `quote_requests.${key}`,
  );

const typeWith = (overrides?: Record<string, string>) =>
  createQuoteRequestDocumentType({ attributes: () => undefined, translate: translateWith(overrides) } as never);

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
    expect(content.languages[language]).toEqual(type.defaultContent().languages[language]);
  });

  it('a wording set for a sales channel prints there and nowhere else', async () => {
    const type = typeWith({ 'ch-a:pl:documentTexts.fields.lineDescription': 'Szczegóły pozycji' });
    const at = async (salesChannelId: string | null) => JSON.stringify(await type.builtInContentIn!('pl-PL', { salesChannelId }));
    expect(await at('ch-a')).toContain('Szczegóły pozycji');
    expect(await at('ch-b')).not.toContain('Szczegóły pozycji');
  });

  it('gives a valid German layout with the blocks of the delivered one', async () => {
    const type = typeWith({ ':de:documentTexts.fields.lineDescription': 'Beschreibung' });
    const content = documentTemplateContentSchema.parse(await type.builtInContentIn!('de-DE', { salesChannelId: null }));
    expect(Object.keys(content.languages)).toEqual(['de-DE']);
    expect(JSON.stringify(content)).toContain('"Beschreibung"');
    expect(types(content.languages['de-DE'] as never)).toEqual(types(type.defaultContent().languages['en-US'] as never));
  });
});
