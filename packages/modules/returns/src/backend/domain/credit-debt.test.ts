import { describe, expect, it } from 'vitest';
import { creditDebtOf } from './credit-debt.js';

const refund = (over: object = {}) => ({
  amount: '100.00',
  resolutionType: 'credit' as const,
  creditDebtLowered: null as string | null,
  creditLimitTopupApplied: true,
  ...over,
});

describe('creditDebtOf', () => {
  it.each([
    ['no refund row', null, null],
    ['a credit granted in full', refund(), null],
    ['a refund paid out in full', refund({ resolutionType: 'refund', creditLimitTopupApplied: false }), null],
    ['a credit that lowered a debt', refund({ creditDebtLowered: '70.00' }), { lowered: '70.00', rest: '30.00', outstanding: false }],
    ['the same without a limit', refund({ creditDebtLowered: '70.00', creditLimitTopupApplied: false }), { lowered: '70.00', rest: '30.00', outstanding: true }],
    ['a credit without a limit and without a debt', refund({ creditLimitTopupApplied: false }), { lowered: '0.00', rest: '100.00', outstanding: true }],
  ])('%s', (_label, row, expected) => {
    expect(creditDebtOf(row)).toEqual(expected);
  });
});
