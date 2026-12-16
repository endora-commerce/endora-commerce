import { describe, expect, it, vi } from 'vitest';
import type { CatalogProductRecord } from '@endora-commerce/contracts';
import { availableOnly, quoteBoundProductIds } from './placement-minimums.js';

/**
 * `specs/202-product-visibility-rules/` T093 (FR-090, FR-091; contracts/ports.md §6) — placement's
 * availability read admits a product only the website rule leaves out when it is the product of a
 * line bound to the **vouched** source quote, or, for admin order create, of any basket line. A
 * refused vouch (`null`) admits nothing, and a line whose `quoteRequestId` is `null` is never
 * matched by it.
 */
const CHANNEL = '00000000-0000-4000-8000-0000000000c9';
const ORG = '00000000-0000-4000-8000-0000000000b1';
const QUOTE = '00000000-0000-4000-8000-0000000000e1';
const OTHER_QUOTE = '00000000-0000-4000-8000-0000000000e2';
const MEMBER = 'p-member';
const QUOTED = 'p-quoted';
const LOOSE = 'p-loose';

const record = (id: string) => ({ id, minOrderQuantity: null, returnable: false }) as unknown as CatalogProductRecord;

function availability(admitted: ReadonlySet<string>) {
  const filterAvailable = vi.fn(async (ids: readonly string[], scope: { admitRuleExcluded?: true }) =>
    new Set(ids.filter((id) => id === MEMBER || (scope.admitRuleExcluded === true && admitted.has(id)))),
  );
  const effectiveOrderRules = vi.fn(async (ids: readonly string[]) => new Map(ids.map((id) => [id, { minOrderQuantity: null, returnable: false }])));
  return { filterAvailable, effectiveOrderRules };
}

describe('quoteBoundProductIds (spec 202, T093)', () => {
  const items = [
    { productId: MEMBER, quoteRequestId: QUOTE },
    { productId: QUOTED, quoteRequestId: QUOTE },
    { productId: LOOSE, quoteRequestId: null },
    { productId: 'p-other', quoteRequestId: OTHER_QUOTE },
  ];

  it('names the products of the lines bound to the vouched quote', () => {
    expect(quoteBoundProductIds(items, QUOTE)).toEqual(new Set([MEMBER, QUOTED]));
  });

  it('a refused vouch admits nothing, never the lines with no quote', () => {
    expect(quoteBoundProductIds(items, null)).toEqual(new Set());
  });
});

describe('availableOnly — admitRuleExcludedIds (spec 202, T093)', () => {
  const scope = { channelId: CHANNEL, languageCode: null, organizationId: ORG };

  it('without admitted ids it asks once, as today', async () => {
    const port = availability(new Set([QUOTED, LOOSE]));
    const kept = await availableOnly(port, [record(MEMBER), record(QUOTED), record(LOOSE)], scope);
    expect(kept.map((p) => p.id)).toEqual([MEMBER]);
    expect(port.filterAvailable).toHaveBeenCalledTimes(1);
  });

  it('asks again with the flag over the admitted ids today’s answer dropped, and only those', async () => {
    const port = availability(new Set([QUOTED, LOOSE]));
    const kept = await availableOnly(port, [record(MEMBER), record(QUOTED), record(LOOSE)], {
      ...scope,
      admitRuleExcludedIds: new Set([MEMBER, QUOTED]),
    });
    expect(kept.map((p) => p.id)).toEqual([MEMBER, QUOTED]);
    expect(port.filterAvailable).toHaveBeenCalledTimes(2);
    expect(port.filterAvailable.mock.calls[1]).toEqual([[QUOTED], expect.objectContaining({ channelId: CHANNEL, admitRuleExcluded: true })]);
    expect(port.effectiveOrderRules).toHaveBeenCalledWith([MEMBER, QUOTED], CHANNEL);
  });

  it('an empty set of admitted ids asks once', async () => {
    const port = availability(new Set([QUOTED]));
    await availableOnly(port, [record(MEMBER), record(QUOTED)], { ...scope, admitRuleExcludedIds: new Set() });
    expect(port.filterAvailable).toHaveBeenCalledTimes(1);
  });
});
