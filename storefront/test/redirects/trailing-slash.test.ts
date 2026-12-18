import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import type { RobotsPolicyRead } from '../../lib/seo/crawler-policy';
import type { ReachabilityVerdict } from '../../lib/api/backend-reachability';
import type { ChannelIdentityRead } from '../../lib/channel/channel-identity';
import { NextURL } from 'next/dist/server/web/next-url';
import { ORIGIN, channel, mapOf, nextTrailingSlashAnswer, request, rule, wire } from './middleware-wire';

/**
 * `specs/213-url-redirects/` T048b — the trailing slash in one hop (research R-21; review B4; S2;
 * ruling R1; `contracts/storefront-map.md` §4.0).
 *
 * `next.config.js` sets `skipTrailingSlashRedirect: true`, so a path ending in `/` reaches the
 * middleware. It is parsed and matched **without** the slash — a raw rule on `/x` answers `/x/`,
 * and a language rule on `/c/x` answers `/en/c/x/`, each in one hop. When no rule answers, the
 * middleware sends what Next sent before (`308`, `Location` without the slash, the query kept,
 * `Refresh`, the location as the body, nothing else), immediately after the rule step: still before
 * the outage gate, the closed-store check and the language redirect. It does so with the module
 * off and with no map, because the configuration change is static.
 *
 * Next's own vectors are `TRAILING_SLASH_VECTORS` (`next@15.5.29`); repeated slashes are Next's
 * own normalising `308`, before the middleware (ruling R1), and are asserted against a running
 * build (T056).
 */

const state: {
  reachability: ReachabilityVerdict;
  identity: ChannelIdentityRead;
  policy: RobotsPolicyRead;
  map: CompiledRedirectMap | null;
} = { reachability: 'reachable', identity: channel(), policy: { kind: 'none' }, map: null };

vi.mock('../../lib/seo/crawler-policy', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/seo/crawler-policy')>()),
  readRobotsPolicy: vi.fn(async () => state.policy),
}));
vi.mock('../../lib/channel/channel-identity', () => ({
  readChannelIdentity: vi.fn(async () => state.identity),
}));
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting: vi.fn(async () => null),
}));
vi.mock('../../lib/api/backend-reachability', () => ({
  backendReachability: vi.fn(async () => state.reachability),
}));
vi.mock('../../lib/redirects/redirect-map', () => ({
  readRedirectMap: vi.fn(async () => state.map),
}));

const { middleware } = await import('../../middleware');
const { default: nextConfig } = await import('../../next.config.js');

beforeEach(() => {
  state.reachability = 'reachable';
  state.identity = channel();
  state.policy = { kind: 'none' };
  state.map = null;
});

const answer = async (path: string, headers: Record<string, string> = {}) => wire(await middleware(request(path, headers)));

describe('the configuration', () => {
  it('lets the middleware decide trailing slashes', () => {
    expect((nextConfig as { skipTrailingSlashRedirect?: boolean }).skipTrailingSlashRedirect).toBe(true);
  });

  it('answers the /cms family’s trailing slash before the /cms redirect, as Next did', async () => {
    const redirects = await (nextConfig as { redirects: () => Promise<{ source: string; destination: string; permanent: boolean }[]> }).redirects();
    /** The first hop Next's router answers for `path` from a redirect list (strict matching, as Next builds it). */
    const firstHop = (list: typeof redirects, path: string): string | null => {
      for (const entry of list) {
        const params = getPathMatch(entry.source, { strict: true, removeUnnamedParams: true })(path);
        if (params === false) continue;
        return entry.destination.replace(/:(\w+)[+*]?/g, (_m, name: string) => {
          const value = (params as Record<string, string | string[] | undefined>)[name];
          return Array.isArray(value) ? value.join('/') : (value ?? '');
        }) || '/';
      }
      return null;
    };
    const before = [{ source: '/:path+/', destination: '/:path+', permanent: true }, { source: '/cms/:path*', destination: '/:path*', permanent: true }];
    for (const path of ['/cms/', '/cms/x/', '/cms/x/y/', '/cms', '/cms/x']) {
      expect(firstHop(redirects, path), path).toBe(firstHop(before, path));
    }
    expect(redirects.every((entry) => entry.permanent)).toBe(true);
  });
});

describe('a rule answers the address with its trailing slash in one hop', () => {
  it('a raw rule on /x answers /x/', async () => {
    state.map = mapOf([rule('/x', { target: { kind: 'path', path: '/y' } })]);
    const got = await answer('/x/?a=1');
    expect(got.status).toBe(301);
    expect(got.location).toBe('/y');
  });

  it('a language rule on /c/x answers /en/c/x/', async () => {
    state.map = mapOf([rule('/c/x', { languageCode: 'en-US', target: { kind: 'path', path: '/c/y' } })]);
    const got = await answer('/en/c/x/');
    expect(got.status).toBe(301);
    expect(got.location).toBe('/en/c/y');
  });

  it('a raw rule answers before the outage gate, as any rule does', async () => {
    state.reachability = 'unreachable';
    state.map = mapOf([rule('/x', { target: { kind: 'path', path: '/y' } })]);
    expect((await answer('/x/')).location).toBe('/y');
  });
});

describe('without a rule, the middleware sends Next’s own redirect', () => {
  const CASES: [string, string][] = [
    ['/x/', '/x'],
    ['/x/?q=1&r=%20', '/x?q=1&r=%20'],
    ['/a/b/c/', '/a/b/c'],
    ['/en/x/', '/en/x'],
    ['/pl/c/narzedzia/', '/pl/c/narzedzia'],
    ['/.well-known/x/', '/.well-known/x'],
    ['/img/old.jpg/', '/img/old.jpg'],
    ['/sitemap.xml/', '/sitemap.xml'],
    ['/p/X%C5%BC/', '/p/X%C5%BC'],
  ];

  it.each(CASES)('%s → %s, and nothing else', async (path, location) => {
    expect(await answer(path)).toEqual(nextTrailingSlashAnswer(location));
  });

  it.each(CASES)('%s with the module off and with no map alike', async (path, location) => {
    state.map = null;
    expect(await answer(path)).toEqual(nextTrailingSlashAnswer(location));
    state.map = mapOf([]);
    expect(await answer(path)).toEqual(nextTrailingSlashAnswer(location));
    state.map = mapOf([rule('/unrelated')]);
    expect(await answer(path)).toEqual(nextTrailingSlashAnswer(location));
  });

  it('sends Location as an absolute URL on the request’s origin, which Next’s router turns back into the path', async () => {
    // Measured on the standalone server: Next's middleware adapter
    // (`dist/server/web/adapter.js`) parses a middleware Location with `new NextURL(location)`,
    // which answers `500 Invalid URL` for a bare path. Its router then sends the path whenever
    // the Location names the origin the request arrived on (`getRelativeURL`, see `wire`).
    const response = await middleware(request('/x/?q=1'));
    expect(response.headers.get('location')).toBe(`${ORIGIN}/x?q=1`);
    expect(() => new NextURL(response.headers.get('location') ?? '', {})).not.toThrow();
    state.map = mapOf([rule('/old', { target: { kind: 'path', path: '/new' } })]);
    expect((await middleware(request('/old/'))).headers.get('location')).toBe(`${ORIGIN}/new`);
  });

  it('leaves / alone', async () => {
    const got = await answer('/', { 'accept-language': 'pl' });
    expect(got.status).toBe(307);
    expect(got.location).toBe('/pl');
  });

  it('comes before the outage gate', async () => {
    state.reachability = 'unreachable';
    expect(await answer('/en/x/')).toEqual(nextTrailingSlashAnswer('/en/x'));
  });

  it('comes before the closed-store check', async () => {
    state.identity = channel({ anonymousAccess: false });
    expect(await answer('/en/account/orders/')).toEqual(nextTrailingSlashAnswer('/en/account/orders'));
  });

  it('comes before the language redirect', async () => {
    expect(await answer('/x/', { 'accept-language': 'en' })).toEqual(nextTrailingSlashAnswer('/x'));
  });

  it('carries no robots header, even on a noindex channel — Next’s redirect never reached the middleware', async () => {
    state.policy = { kind: 'value', value: { index: false, follow: false } };
    expect(await answer('/x/')).toEqual(nextTrailingSlashAnswer('/x'));
    expect(await answer('/img/a.png/')).toEqual(nextTrailingSlashAnswer('/img/a.png'));
  });

  it('never answers a protocol-relative location', async () => {
    const got = await answer('/%2F%2Fevil.example/');
    expect(got.location?.startsWith('//')).toBe(false);
  });
});
