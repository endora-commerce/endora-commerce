import { describe, expect, it } from 'vitest';
import { channelUrlLanguageAliases, channelUrlLanguages } from '@endora-commerce/contracts';
import { hopLanguages } from './hop-language.js';

/**
 * `specs/213-url-redirects/` ruling Q1 — the language of a hop, parsed as the storefront's
 * `parseLocalePath` parses a document request, minus the cookie and Accept-Language: where those
 * would choose, every candidate is a branch, the storefront's own fallback first.
 */
function languagesOf(languages: string[], defaultLanguage: string, prefixDefaultLanguage: boolean) {
  const facts = { languages, defaultLanguage, prefixDefaultLanguage };
  return { urlLanguages: channelUrlLanguages(facts), aliases: channelUrlLanguageAliases(facts) };
}

describe('hopLanguages (ruling Q1)', () => {
  it('reads a prefixed language, lower-casing the prefix', () => {
    const c = languagesOf(['en', 'de'], 'en', true);
    expect(hopLanguages('/de/c/x', c)).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
    expect(hopLanguages('/DE/c/x', c)).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
    expect(hopLanguages('/de', c)).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/' }]);
  });

  it('fans an unprefixed address out over every language when the default is prefixed, the default first', () => {
    const c = languagesOf(['de', 'en'], 'en', true);
    expect(hopLanguages('/c/x', c)).toEqual([
      { code: 'en', prefix: '/en', logicalPath: '/c/x' },
      { code: 'de', prefix: '/de', logicalPath: '/c/x' },
    ]);
  });

  it('reads an unprefixed address as the unprefixed default, and re-parses the rest after its prefix', () => {
    const c = languagesOf(['en', 'de'], 'en', false);
    expect(hopLanguages('/c/x', c)).toEqual([{ code: 'en', prefix: '', logicalPath: '/c/x' }]);
    expect(hopLanguages('/en/c/x', c)).toEqual([{ code: 'en', prefix: '', logicalPath: '/c/x' }]);
    expect(hopLanguages('/en/de/c/x', c)).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
  });

  it('fans a split alias out over its variants, in channel order', () => {
    const c = languagesOf(['de', 'en-US', 'en-GB'], 'de', false);
    expect(hopLanguages('/en/c/x', c)).toEqual([
      { code: 'en-US', prefix: '/en-us', logicalPath: '/c/x' },
      { code: 'en-GB', prefix: '/en-gb', logicalPath: '/c/x' },
    ]);
  });

  it('gives a file, a language-neutral path or a channel without languages no language', () => {
    const c = languagesOf(['en', 'de'], 'en', true);
    expect(hopLanguages('/img/logo.png', c)).toEqual([null]);
    expect(hopLanguages('/robots.txt', c)).toEqual([null]);
    expect(hopLanguages('/api/x', c)).toEqual([null]);
    expect(hopLanguages('/c/x', { urlLanguages: [], aliases: [] })).toEqual([null]);
  });

  // The three segments a copy of the storefront's list once lacked (#2707).
  it.each(['/gone', '/sitemap.xml', '/seo-sitemaps/sitemap-product-1.xml'])('gives %s no language, as the storefront does', (path) => {
    for (const prefixDefault of [true, false]) {
      expect(hopLanguages(path, languagesOf(['en', 'de'], 'en', prefixDefault))).toEqual([null]);
    }
  });

  it('parses the path without its trailing slash, as the middleware does', () => {
    const c = languagesOf(['en', 'de'], 'en', true);
    expect(hopLanguages('/de/c/x/', c)).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
  });

  describe('an explicit ?lang= on an unprefixed address, as parseLocalePath reads it (review N4, T134)', () => {
    it('with the default prefixed, picks the named language instead of fanning out', () => {
      const c = languagesOf(['en', 'de'], 'en', true);
      const de = [{ code: 'de', prefix: '/de', logicalPath: '/c/x' }];
      expect(hopLanguages('/c/x', c, '?lang=de')).toEqual(de);
      expect(hopLanguages('/c/x', c, '?lang=DE')).toEqual(de);
      // A primary subtag match, another parameter before it, and the first value naming a channel language.
      expect(hopLanguages('/c/x', c, '?lang=de-AT')).toEqual(de);
      expect(hopLanguages('/c/x', c, '?a=1&lang=de')).toEqual(de);
      expect(hopLanguages('/c/x', c, '?lang=fr&lang=de')).toEqual(de);
    });

    it('with the default unprefixed, moves to the named language, also after the default’s own prefix', () => {
      const c = languagesOf(['en', 'de'], 'en', false);
      expect(hopLanguages('/c/x', c, '?lang=de')).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
      expect(hopLanguages('/en/c/x', c, '?lang=de')).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
      expect(hopLanguages('/c/x', c, '?lang=en')).toEqual([{ code: 'en', prefix: '', logicalPath: '/c/x' }]);
    });

    it('ignores a value naming no channel language, and ?lang= after a prefix, an alias or on a file', () => {
      const on = languagesOf(['en', 'de'], 'en', true);
      expect(hopLanguages('/c/x', on, '?lang=fr')).toEqual(hopLanguages('/c/x', on));
      expect(hopLanguages('/c/x', on, '?lang=')).toEqual(hopLanguages('/c/x', on));
      const off = languagesOf(['en', 'de'], 'en', false);
      expect(hopLanguages('/c/x', off, '?lang=fr')).toEqual([{ code: 'en', prefix: '', logicalPath: '/c/x' }]);
      expect(hopLanguages('/de/c/x', on, '?lang=en')).toEqual([{ code: 'de', prefix: '/de', logicalPath: '/c/x' }]);
      const alias = languagesOf(['de', 'en-US', 'en-GB'], 'de', false);
      expect(hopLanguages('/en/c/x', alias, '?lang=de')).toHaveLength(2);
      expect(hopLanguages('/img/logo.png', on, '?lang=de')).toEqual([null]);
    });
  });
});
