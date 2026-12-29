import { describe, expect, it } from 'vitest';
import { createListingRatingSource } from './listing-rating-source.js';
import type { ListingRatingSourceDeps } from './listing-rating-source.js';

/** Issue #2678 — when the channel's lists may be ordered by rating, and whose reviews count for it. */

const A = '0a000000-0000-4000-8000-00000000000a';
const B = '0b000000-0000-4000-8000-00000000000b';

function sourceOf(settings: { offered?: boolean; listingStars?: boolean; languageDisplay?: 'all' | 'page_language' }, pool = [A]) {
  const { offered = true, listingStars = true, languageDisplay = 'all' } = settings;
  const scope = {
    listingStarsShown: async () => offered && listingStars,
    channelSettings: async () => ({ offered, listingStars, languageDisplay }),
    poolOf: async () => pool,
  };
  return createListingRatingSource(() => ({ scope }) as unknown as ListingRatingSourceDeps);
}

describe('createListingRatingSource', () => {
  it.each([{ offered: false }, { listingStars: false }])('offers nothing on a channel with %o', async (settings) => {
    const source = sourceOf(settings);
    expect(await source.offered(A)).toBe(false);
    expect(await source.ratedProducts({ channelId: A, languageCode: 'pl-PL' })).toBeNull();
  });

  it('counts every language of the channel’s pool', async () => {
    const rated = await sourceOf({}, [A, B]).ratedProducts({ channelId: A, languageCode: 'pl-PL' });
    expect(rated?.params).toEqual([A, B]);
    expect(rated?.sql).not.toContain('language');
  });

  it('counts the page’s language alone where the channel shows only that, whatever its region', async () => {
    const rated = await sourceOf({ languageDisplay: 'page_language' }).ratedProducts({ channelId: A, languageCode: 'pl-PL' });
    expect(rated?.params).toEqual([A, 'pl']);
    expect(rated?.sql).toContain('language');
  });

  it('binds one value for each placeholder', async () => {
    for (const languageDisplay of ['all', 'page_language'] as const) {
      const rated = await sourceOf({ languageDisplay }, [A, B]).ratedProducts({ channelId: A, languageCode: 'pl' });
      expect(rated?.sql.match(/\?/g)).toHaveLength(rated!.params.length);
    }
  });
});
