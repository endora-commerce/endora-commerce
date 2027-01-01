import { describe, expect, it } from 'vitest';
import { englishFirst, namesToSave, sameNames } from './names.js';

/**
 * The name of a Task status or priority, written in every enabled translation
 * language (issue #2583, owner ruling of 2026-12-15). The form holds the whole
 * stored map, so a language the Languages screen no longer enables is kept on
 * save; the update replaces the stored map with what it sends, as the returns
 * editors do.
 */
describe('task status and priority names in every language (#2583)', () => {
  it('sends every language the form holds, trimmed, and drops a cleared one', () => {
    expect(namesToSave({ en: ' Waiting ', pl: 'Oczekuje', de: 'Wartend ', fr: 'En attente' })).toEqual({
      en: 'Waiting',
      pl: 'Oczekuje',
      de: 'Wartend',
      fr: 'En attente',
    });
    expect(namesToSave({ en: 'Waiting', pl: '  ', de: '' })).toEqual({ en: 'Waiting' });
    expect(namesToSave({})).toEqual({});
  });

  it('compares two name maps by their languages and their names', () => {
    expect(sameNames({ en: 'A', de: 'B' }, { de: 'B', en: 'A' })).toBe(true);
    expect(sameNames({ en: 'A' }, { en: 'A', de: 'B' })).toBe(false);
    expect(sameNames({ en: 'A', de: 'B' }, { en: 'A' })).toBe(false);
    expect(sameNames({ en: 'A', de: 'B' }, { en: 'A', de: 'C' })).toBe(false);
  });

  it('offers English first, the language the default name and the code come from', () => {
    expect(englishFirst({ editable: ['de', 'en', 'pl'], outside: [], degraded: null }).editable).toEqual(['en', 'de', 'pl']);
    expect(englishFirst({ editable: ['pl', 'de'], outside: [], degraded: null }).editable).toEqual(['en', 'pl', 'de']);
    const loading = { editable: ['en'], outside: [], degraded: 'loading' as const };
    expect(englishFirst(loading)).toEqual(loading);
  });
});
