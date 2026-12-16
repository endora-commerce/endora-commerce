import { afterEach, describe, expect, it } from 'vitest';
import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import en from '../../../../i18n/en.json' with { type: 'json' };
import pl from '../../../../i18n/pl.json' with { type: 'json' };
import { kindLabel, statusNameIn } from './messages.js';

/**
 * Issue #2457 — the values a returns e-mail carries follow every enabled
 * language: the kind label is read from this module's bundle in the e-mail's
 * language reduced to an enabled translation language, so an operator's German
 * translation applies; a status is named in the operator-text order — the
 * e-mail's language, a name of the same primary language, the default name,
 * then English.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

/** The `_i18n` resolver's contract: the language asked, then English, then the placeholder. */
const BUNDLES: Record<string, Record<string, string>> = {
  en: en as Record<string, string>,
  pl: pl as Record<string, string>,
  de: { 'notifications.kind.return': 'Rücksendung', 'notifications.kind.complaint': 'Reklamation' },
};
const bundle = async (key: string, language: string): Promise<string> =>
  BUNDLES[language]?.[key] ?? BUNDLES['en']?.[key] ?? `returns.${key}`;

describe('kindLabel — from the bundle, in an enabled language', () => {
  it('reads an enabled German translation', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(await kindLabel('complaint', 'de-DE', bundle)).toBe('Reklamation');
    expect(await kindLabel('return', 'de-AT', bundle)).toBe('Rücksendung');
  });

  it('reads English while German is not enabled', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(await kindLabel('complaint', 'de-DE', bundle)).toBe('Complaint');
  });

  it('reads the shipped Polish and English labels', async () => {
    expect(await kindLabel('complaint', 'pl-PL', bundle)).toBe('Reklamacja');
    expect(await kindLabel('return', 'en-US', bundle)).toBe('Return');
  });

  it('reads English without a bundle, and when the bundle has no entry or fails', async () => {
    expect(await kindLabel('return', 'pl-PL')).toBe('Return');
    expect(await kindLabel('return', 'pl-PL', async (key) => `returns.${key}`)).toBe('Return');
    expect(
      await kindLabel('return', 'pl-PL', async () => {
        throw new Error('down');
      }),
    ).toBe('Return');
  });
});

describe('statusNameIn — the operator-text order', () => {
  const status = { code: 'received', name: { 'en-US': 'Received', 'de-DE': 'Eingegangen' }, defaultName: 'Odebrane' };

  it('reads a German name stored under another regional tag', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(statusNameIn(status, 'de-AT')).toBe('Eingegangen');
  });

  it('reads the default name before English for a language with no name', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'fr']));
    expect(statusNameIn(status, 'fr-FR')).toBe('Odebrane');
  });

  it('reads the English name when the language is not enabled', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    expect(statusNameIn(status, 'de-DE')).toBe('Received');
  });

  it('reads English, then the code, without a default name', () => {
    expect(statusNameIn({ ...status, defaultName: '' }, 'pl-PL')).toBe('Received');
    expect(statusNameIn({ code: 'received', name: {}, defaultName: ' ' }, 'pl-PL')).toBe('received');
  });
});
