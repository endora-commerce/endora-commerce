import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ModuleDisabledError, registerTranslationLanguageProvider } from '@endora-commerce/platform/kernel';
import { QUOTE_DOCUMENT_TEXTS } from '../../document/texts.js';
import { quoteBooleanTextsIn, quoteDocumentTextsIn, type QuoteDocumentTranslate } from './texts-in.js';
import en from '../../../i18n/en.json' with { type: 'json' };
import pl from '../../../i18n/pl.json' with { type: 'json' };

/**
 * Issue #2582 — the words the quote PDF prints on its own come from this
 * module's bundle in the document's language, so any language enabled on the
 * Languages screen and the wording set on the Translations screen reach the
 * PDF. The English/Polish table is the answer when the bundle cannot give one.
 */

const GERMAN: Readonly<Record<string, string>> = {
  'documentBlocks.header.title': 'Angebot',
  'documentBlocks.parties.buyer': 'Käufer',
  'documentBlocks.notes.label': 'Anmerkungen',
  'documentBlocks.details.heading': 'Einzelheiten',
  'documentTexts.status.approved': 'Genehmigt',
  'documentTexts.fields.unitPrice': 'Preis nach Rabatt',
  'documentTexts.totals.netTotal': 'Summe netto',
  'documentTexts.sample.groupFasteners': 'Befestigungselemente',
  'documentTexts.booleans.yes': 'Ja',
  'documentTexts.booleans.no': 'Nein',
};

/** A fake of `_i18n`'s port bound to `quote_requests`: German where it has a word, else the placeholder. */
function germanTranslate(): QuoteDocumentTranslate & ReturnType<typeof vi.fn> {
  return vi.fn(async (key: string, language: string) =>
    language === 'de' && GERMAN[key] ? GERMAN[key] : `quote_requests.${key}`,
  ) as unknown as QuoteDocumentTranslate & ReturnType<typeof vi.fn>;
}

describe('the quote document texts, from the bundle (issue #2582)', () => {
  let unregister: () => void;
  beforeEach(() => {
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl', 'de']));
  });
  afterEach(() => unregister());

  it('a German document reads its labels, statuses, field names and sample in German', async () => {
    const texts = await quoteDocumentTextsIn(germanTranslate(), 'de-DE');
    expect(texts.header.title).toBe('Angebot');
    expect(texts.parties.buyer).toBe('Käufer');
    expect(texts.notes).toBe('Anmerkungen');
    expect(texts.details).toBe('Einzelheiten');
    expect(texts.status['Approved']).toBe('Genehmigt');
    expect(texts.fields['unitPrice']).toBe('Preis nach Rabatt');
    expect(texts.totals['netTotal']).toBe('Summe netto');
    expect(texts.sample.groupFasteners).toBe('Befestigungselemente');
    // A word the bundle does not answer reads the built-in English.
    expect(texts.header.number).toBe('Quote number:');
    expect(texts.status['Pending']).toBe('Pending');
  });

  it('reads every text of the built-in table, so none is left to the table by accident', async () => {
    const translate = vi.fn(async (key: string) => `[${key}]`);
    const texts = await quoteDocumentTextsIn(translate, 'de-DE');
    const leaves = (value: unknown): string[] =>
      typeof value === 'string' ? [value] : Object.values(value as Record<string, unknown>).flatMap(leaves);
    expect(leaves(texts).every((text) => /^\[(documentBlocks|documentTexts)\.[A-Za-z.]+\]$/.test(text))).toBe(true);
    expect(leaves(texts)).toHaveLength(leaves(QUOTE_DOCUMENT_TEXTS['en-US']).length);
  });

  it('reads only keys this module ships in English and Polish, so each can be translated on the Translations screen', async () => {
    const read: string[] = [];
    await quoteDocumentTextsIn(async (key: string) => (read.push(key), `quote_requests.${key}`), 'de-DE');
    expect(read.length).toBeGreaterThan(0);
    for (const bundle of [en, pl] as Array<Record<string, string>>) expect(read.filter((key) => !(key in bundle))).toEqual([]);
  });

  it('asks in the document’s primary language, at the channel it is given', async () => {
    const translate = germanTranslate();
    await quoteDocumentTextsIn(translate, 'de-DE', { channel: 'ch-1' });
    expect(translate).toHaveBeenCalledWith('documentBlocks.header.title', 'de', undefined, { channel: 'ch-1' });
  });

  it('falls back to the English/Polish table on the placeholder, a failed read, or no translator', async () => {
    expect((await quoteDocumentTextsIn(germanTranslate(), 'pl-PL')).header.title).toBe('Oferta');
    const failing = vi.fn(async () => {
      throw new Error('bundle table unreachable');
    });
    expect((await quoteDocumentTextsIn(failing, 'pl-PL')).status['Approved']).toBe('Zatwierdzone');
    expect(await quoteDocumentTextsIn(undefined, 'pl-PL')).toEqual(QUOTE_DOCUMENT_TEXTS['pl-PL']);
  });

  it('a disabled language reads English, not that language’s wording', async () => {
    unregister();
    unregister = registerTranslationLanguageProvider(() => new Set(['en', 'pl']));
    const translate = germanTranslate();
    expect((await quoteDocumentTextsIn(translate, 'de-DE')).header.title).toBe('Quote');
    expect(translate).toHaveBeenCalledWith('documentBlocks.header.title', 'en', undefined, undefined);
  });

  it('does not absorb a switched-off module’s answer', async () => {
    const off = vi.fn(async () => {
      throw new ModuleDisabledError('_i18n');
    });
    await expect(quoteDocumentTextsIn(off, 'de-DE')).rejects.toBeInstanceOf(ModuleDisabledError);
    await expect(quoteBooleanTextsIn(off, 'de-DE')).rejects.toBeInstanceOf(ModuleDisabledError);
  });

  it('yes and no: the bundle’s in German, the built-in pair otherwise', async () => {
    expect(await quoteBooleanTextsIn(germanTranslate(), 'de-DE')).toEqual(['Ja', 'Nein']);
    expect(await quoteBooleanTextsIn(germanTranslate(), 'pl-PL')).toEqual(['Tak', 'Nie']);
    expect(await quoteBooleanTextsIn(undefined, 'en-US')).toEqual(['Yes', 'No']);
  });
});
