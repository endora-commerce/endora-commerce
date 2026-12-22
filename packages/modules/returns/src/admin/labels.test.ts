import { describe, expect, it } from 'vitest';
import { deliveryMethodName, localizedText, mergeNames, missingLanguages, nameDraft, primaryName, returnStatusName } from './labels.js';

describe('returns admin labels (#1472, SALES-07)', () => {
  it('reads a text in the operator language, then English, then the first, then the fallback', () => {
    expect(localizedText({ en: 'Courier', pl: 'Kurier' }, 'pl', 'x')).toBe('Kurier');
    expect(localizedText({ en: 'Courier' }, 'pl', 'x')).toBe('Courier');
    expect(localizedText({ de: 'Kurier DE' }, 'pl', 'x')).toBe('Kurier DE');
    expect(localizedText({}, 'pl', 'courier')).toBe('courier');
    expect(localizedText(null, 'pl', 'courier')).toBe('courier');
  });

  it('names a status in the operator language, then by its default name, then by its code', () => {
    expect(returnStatusName({ code: 'received', name: { en: 'Received', pl: 'Odebrany' }, defaultName: 'Received' }, 'pl')).toBe('Odebrany');
    expect(returnStatusName({ code: 'inspecting', name: { en: 'Inspecting' }, defaultName: 'Inspecting' }, 'pl')).toBe('Inspecting');
    // The backend's order: never another language (`resolveReturnStatusName`).
    expect(returnStatusName({ code: 'inspecting', name: { en: 'In inspection' }, defaultName: '' }, 'pl')).toBe('inspecting');
    expect(returnStatusName({ code: 'inspecting', name: {}, defaultName: '' }, 'pl')).toBe('inspecting');
    // Issue #1815 — a regional entry answers its language, as `resolveReturnStatusName` does.
    expect(returnStatusName({ code: 'new', name: { 'pl-PL': 'Nowe', en: 'New' }, defaultName: 'New' }, 'pl')).toBe('Nowe');
    expect(returnStatusName({ code: 'new', name: { pl: 'Nowe', en: 'New' }, defaultName: 'New' }, 'pl-PL')).toBe('Nowe');
    expect(returnStatusName({ code: 'new', name: { pl: '', en: 'New' }, defaultName: 'New' }, 'pl')).toBe('New');
  });

  it('names a delivery method from the list, and answers null for an id the list does not hold', () => {
    const methods = [{ id: 'dm-1', code: 'courier', name: { en: 'Courier', pl: 'Kurier' } }];
    expect(deliveryMethodName('dm-1', methods, 'pl')).toBe('Kurier');
    expect(deliveryMethodName('dm-2', methods, 'pl')).toBeNull();
    expect(deliveryMethodName('dm-1', null, 'pl')).toBeNull();
  });
});

describe('per-language names of reasons and statuses (#2713; owner ruling of 2026-12-15 on #2583)', () => {
  it('drafts every stored language, not only English and Polish', () => {
    expect(nameDraft({ en: 'New', pl: 'Nowe', de: 'Neu' })).toEqual({ en: 'New', pl: 'Nowe', de: 'Neu' });
    expect(nameDraft(undefined)).toEqual({});
  });

  it('merges a draft into the stored map: trims, drops a cleared language, keeps languages it does not hold', () => {
    expect(mergeNames({ en: 'New', fr: 'Nouveau' }, { en: ' Fresh ', de: 'Neu ' })).toEqual({ en: 'Fresh', de: 'Neu', fr: 'Nouveau' });
    expect(mergeNames({ en: 'New', de: 'Neu' }, { en: '', de: 'Neu' })).toEqual({ de: 'Neu' });
    expect(mergeNames(undefined, { en: '  ', de: 'Beschädigt' })).toEqual({ de: 'Beschädigt' });
  });

  it('takes the English name as the primary one, else the first offered language that has one', () => {
    expect(primaryName({ en: ' Damaged ', pl: 'Uszkodzony' }, ['en', 'pl'])).toBe('Damaged');
    expect(primaryName({ en: ' ', pl: ' Uszkodzony ', de: 'Beschädigt' }, ['en', 'de', 'pl'])).toBe('Beschädigt');
    expect(primaryName({ de: 'Beschädigt' })).toBe('Beschädigt');
    expect(primaryName({ en: '', pl: '' }, ['en', 'pl'])).toBe('');
  });

  it('lists the given languages a stored map has no name in', () => {
    expect(missingLanguages({ en: 'New' }, ['en', 'pl', 'de'])).toEqual(['pl', 'de']);
    expect(missingLanguages({ en: 'New', pl: ' ' }, ['en', 'pl'])).toEqual(['pl']);
    expect(missingLanguages({ en: 'New', pl: 'Nowe' }, ['en', 'pl'])).toEqual([]);
    expect(missingLanguages(undefined, ['en', 'pl'])).toEqual(['en', 'pl']);
    expect(missingLanguages(undefined, [])).toEqual([]);
  });
});
