import { describe, expect, it } from 'vitest';
import { HttpError } from '@endora-commerce/platform/http';
import { assertDeliveryCurrency, assertLineCurrencies, assertPaymentSurchargeCurrency, isQuoteSourcedBasket } from './order-service.js';

describe('checkout currency guards (#2151)', () => {
  const mixedLines = [{ currency: 'PLN' }, { currency: 'EUR' }, { currency: 'EUR' }];

  it('allows a compatible method independently of the lines and accepts compatible lines', () => {
    expect(() => assertDeliveryCurrency('PLN', 'PLN', mixedLines)).not.toThrow();
    expect(() => assertLineCurrencies('EUR', [{ currency: 'EUR' }, { currency: 'EUR' }])).not.toThrow();
  });

  it.each([
    ['delivery', () => assertDeliveryCurrency('PLN', 'EUR', mixedLines), {
      orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'], deliveryMethodCurrency: 'EUR',
    }],
    ['mixed lines', () => assertLineCurrencies('PLN', mixedLines), {
      orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'],
    }],
    ['homogeneous off-default lines', () => assertLineCurrencies('PLN', [{ currency: 'EUR' }]), {
      orderCurrency: 'PLN', lineCurrencies: ['EUR'],
    }],
  ] as const)('refuses incompatible %s with exact currency details', (_name, check, details) => {
    expect(check).toThrow(HttpError);
    expect(check).toThrow(expect.objectContaining({ statusCode: 409, code: 'ORDER_CURRENCY_MISMATCH', details }));
  });
});

describe('payment surcharge follows the resolved order channel (#2467, #2151)', () => {
  const historicalQuoteLines = [{ currency: 'EUR' }];

  it('refuses an off-channel paid method even when its currency matches a historical quote line', () => {
    expect(() => assertPaymentSurchargeCurrency({ additionalPrice: '10.00', currency: 'EUR' }, 'PLN', historicalQuoteLines))
      .toThrow(expect.objectContaining({ statusCode: 409, code: 'ORDER_CURRENCY_MISMATCH', details: {
        code: 'payment_surcharge_currency_mismatch', methodType: 'payment', orderCurrency: 'PLN',
        paymentCurrency: 'EUR', lineCurrencies: ['EUR'],
      } }));
    expect(() => assertLineCurrencies('PLN', historicalQuoteLines)).toThrow(HttpError);
  });

  it('leaves free methods currency-independent without bypassing priced-line validation', () => {
    expect(() => assertPaymentSurchargeCurrency({ additionalPrice: 0, currency: null }, 'PLN', historicalQuoteLines))
      .not.toThrow();
    expect(() => assertLineCurrencies('PLN', historicalQuoteLines)).toThrow(HttpError);
    expect(() => assertPaymentSurchargeCurrency({ additionalPrice: 5, currency: 'PLN' }, 'PLN', historicalQuoteLines))
      .not.toThrow();
  });
});

/**
 * Quote-source detection still recognizes an agreement even when the basket's own mark is gone.
 */
describe('isQuoteSourcedBasket (199 checkpoint A)', () => {
  const QUOTE = '00000000-0000-4000-8000-000000000194';
  it('is true for a marked basket, or any line naming a quote; false otherwise', () => {
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: QUOTE }, [{ quoteRequestId: null }])).toBe(true);
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: null }, [{ quoteRequestId: null }, { quoteRequestId: QUOTE }])).toBe(true);
    expect(isQuoteSourcedBasket({ sourceQuoteRequestId: null }, [{}, { quoteRequestId: null }])).toBe(false);
  });
});
