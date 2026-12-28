import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `specs/218-filter-landing-pages/contracts/seo-listing-robots.md` §4 — the decision of the
 * robots policy of filtered listings, away from the two pages that use it (`listing-robots.test.ts`).
 */
const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(request.headers) }));

const { listingNoindex } = await import('../../lib/seo/listing-metadata');

const TWO = { 'filter[attr.color]': ['red', 'blue'] };

beforeEach(() => {
  request.headers = { 'x-robots-filtered-listings': '2' };
});

describe('listingNoindex', () => {
  it('is the channel\u2019s threshold, on both listings', async () => {
    for (const surface of ['category', 'catalog'] as const) {
      expect(await listingNoindex(surface, { 'filter[attr.color]': 'red' }), surface).toBe(false);
      expect(await listingNoindex(surface, TWO), surface).toBe(true);
    }
  });

  it('takes a search phrase out of search on the catalogue only, with no policy too', async () => {
    request.headers = {};
    expect(await listingNoindex('catalog', { q: 'drill' })).toBe(true);
    expect(await listingNoindex('category', { q: 'drill' })).toBe(false);
    expect(await listingNoindex('catalog', TWO)).toBe(false);
  });

  it('reads no other header for the threshold, and no other spelling of it', async () => {
    for (const headers of [{ 'x-robots-default': 'noindex' }, { 'x-robots-filtered-listings': 'two' }, { 'x-robots-listings': '2' }]) {
      request.headers = headers;
      expect(await listingNoindex('category', TWO), JSON.stringify(headers)).toBe(false);
    }
  });
});
