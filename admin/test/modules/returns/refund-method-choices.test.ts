import { describe, expect, it } from 'vitest';
import { refundMethodChoices } from '../../../../packages/modules/returns/src/admin/pages/ReturnDetail';

/**
 * Issue #905 — the refund methods of the settlement form are named in the operator's language. The
 * methods keep their names by locale (`pl-PL`, `en-US`) while the admin's language is `pl` or `en`,
 * so the Polish admin read "Bank transfer (metoda płatności zamówienia)" and "Credit limit".
 */
const METHODS = [
  { id: 'm-transfer', code: 'bank_transfer', name: { 'en-US': 'Bank transfer', 'pl-PL': 'Przelew bankowy' } },
  { id: 'm-credit', code: 'credit_limit', name: { 'en-US': 'Credit limit', 'pl-PL': 'Limit kredytowy' } },
  { id: 'm-default', code: 'cash', name: { default: 'Gotówka' } },
] as never;

const choices = (language: string) =>
  refundMethodChoices({
    methods: METHODS,
    orderMethodId: 'm-transfer',
    chosenId: 'm-transfer',
    language,
    orderMethodLabel: (name) => `${name} (order)`,
    orderMethodUnnamedLabel: '',
  }).map((choice) => choice.label);

describe('refundMethodChoices — the names (#905)', () => {
  it('reads a locale-keyed name in the admin’s language', () => {
    expect(choices('pl')).toEqual(['Przelew bankowy (order)', 'Gotówka', 'Limit kredytowy']);
    expect(choices('en')).toEqual(['Bank transfer (order)', 'Credit limit', 'Gotówka']);
  });

  it('takes a key of the same language as one', () => {
    expect(choices('pl-PL')[0]).toBe('Przelew bankowy (order)');
  });
});
