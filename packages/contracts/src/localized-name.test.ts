import { describe, expect, it } from 'vitest';
import { operatorTextIn, pickLocalized, pickMethodName, pickOperatorText } from './localized-name.js';

/**
 * Issue #2437 — operator content stored per language (a custom field's label, a
 * status's name), read for any enabled translation language. The order is the
 * exact key, a key of the same primary language, the record's own default (text
 * the operator chose, usually the shop's main language), then English. Never a
 * third language.
 */
describe('operatorTextIn', () => {
  it('takes the exact key and says so', () => {
    expect(operatorTextIn({ en: 'Trade fair', pl: 'Targi' }, 'pl')).toEqual({ language: 'pl', text: 'Targi' });
  });

  it('matches a key of the same primary language, either way round', () => {
    expect(operatorTextIn({ 'de-AT': 'Messe', en: 'Trade fair' }, 'de')).toEqual({ language: 'de-AT', text: 'Messe' });
    expect(operatorTextIn({ de: 'Messe', en: 'Trade fair' }, 'de-AT')).toEqual({ language: 'de', text: 'Messe' });
  });

  it('falls back to en, then a key of primary language en, for a record with no default of its own', () => {
    expect(operatorTextIn({ en: 'Trade fair', pl: 'Targi' }, 'de')).toEqual({ language: 'en', text: 'Trade fair' });
    expect(operatorTextIn({ 'en-GB': 'Trade fair', pl: 'Targi' }, 'de')).toEqual({ language: 'en-GB', text: 'Trade fair' });
  });

  it('never answers a third language', () => {
    expect(operatorTextIn({ pl: 'Targi' }, 'de')).toBeNull();
  });

  it('skips blank values', () => {
    expect(operatorTextIn({ de: '  ', en: 'Trade fair' }, 'de')).toEqual({ language: 'en', text: 'Trade fair' });
    expect(operatorTextIn({ de: '', en: '' }, 'de')).toBeNull();
  });

  it('answers null for no texts', () => {
    expect(operatorTextIn(null, 'de')).toBeNull();
    expect(operatorTextIn(undefined, 'de')).toBeNull();
    expect(operatorTextIn({}, 'de')).toBeNull();
  });
});

describe('pickOperatorText', () => {
  it('answers the text in the language, or in its primary language', () => {
    expect(pickOperatorText({ en: 'Trade fair', pl: 'Targi' }, 'pl', 'Targi (domyślnie)')).toBe('Targi');
    expect(pickOperatorText({ 'de-AT': 'Messe' }, 'de', 'Targi (domyślnie)')).toBe('Messe');
  });

  it('answers the record default before English', () => {
    expect(pickOperatorText({ en: 'Trade fair', pl: 'Targi' }, 'de', 'Targi (domyślnie)')).toBe('Targi (domyślnie)');
    expect(pickOperatorText({ en: 'Trade fair' }, 'pl', 'Targi (domyślnie)')).toBe('Targi (domyślnie)');
  });

  it('answers English only when the record has no default', () => {
    expect(pickOperatorText({ en: 'Trade fair', pl: 'Targi' }, 'de', '')).toBe('Trade fair');
    expect(pickOperatorText({ en: 'Trade fair' }, 'de', null)).toBe('Trade fair');
    expect(pickOperatorText({ en: 'Trade fair' }, 'de', '   ')).toBe('Trade fair');
  });

  it('never answers a third language, and answers the empty string when nothing fits', () => {
    expect(pickOperatorText({ pl: 'Targi' }, 'de', null)).toBe('');
    expect(pickOperatorText(null, 'de', undefined)).toBe('');
  });
});

describe('pickLocalized', () => {
  const name = { en: 'Anchor', pl: 'Kotwa' };

  it('takes the exact language', () => {
    expect(pickLocalized(name, 'pl')).toBe('Kotwa');
    expect(pickLocalized(name, 'en')).toBe('Anchor');
  });

  it('matches a regional key by its primary language, either way round', () => {
    expect(pickLocalized({ 'en-US': 'Anchor', 'pl-PL': 'Kotwa' }, 'pl')).toBe('Kotwa');
    expect(pickLocalized(name, 'pl-PL')).toBe('Kotwa');
  });

  it('falls back to en-US, then en, then the first value, then the empty string', () => {
    expect(pickLocalized({ de: 'Anker', 'en-US': 'Anchor US', en: 'Anchor' }, 'pl')).toBe('Anchor US');
    expect(pickLocalized({ de: 'Anker', en: 'Anchor' }, 'pl')).toBe('Anchor');
    expect(pickLocalized({ de: 'Anker' }, 'pl')).toBe('Anker');
    expect(pickLocalized({}, 'pl')).toBe('');
    expect(pickLocalized(null, 'pl')).toBe('');
  });

  it('without a language walks the fallback chain', () => {
    expect(pickLocalized({ pl: 'Kotwa', en: 'Anchor' }, undefined)).toBe('Anchor');
  });

  it('skips an empty value in the asked language', () => {
    expect(pickLocalized({ pl: '', en: 'Anchor' }, 'pl')).toBe('Anchor');
  });
});

/** Issue #3287 — checkout and the placed order name a delivery or payment method by one rule. */
describe('pickMethodName', () => {
  const name = { 'en-US': 'Courier', 'pl-PL': 'Kurier' };

  it('takes the language asked for, a regional key counting as its language', () => {
    expect(pickMethodName(name, 'pl-PL')).toBe('Kurier');
    expect(pickMethodName(name, 'pl')).toBe('Kurier');
  });

  it('falls back to `default`, then English, then any value', () => {
    expect(pickMethodName({ ...name, default: 'Delivery' }, 'de-DE')).toBe('Delivery');
    expect(pickMethodName({ 'pl-PL': 'Kurier', 'en-US': 'Courier' }, 'de-DE')).toBe('Courier');
    expect(pickMethodName({ 'pl-PL': 'Kurier' }, 'de-DE')).toBe('Kurier');
    expect(pickMethodName({ 'pl-PL': 'Kurier', default: 'Courier' }, null)).toBe('Courier');
  });
});
