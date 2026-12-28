import type { Metadata } from 'next';
import { withoutRedirectedAlternates } from '../../../../../lib/seo/hreflang-redirects';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { categoryLogicalPath, LISTING_DEFAULT_PAGE_SIZE } from '@endora-commerce/contracts';
import { CategoryContent } from '../../../../../components/CategoryContent';
import { CategoryListing } from '../../../../../components/CategoryListing';
import { LandingPageLinks } from '../../../../../components/LandingPageLinks';
import { getCategoryTree, getProductCount, listProducts } from '../../../../../lib/api/catalog';
import { getListingFilters } from '../../../../../lib/catalog/listing-filters';
import type { RequestContext } from '../../../../../lib/api/client';
import { getCategoryLandingPages } from '../../../../../lib/api/filter-landing-pages';
import { routeSegment } from '../../../../../lib/route-segment';
import { categoryAncestorCrumbs, categoryNodeById } from '../../../../../lib/catalog/category-tree';
import { landingHrefOf, narrowedLandingState } from '../../../../../lib/catalog/landing-pages';
import {
  listingPageCanonical,
  listingPageHeadFields,
  listingSearchParams,
  readListingPageRequest,
  withListingQuery,
  type ListingPageRequest,
  type ListingSearchParams,
} from '../../../../../lib/catalog/listing-page';
import { parseChromeQuery, type ListingChrome } from '../../../../../lib/catalog/listing-query';
import { localizedPath } from '../../../../../lib/i18n/navigation';
import { tForLocale } from '../../../../../lib/i18n/messages';
import { notFoundOrRedirect } from '../../../../../lib/redirects/lazy-resolve';
import { readProductRatings } from '../../../../../lib/reviews/product-reviews-read';
import { PageLanguagePathsMarker } from '../../../../../components/PageLanguagePathsMarker';
import { pageLanguagePaths } from '../../../../../lib/i18n/page-languages';
import { getServerContext } from '../../../../../lib/server-context';
import type { ResolvedCategory } from '../resolution';
import { landingAddress, landingAlternateLanguages, landingAttributeFilters, type LandingAddress, type LandingPage } from './resolution';
import { pageOrigin } from '../../../../../lib/seo/page-origin';

interface PageProps {
  params: Promise<{ slug: string; landing: string }>;
  searchParams: Promise<ListingSearchParams>;
}

/**
 * The head of a filter landing page (`specs/218-filter-landing-pages/` FR-012, FR-018, FR-019,
 * FR-023): the operator's title and description — or no description, never the shop's — and the
 * page's **bare** address as canonical whatever the request's query: the redirect of a filter state
 * carries sort, view and tracking parameters here. It is indexable whatever its number of filter
 * values: the operator chose it.
 *
 * Page N ≥ 2 of the numbered listing is its own canonical, names no other language and ends its title
 * and description in " – page N" (`specs/221-numbered-pagination/` FR-020, FR-022, FR-023).
 *
 * A page whose listing shows no product is served, but asks not to be indexed and names neither a
 * canonical nor other languages. A page past the last cursor is the same case; page N ≥ 2 without a
 * product is not found.
 */
export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { slug, landing: segment } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const missing: Metadata = {
    title: tForLocale(locale)('commerce.listing.categoryNotFound'),
    robots: { index: false, follow: false },
  };
  const search = await searchParams;
  const pageRequest = readListingPageRequest(search, { textQuery: false, landingPage: true });
  if (pageRequest.param.kind === 'not-found') return missing;
  const { page } = pageRequest;
  let address: LandingAddress;
  let empty: boolean;
  try {
    address = await landingAddress(routeSegment(slug), segment, ctx, modules);
    if (address.kind === 'missing') return missing;
    if (address.kind === 'redirect' || pageRequest.param.kind === 'redirect') return { robots: { index: false, follow: true } };
    const listing = await landingProducts(address.category, address.landing, listingChrome(search), pageRequest, ctx);
    empty = listing.data.length === 0;
  } catch {
    // The page reads the same and answers the failure.
    return missing;
  }
  if (empty && page >= 2) return missing;
  const { landing } = address;
  // `null`, not absent: an absent key takes the layout's sentence about the shop (issue #2955).
  const own = { title: landing.title, description: landing.metaDescription };
  if (empty) return { ...own, robots: { index: false, follow: true } };
  // Issue #3041 — no language at an address a public URL redirect rule covers.
  const languages = await withoutRedirectedAlternates(page === 1 ? landingAlternateLanguages(landing.paths) : undefined);
  const canonical = listingPageCanonical(landing.paths.canonical, page, pageRequest.canonical);
  const ownCard = { title: own.title, ...(own.description === null ? {} : { description: own.description }), url: canonical };
  return {
    ...listingPageHeadFields({ ...own, openGraph: ownCard }, page, tForLocale(locale)),
    robots: { index: true, follow: true },
    alternates: { canonical, ...(languages ? { languages } : {}) },
  };
}

/**
 * A filter landing page, `/c/<category key>/<slug>`: the category's listing narrowed by the page's own
 * filters, under the operator's heading and between their two pieces of content.
 *
 * Sort, page size, view and the next page stay on this address. The filter form and the links that
 * remove a filter lead to the category, whose page sends a state with a landing page of its own there.
 * A filter or a price bound in this address's own query leads there too, added to the page's filters:
 * the page itself is always what the operator chose.
 *
 * In the default order the listing is numbered as a category's is (`specs/221-numbered-pagination/`):
 * page N at `?page=N`, a respelt `page` in the same redirect as the address's own, the introduction
 * and the footer on page 1 only, and page N ≥ 2 without a product not found.
 *
 * Every status is decided before anything is returned.
 */
export default async function FilterLandingPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { slug, landing: segment } = await params;
  const { ctx, locale, modules, urlState } = await getServerContext();
  const search = await searchParams;
  const pageRequest = readListingPageRequest(search, { textQuery: false, landingPage: true });
  if (pageRequest.param.kind === 'not-found') return await notFoundOrRedirect({ onlyPageNumber: true });
  const pageRedirect = pageRequest.param.kind === 'redirect' ? pageRequest.param : null;

  const address = await landingAddress(routeSegment(slug), segment, ctx, modules);
  // Spec 213 — a redirect rule for the address may still answer it.
  if (address.kind === 'missing') return await notFoundOrRedirect();
  if (address.kind === 'redirect') {
    // Built for this request's language: it carries the prefix already.
    const target = withListingQuery(address.path, pageRedirect?.query ?? listingSearchParams(search));
    if (address.permanent && (pageRedirect?.permanent ?? true)) permanentRedirect(target);
    redirect(target);
  }

  const { category, landing } = address;
  const chrome = listingChrome(search);
  const { page } = pageRequest;
  const selected = landingAttributeFilters(landing);
  const categoryPath = categoryLogicalPath(category.key);
  const narrowed = narrowedLandingState(selected, search);
  if (narrowed) {
    // One hop: a state with a landing page of its own is answered with that page's address. Temporary,
    // because which state this is changes when the operator edits the page's filters.
    const other = narrowed.hasPriceBound ? null : landingHrefOf(await getCategoryLandingPages(category.categoryId, ctx, modules))(narrowed.filters);
    if (other !== null) redirect(withListingQuery(other, narrowed.query));
    for (const [key, values] of Object.entries(narrowed.filters)) for (const value of values) narrowed.query.append(`filter[attr.${key}]`, value);
    redirect(withListingQuery(await localizedPath(categoryPath), narrowed.query));
  }
  // After the filters: the state they make takes no `page`, so its redirect answers both.
  if (pageRedirect) {
    const target = withListingQuery(landing.paths.canonical, pageRedirect.query);
    if (pageRedirect.permanent) permanentRedirect(target);
    redirect(target);
  }
  // A view switch keeps `page`; the control, the sort, the page size and the filters drop it.
  if (page >= 2) chrome.baseQuery['page'] = String(page);
  // Beside the products and never before them; it never rejects.
  const count = isNumbered(pageRequest, chrome)
    ? getProductCount({ categorySlug: category.globalKey, attributeFilters: selected }, ctx).catch(() => null)
    : null;
  const [tree, products, filters, siblings] = await Promise.all([
    getCategoryTree(ctx),
    landingProducts(category, landing, chrome, pageRequest, ctx),
    getListingFilters(ctx, { categorySlug: category.globalKey, attributeFilters: selected }),
    getCategoryLandingPages(category.categoryId, ctx, modules),
  ]);
  const node = categoryNodeById(tree, category.categoryId);
  if (!node) return await notFoundOrRedirect();
  if (page >= 2 && products.data.length === 0) return await notFoundOrRedirect({ onlyPageNumber: true });
  const ratings = await readProductRatings(products.data.map((product) => product.id), { ctx, modules });

  // As on a category page: past the first page the visitor is paging through products.
  const firstPage = chrome.cursor === undefined && page === 1;
  return (
    <>
      <PageLanguagePathsMarker paths={await pageLanguagePaths()} />
      <CategoryListing
        locale={locale}
        origin={(await pageOrigin()).toString()}
        urlState={urlState}
        salesChannelCode={ctx.salesChannelCode}
        modules={modules}
        heading={landing.heading}
        productCount={null}
        // Issue #3213 — every category above the page's category, as on the category page.
        trail={[
          ...categoryAncestorCrumbs(tree, node.id),
          { href: categoryPath, label: node.name },
          { href: landing.paths.canonical, label: landing.heading },
        ]}
        products={products}
        ratings={ratings}
        filters={filters}
        selected={selected}
        chrome={chrome}
        price={chrome.sort ? { sort: chrome.sort } : {}}
        basePath={landing.paths.canonical}
        filterPath={categoryPath}
        formAction={await localizedPath(categoryPath)}
        landingHref={landingHrefOf(siblings)}
        count={count}
        intro={firstPage ? <CategoryContent content={landing.introContent} language={landing.languageCode} /> : null}
        links={<LandingPageLinks pages={siblings.filter((page) => page.id !== landing.id)} locale={locale} />}
        footer={
          firstPage ? (
            <div className="mt-8">
              <CategoryContent content={landing.footerContent} language={landing.languageCode} />
            </div>
          ) : null
        }
      />
    </>
  );
}

/** Read by position. A cursor alone is read from the cursor (spec 221 FR-005); `page` beside one was redirected. */
function isNumbered(pageRequest: ListingPageRequest, chrome: ListingChrome): boolean {
  return pageRequest.numbered && chrome.cursor === undefined;
}

/** The request's order, page size, view and cursor; a landing page takes no price bound. */
function listingChrome(search: ListingSearchParams): ListingChrome {
  const { minPrice: _min, maxPrice: _max, ...rest } = search;
  return parseChromeQuery(rest);
}

/** The page's products. The head and the page ask alike, so one render reads them once. */
function landingProducts(category: ResolvedCategory, landing: LandingPage, chrome: ListingChrome, pageRequest: ListingPageRequest, ctx: RequestContext) {
  return listProducts(
    {
      categorySlug: category.globalKey,
      attributeFilters: landingAttributeFilters(landing),
      ...(chrome.sort ? { sort: chrome.sort } : {}),
      limit: chrome.limit ?? LISTING_DEFAULT_PAGE_SIZE,
      ...(isNumbered(pageRequest, chrome) ? { page: pageRequest.page } : {}),
      ...(chrome.cursor ? { cursor: chrome.cursor } : {}),
    },
    ctx,
  );
}
