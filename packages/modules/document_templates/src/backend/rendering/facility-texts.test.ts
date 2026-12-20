import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError, registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { documentSectionTextsIn, positionLabelIn, type DocumentTemplatesTranslator } from './facility-texts.js';

/**
 * Issue #2582 — the facility's own document texts (the *Position* label, the
 * *Other items* heading and the item count) come from this module's bundle in
 * the document's language, so any enabled language and the Translations
 * screen's wording reach the PDF. The English/Polish table in
 * `@endora-commerce/contracts` is the answer when the bundle cannot give one.
 */

const GERMAN: Readonly<Record<string, string>> = {
  'itemsTable.otherItems': 'Weitere Positionen',
  'itemsTable.position': 'Nr.',
};

/** A fake of `_i18n`'s port bound to `document_templates`: German, else the placeholder. */
function germanTranslator(): DocumentTemplatesTranslator & {
  translate: ReturnType<typeof vi.fn>;
  translatePlural: ReturnType<typeof vi.fn>;
} {
  return {
    translate: vi.fn(async (key: string, language: string) =>
      language === 'de' && GERMAN[key] ? GERMAN[key] : `document_templates.${key}`,
    ),
    translatePlural: vi.fn(async (key: string, count: number, language: string, params?: Record<string, string | number>) => {
      if (language !== 'de' || key !== 'itemsTable.itemCount') return `document_templates.${key}`;
      const shown = String(params?.['count'] ?? count);
      return count === 1 ? `${shown} Position` : `${shown} Positionen`;
    }),
  };
}

describe('the facility’s document texts, from the bundle (issue #2582)', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it('a German document reads the heading and the count in German', async () => {
    const translator = germanTranslator();
    const texts = await documentSectionTextsIn(translator, 'de-DE', [3, 1, 3]);
    expect(texts.otherItems).toBe('Weitere Positionen');
    expect(texts.itemCount(3)).toBe('3 Positionen');
    expect(texts.itemCount(1)).toBe('1 Position');
    // One lookup per distinct count, in the document's primary language.
    expect(translator.translatePlural).toHaveBeenCalledTimes(2);
    expect(translator.translatePlural).toHaveBeenCalledWith('itemsTable.itemCount', 3, 'de', { count: '3' });
  });

  it('formats the count for the document’s language before the bundle fills it in', async () => {
    const translator = germanTranslator();
    const texts = await documentSectionTextsIn(translator, 'de-DE', [1234]);
    expect(texts.itemCount(1234)).toBe('1.234 Positionen');
  });

  it('a count it did not preload still answers, from the built-in table', async () => {
    const texts = await documentSectionTextsIn(germanTranslator(), 'de-DE', []);
    expect(texts.itemCount(2)).toBe('2 items');
  });

  it('falls back to the built-in English/Polish table when the bundle answers the placeholder', async () => {
    const translator = germanTranslator();
    const pl = await documentSectionTextsIn(translator, 'pl-PL', [3]);
    expect(pl.otherItems).toBe('Pozostałe pozycje');
    expect(pl.itemCount(3)).toBe('3 pozycje');
    const en = await documentSectionTextsIn(translator, 'en-US', [1]);
    expect(en.otherItems).toBe('Other items');
    expect(en.itemCount(1)).toBe('1 item');
  });

  it('falls back to the built-in table when the bundle cannot be read, or with no translator', async () => {
    const failing: DocumentTemplatesTranslator = {
      translate: async () => {
        throw new Error('bundle table unreachable');
      },
      translatePlural: async () => {
        throw new Error('bundle table unreachable');
      },
    };
    const texts = await documentSectionTextsIn(failing, 'pl-PL', [5]);
    expect(texts.otherItems).toBe('Pozostałe pozycje');
    expect(texts.itemCount(5)).toBe('5 pozycji');
    expect((await documentSectionTextsIn(undefined, 'pl-PL', [1])).itemCount(1)).toBe('1 pozycja');
  });

  it('a disabled language reads English, not that language’s overrides', async () => {
    unregister();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const translator = germanTranslator();
    const texts = await documentSectionTextsIn(translator, 'de-DE', [3]);
    expect(texts.otherItems).toBe('Other items');
    expect(translator.translate).toHaveBeenCalledWith('itemsTable.otherItems', 'en');
  });

  it('does not absorb a switched-off module’s answer', async () => {
    const off: DocumentTemplatesTranslator = {
      translate: async () => {
        throw new ModuleDisabledError('_i18n');
      },
      translatePlural: async () => {
        throw new ModuleDisabledError('_i18n');
      },
    };
    await expect(documentSectionTextsIn(off, 'de-DE', [1])).rejects.toBeInstanceOf(ModuleDisabledError);
    await expect(positionLabelIn(off, 'de-DE')).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('the Position label: the bundle’s in German, the built-in No. / Lp. otherwise', async () => {
    const translator = germanTranslator();
    expect(await positionLabelIn(translator, 'de-DE')).toBe('Nr.');
    expect(await positionLabelIn(translator, 'pl-PL')).toBe('Lp.');
    expect(await positionLabelIn(translator, 'en-GB')).toBe('No.');
    expect(await positionLabelIn(undefined, 'pl-PL')).toBe('Lp.');
  });
});
