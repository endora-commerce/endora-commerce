import { NextRequest } from 'next/server';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import {
  buildRedirectMap,
  type CompiledRedirectMap,
  type RedirectMapHeader,
  type RedirectRuleDescriptor,
} from '@endora-commerce/contracts/url-redirect-matcher';
import type { ChannelIdentity, ChannelIdentityRead } from '../../lib/channel/channel-identity';

/**
 * Shared by the middleware tests of `specs/213-url-redirects/` (T048, T048b, T049): requests, the
 * fixture channel, rule maps, and **what a middleware response becomes on the wire**.
 *
 * The middleware's `NextResponse` is not what a visitor receives. `next@15.5.29`'s router
 * (`dist/server/lib/router-utils/resolve-routes.js`, `dist/server/lib/router-server.js`) turns a
 * middleware redirect into a relative `Location` when it names this origin, adds
 * `Refresh: 0;url=<location>` to a `308`, writes the location as the body, and keeps the
 * middleware's `x-middleware-*` headers to itself. {@link wire} applies exactly those steps, so a
 * test can compare a middleware answer with what Next's own redirect used to send.
 */

export const ORIGIN = 'http://shop.test';

export function request(path: string, headers: Record<string, string> = {}): NextRequest {
  return new NextRequest(`${ORIGIN}${path}`, { headers });
}

export const PL_EN: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

export function channel(extra: Partial<ChannelIdentity> = {}): ChannelIdentityRead {
  return {
    kind: 'value',
    value: {
      code: 'b2b',
      storefrontOrigin: null,
      anonymousAccess: true,
      prefixDefaultLanguage: true,
      urlLanguages: PL_EN,
      urlLanguageAliases: [],
      ...extra,
    },
  };
}

let sequence = 0;
export function rule(source: string, overrides: Partial<RedirectRuleDescriptor> = {}): RedirectRuleDescriptor {
  sequence += 1;
  return {
    id: `rule-${String(sequence).padStart(4, '0')}`,
    scope: 'channel',
    matchType: 'exact',
    sourcePath: source,
    sourceQuery: [],
    languageCode: null,
    status: 301,
    queryHandling: 'ignore',
    keepRemainder: false,
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, sequence)).toISOString(),
    target: { kind: 'path', path: '/new' },
    ...overrides,
  };
}

export const MAP_HEADER: RedirectMapHeader = {
  channelId: 'channel-b2b',
  revision: 1,
  caseSensitive: false,
  notFoundLog: false,
  allowedHosts: ['shop.test'],
  languages: ['pl-PL', 'en-US'],
};

export function mapOf(rules: readonly RedirectRuleDescriptor[], header: Partial<RedirectMapHeader> = {}): CompiledRedirectMap {
  return buildRedirectMap({ ...MAP_HEADER, ...header }, rules);
}

/** What reaches the visitor, and what reaches the render, from one middleware answer. */
export interface Wire {
  readonly status: number;
  readonly location: string | null;
  /** Response headers the visitor receives (lower-case names, sorted), `Location` aside. */
  readonly headers: Readonly<Record<string, string>>;
  /** The request headers handed to the render, when the request goes on (`next` or rewrite). */
  readonly forwarded: Readonly<Record<string, string>> | null;
  /** Where a rewrite sends the request, relative to the origin. */
  readonly rewrite: string | null;
  /** The body Next writes for a redirect. */
  readonly body: string | null;
}

function relative(value: string): string {
  const url = new URL(value, ORIGIN);
  return url.origin === ORIGIN ? `${url.pathname}${url.search}${url.hash}` : value;
}

export function wire(response: Response): Wire {
  const raw = response.headers;
  const headers: Record<string, string> = {};
  for (const [name, value] of [...raw.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if (name === 'location' || name.startsWith('x-middleware-')) continue;
    headers[name] = value;
  }
  const overridden = raw.get('x-middleware-override-headers');
  const forwarded =
    overridden === null
      ? null
      : Object.fromEntries(
          overridden
            .split(',')
            .filter((name) => name !== '')
            .sort()
            .map((name) => [name, raw.get(`x-middleware-request-${name}`) ?? '']),
        );
  const rewriteTo = raw.get('x-middleware-rewrite');
  const location = raw.get('location');
  const redirect = response.status > 300 && response.status < 400 && location !== null;
  const destination = redirect ? relative(location) : null;
  if (redirect && response.status === 308) headers['refresh'] = `0;url=${destination}`;
  return {
    status: response.status,
    location: destination,
    headers,
    forwarded,
    rewrite: rewriteTo === null ? null : relative(rewriteTo),
    body: destination,
  };
}

/** Next's own trailing-slash redirect, as `next@15.5.29` sent it before the middleware ran. */
export function nextTrailingSlashAnswer(location: string): Wire {
  return {
    status: 308,
    location,
    headers: { refresh: `0;url=${location}` },
    forwarded: null,
    rewrite: null,
    body: location,
  };
}
