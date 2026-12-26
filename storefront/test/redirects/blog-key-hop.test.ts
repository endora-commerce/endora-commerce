import { beforeEach, describe, expect, it, vi } from 'vitest';
import { blogSlugSchema, type BlogRouting } from '@endora-commerce/contracts';
import { canBeBlogKey, createBlogKeyHop, isBlogEntryPath, type BlogKeyHopRequest } from '../../lib/redirects/blog-key-hop';

/**
 * Issue #3205 — which addresses ask whether a blog entry moved, and which answers are followed. What
 * the question costs and what is remembered is `product-key-hop.test.ts`'s: both use `key-hop.ts`.
 */
const ROUTING: BlogRouting = {
  defaultPrefix: 'blog',
  prefixes: { 'pl-PL': 'poradnik', 'en-US': 'news' },
  formerPrefixes: [
    { languageCode: 'pl-PL', prefix: 'aktualnosci' },
    { languageCode: 'de-DE', prefix: 'ratgeber' },
  ],
};
const MOVED = (path = '/pl/poradnik/nowy') => Response.json({ data: { kind: 'redirect', permanent: true, path } });

const fetch = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>();
let hop: ReturnType<typeof createBlogKeyHop>;
const ask = (logicalPath: string, overrides: Partial<BlogKeyHopRequest> = {}) =>
  hop({ channelCode: 'web', languageCode: 'pl-PL', logicalPath, routing: ROUTING, sessionCookie: null, forwardedFor: null, ...overrides });

beforeEach(() => {
  fetch.mockReset().mockImplementation(async () => MOVED());
  hop = createBlogKeyHop({ fetch, baseUrl: () => 'http://api.test', now: () => 1_000_000 });
});

it.each([
  ['the current prefix', '/poradnik/stary'],
  ['the storefront’s own segment', '/blog/stary'],
  ['another language’s prefix', '/news/stary'],
  ['a former prefix of the language', '/aktualnosci/stary'],
  ['an encoded key', '/poradnik/%73tary'],
])('under %s: the entry’s current address', async (_label, path) => {
  expect(await ask(path)).toBe('/pl/poradnik/nowy');
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = fetch.mock.calls[0]!;
  expect(url).toBe('http://api.test/api/v1/blog/resolve/stary');
  expect(new Headers(init?.headers).get('accept-language')).toBe('pl-PL');
  expect(new Headers(init?.headers).get('x-sales-channel')).toBe('web');
});

it('on a channel whose prefix is the route’s own segment', async () => {
  const routing = { defaultPrefix: 'blog', prefixes: {}, formerPrefixes: [] };
  expect(await ask('/blog/stary', { routing })).toBe('/pl/poradnik/nowy');
});

it.each([
  ['the index', '/poradnik'],
  ['a tag', '/poradnik/tag/wiertarki'],
  ['the reserved word', '/poradnik/tag'],
  ['a former prefix of another language', '/ratgeber/stary'],
  ['another page', '/c/stary'],
  ['a key in upper case', '/poradnik/Stary'],
  ['a malformed encoding', '/poradnik/%E0%A4%A'],
  ['a key no entry can have', '/poradnik/%C5%BC'],
])('%s asks nothing', async (_label, path) => {
  expect(await ask(path)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it('a channel without a blog asks nothing', async () => {
  expect(await ask('/blog/stary', { routing: null })).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it.each([
  ['a live key', () => Response.json({ data: { kind: 'entry' } })],
  ['a key that is current in another language', () => Response.json({ data: { kind: 'redirect', permanent: false, path: '/pl/poradnik/nowy' } })],
  ['no entry', () => Response.json({}, { status: 404 })],
  ['another host', () => MOVED('//evil.example/x')],
  ['a deeper path', () => MOVED('/pl/poradnik/a/b')],
])('%s is not followed', async (_label, answer) => {
  fetch.mockImplementation(async () => answer());
  expect(await ask('/poradnik/stary')).toBeNull();
});

describe('the grammar', () => {
  it('is the one blog keys are written in', () => {
    const letters = ['a', 'Z', '9', '-', '_', ' ', '/', '.', 'ż', '\0', '\n'];
    const keys = ['', 'tag', 'tags', 'tag-a', ...letters, ...letters.flatMap((a) => letters.flatMap((b) => [a + b, `a${a}${b}`, `${a}${b}9`]))];
    keys.push('a'.repeat(160), 'a'.repeat(161), 'a\n');
    for (const key of keys) expect(canBeBlogKey(key), JSON.stringify(key)).toBe(blogSlugSchema.safeParse(key).success);
  });

  it('an address of an entry has a prefix and a key, with or without a language', () => {
    for (const path of ['/blog/a', '/pl/blog/a', '/en-gb/news/a-b']) expect(isBlogEntryPath(path), path).toBe(true);
    for (const path of ['//blog/a', '/blog', 'https://x.test/a/b', '/pl/blog/a?x=1', '/PL/blog/a', '/pl/blog/a/']) expect(isBlogEntryPath(path), path).toBe(false);
  });
});
