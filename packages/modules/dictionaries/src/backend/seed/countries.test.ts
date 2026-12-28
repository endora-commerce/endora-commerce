import { describe, expect, it } from 'vitest';

import { COUNTRY_SEED } from './countries.js';
import { POLISH_TRANSLATION_SEED } from './translations.pl-PL.js';

/**
 * Issue #3181 — a country without a Polish row is shown by its English label,
 * so the Polish checkout listed *Morocco* and *Serbia* in English.
 */
describe('country seed — Polish translations', () => {
  const polish = POLISH_TRANSLATION_SEED.filter((row) => row.entryType === 'country');

  it('names every seeded country in Polish, once', () => {
    expect(polish.map((row) => row.entryCode).sort()).toEqual(COUNTRY_SEED.map((row) => row.code).sort());
    expect(polish.every((row) => row.languageCode === 'pl-PL' && row.label.trim() !== '')).toBe(true);
  });
});
