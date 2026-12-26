import { beforeEach, expect, it, vi } from 'vitest';
import { createCategoryKeyHop, isCategoryPagePath, type CategoryKeyHopRequest } from '../../lib/redirects/category-key-hop';

/**
 * Issue #3043 — which addresses ask whether a category has another key in the language, and which
 * answers are followed. What the question costs and what is remembered is
 * `product-key-hop.test.ts`'s: all three use `key-hop.ts`.
 */
const MOVED = (path = '/pl/c/wkrety', permanent = true) => Response.json({ data: { kind: 'redirect', permanent, path } });

const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
let hop: ReturnType<typeof createCategoryKeyHop>;
const ask = (logicalPath: string, overrides: Partial<CategoryKeyHopRequest> = {}) =>
  hop({ channelCode: 'web', languageCode: 'pl-PL', logicalPath, sessionCookie: null, forwardedFor: null, ...overrides });

beforeEach(() => {
  fetch.mockReset().mockImplementation(async () => MOVED());
  hop = createCategoryKeyHop({ fetch, baseUrl: () => 'http://api.test', now: () => 1_000_000 });
});

it.each([
  ['a key', '/c/screws', 'screws'],
  ['an encoded key', '/c/%73crews', 'screws'],
  // The upgrade recorded spellings outside today's grammar, and the resolve still answers them.
  ['a spelling no key has today', '/c/%C5%9Aruby_M8', '%C5%9Aruby_M8'],
])('%s: the category’s address in the language', async (_label, path, asked) => {
  expect(await ask(path)).toEqual({ path: '/pl/c/wkrety', permanent: true });
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe(`http://api.test/api/v1/catalog/categories/resolve/${asked}`);
  expect(new Headers(init?.headers).get('accept-language')).toBe('pl-PL');
  expect(new Headers(init?.headers).get('x-sales-channel')).toBe('web');
});

it('a key of another language is followed too, and stays temporary', async () => {
  fetch.mockImplementation(async () => MOVED('/pl/c/wkrety', false));
  expect(await ask('/c/screws')).toEqual({ path: '/pl/c/wkrety', permanent: false });
  // A redirect is never remembered.
  await ask('/c/screws');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it.each([
  ['a landing page under a category', '/c/screws/steel'],
  ['another page', '/p/screws'],
  ['no key', '/c'],
  ['a malformed encoding', '/c/%E0%A4%A'],
  ['a slash inside the segment', '/c/a%2Fb'],
  ['a key over the route’s length', `/c/${'a'.repeat(321)}`],
])('%s asks nothing', async (_label, path) => {
  expect(await ask(path)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['a key in effect', () => Response.json({ data: { kind: 'category', categoryId: 'c-1', key: 'screws' } })],
  ['no category', () => Response.json({}, { status: 404 })],
  ['another host', () => MOVED('//evil.example/c/x')],
  ['another page', () => MOVED('/pl/p/wkrety')],
  ['no word on permanence', () => Response.json({ data: { kind: 'redirect', path: '/pl/c/wkrety' } })],
])('%s is not followed', async (_label, answer) => {
  fetch.mockImplementation(async () => answer());
  expect(await ask('/c/screws')).toBeNull();
});

it('a category’s address is one segment under /c, with or without a language and a query', () => {
  for (const path of ['/c/a', '/pl/c/a', '/en-gb/c/a-b', '/pl/c/a?x=1']) expect(isCategoryPagePath(path), path).toBe(true);
  for (const path of ['//c/a', '/c', '/c/a/b', 'https://x.test/c/a', '/PL/c/a', '/c/a\\b', '/c/a#x']) expect(isCategoryPagePath(path), path).toBe(false);
});
