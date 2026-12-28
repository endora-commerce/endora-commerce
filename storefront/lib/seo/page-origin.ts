import { cache } from 'react';
import { getServerContext } from '../server-context';
import { servedStorefrontOrigin, siteUrl } from './site-url';

/**
 * The origin a page declares its addresses on: the root layout's `metadataBase` (so every
 * canonical, `hreflang` alternate and `og:url` path), and the absolute URLs of its structured data.
 *
 * It is the request channel's `storefrontOrigin` (`GET /api/v1/storefront/sales-channel`):
 * `sales_channels.storefront_url`, else the backend's `STOREFRONT_BASE_URL`, origin only, the same
 * value the channel's sitemap stamps on every listed address. So a page and its sitemap entry name
 * one host, whichever host the channel is served on. The value comes from the channel identity the
 * page already reads through `getServerContext()`, kept in Next's data cache under the channel's
 * tags, and is remembered for the render by React's `cache`.
 *
 * Falls back to {@link siteUrl} (`NEXT_PUBLIC_SITE_URL`) when the channel has no storefront origin,
 * cannot be read, serves a value that is not an origin, or is answered by a backend that predates
 * the member. The request's `Host` is never read: a visitor chooses it.
 *
 * Only the declared addresses use it. Links inside a page stay paths, so a storefront opened on
 * another host (local, staging) still navigates on the host it was opened on.
 */
export const pageOrigin = cache(async (): Promise<URL> => {
  let served: unknown = null;
  try {
    served = (await getServerContext()).storefrontOrigin;
  } catch {
    // The channel could not be read: the build-time origin, as before.
  }
  const origin = servedStorefrontOrigin(served);
  return origin !== null ? new URL(origin) : siteUrl();
});

/** An absolute URL for `path` on {@link pageOrigin}. */
export async function pageAbsoluteUrl(path: string): Promise<string> {
  return new URL(path, await pageOrigin()).toString();
}
