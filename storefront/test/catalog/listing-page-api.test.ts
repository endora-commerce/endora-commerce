import { afterEach, describe, expect, it, vi } from 'vitest';
import { CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import { getProductCount, listProducts } from '../../lib/api/catalog';

/**
 * `specs/221-numbered-pagination/` T043 — the storefront's two reads of a numbered listing
 * (`contracts/storefront-api.md` §1, §2; `contracts/listing-pages.md` §5):
 *
 * - `listProducts` sends `page` beside the page size, and never a text query made only of blanks,
 *   which the API would refuse beside `page`;
 * - `getProductCount` asks `GET /api/v1/catalog/product-count` with the listing's narrowing and
 *   answers the number, or `null` for anything it cannot use — the page then shows previous/next;
 * - both under the listing's Data Cache rule: an anonymous read is shared and revalidated, a
 *   signed-in caller's carries the session and is never stored (FR-013).
 */

interface Call {
  url: URL;
  init: RequestInit & { next?: { revalidate?: number; tags?: string[] }; headers?: Record<string, string> };
}

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

function capture(respond: () => Response): Call[] {
  const calls: Call[] = [];
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    calls.push({ url: new URL(String(url)), init: (init ?? {}) as Call['init'] });
    return respond();
  }) as unknown as typeof fetch;
  return calls;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

const LISTING = { data: [], pagination: { cursor: null, hasMore: false, limit: 24 }, pageInfo: { page: 2, pageSize: 24 } };

describe('listProducts — page', () => {
  it('sends page and the page size, and hands back pageInfo', async () => {
    const calls = capture(() => json(LISTING));
    const answer = await listProducts({ categorySlug: 'drills', page: 2, limit: 24 }, { salesChannelCode: 'web' });
    expect(calls[0]!.url.pathname).toBe('/api/v1/catalog/products');
    expect(calls[0]!.url.searchParams.get('page')).toBe('2');
    expect(calls[0]!.url.searchParams.get('limit')).toBe('24');
    expect(calls[0]!.url.searchParams.get('filter[category]')).toBe('drills');
    expect(answer.pageInfo).toEqual({ page: 2, pageSize: 24 });
  });

  it('sends no page when none is asked for — today\'s request', async () => {
    const calls = capture(() => json(LISTING));
    await listProducts({ categorySlug: 'drills' }, {});
    expect(calls[0]!.url.searchParams.has('page')).toBe(false);
  });

  it('never forwards a text query made only of blanks, which the API refuses beside page', async () => {
    const calls = capture(() => json(LISTING));
    await listProducts({ q: '   ', page: 3, limit: 24 }, {});
    expect(calls[0]!.url.searchParams.has('q')).toBe(false);
    expect(calls[0]!.url.searchParams.get('page')).toBe('3');
  });

  it('forwards a text query trimmed', async () => {
    const calls = capture(() => json(LISTING));
    await listProducts({ q: '  drill ' }, {});
    expect(calls[0]!.url.searchParams.get('q')).toBe('drill');
  });
});

describe('getProductCount', () => {
  it('asks the count read with the listing\'s category and filters', async () => {
    const calls = capture(() => json({ totalItems: 3000 }));
    const total = await getProductCount(
      { categorySlug: 'drills', attributeFilters: { brand: ['bosch'] } },
      { salesChannelCode: 'web', locale: 'pl-PL' },
    );
    expect(total).toBe(3000);
    expect(calls[0]!.url.pathname).toBe('/api/v1/catalog/product-count');
    expect(calls[0]!.url.searchParams.get('filter[category]')).toBe('drills');
    expect(calls[0]!.url.searchParams.getAll('filter[attr.brand]')).toEqual(['bosch']);
  });

  it('an anonymous count is shared and revalidated as the listing is', async () => {
    const calls = capture(() => json({ totalItems: 10 }));
    await getProductCount({ categorySlug: 'drills' }, {});
    expect(calls[0]!.init.next).toEqual({ revalidate: 60, tags: [CATALOG_PRODUCT_STOREFRONT_CACHE_TAGS.listings] });
    expect(calls[0]!.init.cache).toBeUndefined();
    expect(calls[0]!.init.headers?.['Cookie']).toBeUndefined();
  });

  it('a signed-in caller\'s count carries the session and never enters the Data Cache (FR-013)', async () => {
    const calls = capture(() => json({ totalItems: 12 }));
    const listingCalls: Call[] = [];
    await getProductCount({ categorySlug: 'drills' }, { viewerSession: 'sess-1' });
    await listProducts({ categorySlug: 'drills', page: 1, limit: 24 }, { viewerSession: 'sess-1' });
    listingCalls.push(calls[1]!);
    for (const call of [calls[0]!, ...listingCalls]) {
      expect(call.init.cache).toBe('no-store');
      expect(call.init.next).toBeUndefined();
      expect(call.init.headers?.['Cookie']).toBe('b2b_session=sess-1');
    }
  });

  it('a timed-out count is null', async () => {
    capture(() => json({ totalItems: null }));
    expect(await getProductCount({ categorySlug: 'drills' }, {})).toBeNull();
  });

  it('a failed read, an older backend\'s 404 and a malformed answer are null, never a failed page', async () => {
    capture(() => json({ error: { code: 'INTERNAL', message: 'boom' } }, 500));
    expect(await getProductCount({ categorySlug: 'drills' }, {})).toBeNull();
    capture(() => json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }, 404));
    expect(await getProductCount({ categorySlug: 'drills' }, {})).toBeNull();
    capture(() => json({ totalItems: -1 }));
    expect(await getProductCount({ categorySlug: 'drills' }, {})).toBeNull();
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await getProductCount({ categorySlug: 'drills' }, {})).toBeNull();
  });
});
