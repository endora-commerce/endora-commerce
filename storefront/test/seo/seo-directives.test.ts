import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS, type StorefrontPageDirectives } from '@endora-commerce/contracts';
import { getPageDirectives } from '../../lib/api/seo-directives';

/**
 * `specs/220-page-robots-canonical/` T051 — `contracts/storefront-head.md`, `directives-api.md` §4
 * (FR-030, FR-031): the storefront's read of a page's robots directive and canonical override.
 *
 * The transport is real here; only `fetch` is replaced, so what is asserted is the request that
 * leaves the storefront and what a refusal turns into:
 *
 * - `null` ("render today's head") when `seo` is not in the presence projection (nothing is asked),
 *   on `503 MODULE_DISABLED`, on `404` (an older backend without the route, or a page the channel
 *   does not serve), on `403 SALES_CHANNEL_SIGN_IN_REQUIRED` (a closed store), and on any failure;
 * - anonymous **always**: the buyer's session never leaves with the read, even when the request
 *   carries one, because the answer is kept 300 s under the page's shared tag
 *   (`SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity`) that every visitor and the crawler read.
 */

interface RecordedCall {
  url: string;
  init: RequestInit & { headers?: Record<string, string>; next?: { revalidate?: number | false; tags?: string[] } };
}

const PRODUCT_ID = '00000000-0000-4000-8000-0000000000a1';
const ANSWER: StorefrontPageDirectives = {
  entityType: 'product',
  entityId: PRODUCT_ID,
  language: 'pl-PL',
  defaultLanguage: 'en-US',
  robots: { index: true, follow: false },
  canonicalPath: '/pl/p/wiertarka-pro',
  excludedLanguages: ['de-DE'],
};

const originalFetch = globalThis.fetch;
let calls: RecordedCall[] = [];
let respond: () => Response = () => json(200, { data: ANSWER });

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

function refusal(status: number, code: string): Response {
  return json(status, { error: { code, message: code, requestId: 'r1' } });
}

const present = { isPresent: (_id: string) => true };
const seoAbsent = { isPresent: (id: string) => id !== 'seo' };
const ctx = { salesChannelCode: 'web', locale: 'pl-PL' };

beforeEach(() => {
  calls = [];
  respond = () => json(200, { data: ANSWER });
  globalThis.fetch = vi.fn(async (url: unknown, init: unknown) => {
    calls.push({ url: String(url), init: (init ?? {}) as RecordedCall['init'] });
    return respond();
  }) as unknown as typeof fetch;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
});

const read = (modules = present, context: Record<string, string> = ctx, language?: string) =>
  getPageDirectives({ entityType: 'product', entityId: PRODUCT_ID, ...(language ? { language } : {}) }, context, modules);

describe('getPageDirectives (220 T051)', () => {
  it('answers the directives as PageHeadDirectives', async () => {
    expect(await read()).toEqual({
      robots: { index: true, follow: false },
      canonicalPath: '/pl/p/wiertarka-pro',
      excludedLanguages: ['de-DE'],
      defaultLanguage: 'en-US',
    });
  });

  it('asks the page\'s route on the request\'s channel, in the language named', async () => {
    await read(present, ctx, 'pl-PL');
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`http://api.test/api/v1/storefront/seo/directives/product/${PRODUCT_ID}?language=pl-PL`);
    expect(calls[0]!.init.headers?.['X-Sales-Channel'] ?? calls[0]!.init.headers?.['x-sales-channel']).toBe('web');
  });

  it('keeps the answer 300 s under the page\'s shared tag', async () => {
    await read();
    expect(calls[0]!.init.next).toEqual({
      revalidate: 300,
      tags: [SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', PRODUCT_ID)],
    });
    expect(calls[0]!.init.cache).toBeUndefined();
  });

  it('never sends the buyer\'s session, so no buyer\'s answer is kept under the shared tag', async () => {
    await read(present, { ...ctx, viewerSession: 'buyer-session-token' });
    expect(calls).toHaveLength(1);
    const headers = calls[0]!.init.headers ?? {};
    expect(Object.keys(headers).map((name) => name.toLowerCase())).not.toContain('cookie');
    expect(JSON.stringify(calls[0]!.init)).not.toContain('buyer-session-token');
    expect(calls[0]!.init.next?.tags).toEqual([SEO_DIRECTIVES_STOREFRONT_CACHE_TAGS.entity('product', PRODUCT_ID)]);
  });

  it('is null, and asks nothing, while seo is not in the presence projection', async () => {
    expect(await read(seoAbsent)).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it.each([
    ['503 MODULE_DISABLED', () => refusal(503, 'MODULE_DISABLED')],
    ['404 from an older backend without the route', () => new Response('Not Found', { status: 404 })],
    ['404 NOT_FOUND for a page the channel does not serve', () => refusal(404, 'NOT_FOUND')],
    ['403 SALES_CHANNEL_SIGN_IN_REQUIRED on a closed store', () => refusal(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED')],
    ['500', () => refusal(500, 'INTERNAL')],
    ['an answer that is not the contract\'s shape', () => json(200, { data: { robots: 'noindex' } })],
  ])('is null on %s', async (_name, response) => {
    respond = response;
    expect(await read()).toBeNull();
  });

  it('is null when the backend cannot be reached', async () => {
    globalThis.fetch = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    expect(await read()).toBeNull();
  });

  it('does not retry a closed store\'s refusal as the buyer', async () => {
    respond = () => refusal(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
    expect(await read(present, { ...ctx, viewerSession: 'buyer-session-token' })).toBeNull();
    expect(calls).toHaveLength(1);
  });
});
