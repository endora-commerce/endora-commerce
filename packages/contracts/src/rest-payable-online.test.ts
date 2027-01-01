import { describe, expect, it } from 'vitest';
import { isOrderOverForPayment, isRestPayableOnline, type RestPayableOnlineInput } from './payments.js';

/** Issue #3886 — the one rule behind the shop's button and the refusal of the retry. */
const payable: RestPayableOnlineInput = {
  paymentStatus: 'awaiting_payment',
  orderOver: false,
  hasPayer: false,
  methodKind: 'gateway',
  due: 120,
  takesAmountDue: true,
  hasUnmatchedPayments: false,
};

describe('isRestPayableOnline', () => {
  it.each(['awaiting_payment', 'failed'])('holds for an order that is %s', (paymentStatus) => {
    expect(isRestPayableOnline({ ...payable, paymentStatus })).toBe(true);
  });

  it.each<[string, Partial<RestPayableOnlineInput>]>([
    ['a paid order', { paymentStatus: 'paid' }],
    ['an order on a credit limit', { paymentStatus: 'deferred' }],
    ['a refunded order', { paymentStatus: 'refunded' }],
    ['an order that is over', { orderOver: true }],
    ['an order somebody else pays', { hasPayer: true }],
    ['a transfer', { methodKind: 'bank_transfer' }],
    ['nothing left to pay', { due: 0 }],
    ['an adapter that does not declare it', { takesAmountDue: undefined }],
    ['reported money that was not booked', { hasUnmatchedPayments: true }],
  ])('does not hold for %s', (_, over) => {
    expect(isRestPayableOnline({ ...payable, ...over })).toBe(false);
  });
});

describe('isOrderOverForPayment', () => {
  it('is a terminal status, except the completed one', () => {
    expect(isOrderOverForPayment('cancelled', true)).toBe(true);
    expect(isOrderOverForPayment('written_off', true)).toBe(true);
    expect(isOrderOverForPayment('completed', true)).toBe(false);
    expect(isOrderOverForPayment('on_hold', false)).toBe(false);
  });
});
