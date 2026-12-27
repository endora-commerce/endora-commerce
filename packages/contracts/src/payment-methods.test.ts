import { describe, expect, it } from 'vitest';
import { paymentMethodUpsertSchema } from './payment-methods.js';

const base = { name: { default: 'Transfer' }, kind: 'bank_transfer' };

describe('payment surcharge denomination (#2467)', () => {
  it.each([undefined, null, ''])('rejects a positive surcharge with currency %s', (currency) => {
    const result = paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice: 10, currency });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues.some((issue) => issue.path.includes('currency'))).toBe(true);
  });

  it('accepts a positive surcharge and preserves its denomination', () => {
    expect(paymentMethodUpsertSchema.parse({ ...base, additionalPrice: 10.25, currency: 'EUR' }))
      .toMatchObject({ additionalPrice: 10.25, currency: 'EUR' });
  });

  it.each([undefined, null])('accepts a free method with currency %s', (currency) => {
    expect(paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice: 0, currency }).success).toBe(true);
  });

  it('rejects a denomination on a free method', () => {
    expect(paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice: 0, currency: 'EUR' }).success).toBe(false);
  });

  it('keeps legacy free adapter payloads valid', () => {
    expect(paymentMethodUpsertSchema.safeParse(base).success).toBe(true);
  });

  it('defers a currency-only update to validation against the saved amount', () => {
    expect(paymentMethodUpsertSchema.parse({ ...base, currency: 'EUR' }))
      .toMatchObject({ currency: 'EUR' });
  });

  it.each([null, 'EUR'])('still rejects currency %s when the amount is explicitly zero', (currency) => {
    expect(paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice: 0, currency }).success)
      .toBe(currency === null);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY, 1.005])('still refuses invalid amount %s', (additionalPrice) => {
    expect(paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice, currency: 'EUR' }).success).toBe(false);
  });

  it('retains the precision-specific issue', () => {
    const result = paymentMethodUpsertSchema.safeParse({ ...base, additionalPrice: 2.675, currency: 'EUR' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: ['additionalPrice'], message: 'AMOUNT_PRECISION_EXCEEDED' }),
    ]));
  });
});
