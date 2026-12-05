import { describe, expect, it } from 'vitest';
import type { EntityManager } from '@mikro-orm/postgresql';
import { assertLineCurrencies, channelCurrency } from './line-currency.js';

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

/**
 * Follow-up to #2291 (PR B, review nit on `line-currency.ts:29`) — a create the channel of which
 * is missing falls back as the parties migration backfills (`20261202T082402`): the row's
 * channel, else the system-default channel, else the legacy `PLN`. The two used to disagree.
 */
describe('channelCurrency', () => {
  const CHANNEL = '00000000-0000-4000-8000-000000000001';
  function em(channels: Array<{ id: string; defaultCurrency: string; systemDefault: boolean }>): EntityManager {
    return {
      findOne: async (_entity: unknown, where: { id?: string; systemDefault?: boolean }) =>
        channels.find((c) => (where.id !== undefined ? c.id === where.id : c.systemDefault === where.systemDefault)) ?? null,
    } as unknown as EntityManager;
  }

  it('answers the raised-on channel’s default currency', async () => {
    const channels = [
      { id: CHANNEL, defaultCurrency: 'EUR', systemDefault: false },
      { id: 'default', defaultCurrency: 'CZK', systemDefault: true },
    ];
    await expect(channelCurrency(em(channels), CHANNEL)).resolves.toBe('EUR');
  });

  it('falls back to the system-default channel’s currency for no channel or a missing one, as the migration does', async () => {
    const channels = [{ id: 'default', defaultCurrency: 'CZK', systemDefault: true }];
    await expect(channelCurrency(em(channels), null)).resolves.toBe('CZK');
    await expect(channelCurrency(em(channels), undefined)).resolves.toBe('CZK');
    await expect(channelCurrency(em(channels), CHANNEL)).resolves.toBe('CZK');
  });

  it('answers the legacy PLN only when there is no system-default channel either', async () => {
    await expect(channelCurrency(em([]), null)).resolves.toBe('PLN');
    await expect(channelCurrency(em([]), CHANNEL)).resolves.toBe('PLN');
  });
});
