import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { apiGet, type RequestContext } from './client';

/**
 * The request channel's **public** redirect map, read afresh for the sitemap
 * (`specs/213-url-redirects/` research R-11, T062).
 *
 * Fetched once per sitemap generation and let go by the caller: the render
 * runtime keeps no copy of the map (review item 13), and the middleware's own
 * cache is not this. `null` means "nothing to filter with" — URL redirects
 * switched off (`MODULE_DISABLED`), a backend that does not answer, or a body
 * this storefront cannot read. For a sitemap that is the right answer in every
 * case: listing what it listed before is better than a 500 to a crawler, and
 * with the module off nothing redirects.
 */
export async function getPublicRedirectMap(ctx: RequestContext): Promise<CompiledRedirectMap | null> {
  try {
    const res = await apiGet<{ data?: CompiledRedirectMap }>('/api/v1/storefront/url-redirects/map', ctx);
    const map = res?.data;
    return map !== undefined && map.formatVersion === 1 && Array.isArray(map.rules?.id) ? map : null;
  } catch {
    return null;
  }
}
