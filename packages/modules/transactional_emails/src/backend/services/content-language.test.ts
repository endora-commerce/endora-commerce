import { registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { afterEach, describe, expect, it } from 'vitest';

import { editableContentLanguages, openingContentLanguage, pickContentLanguage } from './content-language.js';

/**
 * Issue #2457 — which stored body a template e-mail is sent from. Language beats
 * scope: the reader's language across the channel's body, the global one and the
 * shipped default, then English across the same three, then the e-mail's first
 * language. Within the reader's language the exact tag answers first, then any
 * tag of the same primary language; a language that is not enabled is skipped.
 */

let unregister: (() => void) | undefined;

afterEach(() => {
  unregister?.();
  unregister = undefined;
});

const enable = (...languages: string[]): void => {
  unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', ...languages]));
};

describe('pickContentLanguage — the order a template body is looked up in', () => {
  it('answers the exact tag', () => {
    enable('de');
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: [] },
        { scope: 'global', languages: ['en-US', 'de-DE'] },
        { scope: 'default', languages: ['en-US', 'pl-PL'] },
      ],
      'de-DE',
    );
    expect(picked).toEqual({ scope: 'global', language: 'de-DE' });
  });

  it('answers a regional variant from a body of its primary language, and reports that body', () => {
    enable('de');
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: [] },
        { scope: 'global', languages: ['en-US', 'de-DE'] },
        { scope: 'default', languages: ['en-US', 'pl-PL'] },
      ],
      'de-AT',
    );
    expect(picked).toEqual({ scope: 'global', language: 'de-DE' });
  });

  it('prefers the exact tag to another of the same primary language in the same scope', () => {
    enable('de');
    const picked = pickContentLanguage([{ scope: 'global', languages: ['de-DE', 'de-AT'] }], 'de-AT');
    expect(picked).toEqual({ scope: 'global', language: 'de-AT' });
  });

  it('answers the exact tag in a later scope before a same-primary tag in an earlier one', () => {
    // Language beats scope, as in the translation-override resolver (#2437):
    // the exact tag is the more specific language, so it is tried across every
    // scope before any tag of the same primary language.
    enable('de');
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: ['de-DE'] },
        { scope: 'global', languages: ['en-US', 'de-AT'] },
        { scope: 'default', languages: ['en-US', 'pl-PL'] },
      ],
      'de-AT',
    );
    expect(picked).toEqual({ scope: 'global', language: 'de-AT' });
  });

  it('answers en-US in a later scope before another English tag in an earlier one', () => {
    enable();
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: ['en-GB'] },
        { scope: 'global', languages: ['en-US'] },
      ],
      'fr-FR',
    );
    expect(picked).toEqual({ scope: 'global', language: 'en-US' });
  });

  it('skips a language that is not enabled and answers English', () => {
    enable();
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: ['de-DE'] },
        { scope: 'global', languages: ['en-US', 'de-DE'] },
        { scope: 'default', languages: ['en-US', 'pl-PL'] },
      ],
      'de-DE',
    );
    expect(picked).toEqual({ scope: 'global', language: 'en-US' });
  });

  it('answers the shipped Polish default before a global English override', () => {
    enable();
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: [] },
        { scope: 'global', languages: ['en-US'] },
        { scope: 'default', languages: ['en-US', 'pl-PL'] },
      ],
      'pl-PL',
    );
    expect(picked).toEqual({ scope: 'default', language: 'pl-PL' });
  });

  it("answers the channel's body before the global one in the same language", () => {
    enable('de');
    const picked = pickContentLanguage(
      [
        { scope: 'channel', languages: ['de-DE'] },
        { scope: 'global', languages: ['de-DE'] },
        { scope: 'default', languages: ['en-US'] },
      ],
      'de-DE',
    );
    expect(picked).toEqual({ scope: 'channel', language: 'de-DE' });
  });

  it("falls back to the e-mail's first language when neither the reader's nor English has a body", () => {
    enable();
    const picked = pickContentLanguage([{ scope: 'default', languages: ['pl-PL'] }], 'de-DE', 'pl-PL');
    expect(picked).toEqual({ scope: 'default', language: 'pl-PL' });
  });

  it('answers nothing when nothing fits', () => {
    enable();
    expect(pickContentLanguage([{ scope: 'default', languages: ['fr-FR'] }], 'de-DE', 'it-IT')).toBeNull();
  });
});

describe('editableContentLanguages — what the editor offers and a save accepts', () => {
  it("offers a sales channel's content language whose primary language is enabled", () => {
    enable('de');
    const editable = editableContentLanguages(
      ['en-US', 'pl-PL'],
      [
        { defaultLanguage: 'pl-PL', languages: ['pl-PL', 'en-US'] },
        { defaultLanguage: 'de-DE', languages: ['de-AT'] },
      ],
    );
    expect(editable).toEqual(['en-US', 'pl-PL', 'de-DE', 'de-AT']);
  });

  it('leaves out a language that is not enabled', () => {
    enable();
    const editable = editableContentLanguages(['en-US', 'pl-PL'], [{ defaultLanguage: 'de-DE', languages: [] }]);
    expect(editable).toEqual(['en-US', 'pl-PL']);
  });
});

describe('openingContentLanguage — the body the editor opens with (#3241)', () => {
  const editable = ['en-US', 'pl-PL', 'de-DE', 'de-AT'];

  it.each([
    ['the operator’s language, matched by its primary language', ['en-US', 'pl-PL'], 'pl', 'en-US', 'pl-PL'],
    ['the channel’s default where the operator’s language has no body', ['en-US', 'pl-PL'], 'de', 'pl-PL', 'pl-PL'],
    ['a body of the channel default’s primary language', ['en-US', 'de-DE'], 'fr', 'de-AT', 'de-DE'],
    ['no language that may not be edited', ['en-US', 'fr-FR'], 'fr', null, null],
    ['nothing where neither has a body', ['en-US'], 'pl', 'de-DE', null],
    ['nothing where no language is known', ['en-US'], undefined, undefined, null],
  ])('answers %s', (_name, stored, operator, channelDefault, expected) => {
    enable('de', 'fr');
    expect(openingContentLanguage(stored, editable, operator, channelDefault)).toBe(expected);
  });
});
