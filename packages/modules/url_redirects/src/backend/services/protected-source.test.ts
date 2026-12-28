import { PROTECTED_STOREFRONT_SEGMENTS, channelUrlLanguageAliases, channelUrlLanguages } from '@endora-commerce/contracts';
import { describe, expect, it } from 'vitest';
import { isProtectedSource } from './protected-source.js';

/** Issue #3689 — which stored sources no request can reach. */
describe('isProtectedSource', () => {
  const channel = { defaultLanguage: 'en-US', prefixDefaultLanguage: false, languages: ['en-US', 'pl-PL'] };
  const languages = { urlLanguages: channelUrlLanguages(channel), aliases: channelUrlLanguageAliases(channel) };
  const on = (sourcePath: string, languageCode: string | null = null) => isProtectedSource({ sourcePath, languageCode }, languages);

  it.each(PROTECTED_STOREFRONT_SEGMENTS)('is true in /%s and below it, with a language or without one', (segment) => {
    expect(on(`/${segment}`)).toBe(true);
    expect(on(`/${segment}/old`, 'pl-PL')).toBe(true);
  });

  it('looks behind a language prefix of the channel, and only of the channel', () => {
    expect(on('/pl/Checkout')).toBe(true);
    expect(on('/de/checkout')).toBe(false);
    expect(on('/pl/checkout', 'pl-PL')).toBe(false);
  });

  it('is true for a technical address, as the browser sends it', () => {
    expect(on('/sitemap-products-3.xml')).toBe(true);
    expect(on('/robots.txt')).toBe(true);
  });

  it('is false for any other address, one that only covers an area from above included', () => {
    for (const path of ['/old', '/catalog/cart', '/cart-old', '/pl', '/pl/old']) expect(on(path), path).toBe(false);
  });
});
