import type { NextResponse } from 'next/server';

/**
 * The response header by which the storefront tells its service worker that a page was rendered
 * without a session, on a store open to anonymous visitors. The worker keeps a page for offline use
 * only with it (`public/service-worker.js`, `ANONYMOUS_PAGE_HEADER`; a test holds the two equal).
 *
 * The middleware writes it; nothing copies it from a request.
 */
export const ANONYMOUS_PAGE_HEADER = 'x-storefront-anonymous-page';

export interface PageAudience {
  /** Whether the request carries a session cookie at all, valid or not. */
  readonly hasSession: boolean;
  /** The channel's flag, or `null` when it could not be read; unknown is not open here. */
  readonly anonymousAccess: boolean | null;
}

/** Marks a page every anonymous visitor may see; leaves any other response without the header. */
export function markAnonymousPage(response: NextResponse, audience: PageAudience): NextResponse {
  if (!audience.hasSession && audience.anonymousAccess === true) response.headers.set(ANONYMOUS_PAGE_HEADER, '1');
  return response;
}
