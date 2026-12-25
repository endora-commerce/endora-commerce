/**
 * The storefront's build-time origin, and the fallback for a page's origin.
 *
 * Every canonical, `hreflang` alternate and `og:url` in the tree is a **path**
 * (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-012); the root layout stamps
 * the page's origin as Next's `metadataBase` and Next resolves the two. That
 * origin is the request channel's storefront origin, the one its sitemap lists
 * (`page-origin.ts`); `siteUrl()` is what it falls back to when the channel
 * has none, cannot be read, or is answered by a backend that predates it. A
 * route that spelled an absolute URL would keep pointing at where the
 * storefront used to be after a move, which is the failure mode a canonical
 * has: silent, and worse than having none.
 *
 * `siteUrl()` also still answers for this deployment's own transport (the
 * session cookie's `Secure` flag) and for the legacy `robots.txt` sitemap line
 * of a backend that advertises no sitemap address.
 */

import { storefrontOriginOf } from '@endora-commerce/contracts/storefront-address';

/** The fallback, used only when nothing declares an origin. */
const DEVELOPMENT_ORIGIN = 'http://localhost:3000';

/**
 * `NEXT_PUBLIC_SITE_URL` first — it is the one an operator sets for the public
 * origin — then `STOREFRONT_URL`, which the Playwright configuration and the
 * visual suite already use for the same thing.
 */
export function siteUrl(): URL {
  const declared =
    process.env['NEXT_PUBLIC_SITE_URL'] ?? process.env['STOREFRONT_URL'] ?? '';
  try {
    return new URL(declared.length > 0 ? declared : DEVELOPMENT_ORIGIN);
  } catch {
    // A malformed origin is an operator's typo. Rendering every canonical
    // against a URL that will not parse would take the whole page down with a
    // `TypeError` from `metadataBase`; falling back keeps the page served and
    // leaves the canonical obviously wrong, which is the direction to be wrong
    // in. Narrow by construction: the only thing in the `try` is `new URL`.
    return new URL(DEVELOPMENT_ORIGIN);
  }
}

/**
 * A channel's storefront origin as the backend served it, or `null`: only an
 * `http(s)` origin with nothing after it (no path, query, fragment or
 * credentials) is taken. Anything else is not a usable base for a canonical,
 * and the caller falls back to {@link siteUrl}.
 */
export function servedStorefrontOrigin(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  return storefrontOriginOf(value) === value ? value : null;
}

/** An absolute URL for `path` on the build-time origin. A page uses `pageAbsoluteUrl` instead. */
export function absoluteUrl(path: string): string {
  return new URL(path, siteUrl()).toString();
}
