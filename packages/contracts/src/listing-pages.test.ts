import { describe, expect, expectTypeOf, it } from 'vitest';
import * as contracts from './index.js';
import {
  LISTING_DEFAULT_PAGE_SIZE,
  isCanonicalListingState,
  isDefaultListingOrder,
  isNumberedListing,
  listingPageLinks,
  readListingPageParam,
  type ListingPageParam,
  type ListingPageParamKind,
  type ListingPageQuery,
} from './listing-pages.js';
import {
  CANONICAL_LISTING_STATE_VECTORS,
  DEFAULT_LISTING_ORDER_VECTORS,
  LISTING_PAGE_LINK_VECTORS,
  LISTING_PAGE_PARAM_VECTORS,
  NUMBERED_LISTING_VECTORS,
} from './listing-pages.vectors.js';
import { PRODUCT_LIST_MAX_PAGE } from './catalog.js';

/** The runtime's own; this package's program declares no runtime globals (`listing-pages.ts`). */
declare const URLSearchParams: new (init: string) => ListingPageQuery;

/**
 * `specs/221-numbered-pagination/` `contracts/listing-pages.md` — the pure rules a storefront
 * numbers its listings by: which listings are numbered (§1), how `?page=` is read and normalised in
 * one redirect (§2), which states are canonical (§3), and which pages the control links (§4).
 */

describe('readListingPageParam — every row of §2, combined rows included (FR-001 – FR-003, SC-005)', () => {
  it.each(LISTING_PAGE_PARAM_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    const answer = readListingPageParam(new URLSearchParams(vector.query), { numbered: vector.numbered });
    if (answer.kind === 'redirect') {
      expect({ kind: answer.kind, query: answer.query.toString(), status: answer.permanent ? 308 : 307 }).toEqual(
        vector.expected,
      );
    } else {
      expect(answer).toEqual(vector.expected);
    }
  });

  it('does not change the query it was given', () => {
    const query = new URLSearchParams('page=02&cursor=abc&view=list');
    readListingPageParam(query, { numbered: true });
    expect(query.toString()).toBe('page=02&cursor=abc&view=list');
  });

  it('refuses one past the published maximum and accepts the maximum', () => {
    expect(readListingPageParam(new URLSearchParams(`page=${String(PRODUCT_LIST_MAX_PAGE)}`), { numbered: true })).toEqual({
      kind: 'page',
      page: 25000,
    });
    expect(
      readListingPageParam(new URLSearchParams(`page=${String(PRODUCT_LIST_MAX_PAGE + 1)}`), { numbered: true }),
    ).toEqual({ kind: 'not-found' });
  });

  it('answers a closed set of kinds, marked extensible', () => {
    expectTypeOf<ListingPageParam['kind']>().toEqualTypeOf<ListingPageParamKind>();
    expectTypeOf<ListingPageParamKind>().toEqualTypeOf<'absent' | 'page' | 'redirect' | 'not-found'>();
  });
});

describe('isDefaultListingOrder (§1, FR-001)', () => {
  it.each(DEFAULT_LISTING_ORDER_VECTORS.map((v) => [String(v.sort), v] as const))('sort=%s', (_name, vector) => {
    expect(isDefaultListingOrder(vector.sort)).toBe(vector.expected);
  });
});

describe('isNumberedListing (FR-001, FR-012)', () => {
  it.each(NUMBERED_LISTING_VECTORS.map((v) => [v.name, v] as const))('%s', (_name, vector) => {
    expect(isNumberedListing(vector.state)).toBe(vector.expected);
  });
});

describe('isCanonicalListingState (FR-011, FR-020, FR-021)', () => {
  it('names 24 as the default page size', () => {
    expect(LISTING_DEFAULT_PAGE_SIZE).toBe(24);
  });

  it.each(CANONICAL_LISTING_STATE_VECTORS.map((v) => [JSON.stringify(v.state), v] as const))('%s', (_name, vector) => {
    expect(isCanonicalListingState(vector.state)).toBe(vector.expected);
  });
});

describe('listingPageLinks (FR-030, spec.md US2)', () => {
  it.each(LISTING_PAGE_LINK_VECTORS.map((v) => [`${String(v.current)} of ${String(v.total)}`, v] as const))(
    'page %s',
    (_name, vector) => {
      expect(listingPageLinks(vector.current, vector.total)).toEqual(vector.expected);
    },
  );
});

describe('listingPageLinks — a current page beyond a stale total', () => {
  it('reads the total as the current page, which is then the last', () => {
    for (const [current, total] of [[7, 5], [2, 1], [3, 0], [101, 3], [25000, 24990]] as const) {
      expect(listingPageLinks(current, total)).toEqual(listingPageLinks(current, current));
    }
  });

  it('never links a page after the current one', () => {
    for (let total = 0; total <= 40; total += 1) {
      for (let current = Math.max(2, total + 1); current <= 60; current += 1) {
        const links = listingPageLinks(current, total);
        expect(links.every((page) => page >= 1 && page < current)).toBe(true);
        expect(links[0]).toBe(1);
      }
    }
  });
});

/** The most hops from page 1 to any page of a series of `total`, walking `listingPageLinks`. */
function deepestHop(total: number): { hops: number; widest: number } {
  const depth = new Int32Array(total + 1).fill(-1);
  depth[1] = 0;
  const queue = [1];
  let hops = 0;
  let widest = 0;
  for (let head = 0; head < queue.length; head += 1) {
    const page = queue[head] as number;
    const links = listingPageLinks(page, total);
    widest = Math.max(widest, links.length);
    for (const next of links) {
      if (depth[next] !== -1) continue;
      depth[next] = (depth[page] as number) + 1;
      hops = Math.max(hops, depth[next] as number);
      queue.push(next);
    }
  }
  expect(queue.length).toBe(total);
  return { hops, widest };
}

describe('SC-004 — every page within 17 hops of page 1, at most 14 links', () => {
  const near = (centre: number): number[] => Array.from({ length: 21 }, (_, i) => centre - 10 + i);
  const sweep: number[] = [];
  for (let t = 2000; t <= PRODUCT_LIST_MAX_PAGE; t += 53) sweep.push(t);
  sweep.push(PRODUCT_LIST_MAX_PAGE);

  it.each([
    ['every series of 1 – 1 000 pages', Array.from({ length: 1000 }, (_, i) => i + 1)],
    ['every series of 1 001 – 2 000 pages', Array.from({ length: 1000 }, (_, i) => i + 1001)],
    ['every 53rd series from 2 000 to 12 000 pages, and 25 000', sweep.filter((t) => t <= 12000 || t === PRODUCT_LIST_MAX_PAGE)],
    ['every 53rd series from 12 001 to 19 000 pages', sweep.filter((t) => t > 12000 && t <= 19000)],
    ['every 53rd series from 19 001 to 25 000 pages', sweep.filter((t) => t > 19000)],
    ['the series within 10 of 10 000 and of 20 000 pages', [...near(10000), ...near(20000)]],
  ])('%s', (_name, totals) => {
    let worstHops = 0;
    let worstLinks = 0;
    for (const total of totals) {
      const { hops, widest } = deepestHop(total);
      worstHops = Math.max(worstHops, hops);
      worstLinks = Math.max(worstLinks, widest);
    }
    expect(worstHops).toBeLessThanOrEqual(17);
    expect(worstLinks).toBeLessThanOrEqual(14);
  });
});

describe('the package root', () => {
  it('exports the listing-page helpers', () => {
    expect(contracts.readListingPageParam).toBe(readListingPageParam);
    expect(contracts.listingPageLinks).toBe(listingPageLinks);
    expect(contracts.isNumberedListing).toBe(isNumberedListing);
    expect(contracts.isDefaultListingOrder).toBe(isDefaultListingOrder);
    expect(contracts.isCanonicalListingState).toBe(isCanonicalListingState);
    expect(contracts.LISTING_DEFAULT_PAGE_SIZE).toBe(24);
  });
});
