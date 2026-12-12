import { describe, expect, it } from 'vitest';
import { commerce } from '../../lib/i18n/messages/commerce';

/**
 * Issue #85 — a counted sentence is keyed once per plural form, so a Polish
 * page never reads "1 produktów" or "5 produkty". `t.plural` selects the form
 * (`../../lib/i18n/messages`, spec 206); this holds the catalogue's side.
 */
describe('the commerce namespace', () => {
  it('writes every counted sentence in all four forms', () => {
    const keys = Object.keys(commerce['en-US']);
    const bases = new Set(
      keys.filter((k) => /\.(one|few|many|other)$/.test(k)).map((k) => k.replace(/\.(one|few|many|other)$/, '')),
    );
    expect(bases.size).toBeGreaterThan(0);
    for (const base of bases) {
      for (const form of ['one', 'few', 'many', 'other']) expect(keys).toContain(`${base}.${form}`);
    }
  });

  it('has no English value carrying a Polish diacritic', () => {
    const polish = Object.entries(commerce['en-US']).filter(([, v]) => /[ąćęłńóśźż]/i.test(v));
    expect(polish).toEqual([]);
  });
});
