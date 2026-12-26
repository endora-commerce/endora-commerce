import { backendBaseUrl } from '../env.mjs';
import { createKeyHop, type KeyHopDeps, type KeyHopVisitor } from './key-hop';

/**
 * The product half of "an old address takes one redirect" (`specs/213-url-redirects/` FR-021).
 *
 * A CMS page, or a category whose key changes, leaves an automatic rule in the channel's public redirect map,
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
 * What the question costs a visitor, and what is remembered, is `key-hop.ts`'s. A key no product can
 * have ({@link canBeProductKey}) is not asked about.
 */

/** The resolve the product page asks (`lib/api/catalog.ts` `resolveProductKey`). */
export const PRODUCT_RESOLVE_PATH = '/api/v1/catalog/products/resolve/';

export interface ProductKeyHopRequest extends KeyHopVisitor {
  /** The logical path of the language redirect's target, without its language prefix. */
  readonly logicalPath: string;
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

/**
 * The product's address when the resolve answers `request`'s key with a permanent redirect, else
 * `null`. Never rejects.
 */
export function createProductKeyHop(deps: KeyHopDeps): (request: ProductKeyHopRequest) => Promise<string | null> {
  const hop = createKeyHop(deps, { resolvePath: PRODUCT_RESOLVE_PATH, isPagePath: isProductPagePath });
  return async ({ logicalPath, ...visitor }) => {
    const key = productKeyOf(logicalPath);
    return key !== null && canBeProductKey(key) ? ((await hop(key, visitor))?.path ?? null) : null;
  };
}

const hop = createProductKeyHop({ fetch: (input, init) => fetch(input, init), baseUrl: backendBaseUrl, now: () => Date.now() });

/** This process's {@link createProductKeyHop}. Never rejects. */
export function productKeyHop(request: ProductKeyHopRequest): Promise<string | null> {
  return hop(request);
}
