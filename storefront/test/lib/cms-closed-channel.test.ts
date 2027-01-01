import { afterEach, describe, expect, it, vi } from 'vitest';
import { CMS_STOREFRONT_CACHE_TAGS } from '@endora-commerce/contracts';
import { StorefrontApiError, type RequestContext } from '../../lib/api/client';
import { getCmsBlockByCode, getCmsHookByCode, getCmsPageBySlug } from '../../lib/api/cms';

/**
 * Issue #2776 — the CMS readers on a sales channel closed to anonymous visitors.
 *
 * The backend refuses an anonymous CMS read of such a channel with
 * `403 SALES_CHANNEL_SIGN_IN_REQUIRED` and answers the same read made with the
 * buyer's `b2b_session` cookie. The stub below plays that backend: a request
 * without the cookie is refused on a closed channel, a request with it gets the
 * row (or a 404 when there is none).
 *
 * Two properties are held here besides "no 500":
 *
 *  - an anonymous read keeps the shared, tagged Data Cache entry it always had
 *    (`next.revalidate` 60 plus the CMS tags, no credential);
 *  - a read carrying the buyer's session is `no-store` with no `next` options,
 *    so it is never written to, or served from, an entry keyed only on the URL
 *    that another visitor's request also computes.
 */

interface RecordedCall {
  url: string;
  init: RequestInit & {
    headers?: Record<string, string>;
    next?: { revalidate?: number | false; tags?: string[] };
  };
}

const originalFetch = globalThis.fetch;
let calls: RecordedCall[] = [];

const SESSION = 'buyer-session-token';

function envelope(status: number, code: string): Response {
  return new Response(JSON.stringify({ error: { code, message: code } }), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

/**
 * `closed` — the channel refuses anonymous reads.
 * `found` — whether the backend has a published row for the address.
 */
function stubBackend({ closed, found }: { closed: boolean; found: boolean }): void {
  calls = [];
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    const recorded = { url: String(url), init: (init ?? {}) as RecordedCall['init'] };
    calls.push(recorded);
    const cookie = recorded.init.headers?.['Cookie'];
    if (closed && cookie !== `b2b_session=${SESSION}`) {
      return envelope(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
    }
    if (!found) return envelope(404, 'CMS_PAGE_NOT_FOUND');
    return new Response(JSON.stringify({ data: { id: 'row-1' } }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  }) as unknown as typeof fetch;
}

const ANONYMOUS: RequestContext = { salesChannelCode: 'pl_retail', locale: 'pl-PL' };
const SIGNED_IN: RequestContext = { ...ANONYMOUS, viewerSession: SESSION };

function expectSharedCacheEntry(call: RecordedCall, tags: string[]): void {
  expect(call.init.headers?.['Cookie']).toBeUndefined();
  expect(call.init.cache).toBeUndefined();
  expect(call.init.next).toEqual({ revalidate: 60, tags });
}

function expectNotCachedShared(call: RecordedCall): void {
  expect(call.init.headers?.['Cookie']).toBe(`b2b_session=${SESSION}`);
  expect(call.init.cache).toBe('no-store');
  expect(call.init.next).toBeUndefined();
}

/** No request that carries the buyer's credential may name a Data Cache entry. */
function expectNoSessionInSharedCache(): void {
  for (const call of calls) {
    if (call.init.headers?.['Cookie'] !== undefined) {
      expect(call.init.next).toBeUndefined();
      expect(call.init.cache).toBe('no-store');
    }
  }
}

const PAGE_TAGS = [CMS_STOREFRONT_CACHE_TAGS.pages, CMS_STOREFRONT_CACHE_TAGS.page('about-us')];
const HOOK_TAGS = [CMS_STOREFRONT_CACHE_TAGS.hooks, CMS_STOREFRONT_CACHE_TAGS.hook('header.bottom')];
const BLOCK_TAGS = [CMS_STOREFRONT_CACHE_TAGS.blocks, CMS_STOREFRONT_CACHE_TAGS.block('footer-links')];

afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe('getCmsPageBySlug on a channel closed to anonymous visitors', () => {
  it('serves a signed-in buyer the published page through an uncached session read', async () => {
    stubBackend({ closed: true, found: true });

    await expect(getCmsPageBySlug('about-us', SIGNED_IN)).resolves.toEqual({ id: 'row-1' });

    expect(calls).toHaveLength(2);
    expectSharedCacheEntry(calls[0]!, PAGE_TAGS);
    expectNotCachedShared(calls[1]!);
    expect(calls[1]!.url).toBe(calls[0]!.url);
    expectNoSessionInSharedCache();
  });

  it('answers a signed-in buyer null (a 404) for an address with no page', async () => {
    stubBackend({ closed: true, found: false });

    await expect(getCmsPageBySlug('no-such-page-xyz', SIGNED_IN)).resolves.toBeNull();

    expect(calls).toHaveLength(2);
    expectNotCachedShared(calls[1]!);
  });

  it('answers an anonymous visitor null (a 404) rather than throwing the refusal', async () => {
    stubBackend({ closed: true, found: false });

    await expect(getCmsPageBySlug('img/missing.jpg', ANONYMOUS)).resolves.toBeNull();

    // One request, anonymous, on the shared tagged entry — no second attempt.
    expect(calls).toHaveLength(1);
    expectSharedCacheEntry(calls[0]!, [
      CMS_STOREFRONT_CACHE_TAGS.pages,
      CMS_STOREFRONT_CACHE_TAGS.page('img/missing.jpg'),
    ]);
  });

  it('still rethrows a refusal of the buyer that is not the sign-in one', async () => {
    calls = [];
    globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
      const recorded = { url: String(url), init: (init ?? {}) as RecordedCall['init'] };
      calls.push(recorded);
      return recorded.init.headers?.['Cookie']
        ? envelope(403, 'SALES_CHANNEL_NOT_PERMITTED')
        : envelope(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
    }) as unknown as typeof fetch;

    const err = await getCmsPageBySlug('about-us', SIGNED_IN).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(StorefrontApiError);
    expect((err as StorefrontApiError).code).toBe('SALES_CHANNEL_NOT_PERMITTED');
  });
});

describe('getCmsPageBySlug on an open channel behaves as before', () => {
  it('reads anonymously from the shared tagged entry for a signed-in buyer, in one request', async () => {
    stubBackend({ closed: false, found: true });

    await expect(getCmsPageBySlug('about-us', SIGNED_IN)).resolves.toEqual({ id: 'row-1' });

    expect(calls).toHaveLength(1);
    expectSharedCacheEntry(calls[0]!, PAGE_TAGS);
  });

  it('reads anonymously from the shared tagged entry for an anonymous visitor', async () => {
    stubBackend({ closed: false, found: true });

    await expect(getCmsPageBySlug('about-us', ANONYMOUS)).resolves.toEqual({ id: 'row-1' });

    expect(calls).toHaveLength(1);
    expectSharedCacheEntry(calls[0]!, PAGE_TAGS);
  });

  it('answers null for an address with no page', async () => {
    stubBackend({ closed: false, found: false });

    await expect(getCmsPageBySlug('no-such-page-xyz', ANONYMOUS)).resolves.toBeNull();
    expect(calls).toHaveLength(1);
  });
});

describe.each([
  ['getCmsHookByCode', () => getCmsHookByCode('header.bottom', SIGNED_IN), () => getCmsHookByCode('header.bottom', ANONYMOUS), HOOK_TAGS],
  ['getCmsBlockByCode', () => getCmsBlockByCode('footer-links', SIGNED_IN), () => getCmsBlockByCode('footer-links', ANONYMOUS), BLOCK_TAGS],
] as const)('%s on a channel closed to anonymous visitors', (_name, signedIn, anonymous, tags) => {
  it('serves a signed-in buyer the row through an uncached session read', async () => {
    stubBackend({ closed: true, found: true });

    await expect(signedIn()).resolves.toEqual({ id: 'row-1' });

    expect(calls).toHaveLength(2);
    expectSharedCacheEntry(calls[0]!, [...tags]);
    expectNotCachedShared(calls[1]!);
    expectNoSessionInSharedCache();
  });

  it('answers an anonymous visitor null from one shared, tagged read', async () => {
    stubBackend({ closed: true, found: true });

    await expect(anonymous()).resolves.toBeNull();

    expect(calls).toHaveLength(1);
    expectSharedCacheEntry(calls[0]!, [...tags]);
  });

  it('keeps the open-channel read single, anonymous and shared for a signed-in buyer', async () => {
    stubBackend({ closed: false, found: true });

    await expect(signedIn()).resolves.toEqual({ id: 'row-1' });

    expect(calls).toHaveLength(1);
    expectSharedCacheEntry(calls[0]!, [...tags]);
  });
});
