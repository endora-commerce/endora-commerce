import { afterEach, describe, expect, it } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { sampleComparisonData, sampleComparisonDataIn } from './sample-comparison.js';

/**
 * Issue #2605 — the sample the editor's canvas and *Preview PDF* draw names its products and
 * attribute rows in the preview's language, any enabled language, from this module's bundle, so
 * a German preview reads German and an override from the Translations screen applies. The en/pl
 * table stays the fallback: without a bundle, for a key the bundle lacks, and for a language
 * that is not enabled.
 */

const GERMAN: Readonly<Record<string, string>> = {
  'documentSample.productName': 'Beispielprodukt {number}',
  'documentSample.attribute.colour': 'Farbe',
  'documentSample.attribute.weight': 'Gewicht',
  'documentSample.attribute.warranty': 'Garantie',
};

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

function fakeTranslate(answers: Readonly<Record<string, Readonly<Record<string, string>>>>) {
  const asked: string[] = [];
  const translate = async (key: string, language: string, params?: Record<string, string | number>): Promise<string> => {
    asked.push(language);
    const text = answers[language]?.[key];
    if (text === undefined) return `comparisons.${key}`;
    return text.replace(/\{(\w+)\}/g, (_, name: string) => String(params?.[name] ?? `{${name}}`));
  };
  return { translate, asked };
}

describe('sampleComparisonDataIn — the sample in the preview language', () => {
  it('names the products and the attribute rows in German for a German preview', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const { translate, asked } = fakeTranslate({ de: GERMAN });
    const data = await sampleComparisonDataIn('de-DE', translate);
    expect(data.view.products.map((p) => p.name)).toEqual(['Beispielprodukt 1', 'Beispielprodukt 2', 'Beispielprodukt 3']);
    expect(data.view.comparableAttributes.map((row) => row.label['de-DE'])).toEqual(['Farbe', 'Gewicht', 'Garantie']);
    expect(new Set(asked)).toEqual(new Set(['de']));
  });

  it('keeps the English labels beside the German ones', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const data = await sampleComparisonDataIn('de-DE', fakeTranslate({ de: GERMAN }).translate);
    expect(data.view.comparableAttributes[0]!.label['en-US']).toBe('Colour');
  });

  it('falls back to the table for a key the bundle lacks', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const data = await sampleComparisonDataIn('de-DE', fakeTranslate({ de: {} }).translate);
    expect(data.view.products[0]!.name).toBe('Sample product 1');
    expect(data.view.comparableAttributes[0]!.label['de-DE']).toBeUndefined();
  });

  it('is the table for a language that is not enabled, filing no label under its tag', async () => {
    const { translate, asked } = fakeTranslate({ de: GERMAN, en: { 'documentSample.attribute.colour': 'Colour (edited)' } });
    const data = await sampleComparisonDataIn('de-DE', translate);
    expect(data).toEqual(sampleComparisonData('de-DE'));
    expect(data.view.comparableAttributes[0]!.label['de-DE']).toBeUndefined();
    expect(asked).toEqual([]);
  });

  it('is the table without a bundle: English, or Polish for a Polish preview', async () => {
    expect((await sampleComparisonDataIn('de-DE')).view.products[0]!.name).toBe('Sample product 1');
    expect((await sampleComparisonDataIn('pl-PL')).view.products[0]!.name).toBe('Przykładowy produkt 1');
    expect(await sampleComparisonDataIn('pl-PL')).toEqual(sampleComparisonData('pl-PL'));
  });
});
