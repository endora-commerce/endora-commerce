import { afterEach, describe, expect, it } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { pushLanguage } from './channel-adapters.js';

/**
 * Issue #2457 — a quote request push follows every enabled language: the
 * channel's default language when it is an enabled translation language, so
 * `_i18n`'s overrides and fallback apply; English otherwise.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

describe('quote request push — enabled languages', () => {
  it('pushes in an enabled language by its primary subtag', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(pushLanguage('de-DE')).toBe('de');
    expect(pushLanguage('de-AT')).toBe('de');
    expect(pushLanguage('pl-PL')).toBe('pl');
  });

  it('pushes in English when the language is not enabled, or there is none', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(pushLanguage('de-DE')).toBe('en');
    expect(pushLanguage(null)).toBe('en');
  });
});
