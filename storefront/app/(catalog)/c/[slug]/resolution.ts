import { permanentRedirect, redirect } from 'next/navigation';
import { notFoundOrRedirect } from '../../../../lib/redirects/lazy-resolve';
import type { CategoryKeyResolution, CategoryPagePaths } from '@endora-commerce/contracts';
import { resolveCategoryKey } from '../../../../lib/api/catalog';
import { isClosedToVisitor, StorefrontApiError, type RequestContext } from '../../../../lib/api/client';

/**
 * Feature 214 (`specs/214-category-url-keys/contracts/storefront-api.md` §3) — the category page's
 * key handling, apart from the page so it can be tested without rendering it; the twin of the
 * product page's `resolution.ts` (feature 163).
 *
 * A category's key may differ per channel and per channel language, so the page first asks the
 * backend which category the key names at this request's channel and language, and then finds that
 * category **by id**. Every category URL this answers with — the redirect target, the canonical, the
 * alternates — was built by the backend with `categoryPath()`; the storefront composes none.
 */

/** The page's answer: the category the key names here. */
export type ResolvedCategory = Extract<CategoryKeyResolution, { kind: 'category' }>;

/** The request's query, as the App Router hands it to a page. */
export type CategorySearchParams = Record<string, string | string[] | undefined>;

/**
 * The category `key` names here. A redirect answers the backend's path: permanently (308) for
 * another current key of the category at this channel language, a case variant or a spelling the
 * upgrade respelled; temporarily (307) for the key of another channel language. The request's
 * query — filters, sort, cursor — is carried onto the redirect (storefront-api §4). A key of no
 * reachable category (404, or 414 for a key over the route's length cap) answers spec 213's
 * redirect for the address, or the page's not-found; anything else is the error page.
 *
 * `specs/221-numbered-pagination/` FR-004 — `pageRedirect` is the redirect the request's `page`
 * asks for (`readListingPageParam`, read before the key). A key redirect then carries its query rather
 * than the request's, in the same hop, and is temporary when either part is: no request takes two
 * redirects. Without a key redirect the page answers `pageRedirect` itself.
 *
 * `permanentRedirect`, `redirect` and `notFoundOrRedirect` throw: none may be called inside a `try` that
 * would catch it.
 */
export async function categoryForKey(
  key: string,
  ctx: RequestContext,
  search: CategorySearchParams = {},
  pageRedirect: { readonly query: { toString(): string }; readonly permanent: boolean } | null = null,
): Promise<ResolvedCategory> {
  let resolution: CategoryKeyResolution;
  try {
    resolution = await resolveCategoryKey(key, ctx);
  } catch (err) {
    // Spec 213 — a key of no reachable category may still be a redirect rule's source. A key over
    // the route's length cap (414 from the router, before the resolve runs) names no category either.
    if ((err instanceof StorefrontApiError && (err.status === 404 || err.status === 414)) || isClosedToVisitor(err, ctx)) {
      return await notFoundOrRedirect();
    }
    throw err;
  }
  if (resolution.kind === 'redirect') {
    const target = pageRedirect ? withQueryString(resolution.path, pageRedirect.query.toString()) : withQuery(resolution.path, search);
    // A redirect never leaves the category pages: a path the backend did not build as
    // `/c/<key>` (protocol-relative, absolute, a backslash or another route) is a key of no category.
    // Checked on the combined path, query included.
    if (!isCategoryPagePath(target)) return await notFoundOrRedirect();
    if (resolution.permanent && (pageRedirect?.permanent ?? true)) permanentRedirect(target);
    // Built for this request's language: it already carries the prefix, so it is not localized again.
    redirect(target);
  }
  return resolution;
}

/** `path` with the request's query appended — after any query `path` already carries. */
function withQuery(path: string, search: CategorySearchParams): string {
  const query = new URLSearchParams();
  for (const [name, value] of Object.entries(search)) {
    if (value === undefined) continue;
    for (const one of Array.isArray(value) ? value : [value]) query.append(name, one);
  }
  return withQueryString(path, query.toString());
}

/** `path` with `extra` appended — after any query `path` already carries. */
function withQueryString(path: string, extra: string): string {
  if (!extra) return path;
  return `${path}${path.includes('?') ? '&' : '?'}${extra}`;
}

/**
 * `/c/<one segment>` under an optional lower-case language prefix (feature 167), optionally with a
 * query — never `//…`, a scheme or a backslash.
 */
function isCategoryPagePath(path: string): boolean {
  return /^(\/[a-z]{2,3}(-[a-z0-9]{1,8})*)?\/c\/[^/\\?#]+(\?[^\\#]*)?$/.test(path);
}

/**
 * The page's `hreflang` links: one per channel language, each the path the backend built, plus
 * `x-default` — or `undefined` when there is none. The canonical is `paths.canonical`, written
 * into the metadata literal by the page itself so the indexability check can read it.
 */
export function categoryAlternateLanguages(paths: CategoryPagePaths): Record<string, string> | undefined {
  if (paths.alternates.length === 0) return undefined;
  return {
    ...Object.fromEntries(paths.alternates.map((alternate) => [alternate.languageCode, alternate.path])),
    'x-default': paths.xDefault,
  };
}
