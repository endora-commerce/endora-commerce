import { createHash } from 'node:crypto';
import { cookies, headers } from 'next/headers';
import { notFound, permanentRedirect, redirect } from 'next/navigation';
import { after } from 'next/server';
import {
  httpsTargetHost,
  joinSegments,
  normalizeRequestPath,
  pathHasDotSegment,
} from '@endora-commerce/contracts/url-redirect-matcher';
import { backendBaseUrl } from '../env.mjs';
import { SALES_CHANNEL_REQUEST_HEADER, channelHeaders } from '../channel/channel-header';
import { LANGUAGE_PREFIX_REQUEST_HEADER, LANGUAGE_REQUEST_HEADER } from '../i18n/locale-path';
import { reportNotFound } from './telemetry';

/**
 * The not-found branch's question about URL redirect rules only some visitors may follow
 * (`specs/213-url-redirects/contracts/storefront-map.md` §7.1; research R-20; ruling OQ-6 as
 * amended, ruling R3).
 *
 * The public map the middleware applies holds only rules whose outcome anyone may see. Every other
 * rule — a target only some buyers may open, and on a channel closed to anonymous visitors every
 * rule — stays on the backend and is asked about here, by a route that is about to answer 404:
 *
 * 1. **No signed-in session ⇒ the plain 404, and no call.** The backend's answer to an anonymous
 *    caller is `none` by construction.
 * 2. **Negative cache.** A `none` (or `gone`, which is the plain 404 here too) is remembered for
 *    {@link LAZY_NEGATIVE_TTL_MS} per channel, normalised address with its query, and visitor —
 *    the session's hash for a signed-in visitor. An anonymous visitor is never asked about, so a
 *    signed-in visitor's answer is never shared with anyone else. A redirect is never remembered;
 *    nor is an error or a timeout.
 * 3. **One call**, {@link LAZY_RESOLVE_TIMEOUT_MS} at most, forwarding the session cookie and the
 *    visitor's `x-forwarded-for` as received, so the backend's limiter keys on the visitor rather
 *    than on this server (`storefront/lib/api/forms.ts` is the precedent).
 * 4. **The answer**: a `301`/`308` rule is `permanentRedirect` (a real `308`), a `302`/`307` rule
 *    `redirect` (a real `307`) — a route component cannot answer 301 or 302, and a lazy answer never
 *    reaches an anonymous crawler. Everything else is the plain 404.
 *
 * The four document routes that can end in a 404 call {@link notFoundOrRedirect} instead of
 * `notFound()`; `test/redirects/lazy-resolve.test.ts` holds the list.
 */

/** The backend route the lazy set is asked through. */
export const LAZY_RESOLVE_PATH = '/api/v1/storefront/url-redirects/resolve';

/** How long one call is given (§7.1 step 3). */
export const LAZY_RESOLVE_TIMEOUT_MS = 1_500;

/** How long a negative answer is remembered (ruling R3). */
export const LAZY_NEGATIVE_TTL_MS = 60_000;

/** How many negative answers are remembered at once. */
export const LAZY_NEGATIVE_CACHE_MAX = 5_000;

/** The session cookie a signed-in customer's requests carry (`lib/session.ts`). */
const SESSION_COOKIE = 'b2b_session';

export interface LazyRequest {
  /** The request's sales channel, as the middleware stamped it; `undefined` = the backend's default. */
  readonly channelCode: string | undefined;
  /** The path as the visitor sent it, language prefix included. */
  readonly path: string;
  /** `'?a=b'` or `''`. */
  readonly search: string;
  /** The middleware's locale parse; the prefix as a path prefix (`/en`, or `''`). */
  readonly language: { readonly code: string; readonly logicalPath: string; readonly prefix: string } | null;
  /** The visitor's session cookie value, or `null` for an anonymous visitor. */
  readonly sessionCookie: string | null;
  /** The visitor's `x-forwarded-for` exactly as it reached this server, or `null`. */
  readonly forwardedFor: string | null;
}

export type LazyOutcome =
  | { readonly kind: 'redirect'; readonly status: 307 | 308; readonly location: string }
  | { readonly kind: 'not-found' };

export interface LazyResolverDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly now: () => number;
  readonly baseUrl: () => string;
}

export interface LazyResolver {
  resolve(request: LazyRequest): Promise<LazyOutcome>;
  /** How many negative answers are held. For tests. */
  cacheSize(): number;
}

const NOT_FOUND: LazyOutcome = { kind: 'not-found' };

/**
 * A location the helper may send a visitor to: a root-relative path the matcher would send
 * (`httpsTargetHost` — not `//…` or `/\…`, no `.` or `..` segment), or an `https://` address with
 * no such segment. The backend has already checked it against the channel's hosts
 * (`validateTarget`); this is the second door. Either way the path, resolved as a browser resolves
 * it, must not start with `//`, which names another site.
 */
function safeLocation(location: unknown): location is string {
  if (typeof location !== 'string' || location.length === 0 || location.length > 4096) return false;
  if (location.startsWith('/')) {
    return httpsTargetHost(location, []) === null && !new URL(location, 'https://storefront.invalid').pathname.startsWith('//');
  }
  if (pathHasDotSegment(location)) return false;
  try {
    const url = new URL(location);
    return url.protocol === 'https:' && !url.pathname.startsWith('//');
  } catch {
    return false;
  }
}

/** The redirect in a `200` body, `none` for any other well-formed answer, `null` when unreadable. */
function outcomeOf(body: unknown): LazyOutcome | 'negative' | null {
  if (typeof body !== 'object' || body === null) return null;
  const { kind, status, location } = body as { kind?: unknown; status?: unknown; location?: unknown };
  if (kind === 'none' || kind === 'gone') return 'negative';
  if (kind !== 'redirect' || !safeLocation(location)) return null;
  if (status === 301 || status === 308) return { kind: 'redirect', status: 308, location };
  if (status === 302 || status === 307) return { kind: 'redirect', status: 307, location };
  return null;
}

function normalisedAddress(path: string, search: string): string {
  const normalised = normalizeRequestPath(path, { caseSensitive: true });
  return `${normalised === null ? path : joinSegments(normalised.preserved)}${search}`;
}

export function createLazyResolver(deps: LazyResolverDeps): LazyResolver {
  /** Key → when the negative answer stops counting. Insertion order is age order. */
  const negatives = new Map<string, number>();

  function remember(key: string): void {
    negatives.delete(key);
    while (negatives.size >= LAZY_NEGATIVE_CACHE_MAX) {
      const oldest = negatives.keys().next().value;
      if (oldest === undefined) break;
      negatives.delete(oldest);
    }
    negatives.set(key, deps.now() + LAZY_NEGATIVE_TTL_MS);
  }

  function remembered(key: string): boolean {
    const until = negatives.get(key);
    if (until === undefined) return false;
    if (deps.now() < until) return true;
    negatives.delete(key);
    return false;
  }

  return {
    cacheSize: () => negatives.size,

    async resolve(request) {
      if (request.sessionCookie === null || request.sessionCookie === '') return NOT_FOUND;
      const visitorKey = createHash('sha256').update(request.sessionCookie).digest('hex');
      const key = [
        request.channelCode === undefined ? 'default' : `code:${request.channelCode}`,
        normalisedAddress(request.path, request.search),
        visitorKey,
      ].join('\u0000');
      if (remembered(key)) return NOT_FOUND;

      let response: Response;
      try {
        response = await deps.fetch(`${deps.baseUrl()}${LAZY_RESOLVE_PATH}`, {
          method: 'POST',
          headers: {
            accept: 'application/json',
            'content-type': 'application/json',
            cookie: `${SESSION_COOKIE}=${request.sessionCookie}`,
            ...channelHeaders(request.channelCode),
            ...(request.forwardedFor ? { 'x-forwarded-for': request.forwardedFor } : {}),
          },
          body: JSON.stringify({ path: request.path, search: request.search, language: request.language }),
          cache: 'no-store',
          signal: AbortSignal.timeout(LAZY_RESOLVE_TIMEOUT_MS),
        });
      } catch {
        return NOT_FOUND;
      }
      if (response.status !== 200) return NOT_FOUND;
      let body: unknown;
      try {
        body = await response.json();
      } catch {
        return NOT_FOUND;
      }
      const outcome = outcomeOf(body);
      if (outcome === 'negative') {
        remember(key);
        return NOT_FOUND;
      }
      return outcome ?? NOT_FOUND;
    },
  };
}

const resolver = createLazyResolver({
  fetch: (input, init) => fetch(input, init),
  now: () => Date.now(),
  baseUrl: backendBaseUrl,
});

/**
 * In place of `notFound()` in a document route: redirect when a rule only this visitor may follow
 * answers the address, otherwise the plain 404, reported to the channel's not-found log. Never
 * returns.
 *
 * `onlyPageNumber`: the address holds a list and only its `page` does not exist. The log keeps no
 * query, so it would list a page that exists: such a 404 is not reported (issue #3262).
 *
 * The address is the one the visitor sent, rebuilt from what the middleware handed the render:
 * the language prefix and the logical path (`x-pathname`), and the query (`x-search`).
 */
export async function notFoundOrRedirect(cause: { readonly onlyPageNumber?: boolean } = {}): Promise<never> {
  const requestHeaders = await headers();
  const jar = await cookies();
  const logicalPath = requestHeaders.get('x-pathname') ?? '/';
  const languageCode = requestHeaders.get(LANGUAGE_REQUEST_HEADER);
  const prefix = requestHeaders.get(LANGUAGE_PREFIX_REQUEST_HEADER) ?? '';
  const pathPrefix = prefix === '' ? '' : `/${prefix}`;
  const outcome = await resolver.resolve({
    channelCode: requestHeaders.get(SALES_CHANNEL_REQUEST_HEADER) || undefined,
    path: languageCode === null ? logicalPath : `${pathPrefix}${logicalPath === '/' && pathPrefix !== '' ? '' : logicalPath}`,
    search: requestHeaders.get('x-search') ?? '',
    language: languageCode === null ? null : { code: languageCode, logicalPath, prefix: pathPrefix },
    sessionCookie: jar.get(SESSION_COOKIE)?.value ?? null,
    forwardedFor: requestHeaders.get('x-forwarded-for'),
  });
  if (outcome.kind === 'redirect') {
    if (outcome.status === 308) permanentRedirect(outcome.location);
    redirect(outcome.location);
  }
  if (cause.onlyPageNumber !== true) reportNotFound(requestHeaders, after);
  notFound();
}
