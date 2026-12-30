import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { notFoundOrRedirect } from '../../../lib/redirects/lazy-resolve';
import { getServerContext } from '../../../lib/server-context';
import { listingNoindex } from '../../../lib/seo/listing-metadata';
import { tForLocale } from '../../../lib/i18n/messages';
import { seo } from './seo';
import { catalogListing } from './catalog-listing';
import { localizedAlternates, localizedPath } from '../../../lib/i18n/navigation';
import {
  hasTextQuery,
  listingPageCanonical,
  listingPageHeadFields,
  readListingPageRequest,
  withListingQuery,
} from '../../../lib/catalog/listing-page';
import { titledWithShop } from '../../../lib/seo/page-title';

/**
 * Indexable (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010/FR-012). The
 * canonical is the bare path: the filter, sort and pagination query strings
 * this page accepts are facets of one listing, and pointing every one of them
 * at the same canonical is what stops a crawler indexing them as separate
 * pages.
 *
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §3) — except page N ≥ 2 of the plain
 * series (no filter, no text query, the default order, the default page size; any view), which names
 * itself canonical at `/catalog?page=N` (FR-020); at another page size page N names the bare listing
 * (FR-021). From page 2 there are no language alternates (FR-022), and the page's title — the
 * listing's own, as on page 1 — and the layout's description end in " – page N" (FR-023). No robots of its own: the
 * channel's default is the middleware's (FR-024). Whether page N exists is the page component's to
 * decide (FR-003); a malformed `page` is not found whatever the listing holds.
 *
 * `specs/218-filter-landing-pages/` (`contracts/seo-listing-robots.md`) — two kinds of state are
 * `noindex, follow` with no canonical and no alternates: one with as many filters as the channel's
 * *Do not index filtered listings* names, as on a category page; and one with a text query, always,
 * because it shows the results the search page shows.
 */
export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  // A caller that passes no query (a test, a tool) asks for page 1.
  const search = (await searchParams) ?? {};
  const pageRequest = readListingPageRequest(search, { textQuery: hasTextQuery(search) });
  if (pageRequest.param.kind === 'not-found') return { robots: { index: false, follow: false } };
  const { page } = pageRequest;
  const [alternates, { locale }] = await Promise.all([localizedAlternates(seo.route), getServerContext()]);
  const t = tForLocale(locale);
  // Its own, or the page carries the layout's title, which is the home page's.
  const title = t('catalog.heading');
  const numbered = page >= 2 ? listingPageHeadFields({ title, description: t('chrome.layout.description') }, page, t) : { title };
  const head = { ...numbered, title: await titledWithShop(numbered.title) };
  if (await listingNoindex('catalog', search)) return { ...head, robots: { index: false, follow: true } };
  return {
    ...head,
    // Feature 167 — canonical under the language prefix, with hreflang alternates (page 1 only).
    alternates: {
      ...(page === 1 ? alternates : {}),
      canonical: listingPageCanonical(alternates.canonical, page, pageRequest.canonical),
    },
  };
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * `/catalog`, `?q=…` search included. The listing itself is `catalogListing`,
 * which the dedicated `/search` route renders too, without page numbers.
 *
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §2, §5) — the plain listing (no
 * filter, no text query, the default order) is numbered: page N at `?page=N`, read by position with
 * the count read beside it; search, filters, other orders and price bounds keep "Next" by cursor.
 * `page` is read first and every respelling is one redirect. Page N ≥ 2 that holds nothing for this
 * visitor is not found, decided here from the page read before anything is returned — before the
 * boundary that waits for the count, so the status is 404. That is also why this route has no
 * `loading.tsx`: a route-level boundary would flush a 200 before this page could decide anything.
 */
export default async function CatalogPage({ searchParams }: PageProps): Promise<ReactNode> {
  const params = await searchParams;

  // Spec 221 (FR-002, FR-003) — `page` before anything is read.
  const pageRequest = readListingPageRequest(params, { textQuery: hasTextQuery(params) });
  // Spec 213 — a redirect rule for the address (a former shop's paged URL) may still answer it.
  if (pageRequest.param.kind === 'not-found') return await notFoundOrRedirect({ onlyPageNumber: true });
  if (pageRequest.param.kind === 'redirect') {
    const target = withListingQuery(await localizedPath('/catalog'), pageRequest.param.query);
    if (pageRequest.param.permanent) permanentRedirect(target);
    redirect(target);
  }

  return await catalogListing(params, pageRequest);
}
