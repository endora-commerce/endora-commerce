import { describe, expect, it } from 'vitest';
import { isSourcePluralGroup } from '@endora-commerce/contracts';
import {
  isOverrideApplied,
  languageChain,
  resolvePluralTranslation,
  resolveTranslation,
  type LanguageLayers,
  type OverrideLayer,
  type StoredOverride,
} from './translation-resolver.js';

/**
 * Spec 206, T010 (FR-004, FR-008, FR-015, FR-042) — the layer resolver.
 *
 * `resolveTranslation` and `resolvePluralTranslation` are pure: they take the
 * layers of one namespace for each language of the reader's chain and answer
 * the effective text, the language it came from and the layer that supplied
 * it — or `null`, which `I18nService` turns into the existing `moduleId.key`
 * placeholder. Nothing here reads a database, a cache or the request scope;
 * the snapshot (`translation-snapshot.ts`) and the channel delta
 * (`channel-delta.ts`) build the layers, and `I18nService` decides the chain.
 *
 * The order, top down, per language (`research.md` § R3):
 *
 *   5 channel override (C, L) → 4 instance override (L) → 3 overlay override (L)
 *   → 1 owner bundle (L), then the same in English, then nothing.
 *
 * A reader with no channel has no channel layer at all — the caller leaves
 * `channel` out of the `LanguageLayers`, so "skipped" is a property of the
 * input, not a flag the resolver could get wrong.
 */

const override = (
  text: string,
  status: StoredOverride['status'] = 'current',
): StoredOverride => ({ shape: 'message', forms: { other: text }, status });

const plural = (
  forms: Record<string, string>,
  status: StoredOverride['status'] = 'current',
): StoredOverride => ({ shape: 'plural', forms, status });

const layer = (entries: Record<string, StoredOverride>): OverrideLayer =>
  new Map(Object.entries(entries));

const KEY = 'actions.save';

/** Every layer of Polish holds the key, each with a text naming its layer. */
function fullPolish(): LanguageLayers {
  return {
    language: 'pl',
    channel: layer({ [KEY]: override('pl channel') }),
    instance: layer({ [KEY]: override('pl instance') }),
    overlay: { [KEY]: 'pl overlay' },
    default: { [KEY]: 'pl bundle' },
  };
}

function fullEnglish(): LanguageLayers {
  return {
    language: 'en',
    channel: layer({ [KEY]: override('en channel') }),
    instance: layer({ [KEY]: override('en instance') }),
    overlay: { [KEY]: 'en overlay' },
    default: { [KEY]: 'en bundle' },
  };
}

describe('languageChain — the reader language, then English', () => {
  it.each([
    ['pl', ['pl', 'en']],
    ['de', ['de', 'en']],
    ['en', ['en']],
  ])('%s → %j', (language, chain) => {
    expect(languageChain(language)).toEqual(chain);
  });
});

describe('resolveTranslation — five layers in order (FR-004)', () => {
  it('answers the channel override first', () => {
    expect(resolveTranslation([fullPolish(), fullEnglish()], KEY)).toEqual({
      text: 'pl channel',
      language: 'pl',
      layer: 'channel',
    });
  });

  it('answers the instance override when the channel has none', () => {
    const pl = { ...fullPolish(), channel: layer({}) };
    expect(resolveTranslation([pl, fullEnglish()], KEY)).toEqual({
      text: 'pl instance',
      language: 'pl',
      layer: 'instance',
    });
  });

  it('answers the overlay override below both operator layers', () => {
    const pl = { ...fullPolish(), channel: layer({}), instance: layer({}) };
    expect(resolveTranslation([pl, fullEnglish()], KEY)).toEqual({
      text: 'pl overlay',
      language: 'pl',
      layer: 'overlay',
    });
  });

  it('answers the owner bundle last', () => {
    const pl: LanguageLayers = { language: 'pl', default: { [KEY]: 'pl bundle' } };
    expect(resolveTranslation([pl, fullEnglish()], KEY)).toEqual({
      text: 'pl bundle',
      language: 'pl',
      layer: 'default',
    });
  });

  it("finishes the reader's language before English — a Polish bundle text beats an English channel override", () => {
    // The order is "every layer in L, then every layer in English", not
    // "layer by layer across both languages". An English operator text is a
    // fallback, never an override of shipped Polish.
    const pl: LanguageLayers = { language: 'pl', default: { [KEY]: 'pl bundle' } };
    expect(resolveTranslation([pl, fullEnglish()], KEY)?.text).toBe('pl bundle');
  });

  it('walks the same five layers in English when the reader language has nothing', () => {
    const pl: LanguageLayers = { language: 'pl' };
    const en: LanguageLayers = {
      language: 'en',
      instance: layer({ [KEY]: override('en instance') }),
      default: { [KEY]: 'en bundle' },
    };
    expect(resolveTranslation([pl, en], KEY)).toEqual({
      text: 'en instance',
      language: 'en',
      layer: 'instance',
    });
  });

  it('serves a language no module ships from its overrides alone, then English per key', () => {
    // FR-007 — `de` has no bundle anywhere; an operator translated one key.
    const de: LanguageLayers = {
      language: 'de',
      instance: layer({ [KEY]: override('Speichern') }),
    };
    const en: LanguageLayers = { language: 'en', default: { [KEY]: 'Save', 'actions.cancel': 'Cancel' } };
    expect(resolveTranslation([de, en], KEY)?.text).toBe('Speichern');
    expect(resolveTranslation([de, en], 'actions.cancel')).toEqual({
      text: 'Cancel',
      language: 'en',
      layer: 'default',
    });
  });

  it('answers null when no layer of any language has the key — the caller keeps its placeholder', () => {
    expect(resolveTranslation([fullPolish(), fullEnglish()], 'actions.unknown')).toBeNull();
  });

  it('a chain without a channel layer starts at the instance override (FR-008)', () => {
    // The reader has no channel: the caller builds the layers without one.
    const { channel: _dropped, ...pl } = fullPolish();
    expect(resolveTranslation([pl, fullEnglish()], KEY)).toEqual({
      text: 'pl instance',
      language: 'pl',
      layer: 'instance',
    });
  });

  it("reads a suffixed key's form from a plural override stored under its base key", () => {
    // Overrides store a plural group once, under its base key; a caller that
    // still asks for `items.count.few` (today's admin call sites) must get the
    // operator's form, not the bundle's.
    const pl: LanguageLayers = {
      language: 'pl',
      instance: layer({
        'items.count': plural({ one: '1 rzecz', few: '{count} rzeczy', many: '{count} rzeczy!', other: '{count} r.' }),
      }),
      default: { 'items.count.few': '{count} pozycje' },
    };
    expect(resolveTranslation([pl], 'items.count.few')).toEqual({
      text: '{count} rzeczy',
      language: 'pl',
      layer: 'instance',
    });
  });
});

describe('override status — which rows apply (FR-042, research R6)', () => {
  it.each([
    ['current', true],
    ['base_changed', true],
    ['incompatible', false],
    ['orphaned', false],
  ] as const)('%s applies: %s', (status, applies) => {
    expect(isOverrideApplied(status)).toBe(applies);
  });

  it('applies a base_changed override (needs review, still the operator wording)', () => {
    const pl: LanguageLayers = {
      language: 'pl',
      instance: layer({ [KEY]: override('pl instance', 'base_changed') }),
      default: { [KEY]: 'pl bundle' },
    };
    expect(resolveTranslation([pl], KEY)?.text).toBe('pl instance');
  });

  it.each(['incompatible', 'orphaned'] as const)(
    'skips an %s instance override and renders what it inherits',
    (status) => {
      const pl: LanguageLayers = {
        language: 'pl',
        instance: layer({ [KEY]: override('pl instance {oldName}', status) }),
        overlay: { [KEY]: 'pl overlay' },
        default: { [KEY]: 'pl bundle' },
      };
      expect(resolveTranslation([pl], KEY)).toEqual({
        text: 'pl overlay',
        language: 'pl',
        layer: 'overlay',
      });
    },
  );

  it.each(['incompatible', 'orphaned'] as const)(
    'skips an %s channel override and renders the instance text',
    (status) => {
      const pl: LanguageLayers = {
        language: 'pl',
        channel: layer({ [KEY]: override('pl channel', status) }),
        instance: layer({ [KEY]: override('pl instance') }),
        default: { [KEY]: 'pl bundle' },
      };
      expect(resolveTranslation([pl], KEY)?.text).toBe('pl instance');
    },
  );
});

describe('resolvePluralTranslation — a plural group resolves as one unit (FR-015)', () => {
  const BASE = 'items.count';

  const polishBundle = {
    [`${BASE}.one`]: '{count} pozycja',
    [`${BASE}.few`]: '{count} pozycje',
    [`${BASE}.many`]: '{count} pozycji',
    [`${BASE}.other`]: '{count} pozycji (ułamek)',
  };
  const englishBundle = {
    [`${BASE}.one`]: '{count} item',
    [`${BASE}.other`]: '{count} items',
  };

  it("selects the form with the reader language's rules when that language has the group", () => {
    const chain: LanguageLayers[] = [
      { language: 'pl', default: polishBundle },
      { language: 'en', default: englishBundle },
    ];
    expect(resolvePluralTranslation(chain, BASE, 1)).toMatchObject({ text: '{count} pozycja', language: 'pl', category: 'one' });
    expect(resolvePluralTranslation(chain, BASE, 3)).toMatchObject({ text: '{count} pozycje', language: 'pl', category: 'few' });
    expect(resolvePluralTranslation(chain, BASE, 5)).toMatchObject({ text: '{count} pozycji', language: 'pl', category: 'many' });
  });

  it('falls back to the English group with English rules — 5 is "other" in English, never "many"', () => {
    // The mix this rule exists to prevent: Polish calls 5 `many`, English has
    // no `many`, and a per-key fallback would land on whichever English key
    // happened to exist. The group moves as a whole, and English chooses.
    const chain: LanguageLayers[] = [{ language: 'pl' }, { language: 'en', default: englishBundle }];
    expect(resolvePluralTranslation(chain, BASE, 5)).toEqual({
      text: '{count} items',
      language: 'en',
      layer: 'default',
      category: 'other',
    });
    expect(resolvePluralTranslation(chain, BASE, 1)).toMatchObject({ text: '{count} item', category: 'one' });
  });

  it("does not take a lone Polish form: a language has the group only with K.other", () => {
    // Polish carries `.one` but no `.other` — it does not have the group, so
    // the English group answers even for a count Polish would call `one`.
    const chain: LanguageLayers[] = [
      { language: 'pl', default: { [`${BASE}.one`]: '{count} pozycja' } },
      { language: 'en', default: englishBundle },
    ];
    expect(resolvePluralTranslation(chain, BASE, 1)).toMatchObject({ text: '{count} item', language: 'en' });
  });

  it("uses the reader language's plural override over its bundle", () => {
    const chain: LanguageLayers[] = [
      {
        language: 'pl',
        instance: layer({
          [BASE]: plural({ one: 'jedna rzecz', few: '{count} rzeczy', many: '{count} rzeczy', other: '{count} rzeczy' }),
        }),
        default: polishBundle,
      },
      { language: 'en', default: englishBundle },
    ];
    expect(resolvePluralTranslation(chain, BASE, 2)).toEqual({
      text: '{count} rzeczy',
      language: 'pl',
      layer: 'instance',
      category: 'few',
    });
  });

  it('prefers the reader language at any layer to an English operator override', () => {
    const chain: LanguageLayers[] = [
      { language: 'pl', default: polishBundle },
      {
        language: 'en',
        channel: layer({ [BASE]: plural({ one: 'one thing', other: '{count} things' }) }),
        default: englishBundle,
      },
    ];
    expect(resolvePluralTranslation(chain, BASE, 5)).toMatchObject({ language: 'pl', layer: 'default' });
  });

  it('skips an incompatible plural override as a whole and uses the layer beneath', () => {
    const chain: LanguageLayers[] = [
      {
        language: 'pl',
        instance: layer({
          [BASE]: plural({ one: 'x', few: 'y', many: 'z', other: 'w' }, 'incompatible'),
        }),
        default: polishBundle,
      },
    ];
    expect(resolvePluralTranslation(chain, BASE, 2)).toMatchObject({ text: '{count} pozycje', layer: 'default' });
  });

  it('treats the top layer that holds the group as the unit: a form it lacks is its own .other, never a lower layer', () => {
    // An overlay file shipping only `K.other` replaces the group in Polish;
    // the bundle's `.one` beneath it is not mixed in.
    const chain: LanguageLayers[] = [
      {
        language: 'pl',
        overlay: { [`${BASE}.other`]: '{count} szt.' },
        default: polishBundle,
      },
    ];
    expect(resolvePluralTranslation(chain, BASE, 1)).toEqual({
      text: '{count} szt.',
      language: 'pl',
      layer: 'overlay',
      category: 'other',
    });
  });

  it('serves a language whose rules have only "other" (ja) from its single form', () => {
    const chain: LanguageLayers[] = [
      { language: 'ja', instance: layer({ [BASE]: plural({ other: '{count} 件' }) }) },
      { language: 'en', default: englishBundle },
    ];
    expect(resolvePluralTranslation(chain, BASE, 1)).toEqual({
      text: '{count} 件',
      language: 'ja',
      layer: 'instance',
      category: 'other',
    });
  });

  it('answers null when no language in the chain has the group', () => {
    expect(resolvePluralTranslation([{ language: 'pl' }, { language: 'en' }], BASE, 3)).toBeNull();
  });
});

/**
 * The ruling on #2432 — a key group is a plural group only when the English
 * source bundle has `<base>.other` **and** at least one other CLDR-category
 * sibling. A lone `.other` (an enum label such as `kind.other`) is an ordinary
 * message: never a group base, and its key is read as written.
 */
describe('a lone `.other` key is a message, not a plural group (#2432 ruling)', () => {
  const english = { 'kind.other': 'Other', 'kind.goods': 'Goods', 'items.count.one': '{count} item', 'items.count.other': '{count} items' };

  it("the contracts' isSourcePluralGroup asks for `.other` and a sibling category in the English bundle", () => {
    expect(isSourcePluralGroup(english, 'items.count')).toBe(true);
    expect(isSourcePluralGroup(english, 'kind')).toBe(false);
    expect(isSourcePluralGroup(english, 'missing')).toBe(false);
  });

  it('resolvePluralTranslation answers null for a lone `.other` base', () => {
    const chain: LanguageLayers[] = [
      { language: 'pl', default: { 'kind.other': 'Inne' } },
      { language: 'en', default: english },
    ];
    expect(resolvePluralTranslation(chain, 'kind', 3)).toBeNull();
  });

  it('resolves `kind.other` as the message it is, ignoring a plural override stored at `kind`', () => {
    const chain: LanguageLayers[] = [
      {
        language: 'pl',
        instance: layer({ kind: plural({ one: 'x', few: 'y', many: 'z', other: 'Pozostałe (grupa)' }) }),
        default: { 'kind.other': 'Inne' },
      },
      { language: 'en', default: english },
    ];
    expect(resolveTranslation(chain, 'kind.other')).toEqual({ text: 'Inne', language: 'pl', layer: 'default' });
  });

  it('applies a message override stored under the full key `kind.other`', () => {
    const chain: LanguageLayers[] = [
      { language: 'pl', instance: layer({ 'kind.other': override('Pozostałe') }), default: { 'kind.other': 'Inne' } },
      { language: 'en', default: english },
    ];
    expect(resolveTranslation(chain, 'kind.other')).toEqual({ text: 'Pozostałe', language: 'pl', layer: 'instance' });
  });
});
