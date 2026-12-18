import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { StorefrontApiError, apiGet, type RequestContext } from './client';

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
 *
 * A read that failed — anything but a map or the module switched off — is
 * logged at warn level, naming the sales channel, because the sitemap then lists
 * addresses a rule may redirect.
 */
export async function getPublicRedirectMap(ctx: RequestContext): Promise<CompiledRedirectMap | null> {
  try {
    const res = await apiGet<{ data?: CompiledRedirectMap }>('/api/v1/storefront/url-redirects/map', ctx);
    const map = res?.data;
    if (map !== undefined && map.formatVersion === 1 && Array.isArray(map.rules?.id)) return map;
    warnUnread(ctx, 'the answer is not a redirect map this storefront reads');
    return null;
  } catch (err) {
    if (err instanceof StorefrontApiError && err.status === 503 && err.code === 'MODULE_DISABLED') return null;
    warnUnread(ctx, err instanceof Error ? err.message : String(err));
    return null;
  }
}

function warnUnread(ctx: RequestContext, reason: string): void {
  const channel = ctx.salesChannelCode === undefined ? 'the default sales channel' : `sales channel "${ctx.salesChannelCode}"`;
  console.warn(
    `[storefront] sitemap: the URL redirect map of ${channel} could not be read (${reason}); every address is listed`,
  );
}
