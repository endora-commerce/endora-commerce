import { describe, expect, it } from 'vitest';
import { assertLineCurrencies } from './line-currency.js';

/**
 * `specs/199-quote-request-parties/` T026 (data-model I-1, US2-2) — every line a write stores
 * carries the quote's document currency. The writers copy `quote_requests.currency`, so the
 * guard must never fire; when a defect makes it fire, it is an internal error, not a refusal.
 */
describe('assertLineCurrencies (data-model I-1)', () => {
  it('passes lines in the document currency, and no line at all', () => {
    expect(() => assertLineCurrencies('EUR', [{ lineCurrency: 'EUR' }, { lineCurrency: 'EUR' }])).not.toThrow();
    expect(() => assertLineCurrencies('EUR', [])).not.toThrow();
  });

  it('throws a plain Error naming both currencies for a stray line', () => {
    let thrown: unknown;
    try {
      assertLineCurrencies('EUR', [{ lineCurrency: 'EUR' }, { lineCurrency: 'PLN' }]);
    } catch (err) {
      thrown = err;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as { statusCode?: unknown }).statusCode).toBeUndefined();
    expect((thrown as Error).message).toMatch(/PLN.*EUR.*I-1/);
  });
});
