import { describe, expect, it, vi } from 'vitest';
import { quoteLineRecords } from './cart-availability.js';

/**
 * `specs/202-product-visibility-rules/` T092 (FR-090, D21) — the cart view and submit-for-approval
 * keep a line an accepted quote seeded: the records of products on lines carrying `quoteRequestId`
 * that today's answer left out are asked again with `admitRuleExcluded`, and only those. A line
 * with no quote, and a product today's answer already kept, are never asked about.
 */
const CHANNEL = '00000000-0000-4000-8000-0000000000c9';
const AUDIENCE = { organizationId: '00000000-0000-4000-8000-0000000000b1', authenticated: true } as const;
const scope = { channelId: CHANNEL, languageCode: null, audience: AUDIENCE };
const rec = (id: string) => ({ id });

describe('quoteLineRecords (spec 202, T092)', () => {
  it('asks with the flag about the quote-bound products today’s answer left out, and nothing else', async () => {
    const filterAvailable = vi.fn(async (ids: readonly string[]) => new Set(ids.filter((id) => id === 'quoted')));
    const records = [rec('member'), rec('quoted'), rec('quotedGone'), rec('loose')];
    const admitted = await quoteLineRecords({ filterAvailable }, records, [rec('member')], [
      { productId: 'member', quoteRequestId: 'q-1' },
      { productId: 'quoted', quoteRequestId: 'q-1' },
      { productId: 'quotedGone', quoteRequestId: 'q-1' },
      { productId: 'loose', quoteRequestId: null },
    ], 'q-1', scope);
    expect(admitted).toEqual([rec('quoted')]);
    expect(filterAvailable).toHaveBeenCalledTimes(1);
    expect(filterAvailable).toHaveBeenCalledWith(['quoted', 'quotedGone'], { ...scope, admitRuleExcluded: true });
  });

  it('a basket with no quote-bound line, or no channel, asks nothing', async () => {
    const filterAvailable = vi.fn(async () => new Set<string>());
    expect(await quoteLineRecords({ filterAvailable }, [rec('a')], [], [{ productId: 'a', quoteRequestId: null }], 'q', scope)).toEqual([]);
    expect(await quoteLineRecords({ filterAvailable }, [rec('a')], [], [{ productId: 'a', quoteRequestId: 'q' }], 'q', { ...scope, channelId: null })).toEqual(
      [],
    );
    expect(filterAvailable).not.toHaveBeenCalled();
  });

  it('a line is quote-bound only when its quote is the basket’s source quote', async () => {
    const filterAvailable = vi.fn(async (ids: readonly string[]) => new Set(ids));
    const items = [
      { productId: 'ofSource', quoteRequestId: 'q-1' },
      { productId: 'ofOther', quoteRequestId: 'q-2' },
    ];
    const records = [rec('ofSource'), rec('ofOther')];
    // A line naming another quote than the basket's source is not admitted.
    expect(await quoteLineRecords({ filterAvailable }, records, [], items, 'q-1', scope)).toEqual([rec('ofSource')]);
    expect(filterAvailable).toHaveBeenLastCalledWith(['ofSource'], { ...scope, admitRuleExcluded: true });
    filterAvailable.mockClear();
    // A basket with no source quote admits nothing, whatever its lines carry.
    expect(await quoteLineRecords({ filterAvailable }, records, [], items, null, scope)).toEqual([]);
    expect(await quoteLineRecords({ filterAvailable }, records, [], items, undefined, scope)).toEqual([]);
    expect(filterAvailable).not.toHaveBeenCalled();
  });
});
