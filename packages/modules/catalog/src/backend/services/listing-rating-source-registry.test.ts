import { describe, expect, it, vi } from 'vitest';
import type { ListingRatingSource } from '@endora-commerce/contracts';
import { ListingRatingSourceRegistry } from './listing-rating-source-registry.js';

/** Issue #2678 — where a listing's rating order comes from, and that a module switched off offers none. */

const CHANNEL = '0a000000-0000-4000-8000-00000000000a';
const READ = { channelId: CHANNEL, languageCode: 'pl-PL' };
const source = (contributorModuleId: string): ListingRatingSource => ({
  contributorModuleId,
  offered: vi.fn(async () => true),
  ratedProducts: vi.fn(async () => ({ sql: `select '${contributorModuleId}'`, params: [] })),
});

describe('ListingRatingSourceRegistry', () => {
  it('offers no rating order without a source', async () => {
    const registry = new ListingRatingSourceRegistry({ isPresent: () => true, log: { error: vi.fn() } });
    expect(await registry.offered(CHANNEL)).toBe(false);
    expect(await registry.ratedProducts(READ)).toBeNull();
  });

  it('asks for the source’s module at every read, and asks an absent one nothing', async () => {
    let present = false;
    const registry = new ListingRatingSourceRegistry({ isPresent: (id) => id === 'ratings' && present, log: { error: vi.fn() } });
    const ratings = source('ratings');
    registry.register(ratings);
    expect([await registry.offered(CHANNEL), await registry.ratedProducts(READ)]).toEqual([false, null]);
    expect(ratings.offered).not.toHaveBeenCalled();
    expect(ratings.ratedProducts).not.toHaveBeenCalled();
    present = true;
    expect(await registry.offered(CHANNEL)).toBe(true);
    expect(await registry.ratedProducts(READ)).toEqual({ sql: `select 'ratings'`, params: [] });
    expect(ratings.ratedProducts).toHaveBeenCalledWith(READ);
  });

  it('keeps the first source and logs the second', async () => {
    const error = vi.fn();
    const registry = new ListingRatingSourceRegistry({ isPresent: () => true, log: { error } });
    registry.register(source('first'));
    registry.register(source('second'));
    expect((await registry.ratedProducts(READ))?.sql).toBe(`select 'first'`);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
