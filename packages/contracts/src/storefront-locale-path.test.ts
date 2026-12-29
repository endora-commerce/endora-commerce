import { describe, expect, it } from 'vitest';
import { channelUrlLanguageAliases, channelUrlLanguages } from './storefront-language-path.js';
import {
  isStorefrontDocumentPath,
  isStorefrontLanguageNeutral,
  parseStorefrontPathLanguage,
  STOREFRONT_LANGUAGE_NEUTRAL_SEGMENTS,
} from './storefront-locale-path.js';

/**
 * Issue #2707 — the parse the storefront's `parseLocalePath` and the redirect checks share. Each
 * keeps its own vectors (`storefront/test/i18n/locale-path.test.ts`, `hop-language.test.ts`); these
 * hold what both read out of it.
 */
function on(languages: string[], defaultLanguage: string, prefixDefaultLanguage: boolean) {
  const facts = { languages, defaultLanguage, prefixDefaultLanguage };
  return { languages: channelUrlLanguages(facts), aliases: channelUrlLanguageAliases(facts) };
}

describe('parseStorefrontPathLanguage', () => {
  it('reads a channel prefix in any case, and says how it was written', () => {
    const channel = on(['en', 'de'], 'en', false);
    expect(parseStorefrontPathLanguage('/DE/c/x', '?lang=en', channel)).toMatchObject({
      kind: 'prefix',
      language: { languageCode: 'de', prefix: 'de', prefixed: true },
      segment: 'DE',
      rest: '/c/x',
    });
    expect(parseStorefrontPathLanguage('/en', '', channel)).toMatchObject({
      kind: 'prefix',
      language: { languageCode: 'en', prefixed: false },
      rest: '/',
    });
  });

  it('answers every language of a split alias, in channel order', () => {
    const parsed = parseStorefrontPathLanguage('/en/c/x', '', on(['de', 'en-US', 'en-GB'], 'de', false));
    expect(parsed).toMatchObject({ kind: 'alias', rest: '/c/x' });
    expect(parsed.kind === 'alias' && parsed.variants.map((v) => v.languageCode)).toEqual(['en-US', 'en-GB']);
  });

  it.each([true, false])('reads the first ?lang= naming a channel language, and drops the parameter (default prefixed: %s)', (prefixed) => {
    expect(parseStorefrontPathLanguage('/c/x', '?a=1&lang=fr&lang=de-AT&b=%20', on(['en', 'de'], 'en', prefixed))).toMatchObject({
      kind: 'query',
      language: { languageCode: 'de' },
      logicalPath: '/c/x',
      query: '?a=1&b=%20',
    });
  });

  it('leaves the choice to the caller when nothing names a language', () => {
    expect(parseStorefrontPathLanguage('/c/x', '?lang=fr&a=1', on(['de', 'en'], 'en', true))).toMatchObject({
      kind: 'unnamed',
      defaultLanguage: { languageCode: 'en', prefixed: true },
      logicalPath: '/c/x',
      query: '?a=1',
    });
    expect(parseStorefrontPathLanguage('/c/x', '', { languages: [], aliases: [] })).toEqual({ kind: 'none' });
  });
});

describe('paths without a language', () => {
  it.each(STOREFRONT_LANGUAGE_NEUTRAL_SEGMENTS)('`%s` is language-neutral, with anything below it', (segment) => {
    expect(isStorefrontLanguageNeutral(`/${segment}`)).toBe(true);
    expect(isStorefrontLanguageNeutral(`/${segment}/x`)).toBe(true);
    expect(isStorefrontLanguageNeutral(`/c/${segment}`)).toBe(false);
  });

  it('tells a file from a document', () => {
    for (const file of ['/img/logo.png', '/robots.txt', '/llms.txt', '/sitemap-product-1.xml', '/auth/federated/start']) {
      expect(isStorefrontDocumentPath(file), file).toBe(false);
    }
    for (const page of ['/', '/c/x', '/de/p/drill', '/gone']) expect(isStorefrontDocumentPath(page), page).toBe(true);
  });
});
