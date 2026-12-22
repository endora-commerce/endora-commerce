import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { catalogListing } from '../catalog/catalog-listing';
import { listProducts } from '../../../lib/api/catalog';
import { recordPhrase } from '../../../lib/api/search';
import { getServerContext } from '../../../lib/server-context';
import { Hook } from '../../../components/Hook';
import { seo } from './seo';
import { backendBaseUrl } from '../../../lib/env.mjs';
import { localizedAlternates } from '../../../lib/i18n/navigation';

/**
 * Indexable (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010/FR-012). The
 * canonical is `/search` itself and never `/search?q=…`: one canonical for
 * every phrase a buyer has ever typed is the whole point — an unbounded set of
 * near-identical result pages is what a search route otherwise contributes to
 * an index.
 */
export async function generateMetadata(): Promise<Metadata> {
  const alternates = await localizedAlternates(seo.route);
  return {
    // Feature 167 — canonical under the language prefix, with hreflang alternates.
    alternates: { ...alternates, canonical: alternates.canonical },
  };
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
    const { ctx } = await getServerContext();
    try {
      const result = await listProducts({ q }, ctx);
      void recordPhrase({
        apiBaseUrl,
        phrase: q,
        resultCount: result.data.length,
        salesChannelCode: ctx.salesChannelCode,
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
