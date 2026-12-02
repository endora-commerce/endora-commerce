import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { assertQuoteBasketCurrency } from './order-service.js';

/**
 * `specs/194-quote-request-parties/` T038 (contracts/admin-api.md §8) — a quote-sourced basket is
 * ordered only in its lines' currency.
 */
describe('assertQuoteBasketCurrency (194 T038)', () => {
  it('passes when every line is in the order currency', () => {
    expect(() => assertQuoteBasketCurrency('EUR', [{ currency: 'EUR' }, { currency: 'EUR' }])).not.toThrow();
  });

  it('refuses 409 ORDER_CURRENCY_MISMATCH, naming the order currency and the line currencies once each', () => {
    let caught: unknown;
    try {
      assertQuoteBasketCurrency('PLN', [{ currency: 'EUR' }, { currency: 'PLN' }, { currency: 'EUR' }]);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(HttpError);
    expect(caught).toMatchObject({
      statusCode: 409,
      code: 'ORDER_CURRENCY_MISMATCH',
      details: { orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] },
    });
  });
});
