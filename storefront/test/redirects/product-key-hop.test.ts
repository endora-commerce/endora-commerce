import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  PRODUCT_KEY_HOP_BACKOFF_MS,
  PRODUCT_KEY_HOP_CACHE_MAX,
  PRODUCT_KEY_HOP_NEGATIVE_TTL_MS,
  PRODUCT_KEY_HOP_TIMEOUT_MS,
  createProductKeyHop,
  type ProductKeyHopRequest,
} from '../../lib/redirects/product-key-hop';

/**
 * Issue #3205 — what the question about a product's former key costs a visitor: an anonymous "no" is
 * remembered for a minute, a slow or failing backend is left alone for a while, and the backend counts
 * the request against the visitor. What the middleware answers is `middleware-redirects.test.ts`'s.
 */
const LIVE = () => Response.json({ data: { kind: 'product', productId: 'p-1', key: 'drill' } });
const MOVED = () => Response.json({ data: { kind: 'redirect', permanent: true, path: '/pl/p/new' } });

let now = 0;
const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
let hop: ReturnType<typeof createProductKeyHop>;

const ask = (overrides: Partial<ProductKeyHopRequest> = {}) =>
  hop({ channelCode: 'web', languageCode: 'pl-PL', logicalPath: '/p/drill', sessionCookie: null, forwardedFor: null, ...overrides });

beforeEach(() => {
  now = 1_000_000;
  fetch.mockReset().mockImplementation(async () => LIVE());
  hop = createProductKeyHop({ fetch, baseUrl: () => 'http://api.test', now: () => now });
});

describe('an anonymous visitor\'s "no"', () => {
  it.each([
    ['a live key', LIVE],
    ['a key of no product', () => Response.json({}, { status: 404 })],
    ['an archived product', () => Response.json({}, { status: 410 })],
    ['a temporary redirect', () => Response.json({ data: { kind: 'redirect', permanent: false, path: '/pl/p/other' } })],
  ])('%s is asked about once a minute', async (_label, answer) => {
    fetch.mockImplementation(async () => answer());
    expect(await ask()).toBeNull();
    now += PRODUCT_KEY_HOP_NEGATIVE_TTL_MS - 1;
    expect(await ask()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 1;
    await ask();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('is kept per channel, language and key', async () => {
    await ask();
    await ask({ channelCode: 'b2b' });
    await ask({ channelCode: undefined });
    await ask({ languageCode: 'en-US' });
    await ask({ logicalPath: '/p/saw' });
    expect(fetch).toHaveBeenCalledTimes(5);
  });

  it('is never used for a signed-in buyer, whose own "no" is never remembered', async () => {
    await ask();
    fetch.mockImplementation(async () => MOVED());
    expect(await ask({ sessionCookie: 'abc' })).toBe('/pl/p/new');
    fetch.mockImplementation(async () => LIVE());
    await ask({ sessionCookie: 'abc', logicalPath: '/p/saw' });
    await ask({ logicalPath: '/p/saw' });
    expect(fetch).toHaveBeenCalledTimes(4);
  });

  it('holds at most its bound, the oldest leaving first', async () => {
    for (let i = 0; i <= PRODUCT_KEY_HOP_CACHE_MAX; i += 1) await ask({ logicalPath: `/p/k${i}` });
    fetch.mockClear();
    await ask({ logicalPath: `/p/k${PRODUCT_KEY_HOP_CACHE_MAX}` });
    expect(fetch).not.toHaveBeenCalled();
    await ask({ logicalPath: '/p/k0' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

it('never remembers a redirect: a former key can be taken by a product again', async () => {
  fetch.mockImplementation(async () => MOVED());
  expect(await ask()).toBe('/pl/p/new');
  fetch.mockImplementation(async () => LIVE());
  expect(await ask()).toBeNull();
  expect(fetch).toHaveBeenCalledTimes(2);
});

describe('a slow or failing backend', () => {
  it.each([
    ['a timeout', async () => Promise.reject(new DOMException('timed out', 'TimeoutError'))],
    ['a refused connection', async () => Promise.reject(new TypeError('fetch failed'))],
    ['a 5xx', async () => new Response('down', { status: 502 })],
  ])('after %s nobody waits for it again until the pause is over', async (_label, fail) => {
    fetch.mockImplementation(fail);
    expect(await ask()).toBeNull();
    fetch.mockImplementation(async () => MOVED());
    now += PRODUCT_KEY_HOP_BACKOFF_MS - 1;
    expect(await ask({ logicalPath: '/p/saw' })).toBeNull();
    expect(await ask({ sessionCookie: 'abc' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);
    now += 1;
    // The failure itself was not remembered as a "no".
    expect(await ask()).toBe('/pl/p/new');
  });

  it('a refusal for asking too often is that visitor\'s alone: no pause, and nothing remembered', async () => {
    fetch.mockImplementation(async () => Response.json({}, { status: 429 }));
    expect(await ask()).toBeNull();
    fetch.mockImplementation(async () => MOVED());
    expect(await ask()).toBe('/pl/p/new');
  });

  it('is given half a second at most', () => {
    expect(PRODUCT_KEY_HOP_TIMEOUT_MS).toBeLessThanOrEqual(500);
  });
});

it('forwards the visitor\'s address as received, and none when there was none', async () => {
  await ask({ forwardedFor: '203.0.113.7, 10.0.0.1' });
  await ask({ logicalPath: '/p/saw' });
  const sent = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-forwarded-for'));
  expect(sent).toEqual(['203.0.113.7, 10.0.0.1', null]);
});
