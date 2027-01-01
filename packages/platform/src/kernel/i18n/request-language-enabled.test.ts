import { afterEach, describe, expect, it } from 'vitest';
import type { FastifyRequest } from 'fastify';
import {
  createRequestLanguageResolver,
  enabledTranslationLanguages,
  isEnabledTranslationLanguage,
  normalise,
  registerTranslationLanguageProvider,
} from './request-language.js';

/**
 * Spec 206, T013 (FR-013, FR-014, B-1, B-2) — `normalise` widens from the
 * shipped bundle languages to the **enabled translation languages**.
 *
 * The set is a runtime fact `_i18n` owns (`{en, pl} ∪ active languages'
 * primary subtags`), and the ladder needs it synchronously, so `_i18n`
 * registers a provider with the kernel and `normalise` reads it. Nothing else
 * about D-135 moves: a channel's `languages[]` is still never a bound, and a tag
 * that does not normalise still falls to the next rung.
 *
 * With no provider registered — a composition without `_i18n`, a CLI — the
 * bound is the shipped set, exactly as before (the existing
 * `request-language.test.ts` keeps holding that).
 *
 * `registerTranslationLanguageProvider` returns its unregister function, on the
 * `inProcessCaches.register` precedent: a second composition in one process
 * replaces the provider, and unregistering a replaced one is a no-op.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

function requestWith(shape: Record<string, unknown>): FastifyRequest {
  return { headers: {}, ...shape } as unknown as FastifyRequest;
}

describe('normalise — over the enabled translation languages', () => {
  it('accepts an enabled language by its primary subtag', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(normalise('de-AT')).toBe('de');
    expect(normalise('DE')).toBe('de');
  });

  it('refuses a language that is not enabled', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(normalise('fr-FR')).toBeNull();
  });

  it('reads the provider on every call, so a language enabled later is accepted at once', () => {
    let enabled = new Set(['en', 'pl']);
    unregister = registerTranslationLanguageProvider(() => enabled);
    expect(normalise('cs-CZ')).toBeNull();
    enabled = new Set(['en', 'pl', 'cs']);
    expect(normalise('cs-CZ')).toBe('cs');
  });

  it('keeps English and Polish whatever the provider answers', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['de']));
    expect(normalise('en-GB')).toBe('en');
    expect(normalise('pl-PL')).toBe('pl');
  });

  it('never lets a hostile tag through, whatever is enabled', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(normalise('../../etc/passwd')).toBeNull();
    expect(normalise('de.json')).toBeNull();
    expect(normalise('deutsch')).toBeNull();
  });

  it('returns to the shipped set once the provider is unregistered', () => {
    const off = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(normalise('de')).toBe('de');
    off();
    expect(normalise('de')).toBeNull();
  });

  it('a replaced provider unregistering does not remove its replacement', () => {
    const first = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'cs']));
    first();
    expect(normalise('cs')).toBe('cs');
    expect(normalise('de')).toBeNull();
  });
});

describe('createRequestLanguageResolver — answers in an enabled language (B-1, B-2)', () => {
  const neverAsked = async (): Promise<string | null> => {
    throw new Error('the admin lookup must not run for a buyer');
  };

  it("answers a buyer's Accept-Language when it names an enabled language", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const resolve = createRequestLanguageResolver({ adminPreferredLanguage: neverAsked });
    const request = requestWith({ actor: { kind: 'anonymous' }, headers: { 'accept-language': 'de-AT,de;q=0.9,en;q=0.5' } });
    expect(await resolve(request)).toBe('de');
  });

  it("answers an admin's stored preference when it is an enabled language", async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    const resolve = createRequestLanguageResolver({ adminPreferredLanguage: async () => 'de' });
    expect(await resolve(requestWith({ actor: { kind: 'admin', adminUserId: 'a-1' } }))).toBe('de');
  });

  it('answers English for a stored preference whose language was deactivated', async () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const resolve = createRequestLanguageResolver({ adminPreferredLanguage: async () => 'de' });
    expect(await resolve(requestWith({ actor: { kind: 'admin', adminUserId: 'a-1' } }))).toBe('en');
  });
});

/**
 * Spec 206 (WP-6) — the predicate a route applies to a `?language=` it is
 * handed: the bundle route's rule, for the palette and global search. A
 * lower-case primary subtag in the enabled set; never a tag it would have to
 * reduce first, because a query value is a code, not an `Accept-Language`.
 */
describe('isEnabledTranslationLanguage — a language code a route may answer in', () => {
  it('accepts the shipped languages with no provider registered', () => {
    expect(isEnabledTranslationLanguage('en')).toBe(true);
    expect(isEnabledTranslationLanguage('pl')).toBe(true);
    expect(isEnabledTranslationLanguage('de')).toBe(false);
  });

  it('accepts an enabled language and refuses one that is not', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    expect(isEnabledTranslationLanguage('de')).toBe(true);
    expect(isEnabledTranslationLanguage('fr')).toBe(false);
  });

  it('refuses a tag or a spelling it would have to reduce', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
    for (const value of ['de-AT', 'DE', 'de_AT', '', ' de']) expect(isEnabledTranslationLanguage(value), value).toBe(false);
  });
});

/**
 * Issue #2605 — the enabled translation languages as a list, for a caller that
 * must cover every one of them (`organizations`' reserved role names) rather than
 * judge one code. The same set `normalise` and the predicate read: the shipped
 * languages always, plus the registered provider's answer, read on every call.
 */
describe('enabledTranslationLanguages — every language a sentence may be worded in', () => {
  it('is the shipped set with no provider registered', () => {
    expect(enabledTranslationLanguages()).toEqual(['en', 'pl']);
  });

  it("adds the provider's languages, sorted and without duplicates", () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['pl', 'de', 'en', 'cs']));
    expect(enabledTranslationLanguages()).toEqual(['cs', 'de', 'en', 'pl']);
  });

  it('keeps English and Polish whatever the provider answers', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['de']));
    expect(enabledTranslationLanguages()).toEqual(['de', 'en', 'pl']);
  });

  it('reads the provider on every call', () => {
    let enabled = new Set(['en', 'pl']);
    unregister = registerTranslationLanguageProvider(() => enabled);
    expect(enabledTranslationLanguages()).toEqual(['en', 'pl']);
    enabled = new Set(['en', 'pl', 'fr']);
    expect(enabledTranslationLanguages()).toEqual(['en', 'fr', 'pl']);
  });

  it('lists only what the predicate accepts: a value that is not a language code is left out', () => {
    unregister = registerTranslationLanguageProvider(() => new Set(['de', 'de-AT', 'DE', '../x', '']));
    const listed = enabledTranslationLanguages();
    expect(listed).toEqual(['de', 'en', 'pl']);
    for (const code of listed) expect(isEnabledTranslationLanguage(code), code).toBe(true);
  });
});
