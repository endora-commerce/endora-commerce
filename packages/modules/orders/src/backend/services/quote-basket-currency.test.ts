import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { assertQuoteBasketCurrency, isQuoteSourcedBasket } from './order-service.js';

/**
 * `specs/199-quote-request-parties/` T038 (contracts/admin-api.md §8) — a quote-sourced basket is
 * ordered only in its lines' currency.
 */
describe('assertQuoteBasketCurrency (199 T038)', () => {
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

/**
 * Checkpoint A review — the guard applies to a basket marked as made from a quote and to one
 * whose line carries the quote it was agreed on, even when the basket's own mark is gone.
 */
describe('isQuoteSourcedBasket (199 checkpoint A)', () => {
  const QUOTE = '00000000-0000-4000-8000-000000000194';
  it('is true for a marked basket, or any line naming a quote; false otherwise', () => {
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: QUOTE }, [{ quoteRequestId: null }])).toBe(true);
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: null }, [{ quoteRequestId: null }, { quoteRequestId: QUOTE }])).toBe(true);
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: null }, [{}, { quoteRequestId: null }])).toBe(false);
  });
});
