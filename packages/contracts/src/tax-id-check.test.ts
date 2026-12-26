import { describe, expect, it } from 'vitest';
import { TAX_ID_CHECKSUM_PROBLEM, polishTaxIdChecksumValid, sameTaxId, taxIdProblem } from './index.js';

/**
 * Issue #3292 — the one check of a Polish tax id's check digit, shared by the forms and the API.
 * The ids here are synthetic: built to pass or fail the rule, not anybody's number.
 *
 * `5260000005`: 5·6 + 2·5 + 6·7 + 0·2 + 0·3 + 0·4 + 0·5 + 0·6 + 0·7 = 82, 82 mod 11 = 5 — valid.
 * `1234567890`: the issue's example, 1·6 + 2·5 + 3·7 + 4·2 + 5·3 + 6·4 + 7·5 + 8·6 + 9·7 = 230,
 * 230 mod 11 = 10 — a remainder of 10 is never a valid check digit.
 */
const VALID = '5260000005';

describe('polishTaxIdChecksumValid', () => {
  // The registry lookup's former `isValidNip` cases (feature 173, R-17), kept with the one rule.
  it.each([
    ['5260250995', true],
    ['1234563218', true],
    ['5260250996', false],
    ['5260250994', false],
    ['1234567890', false],
    ['526025099', false],
    ['52602509951', false],
    ['52602509a5', false],
  ])('%s ⇒ %s', (nip, valid) => {
    expect(polishTaxIdChecksumValid(nip)).toBe(valid);
  });

  it('accepts ten digits whose weighted sum mod 11 is the tenth', () => {
    expect(polishTaxIdChecksumValid(VALID)).toBe(true);
    expect(polishTaxIdChecksumValid('0000000000')).toBe(true);
  });

  it('refuses a wrong check digit, a remainder of 10, and anything but ten digits', () => {
    expect(polishTaxIdChecksumValid('5260000006')).toBe(false);
    expect(polishTaxIdChecksumValid('1234567890')).toBe(false);
    expect(polishTaxIdChecksumValid('526000000')).toBe(false);
    expect(polishTaxIdChecksumValid('52600000050')).toBe(false);
    expect(polishTaxIdChecksumValid('526000000A')).toBe(false);
    expect(polishTaxIdChecksumValid('')).toBe(false);
  });
});

describe('taxIdProblem', () => {
  it('refuses the issue’s example for a Polish country', () => {
    expect(taxIdProblem({ taxId: '1234567890', country: 'PL' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
    expect(TAX_ID_CHECKSUM_PROBLEM).toBe('tax_id_checksum');
  });

  it('accepts spaces, hyphens, the PL prefix and lower case, as the stored form does', () => {
    for (const written of ['5260000005', '526 000 00 05', '526-000-00-05', 'PL5260000005', 'pl 526-000-00-05']) {
      expect(taxIdProblem({ taxId: written, country: 'PL' })).toBeNull();
    }
  });

  it('checks an id with the PL prefix whatever the country says', () => {
    expect(taxIdProblem({ taxId: 'PL1234567890', country: 'DE' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
    expect(taxIdProblem({ taxId: 'PL1234567890' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
    expect(taxIdProblem({ taxId: 'PL5260000005', country: null })).toBeNull();
  });

  it('refuses a Polish id that is not ten digits', () => {
    expect(taxIdProblem({ taxId: 'PL12345678', country: 'PL' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
    expect(taxIdProblem({ taxId: '52600000050', country: 'PL' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
  });

  it('leaves the ids of other countries as they are today', () => {
    expect(taxIdProblem({ taxId: '1234567890', country: 'DE' })).toBeNull();
    expect(taxIdProblem({ taxId: 'DE123456789', country: 'PL' })).toBeNull();
    expect(taxIdProblem({ taxId: '1234567890' })).toBeNull();
    expect(taxIdProblem({ taxId: 'GB123456789', country: 'gb' })).toBeNull();
  });

  it('reads dots as the registry lookup and the admin form do (review of #3335)', () => {
    expect(taxIdProblem({ taxId: 'PL123.456.32.18', country: 'PL' })).toBeNull();
    expect(taxIdProblem({ taxId: '526.000.00.05', country: 'PL' })).toBeNull();
    expect(taxIdProblem({ taxId: '526.000.00.06', country: 'PL' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
  });

  it('reads the country in any case', () => {
    expect(taxIdProblem({ taxId: '1234567890', country: 'pl' })).toBe(TAX_ID_CHECKSUM_PROBLEM);
  });
});

describe('sameTaxId', () => {
  it('is the stored id however it is written: spaces, hyphens, case and the PL prefix do not count', () => {
    expect(sameTaxId('PL1234567890', '123-456-78-90')).toBe(true);
    expect(sameTaxId('1234567890', 'pl 1234567890')).toBe(true);
    expect(sameTaxId('PL1234567890', 'PL1234567891')).toBe(false);
    expect(sameTaxId('PL1234567890', '123.456.78.90')).toBe(true);
  });

  it('keeps another country’s prefix, and nothing equals a missing id', () => {
    expect(sameTaxId('DE123456789', '123456789')).toBe(false);
    expect(sameTaxId(null, '1234567890')).toBe(false);
    expect(sameTaxId(undefined, '')).toBe(false);
  });
});
