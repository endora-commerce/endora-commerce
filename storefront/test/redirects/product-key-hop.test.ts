import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCT_URL_KEY_MAX, normaliseUrlKey, productSlugSchema } from '@endora-commerce/contracts/product-url-keys';
import {
  PRODUCT_KEY_HOP_BACKOFF_MS,
  PRODUCT_KEY_HOP_CACHE_MAX,
  PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE,
  PRODUCT_KEY_HOP_NEGATIVE_TTL_MS,
  PRODUCT_KEY_HOP_TIMEOUT_MS,
  canBeProductKey,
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
  ])('after %s several times in a row nobody waits for it again until the pause is over', async (_label, fail) => {
    fetch.mockImplementation(fail);
    for (let i = 0; i < PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE; i += 1) expect(await ask()).toBeNull();
    fetch.mockImplementation(async () => MOVED());
    now += PRODUCT_KEY_HOP_BACKOFF_MS - 1;
    expect(await ask({ logicalPath: '/p/saw' })).toBeNull();
    expect(await ask({ sessionCookie: 'abc' })).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE);
    now += 1;
    // The failure itself was not remembered as a "no".
    expect(await ask()).toBe('/pl/p/new');
  });

  it('one bad answer pauses nobody, and an answer in between starts the count again', async () => {
    for (let i = 0; i < 3; i += 1) {
      fetch.mockImplementation(async () => new Response('down', { status: 500 }));
      for (let n = 1; n < PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE; n += 1) expect(await ask()).toBeNull();
      fetch.mockImplementation(async () => MOVED());
      expect(await ask({ logicalPath: '/p/saw' })).toBe('/pl/p/new');
    }
  });

  it('while it still fails after a pause, one visitor waits per pause and not several', async () => {
    fetch.mockImplementation(async () => Promise.reject(new TypeError('fetch failed')));
    for (let i = 0; i < PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE; i += 1) await ask();
    now += PRODUCT_KEY_HOP_BACKOFF_MS;
    fetch.mockClear();
    await ask();
    await ask();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('a refusal for asking too often is that visitor\'s alone: no pause, and nothing remembered', async () => {
    fetch.mockImplementation(async () => Response.json({}, { status: 429 }));
    expect(await ask()).toBeNull();
    fetch.mockImplementation(async () => MOVED());
    expect(await ask()).toBe('/pl/p/new');
  });

  describe('over a real connection', () => {
    let server: Server;

    afterEach(() => {
      server.closeAllConnections();
      server.close();
    });

    it.each([
      ['never answers', false],
      ['sends its headers and never its body', true],
    ])('one that %s is left after half a second', async (_label, headers) => {
      server = createServer((_request, response) => {
        if (headers) response.writeHead(200, { 'content-type': 'application/json' }).write('{');
      });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const { port } = server.address() as AddressInfo;
      hop = createProductKeyHop({
        fetch: (input, init) => globalThis.fetch(input, init),
        baseUrl: () => `http://127.0.0.1:${port}`,
        now: () => now,
      });
      const started = performance.now();
      expect(await ask()).toBeNull();
      const waited = performance.now() - started;
      expect(PRODUCT_KEY_HOP_TIMEOUT_MS).toBe(500);
      expect(waited).toBeGreaterThan(PRODUCT_KEY_HOP_TIMEOUT_MS - 50);
      expect(waited).toBeLessThan(PRODUCT_KEY_HOP_TIMEOUT_MS + 1_000);
    });
  });
});

it('forwards the visitor\'s address as received, and none when there was none', async () => {
  await ask({ forwardedFor: '203.0.113.7, 10.0.0.1' });
  await ask({ logicalPath: '/p/saw' });
  const sent = fetch.mock.calls.map(([, init]) => new Headers(init?.headers).get('x-forwarded-for'));
  expect(sent).toEqual(['203.0.113.7, 10.0.0.1', null]);
});

describe('a key no product can have', () => {
  it.each(['%00', 'a%00b', 'a%0Ab', 'a%20b', 'a_b', '%2F', '%C5%BC', '-a', 'a--b', 'a'.repeat(161)])('%s is not asked about', async (key) => {
    expect(await ask({ logicalPath: `/p/${key}` })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('the grammar is the one product keys are written in', () => {
    const letters = ['a', 'Z', '9', '-', '_', ' ', '/', '.', 'ż', 'K', '\0', '\n'];
    const keys = ['', ...letters, ...letters.flatMap((a) => letters.flatMap((b) => [a + b, `a${a}${b}`, `${a}${b}9`]))];
    keys.push('a'.repeat(PRODUCT_URL_KEY_MAX), 'a'.repeat(PRODUCT_URL_KEY_MAX + 1), `drill\n`);
    for (const key of keys) {
      expect(canBeProductKey(key), JSON.stringify(key)).toBe(productSlugSchema.safeParse(normaliseUrlKey(key)).success);
    }
  });

  it('a key in other letter case is: the backend redirects it to the product', async () => {
    fetch.mockImplementation(async () => MOVED());
    expect(await ask({ logicalPath: '/p/Drill-10' })).toBe('/pl/p/new');
    expect(fetch.mock.calls[0]![0]).toBe('http://api.test/api/v1/catalog/products/resolve/Drill-10');
  });
});
