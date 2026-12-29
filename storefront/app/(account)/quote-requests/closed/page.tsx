import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { quoteRequestListPage } from '../../../../components/rfq/QuoteRequestList';
import { pageTitle } from '../../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.quoteRequests.closedTitle'), robots: { index: false, follow: false } };
}

/**
 * The account's quote requests, *Closed* section (`specs/225-quote-decline-reasons/`, FR-038):
 * every visible *Canceled*, *Expired* and *Superseded* quote. A static segment, so it wins over
 * `[id]`; a quote id is a uuid and never `closed`. Off with `quote_requests`, through the layout.
 */
export default async function ClosedQuoteRequestsPage(): Promise<ReactNode> {
  return await quoteRequestListPage('closed');
}
