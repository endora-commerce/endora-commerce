import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { quoteRequestListPage } from '../../../components/rfq/QuoteRequestList';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Not indexed (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010): an
 * authenticated or transactional surface, of no use to a crawler and not a
 * page a search result should ever land a buyer on.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('account.quoteRequests.heading'), robots: { index: false, follow: false } };
}

/**
 * The account's quote requests, *Current* section (`specs/225-quote-decline-reasons/`, FR-038):
 * every visible quote that is not *Canceled*, *Expired* or *Superseded*. The list opens here (DR-13).
 */
export default async function QuoteRequestsPage(): Promise<ReactNode> {
  return await quoteRequestListPage('current');
}
