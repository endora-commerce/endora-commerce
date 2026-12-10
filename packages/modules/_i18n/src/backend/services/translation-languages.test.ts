import { describe, expect, it } from 'vitest';
import type { LanguageReadPort, LanguageRecord } from '@endora-commerce/contracts';
import { TRANSLATION_LANGUAGES_TTL_MS, TranslationLanguages } from './translation-languages.js';

/**
 * Spec 206, T013 (FR-007, FR-014, research R15.2) — the set of translation
 * languages.
 *
 * `{ en, pl } ∪ { primary subtag of every active row in languages }`, read
 * through the published `LanguageReadPort.listActive()` and held in memory, so
 * `normalise` answers synchronously and a request pays nothing. English and
 * Polish stay in the set whatever the languages table says: the shipped bundles
 * and the fallback need them.
 *
 * The port is passed as a **thunk** — it is a gated port name, resolved per
 * call, never captured at composition (D-70).
 */

function languageRow(code: string, nativeLabel: string, sortOrder = 0): LanguageRecord {
  return {
    code,
    label: nativeLabel,
    nativeLabel,
    isRtl: false,
    fallbackCode: null,
    isDefault: false,
    isActive: true,
    sortOrder,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  };
}

function portOver(rows: () => LanguageRecord[]): () => Pick<LanguageReadPort, 'listActive'> {
  return () => ({ listActive: async () => rows() });
}

describe('TranslationLanguages — the enabled set (R15.2)', () => {
  it('is English and Polish before the first refresh', () => {
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => []) });
    expect([...languages.enabled()].sort()).toEqual(['en', 'pl']);
  });

  it('adds the primary subtag of every active language, once per subtag', async () => {
    const languages = new TranslationLanguages({
      languageReadPort: portOver(() => [
        languageRow('pl-PL', 'polski'),
        languageRow('de-DE', 'Deutsch'),
        languageRow('de-AT', 'Deutsch (Österreich)'),
        languageRow('cs', 'čeština'),
      ]),
    });
    await languages.refresh();
    expect([...languages.enabled()].sort()).toEqual(['cs', 'de', 'en', 'pl']);
  });

  it('keeps English and Polish when no language row is active', async () => {
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => [languageRow('fr-FR', 'français')]) });
    await languages.refresh();
    expect(languages.isEnabled('en')).toBe(true);
    expect(languages.isEnabled('pl')).toBe(true);
    expect(languages.isEnabled('fr')).toBe(true);
  });

  it('drops a language whose row was deactivated, on the next refresh', async () => {
    let rows = [languageRow('de-DE', 'Deutsch')];
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => rows) });
    await languages.refresh();
    expect(languages.isEnabled('de')).toBe(true);
    rows = [];
    await languages.refresh();
    expect(languages.isEnabled('de')).toBe(false);
  });

  it('keeps the set it has when the port fails (languages off fails closed)', async () => {
    let fail = false;
    const languages = new TranslationLanguages({
      languageReadPort: () => ({
        listActive: async () => {
          if (fail) throw new Error('MODULE_DISABLED');
          return [languageRow('de-DE', 'Deutsch')];
        },
      }),
    });
    await languages.refresh();
    fail = true;
    await languages.refresh().catch(() => undefined);
    expect([...languages.enabled()].sort()).toEqual(['de', 'en', 'pl']);
  });
});

describe('TranslationLanguages.normalise — a tag becomes an enabled language or nothing (FR-014)', () => {
  it("maps de-AT to de only once de is enabled", async () => {
    let rows: LanguageRecord[] = [];
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => rows) });
    expect(languages.normalise('de-AT')).toBeNull();
    rows = [languageRow('de-DE', 'Deutsch')];
    await languages.refresh();
    expect(languages.normalise('de-AT')).toBe('de');
    expect(languages.normalise('DE')).toBe('de');
  });

  it.each([
    ['pl-PL', 'pl'],
    ['en-US', 'en'],
    ['  pl  ', 'pl'],
    ['fr-FR', null],
    ['', null],
    ['*', null],
    ['../../etc/passwd', null],
    ['pl.json', null],
  ])('%j → %j', (tag, expected) => {
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => []) });
    expect(languages.normalise(tag)).toBe(expected);
  });

  it('a missing tag is not a language', () => {
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => []) });
    expect(languages.normalise(null)).toBeNull();
    expect(languages.normalise(undefined)).toBeNull();
  });
});

describe('TranslationLanguages.list — code and native label per translation language', () => {
  it('labels an active language from its row and English and Polish without one', async () => {
    const languages = new TranslationLanguages({
      languageReadPort: portOver(() => [languageRow('de-DE', 'Deutsch', 1), languageRow('de-AT', 'Deutsch (Österreich)', 2)]),
    });
    await languages.refresh();
    const listed = languages.list();
    expect(listed).toHaveLength(3);
    expect(listed).toEqual(
      expect.arrayContaining([
        { code: 'en', nativeLabel: 'English' },
        { code: 'pl', nativeLabel: 'Polski' },
        // The first active row of the subtag, in the port's sort order.
        { code: 'de', nativeLabel: 'Deutsch' },
      ]),
    );
  });

  it("prefers an active row's native label for English or Polish when there is one", async () => {
    const languages = new TranslationLanguages({ languageReadPort: portOver(() => [languageRow('pl-PL', 'polski')]) });
    await languages.refresh();
    expect(languages.list()).toEqual(expect.arrayContaining([{ code: 'pl', nativeLabel: 'polski' }]));
  });
});

/**
 * Review of #2443 — the set is held per process, and `languages.changed` only
 * reaches the EventBus of the process that wrote. The cross-process message is
 * the primary path (see `translation-snapshot.test.ts`); this TTL is the
 * backstop for a process that missed it: a read after the TTL schedules a
 * re-read in the background and answers from the set it holds meanwhile.
 */
describe('TranslationLanguages — a TTL backstop for a missed change', () => {
  function clocked(rows: () => LanguageRecord[]): {
    languages: TranslationLanguages;
    advance: (ms: number) => void;
    scheduled: () => number;
    runScheduled: () => Promise<void>;
  } {
    let now = 0;
    const queue: Array<() => Promise<unknown>> = [];
    let count = 0;
    const languages = new TranslationLanguages({
      languageReadPort: portOver(rows),
      now: () => now,
      schedule: (refresh) => {
        count += 1;
        queue.push(refresh);
      },
    });
    return {
      languages,
      advance: (ms) => {
        now += ms;
      },
      scheduled: () => count,
      runScheduled: async () => {
        while (queue.length > 0) await queue.shift()!();
      },
    };
  }

  it('does not re-read within the TTL', async () => {
    const c = clocked(() => []);
    await c.languages.refresh();
    c.advance(TRANSLATION_LANGUAGES_TTL_MS - 1);
    c.languages.normalise('de');
    c.languages.enabled();
    expect(c.scheduled()).toBe(0);
  });

  it('schedules one re-read once the TTL has passed, and picks a language another process enabled', async () => {
    let rows: LanguageRecord[] = [];
    const c = clocked(() => rows);
    await c.languages.refresh();
    rows = [languageRow('de-DE', 'Deutsch')];
    c.advance(TRANSLATION_LANGUAGES_TTL_MS);
    expect(c.languages.normalise('de')).toBeNull();
    expect(c.languages.isEnabled('de')).toBe(false);
    expect(c.scheduled()).toBe(1);
    await c.runScheduled();
    expect(c.languages.normalise('de')).toBe('de');
  });

  it('re-reads after a failed re-read too, once the TTL passes again', async () => {
    let fail = false;
    const c = clocked(() => {
      if (fail) throw new Error('down');
      return [];
    });
    await c.languages.refresh();
    fail = true;
    c.advance(TRANSLATION_LANGUAGES_TTL_MS);
    c.languages.enabled();
    await c.runScheduled();
    c.languages.enabled();
    expect(c.scheduled()).toBe(1);
    c.advance(TRANSLATION_LANGUAGES_TTL_MS);
    c.languages.enabled();
    expect(c.scheduled()).toBe(2);
  });
});
