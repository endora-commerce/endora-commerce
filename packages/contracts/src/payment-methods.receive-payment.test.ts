import { describe, expect, it } from 'vitest';
import { receivePaymentRequestSchema, receivePaymentSchema } from './payment-methods.js';

const PAYMENT_ID = '00000000-0000-4000-8000-000000000001';

/**
 * The settlement ingress carries the amount and currency the provider settled,
 * so the handler can apply a settlement only when they match what was owed.
 * Both are optional: a caller that reports neither is applied as before.
 */
describe('receivePaymentSchema — the settled amount and currency', () => {
  it.each([
    ['receivePaymentSchema', receivePaymentSchema],
    ['receivePaymentRequestSchema', receivePaymentRequestSchema],
  ] as const)('%s keeps a reported amount and currency', (_name, schema) => {
    const parsed = schema.parse({ paymentId: PAYMENT_ID, outcome: 'success', amount: 99.99, currency: 'PLN' });

    expect(parsed).toMatchObject({ amount: 99.99, currency: 'PLN' });
  });

  it('accepts a settlement that reports neither', () => {
    const parsed = receivePaymentSchema.parse({ paymentId: PAYMENT_ID, outcome: 'success' });

    expect(parsed).not.toHaveProperty('amount');
    expect(parsed).not.toHaveProperty('currency');
  });

  it.each([
    { amount: -1 },
    { amount: Number.NaN },
    { currency: 'PL' },
    { currency: 'PLNN' },
  ])('refuses %o', (over) => {
    const result = receivePaymentSchema.safeParse({ paymentId: PAYMENT_ID, outcome: 'success', ...over });

    expect(result.success).toBe(false);
  });
});
