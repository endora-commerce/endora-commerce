import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { catalogListing } from '../catalog/catalog-listing';
import { parsePriceBounds } from '../../../lib/catalog-price-query';
import { recordPhrase } from '../../../lib/api/search';
import { getServerContext } from '../../../lib/server-context';
import { Hook } from '../../../components/Hook';
import { backendBaseUrl } from '../../../lib/env.mjs';
import { pageTitle } from '../../../lib/seo/page-title';

/**
 * Never indexed (`specs/217-sitemap-index/`, owner ruling OQ-13, FR-018): a search results page
 * has nothing of its own to index, with or without a query, and the sitemap never lists one. So
 * the page asks not to be indexed and declares no canonical and no language alternates — never a
 * `noindex` beside a canonical. Links stay followed, so the products it lists are still found.
 * A constant of the page, not a setting: search noindex is structural.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { title: await pageTitle('nav.search'), robots: { index: false, follow: true } };
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * `/search` is functionally identical to `/catalog?q=…` (FR-005 + US1
 * acceptance #3) — it renders the same `catalogListing`, so the listing,
 * filters, sort, and empty-state behave the same. Page numbers are
 * `/catalog`'s alone (spec 221): here `page` is ignored, and the listing
 * always keeps "Next page" by cursor.
 *
 * The only search-specific behaviour is the analytics fire-and-forget (feature 006 / US3 / FR-013):
 * a committed search is recorded with the number of products its first page lists. That number comes
 * from the listing's own read, so a search is asked of the backend once, and a listing that failed is
 * not recorded as one that found nothing. The promise is intentionally NOT awaited — analytics
 * persistence never blocks the page (FR-015).
 */
export default async function SearchPage(props: PageProps): Promise<ReactNode> {
  const params = await props.searchParams;
  const { ctx, anonymousAccess } = await getServerContext();
  const phrase = committedPhrase(params);

  const listing = await catalogListing(params, null, (products) => {
    if (phrase === null) return;
    void recordPhrase({
      apiBaseUrl: backendBaseUrl(),
      phrase,
      resultCount: products.data.length,
      salesChannelCode: ctx.salesChannelCode,
      ...(anonymousAccess ? {} : { sessionCookie: ctx.viewerSession }),
    });
  });

  return (
    <>
      <Hook code="search.top" />
      {listing}
      <Hook code="search.bottom" />
    </>
  );
}

/** The parameters a listing adds to the address of the search it shows. */
const SAME_SEARCH: ReadonlySet<string> = new Set(['cursor', 'sort', 'limit', 'view']);

/**
 * The phrase this request searches for, or `null` when it shows only a part of its results: the next
 * page, or the results under a filter or a price range. What such a page lists says nothing about how
 * much the phrase found, and an empty one would be recorded as a phrase without results.
 *
 * `null` as well when the toolbar shows the same results another way (issue #3605): the search was
 * recorded when it was made.
 */
function committedPhrase(params: Record<string, string | string[] | undefined>): string | null {
  const q = typeof params['q'] === 'string' ? params['q'].trim() : '';
  const { minPrice, maxPrice } = parsePriceBounds(params);
  const part = Object.entries(params).some(([key, value]) => value !== undefined && (SAME_SEARCH.has(key) || key.startsWith('filter[')));
  return q === '' || part || minPrice !== undefined || maxPrice !== undefined ? null : q;
}
