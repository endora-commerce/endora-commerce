import { afterEach, describe, expect, it, vi } from 'vitest';
import { getFilters, getProductCount, listProducts } from '../../lib/api/catalog';
import type { RequestContext } from '../../lib/api/client';

/**
 * Issue #1326 — the filter panel's counts are counted over the listing the
 * buyer is looking at. A search page asks `/catalog/filters` with its `q`, so
 * an empty result no longer sits beside counts taken over the whole catalogue
 * ("Color (40)" next to "no product matches").
 */

const originalFetch = globalThis.fetch;
let urls: string[] = [];
let inits: Array<RequestInit & { next?: { revalidate?: number | false; tags?: string[] } }> = [];

function stubFetch(): void {
  urls = [];
  inits = [];
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    urls.push(String(url));
    inits.push((init ?? {}) as (typeof inits)[number]);
    return new Response(JSON.stringify({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const CTX: RequestContext = { salesChannelCode: 'pl_retail', locale: 'pl-PL' };

function paramsOf(url: string | undefined): URLSearchParams {
  return new URL(url ?? '', 'http://storefront.test').searchParams;
}

describe('getFilters and the text query', () => {
  it('carries the query, so the counts are the result set’s', async () => {
    stubFetch();
    await getFilters(CTX, { q: 'łożysko' });

    expect(new URL(urls[0]!).pathname).toBe('/api/v1/catalog/filters');
    expect(paramsOf(urls[0]).get('q')).toBe('łożysko');
  });

  it('asks the catalogue-wide counts when there is no query', async () => {
    stubFetch();
    await getFilters(CTX);
    await getFilters(CTX, { q: '   ' });

    expect(paramsOf(urls[0]).has('q')).toBe(false);
    expect(paramsOf(urls[1]).has('q')).toBe(false);
  });
});

/**
 * Issue #1380 — a category page and the filters selected on it narrow the
 * counts as they narrow the list. The narrowing is sent exactly as
 * `listProducts` sends it, and the counts are the viewer's: who may see a
 * product decides what is counted (issue #227), so a signed-in buyer's counts
 * are asked with their session and never stored where another caller reads.
 */
describe('getFilters and the listing narrowing', () => {
  const NARROWING = {
    q: 'bearing',
    categorySlug: 'lozyska',
    attributeFilters: { color: ['red', 'blue'], size: ['M'] },
  };

  it('SF1 — sends the category and every selected value', async () => {
    stubFetch();
    await getFilters(CTX, NARROWING);

    const params = paramsOf(urls[0]);
    expect(params.get('filter[category]')).toBe('lozyska');
    expect(params.getAll('filter[attr.color]')).toEqual(['red', 'blue']);
    expect(params.getAll('filter[attr.size]')).toEqual(['M']);
    expect(params.get('q')).toBe('bearing');
  });

  it('SF2 — sends the narrowing exactly as the listing does', async () => {
    stubFetch();
    await getFilters(CTX, NARROWING);
    await listProducts(NARROWING, CTX);

    const narrowingOf = (url: string | undefined) =>
      [...paramsOf(url).entries()].filter(([k]) => k === 'q' || k.startsWith('filter['));
    expect(narrowingOf(urls[0])).toEqual(narrowingOf(urls[1]));
    expect(narrowingOf(urls[0]).length).toBe(5);
  });

  it('SF3 — asks as the viewer: a session is forwarded and nothing is shared', async () => {
    stubFetch();
    await getFilters({ ...CTX, viewerSession: 'a-buyer-session' }, NARROWING);
    await getFilters(CTX, NARROWING);

    const signedIn = inits[0]!;
    expect((signedIn.headers as Record<string, string>)['Cookie']).toBe('b2b_session=a-buyer-session');
    expect(signedIn.cache).toBe('no-store');
    expect(signedIn.next).toBeUndefined();

    const anonymous = inits[1]!;
    expect((anonymous.headers as Record<string, string>)['Cookie']).toBeUndefined();
    // The listing's own window: the counts sit beside the list they describe.
    expect(anonymous.next).toEqual({ revalidate: 60, tags: ['catalog:filters'] });
  });
});

/** Issue #3437 — the price range narrows the counts and the total, in the currency the listing shows. */
describe('the price range', () => {
  it('is sent with the counts and the total, with the currency', async () => {
    stubFetch();
    const ctx: RequestContext = { ...CTX, currency: 'EUR' };
    await getFilters(ctx, { minPrice: 100, maxPrice: 101 });
    await getProductCount({ categorySlug: 'lozyska', minPrice: 100 }, ctx);

    expect(Object.fromEntries(paramsOf(urls[0]))).toEqual({ minPrice: '100', maxPrice: '101', priceBasis: 'displayed', currency: 'EUR' });
    expect(Object.fromEntries(paramsOf(urls[1]))).toEqual({ 'filter[category]': 'lozyska', minPrice: '100', priceBasis: 'displayed', currency: 'EUR' });
  });
});
