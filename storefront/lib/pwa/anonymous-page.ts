import type { NextResponse } from 'next/server';

/**
 * The response header by which the storefront tells its service worker that a page was rendered
 * without a session, on a store open to anonymous visitors. The worker keeps a page for offline use
 * only with it (`public/service-worker.js`, `ANONYMOUS_PAGE_HEADER`; a test holds the two equal).
 *
 * The middleware writes it; nothing copies it from a request.
 */
export const ANONYMOUS_PAGE_HEADER = 'x-storefront-anonymous-page';

/**
 * Beside it, the language prefix of the page's address (`pl` of `/pl/catalog`), absent where the
 * address has none. The worker does not know the channel's languages, and needs the address without
 * the prefix to tell which pages are worth keeping.
 */
export const ANONYMOUS_PAGE_PREFIX_HEADER = 'x-storefront-anonymous-page-prefix';

export interface PageAudience {
  /** Whether the request carries a session cookie at all, valid or not. */
  readonly hasSession: boolean;
  /** The channel's flag, or `null` when it could not be read; unknown is not open here. */
  readonly anonymousAccess: boolean | null;
  /** The language prefix of the page's address, `''` where it has none. */
  readonly languagePrefix: string;
}

/** Marks a page every anonymous visitor may see; leaves any other response without the header. */
export function markAnonymousPage(response: NextResponse, audience: PageAudience): NextResponse {
  if (audience.hasSession || audience.anonymousAccess !== true) return response;
  response.headers.set(ANONYMOUS_PAGE_HEADER, '1');
  if (audience.languagePrefix !== '') response.headers.set(ANONYMOUS_PAGE_PREFIX_HEADER, audience.languagePrefix);
  return response;
}
