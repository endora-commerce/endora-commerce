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
 */

/** The resolve the product page asks (`lib/api/catalog.ts` `resolveProductKey`). */
export const PRODUCT_RESOLVE_PATH = '/api/v1/catalog/products/resolve/';

/** How long the middleware waits for it before it sends the language redirect as before. */
export const PRODUCT_KEY_HOP_TIMEOUT_MS = 1_500;

export interface ProductKeyHopRequest {
  /** The channel the backend is to answer on; `undefined` = its default. */
  readonly channelCode: string | undefined;
  /** The language the visitor is about to be sent to. */
  readonly languageCode: string;
  /** The logical path of that target, without its language prefix. */
  readonly logicalPath: string;
  /** The visitor's session cookie value, or `null`: a product may be open to some buyers only. */
  readonly sessionCookie: string | null;
}

export interface ProductKeyHopDeps {
  readonly fetch: (input: string, init?: RequestInit) => Promise<Response>;
  readonly baseUrl: () => string;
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
  return async (request) => {
    const key = productKeyOf(request.logicalPath);
    if (key === null) return null;
    try {
      const response = await deps.fetch(`${deps.baseUrl()}${PRODUCT_RESOLVE_PATH}${encodeURIComponent(key)}`, {
        method: 'GET',
        headers: {
          accept: 'application/json',
          'accept-language': request.languageCode,
          ...channelHeaders(request.channelCode),
          ...(request.sessionCookie ? { cookie: `b2b_session=${request.sessionCookie}` } : {}),
        },
        cache: 'no-store',
        signal: AbortSignal.timeout(PRODUCT_KEY_HOP_TIMEOUT_MS),
      });
      if (response.status !== 200) return null;
      return permanentPathOf(await response.json());
    } catch {
      return null;
    }
  };
}

const hop = createProductKeyHop({ fetch: (input, init) => fetch(input, init), baseUrl: backendBaseUrl });

/** This process's {@link createProductKeyHop}. Never rejects. */
export function productKeyHop(request: ProductKeyHopRequest): Promise<string | null> {
  return hop(request);
}
