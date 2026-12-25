import { backendBaseUrl } from '../env.mjs';
import { channelHeaders } from '../channel/channel-header';

/**
 * The product half of "an old address takes one redirect" (`specs/213-url-redirects/` FR-021).
 *
 * A CMS page or a category that moves leaves an automatic rule in the channel's public redirect map,
 * and the middleware answers it before the language redirect, in the language the visitor is about
 * to be sent to. A **product** keeps its former URL keys itself (`catalog`'s `product_url_redirects`,
 * its address source declares `tracksMoves: false`), so no rule of the map knows them: only the
 * product page answers one, through `GET /api/v1/catalog/products/resolve/:key`. On a channel whose
 * default language carries a prefix, an address without one — the product's `x-default` in its page
 * head and in the sitemap — was sent to a language first (a `307`) and only then to the product's
 * current key (a `308`).
 *
 * So when the middleware is about to send a `/p/<key>` address to a language, it asks the same
 * resolve the page would ask, in that language and as the same visitor, and answers a permanent
 * redirect itself. Everything else — a live key, a temporary answer (a key of another language), no
 * product, an error, a slow backend — leaves the language redirect as it was. The resolve serves a
 * former key only while `seo` is on, so this follows the switch the product's own redirect follows.
 *
 * It is asked before **every** language redirect that lands on a product address, not only for an
 * address without a prefix: also for the default language's own prefix on a channel that does not use
 * it (`/pl/p/<key>`), a prefix in upper case, a split alias and `?lang=`. An address that renders
 * asks nothing.
 *
 * It is the one backend read of the middleware made after the others, so it is kept cheap
 * (issue #3205):
 *
 * - **A key no product can have** ({@link canBeProductKey}) is not asked about.
 * - **An anonymous visitor's "no"** — a live key above all — is remembered for
 *   {@link PRODUCT_KEY_HOP_NEGATIVE_TTL_MS} per channel, language and key. A signed-in buyer is
 *   always asked about: the answer depends on who they are. A redirect is never remembered, as a
 *   former key can be taken again.
 * - **A slow or failing backend** costs a wait of {@link PRODUCT_KEY_HOP_TIMEOUT_MS} at most. After
 *   {@link PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE} failures in a row nobody asks for
 *   {@link PRODUCT_KEY_HOP_BACKOFF_MS} and the language redirect is sent at once; then one question
 *   decides whether the pause goes on. A single failure pauses nobody.
 * - **The visitor's `x-forwarded-for`** goes along as received, so the backend's request limit counts
 *   the visitor and not this server.
 */

/** The resolve the product page asks (`lib/api/catalog.ts` `resolveProductKey`). */
export const PRODUCT_RESOLVE_PATH = '/api/v1/catalog/products/resolve/';

/** How long the middleware waits for it before it sends the language redirect as before. */
export const PRODUCT_KEY_HOP_TIMEOUT_MS = 500;

/** How many timeouts, connection errors or 5xx answers in a row make everybody stop asking. */
export const PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE = 3;

/** How long nobody asks then. */
export const PRODUCT_KEY_HOP_BACKOFF_MS = 5_000;

/** How long an anonymous visitor's "no" is remembered. */
export const PRODUCT_KEY_HOP_NEGATIVE_TTL_MS = 60_000;

/** How many of them are remembered at once. */
export const PRODUCT_KEY_HOP_CACHE_MAX = 5_000;

export interface ProductKeyHopRequest {
  /** The channel the backend is to answer on; `undefined` = its default. */
  readonly channelCode: string | undefined;
  /** The language the visitor is about to be sent to. */
  readonly languageCode: string;
  /** The logical path of that target, without its language prefix. */
  readonly logicalPath: string;
  /** The visitor's session cookie value, or `null`: a product may be open to some buyers only. */
  readonly sessionCookie: string | null;
  /** The visitor's `x-forwarded-for` exactly as it reached this server, or `null`. */
  readonly forwardedFor: string | null;
}

export interface ProductKeyHopDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly baseUrl: () => string;
  readonly now: () => number;
}

/**
 * `/p/<one segment>` under an optional lower-case language prefix (feature 167), optionally with a
 * query — never `//…`, a scheme or a backslash. Every product address the backend builds has this
 * shape; anything else is not followed.
 */
export function isProductPagePath(path: string): boolean {
  return /^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/p\/[^/\\?#]+(\?[^\\#]*)?$/.test(path);
}

/** The key a `/p/<encoded key>` logical path names, or `null`. */
function productKeyOf(logicalPath: string): string | null {
  const match = /^\/p\/([^/]+)$/.exec(logicalPath);
  if (match === null) return null;
  try {
    return decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
}

/**
 * Whether a product can have `key`: the grammar of `productSlugSchema` in
 * `@endora-commerce/contracts/product-url-keys`, in any letter case, as the resolve redirects a key
 * that differs only in that. Repeated here because that module would bring `zod` into the
 * middleware's bundle; `product-key-hop.test.ts` holds the two together.
 */
export function canBeProductKey(key: string): boolean {
  return key.length <= 160 && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(key.normalize('NFC').toLowerCase());
}

/** The path of a permanent redirect in the resolve's body, or `null`. */
function permanentPathOf(body: unknown): string | null {
  if (typeof body !== 'object' || body === null) return null;
  const data = (body as { data?: unknown }).data;
  if (typeof data !== 'object' || data === null) return null;
  const { kind, path, permanent } = data as { kind?: unknown; path?: unknown; permanent?: unknown };
  if (kind !== 'redirect' || permanent !== true || typeof path !== 'string') return null;
  return isProductPagePath(path) ? path : null;
}

/**
 * The product's address when the resolve answers `request`'s key with a permanent redirect, else
 * `null`. Never rejects.
 */
export function createProductKeyHop(deps: ProductKeyHopDeps): (request: ProductKeyHopRequest) => Promise<string | null> {
  /** Question → when its "no" stops counting. Insertion order is age order. */
  const negatives = new Map<string, number>();
  let pausedUntil = 0;
  let failuresInARow = 0;

  function remember(question: string): void {
    negatives.delete(question);
    const oldest = negatives.keys().next().value;
    if (negatives.size >= PRODUCT_KEY_HOP_CACHE_MAX && oldest !== undefined) negatives.delete(oldest);
    negatives.set(question, deps.now() + PRODUCT_KEY_HOP_NEGATIVE_TTL_MS);
  }

  function failed(): null {
    failuresInARow += 1;
    if (failuresInARow >= PRODUCT_KEY_HOP_FAILURES_BEFORE_PAUSE) pausedUntil = deps.now() + PRODUCT_KEY_HOP_BACKOFF_MS;
    return null;
  }

  return async (request) => {
    const key = productKeyOf(request.logicalPath);
    if (key === null || !canBeProductKey(key) || deps.now() < pausedUntil) return null;
    const anonymous = !request.sessionCookie;
    const question = JSON.stringify([request.channelCode ?? null, request.languageCode, key]);
    if (anonymous && deps.now() < (negatives.get(question) ?? 0)) return null;
    try {
      const response = await deps.fetch(`${deps.baseUrl()}${PRODUCT_RESOLVE_PATH}${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'accept-language': request.languageCode,
          ...channelHeaders(request.channelCode),
          ...(request.sessionCookie ? { cookie: `b2b_session=${request.sessionCookie}` } : {}),
          ...(request.forwardedFor ? { 'x-forwarded-for': request.forwardedFor } : {}),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(PRODUCT_KEY_HOP_TIMEOUT_MS),
      });
      if (response.status >= 500) return failed();
      const moved = response.status === 200 ? permanentPathOf(await response.json()) : null;
      failuresInARow = 0;
      if (moved === null && anonymous && [200, 404, 410].includes(response.status)) remember(question);
      return moved;
    } catch {
      return failed();
    }
  };
}

const hop = createProductKeyHop({ fetch: (input, init) => fetch(input, init), baseUrl: backendBaseUrl, now: () => Date.now() });

/** This process's {@link createProductKeyHop}. Never rejects. */
export function productKeyHop(request: ProductKeyHopRequest): Promise<string | null> {
  return hop(request);
}
