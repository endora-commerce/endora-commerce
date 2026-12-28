import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFetchEvent } from 'next/server';
import type { BlogRouting } from '@endora-commerce/contracts';
import type { CompiledRedirectMap, RedirectDecision } from '@endora-commerce/contracts/url-redirect-matcher';
import type { RobotsPolicyRead } from '../../lib/seo/crawler-policy';
import type { ReachabilityVerdict } from '../../lib/api/backend-reachability';
import type { ChannelIdentityRead } from '../../lib/channel/channel-identity';
import { PL_EN, channel, mapOf, request, rule, wire } from './middleware-wire';

/**
 * `specs/213-url-redirects/` T048 — the middleware's redirect step
 * (`contracts/storefront-map.md` §4.1–§4.2; research R-13; FR-021; review items 9 and 13).
 *
 * The channel's public map is read with the middleware's other facts; a decision is taken right
 * after the locale parse and before the outage gate, the closed-store check and the language
 * redirect. A redirect carries the caching headers of research R-13; a `410` is a rewrite to
 * `/gone` behind the internal header; a hit is counted only for an answer actually given. The two
 * internal request headers are removed from every request, whatever the map says, and
 * `x-endora-not-found-log` is stamped only when the map asks for it.
 */

const state: {
  reachability: ReachabilityVerdict;
  identity: ChannelIdentityRead;
  policy: RobotsPolicyRead;
  map: CompiledRedirectMap | null;
  /** What asking for a more recent copy answers; the same map when absent. */
  recent?: CompiledRedirectMap | null;
  /** A decision the matcher is made to answer, to hold the middleware's own check on a location. */
  decision: RedirectDecision | null;
  blog: BlogRouting | null;
} = { reachability: 'reachable', identity: channel(), policy: { kind: 'none' }, map: null, decision: null, blog: null };

vi.mock('../../lib/seo/crawler-policy', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/seo/crawler-policy')>()),
  readRobotsPolicy: vi.fn(async () => state.policy),
}));
vi.mock('../../lib/channel/channel-identity', () => ({
  readChannelIdentity: vi.fn(async () => state.identity),
}));
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting: vi.fn(async () => state.blog),
}));
vi.mock('../../lib/api/backend-reachability', () => ({
  backendReachability: vi.fn(async () => state.reachability),
}));
vi.mock('../../lib/redirects/redirect-map', () => ({
  readRedirectMap: vi.fn(async () => state.map),
  readRecentRedirectMap: vi.fn(async () => (state.recent === undefined ? state.map : state.recent)),
}));
vi.mock('@endora-commerce/contracts/url-redirect-matcher', async (importActual) => {
  const actual = await importActual<typeof import('@endora-commerce/contracts/url-redirect-matcher')>();
  return {
    ...actual,
    matchRedirect: vi.fn((...args: Parameters<typeof actual.matchRedirect>) => state.decision ?? actual.matchRedirect(...args)),
  };
});
vi.mock('../../lib/redirects/telemetry', () => ({
  recordRedirectHit: vi.fn(),
  scheduleTelemetryFlush: vi.fn(),
}));

const { middleware } = await import('../../middleware');
const { readRedirectMap, readRecentRedirectMap } = await import('../../lib/redirects/redirect-map');
const { recordRedirectHit, scheduleTelemetryFlush } = await import('../../lib/redirects/telemetry');

beforeEach(() => {
  state.reachability = 'reachable';
  state.identity = channel();
  state.policy = { kind: 'none' };
  state.map = null;
  delete state.recent;
  state.decision = null;
  state.blog = null;
  vi.mocked(readRedirectMap).mockClear();
  vi.mocked(readRecentRedirectMap).mockClear();
  vi.mocked(recordRedirectHit).mockClear();
  vi.mocked(scheduleTelemetryFlush).mockClear();
});

const answer = async (path: string, headers: Record<string, string> = {}) => wire(await middleware(request(path, headers)));

describe('the files branch', () => {
  it('redirects a legacy file address by a raw rule, with the robots header', async () => {
    state.policy = { kind: 'value', value: { index: false, follow: true } };
    state.map = mapOf([rule('/img/old.jpg', { target: { kind: 'path', path: '/img/new.jpg' } })]);
    const got = await answer('/img/old.jpg');
    expect(got.status).toBe(301);
    expect(got.location).toBe('/img/new.jpg');
    expect(got.headers['x-robots-tag']).toBe('noindex');
    expect(vi.mocked(readRedirectMap)).toHaveBeenCalledWith(undefined);
  });

  it('matches the raw path only — a language rule never answers a file', async () => {
    state.map = mapOf([rule('/img/old.jpg', { languageCode: 'en-US' })]);
    const got = await answer('/en/img/old.jpg');
    expect(got.status).toBe(200);
    expect(got.location).toBeNull();
  });

  it('leaves a file no rule matches unchanged', async () => {
    state.map = mapOf([rule('/img/old.jpg')]);
    const got = await answer('/img/other.jpg');
    expect(got.status).toBe(200);
    expect(got.location).toBeNull();
    expect(vi.mocked(recordRedirectHit)).not.toHaveBeenCalled();
  });
});

describe('documents', () => {
  it('a raw rule: 301 with a bounded public cache', async () => {
    state.map = mapOf([rule('/old-page', { target: { kind: 'path', path: '/new-page' } })]);
    const got = await answer('/old-page?utm_source=x');
    expect(got.status).toBe(301);
    expect(got.location).toBe('/new-page?utm_source=x');
    expect(got.headers['cache-control']).toBe('public, max-age=3600');
  });

  it('a language rule under /en, the prefix added to its path target', async () => {
    state.map = mapOf([rule('/old', { languageCode: 'en-US', target: { kind: 'path', path: '/new' } })]);
    const got = await answer('/en/old');
    expect(got.status).toBe(301);
    expect(got.location).toBe('/en/new');
  });

  it('a language rule after a default-prefix language redirect is matched on its target: one hop', async () => {
    // `/old` on a channel whose default language is prefixed would be a 307 to `/pl/old`.
    state.map = mapOf([rule('/old', { languageCode: 'pl-PL', target: { kind: 'path', path: '/new' } })]);
    const got = await answer('/old', { 'accept-language': 'pl' });
    expect(got.status).toBe(301);
    expect(got.location).toBe('/pl/new');
  });

  it.each([
    [301, 'public, max-age=3600'],
    [308, 'public, max-age=3600'],
    [302, 'private, no-store'],
    [307, 'private, no-store'],
  ] as const)('a %i answers with Cache-Control %s (research R-13)', async (status, cacheControl) => {
    state.map = mapOf([rule('/moved', { status })]);
    const got = await answer('/moved');
    expect(got.status).toBe(status);
    expect(got.location).toBe('/new');
    expect(got.headers['cache-control']).toBe(cacheControl);
  });

  it.each([
    ['Accept-Language', { 'accept-language': 'pl' }, 'pl-PL', '/pl/new'],
    ['the language cookie', { cookie: 'lang=en' }, 'en-US', '/en/new'],
  ] as const)(
    'a rule matched after a language redirect chosen by %s is never stored by a shared cache',
    async (_input, headers, languageCode, location) => {
      for (const status of [301, 308, 302, 307] as const) {
        state.map = mapOf([rule('/old', { languageCode, status, target: { kind: 'path', path: '/new' } })]);
        const got = await answer('/old', headers);
        expect(got.status, String(status)).toBe(status);
        expect(got.location).toBe(location);
        expect(got.headers['cache-control'], String(status)).toBe('private, no-store');
        expect(got.headers['vary'], String(status)).toBe('Accept-Language, Cookie');
      }
    },
  );

  it('a raw rule beside a language redirect stays public on a map with no language rule, and is private on one with', async () => {
    state.map = mapOf([rule('/old-page', { target: { kind: 'path', path: '/new-page' } })]);
    const raw = await answer('/old-page', { 'accept-language': 'en' });
    expect(raw.headers['cache-control']).toBe('public, max-age=3600');
    expect(raw.headers['vary']).toBe('X-Sales-Channel');
    state.map = mapOf([
      rule('/old-page', { target: { kind: 'path', path: '/new-page' } }),
      rule('/other', { languageCode: 'en-US' }),
    ]);
    const mixed = await answer('/old-page', { 'accept-language': 'en' });
    expect(mixed.status).toBe(301);
    expect(mixed.headers['cache-control']).toBe('private, no-store');
    expect(mixed.headers['vary']).toBe('Accept-Language, Cookie');
  });

  it('a permanent rule on an address that needs no language choice varies on the sales channel header', async () => {
    state.map = mapOf([rule('/en/old', { target: { kind: 'path', path: '/en/new' } })]);
    const got = await answer('/en/old');
    expect(got.status).toBe(301);
    expect(got.headers['cache-control']).toBe('public, max-age=3600');
    expect(got.headers['vary']).toBe('X-Sales-Channel');
    state.map = mapOf([rule('/img/old.jpg', { target: { kind: 'path', path: '/img/new.jpg' } })]);
    const file = await answer('/img/old.jpg');
    expect(file.headers['cache-control']).toBe('public, max-age=3600');
    expect(file.headers['vary']).toBe('X-Sales-Channel');
  });

  it('a 410 rule rewrites to /gone with 410, noindex and the internal header', async () => {
    state.map = mapOf([rule('/discontinued', { status: 410, target: { kind: 'none' } })]);
    const got = await answer('/discontinued', { 'x-endora-gone': '0' });
    expect(got.status).toBe(410);
    expect(got.rewrite).toBe('/gone');
    expect(got.headers['x-robots-tag']).toBe('noindex');
    expect(got.forwarded?.['x-endora-gone']).toBe('1');
  });

  it('a 410 keeps the channel’s nofollow beside its own noindex', async () => {
    state.policy = { kind: 'value', value: { index: true, follow: false } };
    state.map = mapOf([rule('/discontinued', { status: 410, target: { kind: 'none' } })]);
    expect((await answer('/discontinued')).headers['x-robots-tag']).toBe('noindex, nofollow');
  });

  it('a redirect is answered before the outage gate', async () => {
    state.reachability = 'unreachable';
    state.map = mapOf([rule('/old-page')]);
    const got = await answer('/old-page');
    expect(got.status).toBe(301);
  });

  it('a closed store sends an anonymous visitor to sign-in, as before: its map is empty', async () => {
    state.identity = channel({ anonymousAccess: false });
    state.map = mapOf([]);
    const got = await answer('/en/old-page');
    expect(got.status).toBe(307);
    expect(got.location).toMatch(/^\/en\/login\?/);
  });

  it('an unsafe target in the map gives no redirect (FR-021)', async () => {
    const built = mapOf([rule('/old-page', { target: { kind: 'path', path: '/new' } })]);
    state.map = { ...built, targets: ['//evil.example/x'] };
    const got = await answer('/old-page');
    expect(got.location).not.toContain('evil.example');
    expect(vi.mocked(recordRedirectHit)).not.toHaveBeenCalled();
    state.map = { ...built, targets: ['https://evil.example/x'] };
    expect((await answer('/old-page')).location).not.toContain('evil.example');
  });

  it.each(['/..//other.example/x', '/.//other.example', '/%2e%2e//other.example', '/a/..//other.example'])(
    'a path target with a dot segment gives no redirect: %s',
    async (path) => {
      state.map = mapOf([rule('/en/old-page', { target: { kind: 'path', path } })]);
      const got = await answer('/en/old-page');
      expect(got.location).toBeNull();
      expect(got.status).toBe(200);
      expect(vi.mocked(recordRedirectHit)).not.toHaveBeenCalled();
    },
  );

  it.each([
    '/..//other.example/x',
    '/.//other.example',
    '/%2e%2e//other.example',
    '/a/..//other.example',
    '//other.example/x',
    'http://shop.test//other.example/x',
    'http://shop.test/..//other.example/x',
  ])(
    'a location that resolves to a path starting with // is no rule answer, whatever the matcher said: %s',
    async (location) => {
      state.map = mapOf([rule('/old-page')]);
      state.decision = { kind: 'redirect', ruleId: 'rule-forced', status: 301, location };
      const got = await answer('/en/old-page');
      expect(got.location).toBeNull();
      expect(got.status).toBe(200);
      expect(vi.mocked(recordRedirectHit)).not.toHaveBeenCalled();
      // A file address falls through the same way.
      const file = await answer('/img/old.jpg');
      expect(file.location).toBeNull();
      expect(file.status).toBe(200);
    },
  );

  it('a protected path is never redirected', async () => {
    state.map = mapOf([rule('/robots.txt'), rule('/api/x'), rule('/gone'), rule('/service-unavailable')]);
    for (const path of ['/robots.txt', '/api/x', '/gone', '/service-unavailable']) {
      expect((await answer(path)).location, path).not.toBe('/new');
    }
    expect(vi.mocked(recordRedirectHit)).not.toHaveBeenCalled();
  });

  it('counts a hit for every redirect and gone answered, and for nothing else', async () => {
    state.map = mapOf([
      rule('/a', { id: 'rule-a' }),
      rule('/b', { id: 'rule-b', status: 410, target: { kind: 'none' } }),
    ]);
    await answer('/a');
    await answer('/b');
    await answer('/c');
    expect(vi.mocked(recordRedirectHit).mock.calls).toEqual([
      [undefined, 'rule-a'],
      [undefined, 'rule-b'],
    ]);
  });

  it('names the request channel to the reader and the counter', async () => {
    state.map = mapOf([rule('/a', { id: 'rule-a' })]);
    await answer('/a', { 'x-sales-channel': 'pl_retail' });
    expect(vi.mocked(readRedirectMap)).toHaveBeenCalledWith('pl_retail');
    expect(vi.mocked(recordRedirectHit)).toHaveBeenCalledWith('pl_retail', 'rule-a');
  });
});

/**
 * An automatic rule is taken back by the system itself, the moment a page returns to its former
 * address: a browser must not keep it, and a copy of the map read before that moment must not answer.
 */
describe('automatic rules', () => {
  const automatic = rule('/c/drills', { languageCode: 'en-US', status: 308, automatic: true, target: { kind: 'path', path: '/c/drills-new' } });

  it('are answered as a permanent redirect no cache keeps', async () => {
    state.map = mapOf([automatic]);
    const got = await answer('/en/c/drills');
    expect(got).toMatchObject({ status: 308, location: '/en/c/drills-new' });
    expect(got.headers['cache-control']).toBe('private, no-store');
  });

  it('do not answer once the page is back at the address: the map is checked first', async () => {
    state.map = mapOf([automatic]);
    state.recent = mapOf([]);
    const got = await answer('/en/c/drills', { 'x-sales-channel': 'b2b' });
    expect(got.status).toBe(200);
    expect(got.location).toBeNull();
    expect(readRecentRedirectMap).toHaveBeenCalledWith('b2b');
    expect(recordRedirectHit).not.toHaveBeenCalled();
  });

  it('give way to what the recent map says of the address', async () => {
    state.map = mapOf([automatic]);
    state.recent = mapOf([rule('/c/drills', { languageCode: 'en-US', target: { kind: 'path', path: '/c/tools' } })]);
    const got = await answer('/en/c/drills');
    expect(got).toMatchObject({ status: 301, location: '/en/c/tools' });
    expect(got.headers['cache-control']).toBe('public, max-age=3600');
  });

  it('are the only rules checked: an operator’s rule, and an address no rule matches, ask nothing more', async () => {
    state.map = mapOf([automatic, rule('/en/old')]);
    await answer('/en/old');
    await answer('/en/c/other');
    expect(readRecentRedirectMap).not.toHaveBeenCalled();
  });
});

/**
 * A product keeps its former URL keys itself (`catalog`'s `product_url_redirects`), as a blog entry does, so they are
 * not rules of the public map: the product page answers them, after the language redirect. An
 * address without a language prefix — the `x-default` a page and the sitemap published — would then
 * take two hops, the first a temporary one. The middleware asks the product resolve in the language
 * the visitor is about to be sent to, and answers its permanent redirect itself: one 308.
 */
describe('a former key without a language prefix', () => {
  const resolveCalls: Array<{ url: string; headers: Record<string, string> }> = [];
  let resolveAnswer: (key: string) => Response | Promise<Response>;

  const redirectTo = (path: string, permanent = true) =>
    Response.json({ data: { kind: 'redirect', key: path.split('/').at(-1), languageCode: 'pl-PL', path, permanent } });

  // The middleware's own question remembers a "no" for a minute and rests after a failure: each
  // case, and each answer of the case that has several, is asked a day after the last.
  let clock = Date.now();
  const nextDay = () => vi.setSystemTime((clock += 86_400_000));

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    nextDay();
    resolveCalls.length = 0;
    resolveAnswer = () => Response.json({ error: { code: 'PRODUCT_NOT_FOUND' } }, { status: 404 });
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        resolveCalls.push({ url, headers: Object.fromEntries(new Headers(init?.headers).entries()) });
        const match = /\/api\/v1\/catalog\/products\/resolve\/([^/?]+)$/.exec(url);
        if (match === null) throw new Error(`unexpected backend call ${url}`);
        return resolveAnswer(decodeURIComponent(match[1]!));
      }),
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('a former key: one permanent hop to the product’s address in the chosen language', async () => {
    resolveAnswer = (key) => (key === 'demo-bolts-0001' ? redirectTo('/pl/p/sruba-0001-nowa') : Response.json({}, { status: 404 }));
    const got = await answer('/p/demo-bolts-0001', { 'accept-language': 'pl', 'x-sales-channel': 'pl_retail' });
    expect(got.status).toBe(308);
    expect(got.location).toBe('/pl/p/sruba-0001-nowa');
    // The language was the visitor's choice, as for the language redirect itself.
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(got.headers['vary']).toBe('Accept-Language, Cookie');
    expect(resolveCalls).toHaveLength(1);
    expect(resolveCalls[0]!.url).toBe('http://api.test/api/v1/catalog/products/resolve/demo-bolts-0001');
    expect(resolveCalls[0]!.headers['accept-language']).toBe('pl-PL');
    expect(resolveCalls[0]!.headers['x-sales-channel']).toBe('pl_retail');
  });

  it('asks in the language the visitor would be sent to', async () => {
    resolveAnswer = () => redirectTo('/en/p/bolt-0001-new');
    const got = await answer('/p/demo-bolts-0001', { cookie: 'lang=en' });
    expect(got).toMatchObject({ status: 308, location: '/en/p/bolt-0001-new' });
    expect(resolveCalls[0]!.headers['accept-language']).toBe('en-US');
    // No proxy named the channel: the one the middleware resolved is asked about.
    expect(resolveCalls[0]!.headers['x-sales-channel']).toBe('b2b');
  });

  it('asks about the key as the product page would: decoded, then encoded once', async () => {
    resolveAnswer = (key) => (key === 'demo-bolts' ? redirectTo('/pl/p/sruba') : Response.json({}, { status: 404 }));
    const got = await answer('/p/%64emo-bolts', { 'accept-language': 'pl' });
    expect(got).toMatchObject({ status: 308, location: '/pl/p/sruba' });
    expect(resolveCalls[0]!.url).toBe('http://api.test/api/v1/catalog/products/resolve/demo-bolts');
    resolveCalls.length = 0;
    // No key at all, or none a product can have: the language redirect, without a question.
    expect((await answer('/p/%E0%A4%A', { 'accept-language': 'pl' })).status).toBe(307);
    expect((await answer('/p/%C5%BC%C3%B3%C5%82w', { 'accept-language': 'pl' })).status).toBe(307);
    expect(resolveCalls).toHaveLength(0);
  });

  /** A blog address carries the operator's prefix of the language; the entry's former key is asked about in it. */
  it('a blog entry’s former key: one permanent hop, also when the prefix is another one now', async () => {
    state.blog = { defaultPrefix: 'blog', prefixes: { 'en-US': 'news' }, formerPrefixes: [] };
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      resolveCalls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return redirectTo('/en/news/new-post');
    }));
    for (const path of ['/news/old-post', '/blog/old-post']) {
      const got = await answer(path, { cookie: 'lang=en; b2b_session=abc', 'x-forwarded-for': '203.0.113.7' });
      expect(got, path).toMatchObject({ status: 308, location: '/en/news/new-post' });
      expect(got.headers['cache-control']).toBe('private, no-store');
      expect(got.headers['vary']).toBe('Accept-Language, Cookie');
    }
    expect(resolveCalls.map((call) => call.url)).toEqual(Array(2).fill('http://api.test/api/v1/blog/resolve/old-post'));
    expect(resolveCalls[0]!.headers).toMatchObject({
      'accept-language': 'en-US',
      'x-sales-channel': 'b2b',
      cookie: 'b2b_session=abc',
      'x-forwarded-for': '203.0.113.7',
    });
    // An address that renders asks nothing.
    resolveCalls.length = 0;
    expect((await answer('/en/news/old-post')).status).toBe(200);
    expect(resolveCalls).toHaveLength(0);
  });

  it('a live blog entry keeps the language redirect', async () => {
    state.blog = { defaultPrefix: 'blog', prefixes: {}, formerPrefixes: [] };
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { kind: 'entry' } })));
    expect(await answer('/blog/post', { 'accept-language': 'pl' })).toMatchObject({ status: 307, location: '/pl/blog/post' });
  });

  /** Issue #3043 — a category's Global key, or its key of another language, asked for without a prefix. */
  it.each([
    ['a key replaced in the language', true, 308],
    ['the key of another language', false, 307],
  ])('a category, by %s: one hop, its filters kept', async (_label, permanent, status) => {
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
      resolveCalls.push({ url: String(input), headers: Object.fromEntries(new Headers(init?.headers).entries()) });
      return redirectTo('/pl/c/wkrety', permanent);
    }));
    const got = await answer('/c/screws?sort=price&attr.size=M8', { 'accept-language': 'pl', 'x-sales-channel': 'pl_retail' });
    expect(got).toMatchObject({ status, location: '/pl/c/wkrety?sort=price&attr.size=M8' });
    expect(got.headers['cache-control']).toBe('private, no-store');
    expect(got.headers['vary']).toBe('Accept-Language, Cookie');
    expect(resolveCalls.map((call) => call.url)).toEqual(['http://api.test/api/v1/catalog/categories/resolve/screws']);
    expect(resolveCalls[0]!.headers).toMatchObject({ 'accept-language': 'pl-PL', 'x-sales-channel': 'pl_retail' });
  });

  it('a category’s key in effect keeps the language redirect, and a prefixed address asks nothing', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { kind: 'category', categoryId: 'c-1', key: 'wkrety' } })));
    expect(await answer('/c/wkrety?page=2', { 'accept-language': 'pl' })).toMatchObject({ status: 307, location: '/pl/c/wkrety?page=2' });
    vi.mocked(fetch).mockClear();
    expect((await answer('/pl/c/screws')).status).toBe(200);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks as the signed-in buyer, whose product may be one an anonymous visitor cannot open', async () => {
    resolveAnswer = () => redirectTo('/pl/p/new');
    await answer('/p/old', { cookie: 'b2b_session=abc', 'x-forwarded-for': '203.0.113.7' });
    expect(resolveCalls[0]!.headers['cookie']).toBe('b2b_session=abc');
    expect(resolveCalls[0]!.headers['x-forwarded-for']).toBe('203.0.113.7');
  });

  it('a live product, a temporary answer, an unknown key and a failing backend keep the language redirect', async () => {
    const answers: Array<() => Response | Promise<Response>> = [
      () => Response.json({ data: { kind: 'product', productId: 'p-1', key: 'old' } }),
      () => redirectTo('/pl/p/other-language-key', false),
      () => Response.json({ error: { code: 'PRODUCT_NOT_FOUND' } }, { status: 404 }),
      () => new Response('down', { status: 502 }),
      () => Promise.reject(new TypeError('fetch failed')),
      () => redirectTo('//evil.example/p/x'),
      () => redirectTo('/pl/c/not-a-product'),
    ];
    for (const [index, next] of answers.entries()) {
      nextDay();
      resolveAnswer = next;
      const got = await answer('/p/old', { 'accept-language': 'pl' });
      expect(got.status, String(index)).toBe(307);
      expect(got.location, String(index)).toBe('/pl/p/old');
    }
  });

  it('a rule of the public map still answers first, without asking the product resolve', async () => {
    state.map = mapOf([rule('/p/old', { languageCode: 'pl-PL', status: 308, target: { kind: 'path', path: '/p/from-rule' } })]);
    const got = await answer('/p/old', { 'accept-language': 'pl' });
    expect(got).toMatchObject({ status: 308, location: '/pl/p/from-rule' });
    expect(resolveCalls).toHaveLength(0);
  });

  describe('every other language redirect to a product address asks too', () => {
    const PREFIX_OFF = {
      prefixDefaultLanguage: false,
      urlLanguages: PL_EN.map((language) => ({ ...language, prefixed: !language.isDefault })),
    };

    it('the default language’s own prefix on a channel that does not use it: a former key', async () => {
      state.identity = channel(PREFIX_OFF);
      resolveAnswer = () => redirectTo('/p/new');
      expect(await answer('/pl/p/old')).toMatchObject({ status: 308, location: '/p/new' });
      expect(resolveCalls[0]!.headers['accept-language']).toBe('pl-PL');
    });

    it('there, a live key still gets the redirect that removes the prefix, query kept', async () => {
      state.identity = channel(PREFIX_OFF);
      resolveAnswer = () => Response.json({ data: { kind: 'product', productId: 'p-1', key: 'drill' } });
      const got = await answer('/pl/p/drill?utm_source=x');
      expect(got).toMatchObject({ status: 308, location: '/p/drill?utm_source=x' });
      expect(got.headers['cache-control']).toBe('private, no-store');
    });

    it('there, an address that renders asks nothing', async () => {
      state.identity = channel(PREFIX_OFF);
      expect((await answer('/p/old')).status).toBe(200);
      expect(resolveCalls).toHaveLength(0);
    });

    it.each([
      ['a prefix in upper case', '/PL/p/old', {}, 'pl-PL'],
      ['a language named in the query', '/p/old?lang=en', PREFIX_OFF, 'en-US'],
      ['a split alias', '/x/p/old', { urlLanguageAliases: [{ alias: 'x', languageCodes: ['en-US'] }] }, 'en-US'],
    ])('%s', async (_label, path, extra, language) => {
      state.identity = channel(extra);
      resolveAnswer = () => redirectTo('/en/p/new');
      expect(await answer(path)).toMatchObject({ status: 308, location: '/en/p/new' });
      expect(resolveCalls[0]!.headers['accept-language']).toBe(language);
    });
  });

  it('asks nothing for an address that renders, or for one that is not a product page', async () => {
    resolveAnswer = () => redirectTo('/pl/p/new');
    expect((await answer('/pl/p/old')).status).toBe(200);
    expect((await answer('/o-nas', { 'accept-language': 'pl' })).status).toBe(307);
    expect((await answer('/p/a/b', { 'accept-language': 'pl' })).status).toBe(307);
    expect(resolveCalls).toHaveLength(0);
  });

  it('a trailing slash is still removed first, as before', async () => {
    resolveAnswer = () => redirectTo('/pl/p/new');
    const got = await answer('/p/old/');
    expect(got).toMatchObject({ status: 308, location: '/p/old' });
    expect(resolveCalls).toHaveLength(0);
  });

  it('a closed store still sends an anonymous visitor to sign in first', async () => {
    state.identity = channel({ anonymousAccess: false });
    resolveAnswer = () => redirectTo('/pl/p/new');
    const got = await answer('/p/old', { 'accept-language': 'pl' });
    expect(got.status).toBe(307);
    expect(got.location).toMatch(/^\/pl\/login\?/);
    expect(resolveCalls).toHaveLength(0);
  });
});

describe('internal request headers (review items 9, 13)', () => {
  const CLIENT = { 'x-endora-gone': '1', 'x-endora-not-found-log': '1' };

  it('are removed from every document request', async () => {
    for (const map of [null, mapOf([]), mapOf([rule('/a')])]) {
      state.map = map;
      const got = await answer('/en/some-page', CLIENT);
      expect(got.forwarded?.['x-endora-gone']).toBeUndefined();
      expect(got.forwarded?.['x-endora-not-found-log']).toBeUndefined();
    }
  });

  it('are removed from every file request', async () => {
    state.map = mapOf([rule('/a')], { notFoundLog: true });
    const got = await answer('/img/a.png', CLIENT);
    expect(got.forwarded?.['x-endora-gone']).toBeUndefined();
    expect(got.forwarded?.['x-endora-not-found-log']).toBeUndefined();
  });

  it('x-endora-not-found-log is stamped when the map says so, and only then', async () => {
    state.map = mapOf([rule('/a')], { notFoundLog: true });
    expect((await answer('/en/missing')).forwarded?.['x-endora-not-found-log']).toBe('1');
    state.map = mapOf([], { notFoundLog: true });
    expect((await answer('/en/missing')).forwarded?.['x-endora-not-found-log']).toBe('1');
    state.map = mapOf([rule('/a')], { notFoundLog: false });
    expect((await answer('/en/missing')).forwarded?.['x-endora-not-found-log']).toBeUndefined();
    state.map = null;
    expect((await answer('/en/missing', CLIENT)).forwarded?.['x-endora-not-found-log']).toBeUndefined();
  });
});

describe('the telemetry flush (T093)', () => {
  const event = { waitUntil: vi.fn() } as unknown as NextFetchEvent;

  it('hands the request event to the flush on every request, files and documents alike', async () => {
    state.map = mapOf([rule('/a', { id: 'rule-a' })]);
    await middleware(request('/a'), event);
    await middleware(request('/en/some-page'), event);
    await middleware(request('/img/a.png'), event);
    expect(vi.mocked(scheduleTelemetryFlush).mock.calls).toEqual([[event], [event], [event]]);
  });

  it('hands it on with no map too: what is due is the flush\'s to decide', async () => {
    await middleware(request('/en/some-page'), event);
    expect(vi.mocked(scheduleTelemetryFlush)).toHaveBeenCalledWith(event);
  });
});
