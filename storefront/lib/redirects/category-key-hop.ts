import { backendBaseUrl } from '../env.mjs';
import { createKeyHop, type KeyHopAnswer, type KeyHopDeps, type KeyHopVisitor } from './key-hop';

/**
 * The category half of "an old address takes one redirect" (issue #3043). A category whose key
 * **changes** leaves an automatic rule in the channel's redirect map, but one that has a key of its
 * own per channel or language is also asked for by its other keys: its Global key, another
 * language's key, or a spelling an upgrade recorded. No rule knows those: only the category page
 * answers them, after the language redirect. So the middleware asks
 * `GET /api/v1/catalog/categories/resolve/:key`, as the page does, in the language the visitor is
 * about to be sent to. See `product-key-hop.ts` for when it is asked and `key-hop.ts` for what it
 * costs.
 *
 * Two things differ from a product. A key of another language answers a **temporary** redirect, and
 * it is followed too, as a temporary one. And a key is asked about whatever its spelling, because
 * the spellings an upgrade recorded are outside today's grammar.
 *
 * A filter landing page (`/c/<key>/<page>`) is not asked about: its address depends on its own key
 * as well, which the landing page itself answers.
 */

/** The resolve the category page asks (`lib/api/catalog.ts` `resolveCategoryKey`). */
export const CATEGORY_RESOLVE_PATH = '/api/v1/catalog/categories/resolve/';

/** The longest key the backend's route takes (issue #2741); a longer one names no category. */
const ROUTE_KEY_MAX = 320;

export interface CategoryKeyHopRequest extends KeyHopVisitor {
  /** The logical path of the language redirect's target, without its language prefix. */
  readonly logicalPath: string;
}

/**
 * `/c/<one segment>` under an optional lower-case language prefix (feature 167), optionally with a
 * query — never `//…`, a scheme or a backslash.
 */
export function isCategoryPagePath(path: string): boolean {
  return /^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/c\/[^/\\?#]+(\?[^\\#]*)?$/.test(path);
}

/** The key a `/c/<encoded key>` logical path names, or `null`. */
function categoryKeyOf(logicalPath: string): string | null {
  const match = /^\/c\/([^/]+)$/.exec(logicalPath);
  if (match === null) return null;
  try {
    const key = decodeURIComponent(match[1]!);
    return key.length <= ROUTE_KEY_MAX && !key.includes('/') ? key : null;
  } catch {
    return null;
  }
}

/** Where the resolve redirects `request`'s key, and whether for good, else `null`. Never rejects. */
export function createCategoryKeyHop(deps: KeyHopDeps): (request: CategoryKeyHopRequest) => Promise<KeyHopAnswer | null> {
  const hop = createKeyHop(deps, { resolvePath: CATEGORY_RESOLVE_PATH, isPagePath: isCategoryPagePath, followsTemporary: true });
  return async ({ logicalPath, ...visitor }) => {
    const key = categoryKeyOf(logicalPath);
    return key === null ? null : hop(key, visitor);
  };
}

const hop = createCategoryKeyHop({ fetch: (input, init) => fetch(input, init), baseUrl: backendBaseUrl, now: () => Date.now() });

/** This process's {@link createCategoryKeyHop}. Never rejects. */
export function categoryKeyHop(request: CategoryKeyHopRequest): Promise<KeyHopAnswer | null> {
  return hop(request);
}
