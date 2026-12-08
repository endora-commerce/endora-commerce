import type { IncomingHttpHeaders } from 'node:http';
import type { FastifyRequest } from 'fastify';
import { ERROR_CODES } from '@endora-commerce/contracts';

import { HttpError } from './error-envelope.js';

/**
 * Which state-changing, cookie-carrying requests the API answers: those a
 * browser sent from this deployment's own pages.
 *
 * A browser attaches the API host's cookies to a request from any page on the
 * same site — `SameSite=Lax` keeps them off a request from another site, not off
 * one from a sibling host such as `files.example.com`. A JSON body cannot be
 * sent from such a page without the API's CORS consent, but a form or a
 * multipart upload can, and it arrives with the cookies. So every request with
 * an unsafe method that carries cookies, and no other credential, is held to
 * where the browser says it came from:
 *
 *  1. `Sec-Fetch-Site: same-origin` or `none` (the API's own pages, or the user
 *     typing the address) — answered;
 *  2. any other `Sec-Fetch-Site` — answered only when `Origin` is one of the
 *     configured browser origins, the admin's and the storefront's
 *     (`CORS_ALLOWED_ORIGINS`, the list the CORS answer already comes from);
 *  3. no `Sec-Fetch-Site` (an older browser) — answered when `Origin` is one of
 *     those origins or names this host itself;
 *  4. neither header — answered. Every browser sends `Origin` with an unsafe
 *     method, so a request without either is not from a browser page: the
 *     storefront's server forwarding a buyer's session, a CLI, a test.
 *
 * Everything else is refused with 403 `REQUEST_ORIGIN_NOT_ALLOWED` before any
 * route, guard or body parser runs.
 *
 * Not held to it, because the cookies are not what authenticates them:
 *
 *  - a request without a `Cookie` header — an inbound webhook, a payment
 *    provider's notification, anything server-to-server;
 *  - a request with `Authorization: Bearer …` — an API key or a bearer
 *    integration. The auth plugin reads such a request's Bearer token and never
 *    its cookies, and a page on another origin cannot add the header without a
 *    CORS preflight the API refuses.
 *
 * Safe methods (`GET`, `HEAD`, `OPTIONS`) change nothing and are not checked.
 */

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** The English sentence; the error envelope answers in the caller's language. */
const REQUEST_ORIGIN_REFUSAL_MESSAGE =
  'This request was sent from a page outside this deployment and was not processed.';

/**
 * The configured origins in the form a browser sends them — scheme, host and a
 * non-default port, lowercase, no trailing slash — so an operator's
 * `https://Shop.example.com/` still matches. An entry that is not a URL is
 * dropped: it could never equal an `Origin` header.
 */
export function normaliseBrowserOrigins(origins: readonly string[]): ReadonlySet<string> {
  const normalised = new Set<string>();
  for (const entry of origins) {
    const origin = originOf(entry.trim());
    if (origin !== null) normalised.add(origin);
  }
  return normalised;
}

export type RequestOriginVerdict = 'answered' | 'refused';

/** The decision, without Fastify — `method` and the request's raw headers. */
export function judgeRequestOrigin(
  request: { method: string; headers: IncomingHttpHeaders },
  allowedOrigins: ReadonlySet<string>,
): RequestOriginVerdict {
  if (SAFE_METHODS.has(request.method.toUpperCase())) return 'answered';
  const { headers } = request;
  if (!headers.cookie || headers.cookie.trim() === '') return 'answered';
  if (isBearer(headers.authorization)) return 'answered';

  const site = single(headers['sec-fetch-site'])?.toLowerCase();
  const rawOrigin = single(headers.origin);

  if (site === 'same-origin' || site === 'none') return 'answered';
  if (site !== undefined) {
    if (rawOrigin === undefined) return 'refused';
    const origin = originOf(rawOrigin);
    return origin !== null && allowedOrigins.has(origin) ? 'answered' : 'refused';
  }

  if (rawOrigin === undefined) return 'answered';
  const origin = originOf(rawOrigin);
  if (origin === null) return 'refused';
  if (allowedOrigins.has(origin)) return 'answered';
  return namesThisHost(origin, single(headers.host)) ? 'answered' : 'refused';
}

/** The `onRequest` hook `buildServer` installs for every route. */
export function makeRequestOriginHook(
  allowedOrigins: ReadonlySet<string>,
): (request: FastifyRequest) => Promise<void> {
  return async (request) => {
    if (judgeRequestOrigin(request.raw as { method: string; headers: IncomingHttpHeaders }, allowedOrigins) === 'refused') {
      request.log.info(
        { origin: single(request.headers.origin) ?? null, secFetchSite: single(request.headers['sec-fetch-site']) ?? null },
        'state-changing request with cookies from a page outside the configured origins refused',
      );
      throw new HttpError(403, ERROR_CODES.REQUEST_ORIGIN_NOT_ALLOWED, REQUEST_ORIGIN_REFUSAL_MESSAGE);
    }
  };
}

function isBearer(authorization: string | undefined): boolean {
  return authorization !== undefined && /^bearer\s+\S/i.test(authorization);
}

function single(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** `scheme://host[:port]` of an http(s) URL, or `null` — `"null"`, opaque and other schemes included. */
function originOf(value: string): string | null {
  if (value === '' || value === 'null') return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  return url.origin;
}

/** Whether `origin`'s host and port are the ones the request was addressed to. */
function namesThisHost(origin: string, host: string | undefined): boolean {
  if (host === undefined || host === '') return false;
  const fromOrigin = new URL(origin);
  let addressed: URL;
  try {
    addressed = new URL(`${fromOrigin.protocol}//${host}`);
  } catch {
    return false;
  }
  return addressed.host === fromOrigin.host;
}
