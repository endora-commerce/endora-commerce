import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { catalogListing } from '../catalog/catalog-listing';
import { listProducts } from '../../../lib/api/catalog';
import { recordPhrase } from '../../../lib/api/search';
import { getServerContext } from '../../../lib/server-context';
import { Hook } from '../../../components/Hook';
import { backendBaseUrl } from '../../../lib/env.mjs';

/**
 * Never indexed (`specs/217-sitemap-index/`, owner ruling OQ-13, FR-018): a search results page
 * has nothing of its own to index, with or without a query, and the sitemap never lists one. So
 * the page asks not to be indexed and declares no canonical and no language alternates — never a
 * `noindex` beside a canonical. Links stay followed, so the products it lists are still found.
 * A constant of the page, not a setting: search noindex is structural.
 */
export async function generateMetadata(): Promise<Metadata> {
  return { robots: { index: false, follow: true } };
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
 * The only search-specific behaviour is the analytics fire-and-forget
 * (feature 006 / US3 / T039 / FR-013): when `?q=` is present, dispatch
 * a `POST /api/v1/search/record` with the resolved result count BEFORE
 * rendering the listing. The promise is intentionally NOT awaited —
 * the page render is never blocked by analytics persistence (FR-015).
 *
 * The result-count read here is a small extra round-trip against the
 * same backend the catalog page hits. Cheaper than threading a "report
 * the count" hook through the listing.
 */
export default async function SearchPage(props: PageProps): Promise<ReactNode> {
  const params = await props.searchParams;
  const q = typeof params['q'] === 'string' ? params['q'].trim() : '';

  if (q.length > 0) {
    const apiBaseUrl = backendBaseUrl();
    const { ctx, anonymousAccess } = await getServerContext();
    try {
      const result = await listProducts({ q }, ctx);
      void recordPhrase({
        apiBaseUrl,
        phrase: q,
        resultCount: result.data.length,
        salesChannelCode: ctx.salesChannelCode,
        ...(anonymousAccess ? {} : { sessionCookie: ctx.viewerSession }),
      });
    } catch {
      // The catalog page itself will surface any backend error; we
      // silently skip the analytics record on listProducts failure
      // rather than poison the page.
    }
  }

  return (
    <>
      <Hook code="search.top" />
      {await catalogListing(params, null)}
      <Hook code="search.bottom" />
    </>
  );
}
