import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import type { RobotsPolicyRead } from '../../lib/seo/crawler-policy';
import type { ChannelIdentityRead } from '../../lib/channel/channel-identity';
import { ORIGIN, channel, mapOf, nextTrailingSlashAnswer, request, wire, type Wire } from './middleware-wire';

/**
 * `specs/213-url-redirects/` T049 — SC-007: with URL redirects off, and with it **on and no rule
 * defined** (ruling OQ-3), the storefront answers a fixed list of 200 addresses exactly as the
 * storefront built before this feature did: the same status, `Location`, response headers, body,
 * rewrite, and the same request headers handed to the render.
 *
 * **What "before this feature" is.** `fixtures/off-state-identity.json`, recorded by this file with
 * `RECORD_OFF_STATE_IDENTITY=1` in a checkout of `origin/integration/213-url-redirects` at
 * `186c7240a2` (PR-4 merged, PR-3 not), where `next.config.js` had no `skipTrailingSlashRedirect`
 * and the middleware no redirect step. Each address is answered as Next's router answers it:
 * the configuration's redirects first — with Next's internal trailing-slash redirect `/:path+/` →
 * `/:path+` ahead of them unless `skipTrailingSlashRedirect` is set (`next@15.5.29`,
 * `dist/lib/load-custom-routes.js`), matched strictly as Next builds them — and the middleware for
 * everything else, its response turned into what reaches the wire (`middleware-wire.ts`). The same
 * routine runs here, so the comparison is between two trees and not between two descriptions. A
 * running pair of builds is compared by T056.
 *
 * Recorded answers were changed by hand since: the `301` from a former or fixed blog prefix is no
 * longer kept by a cache (`private, no-store`), whatever this module's state; and the language `308`s
 * likewise, since a kept one looped once the default language's prefix was switched on (issue #3050).
 * A page rendered without a session on an open channel carries `x-storefront-anonymous-page`, which
 * tells the service worker that it may be kept for offline use, and names its language prefix.
 *
 * `/gone` itself is not on the list: `gone` became a reserved, language-neutral segment with this
 * feature (`contracts/storefront-map.md` §6), whatever the module's state, so a CMS page slugged
 * `gone` is no longer served there — the change the upgrade note announces. `/pl/gone` is on it.
 *
 * The two states differ only in what the map route answers: `503 MODULE_DISABLED`, or a `200` with
 * the empty map. Every other backend question has a fixed answer. `x-endora-not-found-log` is the
 * one request header the module may add — only when the map says the channel logs not-found
 * addresses — and is asserted on its own; no response byte depends on it.
 */

const RECORD = process.env['RECORD_OFF_STATE_IDENTITY'] === '1';
const FIXTURE = fileURLToPath(new URL('./fixtures/off-state-identity.json', import.meta.url));
const MAP_PATH = '/api/v1/storefront/url-redirects/map';
const TELEMETRY_PATH = '/api/v1/storefront/url-redirects/telemetry';
/**
 * The product, category and blog resolves the middleware asks before it sends such an address to a
 * language (`lib/redirects/key-hop.ts`). They are those modules' own redirects, which follow `seo` and
 * not this module (the two switches are independent), so they are asked in every state; this backend
 * knows no product, category or blog entry, so every answer stays the recorded one.
 */
const KEY_RESOLVES = ['/api/v1/catalog/products/resolve/', '/api/v1/catalog/categories/resolve/', '/api/v1/blog/resolve/'];
const notThisModules = (path: string) => path !== MAP_PATH && !KEY_RESOLVES.some((route) => path.startsWith(route));
const NOT_FOUND_LOG = 'x-endora-not-found-log';

const state: { identity: ChannelIdentityRead; policy: RobotsPolicyRead } = {
  identity: channel(),
  policy: { kind: 'none' },
};

vi.mock('../../lib/seo/crawler-policy', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/seo/crawler-policy')>()),
  readRobotsPolicy: vi.fn(async () => state.policy),
}));
vi.mock('../../lib/channel/channel-identity', () => ({
  readChannelIdentity: vi.fn(async () => state.identity),
}));
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting: vi.fn(async () => ({ defaultPrefix: 'blog', prefixes: { 'en-US': 'news' }, formerPrefixes: [] })),
}));
vi.mock('../../lib/api/backend-reachability', () => ({
  backendReachability: vi.fn(async () => 'reachable'),
}));

/** The backend, as far as the middleware's own reads reach it: only the map route answers. */
const backend = { map: 'off' as 'off' | 'empty' | 'empty-logging', calls: [] as string[] };
const realFetch = globalThis.fetch;
beforeAll(() => {
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    backend.calls.push(url.pathname);
    if (url.pathname !== MAP_PATH) return new Response('{}', { status: 404 });
    if (backend.map === 'off') {
      return Response.json({ error: { code: 'MODULE_DISABLED', message: 'off' } }, { status: 503 });
    }
    const map = mapOf([], { notFoundLog: backend.map === 'empty-logging' });
    return Response.json({ data: map }, { headers: { etag: `"${map.channelId}.1"` } });
  });
});
afterAll(() => {
  vi.stubGlobal('fetch', realFetch);
});

interface Case {
  readonly key: string;
  readonly path: string;
  readonly headers: Record<string, string>;
  readonly identity: ChannelIdentityRead;
  readonly policy: RobotsPolicyRead;
}

const ADDRESSES = [
  '/', '/pl', '/en', '/pl/p/wiertarka', '/en/p/drill', '/p/wiertarka', '/p/old-key', '/pl/p/old-key',
  '/c/narzedzia', '/pl/c/narzedzia', '/en/c/tools', '/pl/o-nas', '/en/about-us', '/o-nas', '/blog',
  '/pl/blog/post', '/en/news/post', '/en/blog/post', '/cart', '/pl/cart', '/checkout', '/account/orders',
  '/pl/account/orders', '/search?q=drill', '/pl/search?q=x&utm_source=y', '/unknown-page',
  '/pl/unknown/deep/path', '/Old-Page', '/pl/%C5%BC%C3%B3%C5%82w', '/pl/c/x?utm_source=a', '/pl/gone',
  '/service-unavailable', '/robots.txt', '/sitemap.xml', '/llms.txt', '/img/old.jpg', '/brands/acme.svg',
  '/api/x', '/login', '/pl/login?next=%2Fpl',
  // Trailing-slash variants, raw and language-prefixed, files among them, and the `/cms` family.
  '/x/', '/pl/x/', '/en/c/tools/', '/pl/p/wiertarka/?a=1', '/img/old.jpg/', '/.well-known/x/', '/cms/',
  '/cms/x/', '/cms/x/y/', '/a/b/c/',
];

const CONFIGS: { name: string; identity: ChannelIdentityRead; headers: Record<string, string>; policy: RobotsPolicyRead }[] = [
  { name: 'open, default prefixed', identity: channel(), headers: { 'accept-language': 'en' }, policy: { kind: 'none' } },
  {
    name: 'open, default unprefixed, noindex',
    identity: channel({
      prefixDefaultLanguage: false,
      urlLanguages: [
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
        { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
      ],
    }),
    headers: {},
    policy: { kind: 'value', value: { index: false, follow: true } },
  },
  {
    name: 'closed, anonymous, a client header',
    identity: channel({ anonymousAccess: false }),
    headers: { 'x-endora-gone': '1', [NOT_FOUND_LOG]: '1' },
    policy: { kind: 'none' },
  },
  { name: 'identity unknown, signed in', identity: { kind: 'unknown' }, headers: { cookie: 'b2b_session=s1' }, policy: { kind: 'none' } },
];

const CASES: Case[] = CONFIGS.flatMap((config) =>
  ADDRESSES.map((path) => ({
    key: `${config.name} ${path}`,
    path,
    headers: config.headers,
    identity: config.identity,
    policy: config.policy,
  })),
);

type Redirects = { source: string; destination: string; permanent: boolean }[];
type NextConfigShape = { skipTrailingSlashRedirect?: boolean; redirects: () => Promise<Redirects> };

/** The configuration's redirects as Next's router tries them, before the middleware. */
async function configRedirects(config: NextConfigShape): Promise<Redirects> {
  const internal: Redirects = config.skipTrailingSlashRedirect ? [] : [{ source: '/:path+/', destination: '/:path+', permanent: true }];
  return [...internal, ...(await config.redirects())];
}

function configAnswer(redirects: Redirects, path: string): Wire | null {
  const url = new URL(path, ORIGIN);
  for (const entry of redirects) {
    const params = getPathMatch(entry.source, { strict: true, removeUnnamedParams: true })(url.pathname);
    if (params === false) continue;
    const destination =
      entry.destination.replace(/:(\w+)[+*]?/g, (_m, name: string) => {
        const value = (params as Record<string, string | string[] | undefined>)[name];
        return Array.isArray(value) ? value.join('/') : (value ?? '');
      }) || '/';
    return nextTrailingSlashAnswer(`${destination}${url.search}`);
  }
  return null;
}

async function answerAll(): Promise<Record<string, Wire>> {
  vi.resetModules();
  const { middleware } = await import('../../middleware');
  const { default: nextConfig } = await import('../../next.config.js');
  const redirects = await configRedirects(nextConfig as NextConfigShape);
  const answers: Record<string, Wire> = {};
  for (const c of CASES) {
    state.identity = c.identity;
    state.policy = c.policy;
    answers[c.key] = configAnswer(redirects, c.path) ?? wire(await middleware(request(c.path, c.headers)));
  }
  return answers;
}

/**
 * What the not-found page would report behind each answer that goes on to the render, then one
 * flush of this runtime's telemetry, due or not — so "no telemetry" covers the reporter as well as
 * the middleware.
 */
async function reportAndFlush(answers: Record<string, Wire>): Promise<void> {
  const { flushTelemetry, reportNotFound } = await import('../../lib/redirects/telemetry');
  for (const answer of Object.values(answers)) {
    if (answer.forwarded !== null) reportNotFound(new Headers(answer.forwarded), () => undefined);
  }
  await flushTelemetry();
}

/**
 * The two internal request headers (`contracts/storefront-map.md` §4.2) are removed from every
 * request whatever the module's state — before this feature a client's copy was handed on, to a
 * render that read neither — so they are compared on their own, not with the rest.
 */
const INTERNAL = ['x-endora-gone', NOT_FOUND_LOG] as const;
function withoutInternal(answer: Wire): Wire {
  if (answer.forwarded === null) return answer;
  const rest = Object.fromEntries(Object.entries(answer.forwarded).filter(([name]) => !(INTERNAL as readonly string[]).includes(name)));
  return { ...answer, forwarded: rest };
}

describe('SC-007 — the module off, or on with no rule, answers as the storefront before this feature', () => {
  it('holds a fixed list of 200 addresses, trailing-slash variants and the /cms family among them', () => {
    expect(CASES).toHaveLength(200);
    expect(ADDRESSES.filter((path) => new URL(path, ORIGIN).pathname.endsWith('/') && path !== '/').length).toBeGreaterThanOrEqual(10);
  });

  if (RECORD) {
    it('records the answers of this tree', async () => {
      backend.map = 'off';
      writeFileSync(FIXTURE, `${JSON.stringify({ recordedAt: process.env['RECORDED_AT'] ?? null, answers: await answerAll() }, null, 2)}\n`);
    });
    return;
  }

  const recorded = JSON.parse(readFileSync(FIXTURE, 'utf8')) as { recordedAt: string; answers: Record<string, Wire> };

  it('was recorded on the tree before this feature', () => {
    expect(recorded.recordedAt).toMatch(/^186c7240a2/);
    expect(Object.keys(recorded.answers)).toEqual(CASES.map((c) => c.key));
  });

  it('with the module off: every answer identical', async () => {
    backend.map = 'off';
    backend.calls = [];
    const answers = await answerAll();
    for (const c of CASES) {
      expect(withoutInternal(answers[c.key]!), c.key).toEqual(withoutInternal(recorded.answers[c.key]!));
      for (const name of INTERNAL) expect(answers[c.key]!.forwarded?.[name], `${c.key} ${name}`).toBeUndefined();
    }
    // Nothing but the map is asked for: no telemetry is sent, by the middleware or by the
    // not-found page rendered behind any of these answers (ruling 5 on #2750: module off only).
    await reportAndFlush(answers);
    expect(backend.calls.filter(notThisModules)).toEqual([]);
  });

  it('with the module on and an empty map: every answer identical', async () => {
    backend.map = 'empty';
    backend.calls = [];
    const answers = await answerAll();
    for (const c of CASES) {
      expect(withoutInternal(answers[c.key]!), c.key).toEqual(withoutInternal(recorded.answers[c.key]!));
      for (const name of INTERNAL) expect(answers[c.key]!.forwarded?.[name], `${c.key} ${name}`).toBeUndefined();
    }
    // The middleware counts no hit with no rule. Whether the not-found page reports is the map's
    // `notFoundLog` to say (ruling 5 on #2750, OQ-3): this map says no, the next case yes.
    await reportAndFlush(answers);
    expect(backend.calls.filter(notThisModules)).toEqual([]);
  });

  it('with the module on, an empty map and the not-found log on: identical but for that one request header', async () => {
    backend.map = 'empty-logging';
    const answers = await answerAll();
    for (const c of CASES) {
      expect(withoutInternal(answers[c.key]!), c.key).toEqual(withoutInternal(recorded.answers[c.key]!));
      const stamped = answers[c.key]!.forwarded?.[NOT_FOUND_LOG];
      expect(stamped === undefined || stamped === '1', c.key).toBe(true);
    }
    // With the module on and an empty map the not-found log runs (ruling 5 on #2750).
    backend.calls = [];
    await reportAndFlush(answers);
    expect(backend.calls).toContain(TELEMETRY_PATH);
  });
});
