import type { BlogRouting } from '@endora-commerce/contracts';
import { BLOG_ROUTE_SEGMENT, blogRouteDecision } from '../blog/blog-routing';
import { backendBaseUrl } from '../env.mjs';
import { createKeyHop, type KeyHopDeps, type KeyHopVisitor } from './key-hop';

/**
 * The blog half of "an old address takes one redirect" (issue #3205). A post or a category keeps its
 * former URL keys itself (`blog_url_redirects`, its address source declares `tracksMoves: false`), as
 * a product does, so an address without a language prefix was sent to a language first and only then
 * to the entry's current key. The middleware asks `GET /api/v1/blog/resolve/:key` in that language
 * and answers the permanent redirect itself. See `product-key-hop.ts` for when it is asked and
 * `key-hop.ts` for what it costs.
 *
 * A blog address has no fixed shape: the operator chooses its prefix per channel and language. So the
 * key is read from the address with the channel's blog routing, under the current prefix, a former one
 * or another language's, as the blog's own routing reads it. The backend's answer names the entry
 * under the current prefix, so an address whose prefix changed too still takes one redirect.
 */

/** The backend route that says whether a key moved. */
export const BLOG_RESOLVE_PATH = '/api/v1/blog/resolve/';

export interface BlogKeyHopRequest extends KeyHopVisitor {
  /** The logical path of the language redirect's target, without its language prefix. */
  readonly logicalPath: string;
  /** The channel's blog routing, or `null` when it has no blog. */
  readonly routing: BlogRouting | null;
}

/**
 * `/<prefix>/<key>` under an optional lower-case language prefix — never `//…`, a scheme or a
 * backslash. Every address of a post or a category the backend builds has this shape.
 */
export function isBlogEntryPath(path: string): boolean {
  return /^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/[a-z0-9-]+\/[a-z0-9-]+$/.test(path);
}

/**
 * Whether a post or a category can have `key`: the grammar of `blogSlugSchema` in
 * `@endora-commerce/contracts`, repeated here because that module would bring `zod` into the
 * middleware's bundle; `blog-key-hop.test.ts` holds the two together.
 */
export function canBeBlogKey(key: string): boolean {
  return /^(?!tag$)[a-z0-9](?:[a-z0-9-]{0,158}[a-z0-9])?$/.test(key);
}

/** The key a logical path of the blog names in `languageCode`, or `null`: no blog, its index, a tag. */
function blogKeyOf(logicalPath: string, routing: BlogRouting | null, languageCode: string): string | null {
  if (routing === null) return null;
  const path = blogRouteDecision(logicalPath, routing, languageCode)?.path ?? logicalPath;
  const match = /^\/([^/]+)\/([^/]+)$/.exec(path);
  // Undecided is the blog's only at the route's own segment; a decision is the blog's always.
  if (match === null || (path === logicalPath && match[1] !== BLOG_ROUTE_SEGMENT)) return null;
  try {
    return decodeURIComponent(match[2]!);
  } catch {
    return null;
  }
}

/**
 * The entry's address when the resolve answers `request`'s key with a permanent redirect, else
 * `null`. Never rejects.
 */
export function createBlogKeyHop(deps: KeyHopDeps): (request: BlogKeyHopRequest) => Promise<string | null> {
  const hop = createKeyHop(deps, { resolvePath: BLOG_RESOLVE_PATH, isPagePath: isBlogEntryPath });
  return async ({ logicalPath, routing, ...visitor }) => {
    const key = blogKeyOf(logicalPath, routing, visitor.languageCode);
    return key !== null && canBeBlogKey(key) ? ((await hop(key, visitor))?.path ?? null) : null;
  };
}

const hop = createBlogKeyHop({ fetch: (input, init) => fetch(input, init), baseUrl: backendBaseUrl, now: () => Date.now() });

/** This process's {@link createBlogKeyHop}. Never rejects. */
export function blogKeyHop(request: BlogKeyHopRequest): Promise<string | null> {
  return hop(request);
}
