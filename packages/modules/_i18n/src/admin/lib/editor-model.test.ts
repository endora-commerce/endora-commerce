import { describe, expect, it } from 'vitest';
import type { TranslationEntry } from '@endora-commerce/contracts';
import {
  buildListQuery,
  editableCategories,
  inheritanceBadgeText,
  inheritanceLabelKey,
  overlaySourceBadgeTexts,
  inheritedForms,
  initialForms,
  insertTag,
  insertToken,
  previewCounts,
  sampleValues,
  validateForms,
} from './editor-model.js';

/**
 * Spec 206 WP-4 (T041, T042) — the pure half of Settings → Translations: the
 * query the list sends, the fields a plural group gets in each language, the
 * counts its preview uses, the tokens the chips insert and the client-side
 * validation the editor shows before a save.
 */

function entry(over: Partial<TranslationEntry> = {}): TranslationEntry {
  return {
    surface: 'platform',
    namespace: 'carts',
    key: 'minicart.item_count',
    shape: 'plural',
    source: 'module',
    placeholders: ['count'],
    tags: [],
    reference: [
      { language: 'en', forms: { one: '{count} item', other: '{count} items' } },
      { language: 'pl', forms: { one: '{count} produkt', few: '{count} produkty', many: '{count} produktów', other: '{count} produktu' } },
    ],
    perLanguage: {},
    ...over,
  };
}

describe('editableCategories — one field per category the language requires (FR-024)', () => {
  it('gives Polish four, English two and Japanese one for a plural group', () => {
    expect(editableCategories('plural', 'pl')).toEqual(['one', 'few', 'many', 'other']);
    expect(editableCategories('plural', 'en')).toEqual(['one', 'other']);
    expect(editableCategories('plural', 'ja')).toEqual(['other']);
  });

  it('prefers the categories the server sent, and gives a message one field', () => {
    expect(editableCategories('plural', 'pl', ['one', 'other'])).toEqual(['one', 'other']);
    expect(editableCategories('message', 'pl')).toEqual(['other']);
  });

  it('asks a language Intl does not know for `other` only', () => {
    expect(editableCategories('plural', 'qq')).toEqual(['other']);
  });
});

describe('previewCounts — counts that exercise every form', () => {
  it('finds a count for each Polish category, each selecting that category', () => {
    const counts = previewCounts('pl', ['one', 'few', 'many', 'other']);
    expect(counts.map((c) => c.category)).toEqual(['one', 'few', 'many', 'other']);
    expect(counts.find((c) => c.category === 'one')?.examples[0]).toBe(1);
    expect(counts.find((c) => c.category === 'few')?.examples).toContain(22);
    expect(counts.find((c) => c.category === 'many')?.examples).toContain(12);
    expect(counts.find((c) => c.category === 'other')?.examples).toEqual([1.5]);
  });

  it('gives a language with `other` only an example count too', () => {
    expect(previewCounts('ja', ['other'])[0]?.examples[0]).toBe(1);
  });
});

describe('initialForms — what the fields open with', () => {
  it('opens with the override at this scope', () => {
    const e = entry({
      perLanguage: {
        pl: {
          effective: { one: 'a', few: 'b', many: 'c', other: 'd' },
          inheritedFrom: null,
          override: { forms: { one: 'a', few: 'b', many: 'c', other: 'd' }, status: 'current', revision: 3 },
          requiredCategories: ['one', 'few', 'many', 'other'],
          chain: [],
        },
      },
    });
    expect(initialForms(e, 'pl', ['one', 'few', 'many', 'other'])).toEqual({ one: 'a', few: 'b', many: 'c', other: 'd' });
  });

  it('opens with the inherited text when it is in the language being edited', () => {
    const e = entry({
      perLanguage: {
        pl: {
          effective: { one: '1 produkt', few: 'x', many: 'y', other: 'z' },
          inheritedFrom: { layer: 'default', language: 'pl' },
          requiredCategories: ['one', 'few', 'many', 'other'],
          chain: [],
        },
      },
    });
    expect(initialForms(e, 'pl', ['one', 'few', 'many', 'other']).one).toBe('1 produkt');
  });

  it('opens empty for a language whose text falls back to English (FR-011)', () => {
    const e = entry({
      perLanguage: {
        de: {
          effective: { one: '{count} item', other: '{count} items' },
          inheritedFrom: { layer: 'default', language: 'en' },
          requiredCategories: ['one', 'other'],
          chain: [],
        },
      },
    });
    expect(initialForms(e, 'de', ['one', 'other'])).toEqual({ one: '', other: '' });
  });
});

describe('inheritedForms — what an override at this scope sits on', () => {
  it('skips the scope’s own layer and answers the next one', () => {
    const e = entry({
      perLanguage: {
        pl: {
          effective: { other: 'channel' },
          inheritedFrom: null,
          requiredCategories: ['other'],
          chain: [
            { layer: 'channel', language: 'pl', forms: { other: 'channel' } },
            { layer: 'instance', language: 'pl', forms: { other: 'instance' } },
            { layer: 'default', language: 'pl', forms: { other: 'default' } },
          ],
        },
      },
    });
    expect(inheritedForms(e, 'pl', 'channel')).toEqual({ layer: 'instance', language: 'pl', forms: { other: 'instance' } });
    expect(inheritedForms(e, 'pl', 'instance')).toEqual({ layer: 'default', language: 'pl', forms: { other: 'default' } });
  });
});

describe('inheritanceLabelKey — the badge saying where a text comes from (FR-022)', () => {
  it('names the layer, and English fallback when the language differs', () => {
    expect(inheritanceLabelKey({ layer: 'instance', language: 'pl' }, 'pl')).toBe('translations.inherited.instance');
    expect(inheritanceLabelKey({ layer: 'channel', language: 'pl' }, 'pl')).toBe('translations.inherited.channel');
    expect(inheritanceLabelKey({ layer: 'overlay', language: 'pl' }, 'pl')).toBe('translations.inherited.overlay');
    expect(inheritanceLabelKey({ layer: 'default', language: 'pl' }, 'pl')).toBe('translations.inherited.default');
    expect(inheritanceLabelKey({ layer: 'default', language: 'en' }, 'de')).toBe('translations.inherited.englishFallback');
    expect(inheritanceLabelKey(null, 'de')).toBe('translations.inherited.missing');
  });

  it('names the overlay module when the response carries it, and keeps the old wording when it does not', () => {
    const t = (key: string, params?: Record<string, string | number>): string =>
      params?.['module'] === undefined ? key : `${key} [${params['module']}]`;
    expect(inheritanceBadgeText(t, { layer: 'overlay', language: 'pl', moduleId: 'example_overlay' }, 'pl')).toBe(
      'translations.inherited.overlay [example_overlay]',
    );
    expect(inheritanceBadgeText(t, { layer: 'overlay', language: 'pl' }, 'pl')).toBe('translations.inherited.overlayUnnamed');
    // A different language is the English-fallback badge, not the overlay's name.
    expect(inheritanceBadgeText(t, { layer: 'overlay', language: 'en', moduleId: 'example_overlay' }, 'de')).toBe(
      'translations.inherited.englishFallback',
    );
    expect(overlaySourceBadgeTexts(t, ['example_overlay'])).toEqual(['translations.source.overlay [example_overlay]']);
    expect(overlaySourceBadgeTexts(t, ['ovl_a', 'ovl_b'])).toEqual([
      'translations.source.overlay [ovl_a]',
      'translations.source.overlay [ovl_b]',
    ]);
    expect(overlaySourceBadgeTexts(t, undefined)).toEqual(['translations.source.overlayUnnamed']);
    expect(overlaySourceBadgeTexts(t, [])).toEqual(['translations.source.overlayUnnamed']);
  });
});

describe('buildListQuery — filters and search drive the request (FR-021)', () => {
  it('sends every filter in the contract’s spelling', () => {
    const query = buildListQuery({
      surface: 'platform',
      namespace: 'quote_requests',
      q: '  zapytanie ',
      languages: ['en', 'pl'],
      scope: 'instance',
      filter: 'missingIn:pl',
      page: 2,
      pageSize: 50,
    });
    const params = new URLSearchParams(query);
    expect(params.get('surface')).toBe('platform');
    expect(params.getAll('namespace')).toEqual(['quote_requests']);
    expect(params.get('q')).toBe('zapytanie');
    expect(params.getAll('languages')).toEqual(['en', 'pl']);
    expect(params.get('scope')).toBe('instance');
    expect(params.get('filter')).toBe('missingIn:pl');
    expect(params.get('page')).toBe('2');
    expect(params.get('pageSize')).toBe('50');
  });

  it('leaves out what is not set and never sends a language twice', () => {
    const params = new URLSearchParams(
      buildListQuery({ surface: 'platform', namespace: '', q: ' ', languages: ['en', 'en'], scope: 'instance', filter: '', page: 1, pageSize: 25 }),
    );
    expect(params.has('namespace')).toBe(false);
    expect(params.has('q')).toBe(false);
    expect(params.has('filter')).toBe(false);
    expect(params.getAll('languages')).toEqual(['en']);
  });
});

describe('insertToken / insertTag — the chips (FR-025)', () => {
  it('inserts a placeholder at the caret', () => {
    expect(insertToken('Hello, !', 7, 7, '{name}')).toEqual({ value: 'Hello, {name}!', caret: 13 });
  });

  it('replaces a selection', () => {
    expect(insertToken('Hello, you!', 7, 10, '{name}')).toEqual({ value: 'Hello, {name}!', caret: 13 });
  });

  it('wraps the selection in a tag pair, or inserts an empty pair', () => {
    expect(insertTag('Accept the terms', 11, 16, 'link')).toEqual({ value: 'Accept the <link>terms</link>', caret: 29 });
    expect(insertTag('Bold', 4, 4, 'b')).toEqual({ value: 'Bold<b></b>', caret: 7 });
    expect(insertTag('x', 1, 1, 'link:terms')).toEqual({ value: 'x<link:terms></link:terms>', caret: 13 });
  });
});

describe('sampleValues — the preview fills placeholders', () => {
  it('uses the count, formatted for the language, for `count` and the name for the rest', () => {
    expect(sampleValues(['count', 'name'], 5, 'pl')).toEqual({ count: '5', name: 'name' });
    expect(sampleValues(['count'], 1.5, 'pl')).toEqual({ count: '1,5' });
    expect(sampleValues(['count'], 1.5, 'en')).toEqual({ count: '1.5' });
  });
});

describe('validateForms — findings before a save (FR-030–FR-033, FR-037)', () => {
  it('refuses a missing Polish form and names it', () => {
    const result = validateForms(entry(), 'pl', { one: '{count} rzecz', few: '{count} rzeczy', other: '{count} rzeczy' });
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'PLURAL_FORM_MISSING', form: 'many' }));
  });

  it('refuses an unknown placeholder and markup the default does not use', () => {
    const message = entry({ shape: 'message', key: 'greeting', placeholders: ['name'], reference: [{ language: 'en', forms: { other: 'Hello, {name}' } }] });
    expect(validateForms(message, 'pl', { other: 'Cześć, {customer}' }).errors).toContainEqual(
      expect.objectContaining({ code: 'PLACEHOLDER_UNKNOWN', placeholder: 'customer' }),
    );
    expect(validateForms(message, 'pl', { other: 'Cześć, <a href="x">{name}</a>' }).errors).toContainEqual(
      expect.objectContaining({ code: 'MARKUP_NOT_ALLOWED' }),
    );
    expect(validateForms(message, 'pl', { other: 'Cześć, <b>{name}</b>' }).errors).toContainEqual(
      expect.objectContaining({ code: 'TAG_SET_MISMATCH' }),
    );
  });

  it('warns, without refusing, when a placeholder is omitted', () => {
    const message = entry({ shape: 'message', key: 'greeting', placeholders: ['name'], reference: [{ language: 'en', forms: { other: 'Hello, {name}' } }] });
    const result = validateForms(message, 'pl', { other: 'Cześć!' });
    expect(result.errors).toEqual([]);
    expect(result.warnings).toContainEqual(expect.objectContaining({ code: 'PLACEHOLDER_OMITTED', placeholder: 'name' }));
  });

  it('accepts the default’s tags in another position', () => {
    const terms = entry({ shape: 'message', key: 'terms', placeholders: [], tags: ['link'], reference: [{ language: 'en', forms: { other: 'Accept the <link>terms of sale</link>' } }] });
    expect(validateForms(terms, 'pl', { other: 'Akceptuję <link>regulamin sklepu</link>' }).errors).toEqual([]);
  });
});
