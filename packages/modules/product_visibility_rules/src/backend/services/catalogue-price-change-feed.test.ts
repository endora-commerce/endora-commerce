import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { CHANGE_FEED_ID_CAP, handleCataloguePricesChanged } from './catalogue-price-change-feed.js';

/**
 * `specs/202-product-visibility-rules/` (research R-6, threat model TM-12) — what one
 * `price_lists.catalogue_prices_changed` announcement asks of the flags, without a database: the
 * announcement is a hint, so the only outcomes are marks, rebuild requests and the watermark —
 * never a value taken from the payload. The integration file
 * `backend/test/integration/product_visibility_rules/flags-change-feed.test.ts` holds the same
 * cases against the tables; this one pins the decisions themselves.
 */
function recorder(tracked: string[], relevant: Map<string, Set<string>> = new Map()) {
  const calls: Array<[string, ...unknown[]]> = [];
  return {
    calls,
    flags: {
      trackedCurrencies: async () => tracked,
      requestRebuild: async (codes: readonly string[]) => {
        calls.push(['requestRebuild', [...codes]]);
      },
      markProducts: async (codes: readonly string[], ids: readonly string[]) => {
        calls.push(['markProducts', [...codes], ids.length]);
      },
      relevantBooks: async () => relevant,
      accountWatermark: async () => {
        calls.push(['accountWatermark']);
      },
    },
  };
}

const at = () => new Date().toISOString();

describe('handleCataloguePricesChanged (product visibility rules, TM-12)', () => {
  it('a payload that does not parse asks every tracked currency for a rebuild and nothing else', async () => {
    const r = recorder(['EUR', 'PLN']);
    await handleCataloguePricesChanged(
      { change: { kind: 'products', productIds: 'everything' }, hasPositive: false },
      r.flags,
    );
    expect(r.calls).toEqual([['requestRebuild', ['EUR', 'PLN']], ['accountWatermark']]);
  });

  it('more product ids than the cap ask only the named tracked currency for a rebuild — no mark', async () => {
    const r = recorder(['EUR', 'PLN']);
    const many = Array.from({ length: CHANGE_FEED_ID_CAP + 1 }, () => randomUUID());
    await handleCataloguePricesChanged(
      {
        eventId: 'e2',
        occurredAt: at(),
        change: { kind: 'products', productIds: many, currencyCodes: ['PLN'] },
      },
      r.flags,
    );
    expect(r.calls).toEqual([['requestRebuild', ['PLN']], ['accountWatermark']]);
  });

  it('a spoofed system-book change only marks the products it names, re-resolved later', async () => {
    const r = recorder(['EUR', 'PLN']);
    await handleCataloguePricesChanged(
      {
        eventId: 'e3',
        occurredAt: at(),
        change: {
          kind: 'books',
          books: [
            {
              bookId: randomUUID(),
              currencyCodes: ['PLN'],
              isSystem: true,
              productIds: [randomUUID()],
            },
          ],
        },
      },
      r.flags,
    );
    expect(r.calls).toEqual([['markProducts', ['PLN'], 1], ['accountWatermark']]);
  });

  it('nothing tracked: nothing asked, not even the watermark', async () => {
    const r = recorder([]);
    await handleCataloguePricesChanged(
      { eventId: 'e4', occurredAt: at(), change: { kind: 'all' } },
      r.flags,
    );
    expect(r.calls).toEqual([]);
  });
});
