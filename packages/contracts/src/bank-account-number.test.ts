import { describe, expect, it } from 'vitest';
import { maskBankAccountNumber, normalizeBankAccountNumber } from './bank-account-number.js';

// Issue #905 — the numbers are the published examples of the IBAN registry.
describe('normalizeBankAccountNumber', () => {
  it.each([
    ['a Polish IBAN with spaces', 'PL61 1090 1014 0000 0712 1981 2874', 'PL61109010140000071219812874'],
    ['a Polish number without the country code', '61 1090 1014 0000 0712 1981 2874', 'PL61109010140000071219812874'],
    ['small letters and hyphens', 'pl61-1090-1014-0000-0712-1981-2874', 'PL61109010140000071219812874'],
    ['a German IBAN', 'DE89 3704 0044 0532 0130 00', 'DE89370400440532013000'],
    ['a British IBAN, with letters', 'GB29 NWBK 6016 1331 9268 19', 'GB29NWBK60161331926819'],
    ['a Norwegian IBAN, the shortest', 'NO93 8601 1117 947', 'NO9386011117947'],
  ])('takes %s', (_what, input, iban) => {
    expect(normalizeBankAccountNumber(input)).toBe(iban);
  });

  it.each([
    ['one wrong digit', 'PL61 1090 1014 0000 0712 1981 2875'],
    ['two digits swapped', 'PL61 1090 1014 0000 0712 1918 2874'],
    ['a digit missing', '61 1090 1014 0000 0712 1981 287'],
    ['a card number', '4111 1111 1111 1111'],
    ['words', 'send it back to me'],
    ['nothing', ''],
  ])('refuses %s', (_what, input) => {
    expect(normalizeBankAccountNumber(input)).toBeNull();
  });
});

describe('maskBankAccountNumber', () => {
  it('keeps the country and the last four characters', () => {
    expect(maskBankAccountNumber('PL61109010140000071219812874')).toBe('PL •••• 2874');
  });
});
