import { afterEach, describe, expect, it } from 'vitest';
import { messageLanguageOf, registerTranslationLanguageProvider } from './request-language.js';

/**
 * Issue #2457 (spec 206 follow-up) — the language of a message composed outside
 * a request (an e-mail, a push, a document's labels) for a reader known by a
 * content-language tag, usually a sales channel's `defaultLanguage`.
 *
 * It is the tag's primary language when that is an enabled translation language,
 * and English otherwise — so a deactivated language's overrides are never applied
 * (FR-010) and `_i18n`'s own chain takes it from there.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

describe('messageLanguageOf — a tag reduced to an enabled translation language', () => {
  it('answers an enabled language by its primary subtag', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(messageLanguageOf('de-DE')).toBe('de');
    expect(messageLanguageOf('de-AT')).toBe('de');
    expect(messageLanguageOf('DE')).toBe('de');
    expect(messageLanguageOf('de_CH')).toBe('de');
  });

  it('answers English for a language that is not enabled', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(messageLanguageOf('de-DE')).toBe('en');
  });

  it('follows the provider on every call: a language deactivated later reads English at once', () => {
    let enabled = new Set(['en', 'pl', 'de']);
    unregister = registerTranslationLanguageProvider(() => enabled);
    expect(messageLanguageOf('de-DE')).toBe('de');
    enabled = new Set(['en', 'pl']);
    expect(messageLanguageOf('de-DE')).toBe('en');
  });

  it('keeps English and Polish whatever the provider answers', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['de']));
    expect(messageLanguageOf('pl-PL')).toBe('pl');
    expect(messageLanguageOf('en-GB')).toBe('en');
  });

  it('answers English for no tag or a tag with no language in it', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(messageLanguageOf(null)).toBe('en');
    expect(messageLanguageOf(undefined)).toBe('en');
    expect(messageLanguageOf('')).toBe('en');
    expect(messageLanguageOf('x-private')).toBe('en');
    expect(messageLanguageOf('deutsch')).toBe('en');
  });

  it('answers the shipped languages only when no provider is registered', () => {
    expect(messageLanguageOf('pl-PL')).toBe('pl');
    expect(messageLanguageOf('de-DE')).toBe('en');
  });
});
