import type { CompiledRedirectMap } from '@endora-commerce/contracts/url-redirect-matcher';
import { redirectMapAnswer, type RedirectMapAnswer } from '../redirects/map-answer';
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
 * The answer is classified by `redirectMapAnswer`, the response check the
 * middleware's reader (`lib/redirects/redirect-map.ts`) uses too. A read that
 * failed — anything but a map or the module switched off — is logged at warn
 * level, naming the sales channel, because the sitemap then lists addresses a
 * rule may redirect.
 */
export async function getPublicRedirectMap(ctx: RequestContext): Promise<CompiledRedirectMap | null> {
  const answer = await readAnswer(ctx);
  if (answer.kind === 'map') return answer.map;
  if (answer.kind === 'unreadable') warnUnread(ctx, answer.reason);
  else if (answer.kind === 'absent' && answer.reason !== 'module_disabled') warnUnread(ctx, 'unknown format version');
  return null;
}

/** One read, as the shared check classifies it; `apiGet` turns a non-2xx answer into an error. */
async function readAnswer(ctx: RequestContext): Promise<RedirectMapAnswer> {
  try {
    const body = await apiGet<unknown>('/api/v1/storefront/url-redirects/map', ctx);
    return redirectMapAnswer(200, body);
  } catch (err) {
    if (err instanceof StorefrontApiError) {
      return redirectMapAnswer(err.status, { error: { code: err.code } });
    }
    return { kind: 'unreadable', reason: err instanceof Error ? err.message : String(err) };
  }
}

function warnUnread(ctx: RequestContext, reason: string): void {
  const channel = ctx.salesChannelCode === undefined ? 'the default sales channel' : `sales channel "${ctx.salesChannelCode}"`;
  console.warn(
    `[storefront] sitemap: the URL redirect map of ${channel} could not be read (${reason}); every address is listed`,
  );
}
