import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { categoryLogicalPath, LISTING_DEFAULT_PAGE_SIZE } from '@endora-commerce/contracts';
import { CategoryContent } from '../../../../../components/CategoryContent';
import { CategoryListing } from '../../../../../components/CategoryListing';
import { LandingPageLinks } from '../../../../../components/LandingPageLinks';
import { getCategoryTree, getFilters, listProducts } from '../../../../../lib/api/catalog';
import type { RequestContext } from '../../../../../lib/api/client';
import { getCategoryLandingPages } from '../../../../../lib/api/filter-landing-pages';
import { categoryNodeById } from '../../../../../lib/catalog/category-tree';
import { landingHrefOf, narrowedLandingState } from '../../../../../lib/catalog/landing-pages';
import { listingSearchParams, readListingPageRequest, withListingQuery, type ListingSearchParams } from '../../../../../lib/catalog/listing-page';
import { parseChromeQuery, type ListingChrome } from '../../../../../lib/catalog/listing-query';
import { localizedPath } from '../../../../../lib/i18n/navigation';
import { tForLocale } from '../../../../../lib/i18n/messages';
import { notFoundOrRedirect } from '../../../../../lib/redirects/lazy-resolve';
import { getServerContext } from '../../../../../lib/server-context';
import type { ResolvedCategory } from '../resolution';
import { landingAddress, landingAlternateLanguages, landingAttributeFilters, type LandingAddress, type LandingPage } from './resolution';

interface PageProps {
  params: Promise<{ slug: string; landing: string }>;
  searchParams: Promise<ListingSearchParams>;
}

/**
 * The head of a filter landing page (`specs/218-filter-landing-pages/` FR-012, FR-018, FR-019,
 * FR-023): the operator's title and description, and the page's **bare** address as canonical
 * whatever the request's query — the redirect of a filter state carries sort, view and tracking
 * parameters here. It is indexable whatever its number of filter values: the operator chose it.
 *
 * A page whose listing shows no product is served, but asks not to be indexed and names neither a
 * canonical nor other languages. A page past the last cursor is the same case.
 */
export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { slug, landing: segment } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const missing: Metadata = {
    title: tForLocale(locale)('commerce.listing.categoryNotFound'),
    robots: { index: false, follow: false },
  };
  const search = await searchParams;
  if (invalidPageNumber(search)) return missing;
  let address: LandingAddress;
  let empty: boolean;
  try {
    address = await landingAddress(slug, segment, ctx, modules);
    if (address.kind === 'missing') return missing;
    if (address.kind === 'redirect') return { robots: { index: false, follow: true } };
    const listing = await landingProducts(address.category, address.landing, listingChrome(search), ctx);
    empty = listing.data.length === 0;
  } catch {
    // The page reads the same and answers the failure.
    return missing;
  }
  const { landing } = address;
  const description = landing.metaDescription === null ? {} : { description: landing.metaDescription };
  if (empty) return { title: landing.title, ...description, robots: { index: false, follow: true } };
  const languages = landingAlternateLanguages(landing.paths);
  return {
    title: landing.title,
    ...description,
    robots: { index: true, follow: true },
    openGraph: { title: landing.title, ...description, url: landing.paths.canonical },
    alternates: { canonical: landing.paths.canonical, ...(languages ? { languages } : {}) },
  };
}

/**
 * A filter landing page, `/c/<category key>/<slug>`: the category's listing narrowed by the page's own
 * filters, under the operator's heading and between their two pieces of content.
 *
 * Sort, page size, view and the next page stay on this address. The filter form and the links that
 * remove a filter lead to the category, whose page sends a state with a landing page of its own there.
 * A filter or a price bound in this address's own query leads there too, added to the page's filters:
 * the page itself is always what the operator chose. A `page` that names no page is not found, as
 * on the category; one that does is ignored until the numbered listings of
 * `specs/221-numbered-pagination/` cover filtered states.
 *
 * Every status is decided before anything is returned.
 */
export default async function FilterLandingPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { slug, landing: segment } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const search = await searchParams;
  if (invalidPageNumber(search)) return await notFoundOrRedirect();

  const address = await landingAddress(slug, segment, ctx, modules);
  // Spec 213 — a redirect rule for the address may still answer it.
  if (address.kind === 'missing') return await notFoundOrRedirect();
  if (address.kind === 'redirect') {
    // Built for this request's language: it carries the prefix already.
    const target = withListingQuery(address.path, listingSearchParams(search));
    if (address.permanent) permanentRedirect(target);
    redirect(target);
  }

  const { category, landing } = address;
  const chrome = listingChrome(search);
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
  const [tree, products, filters, siblings] = await Promise.all([
    getCategoryTree(ctx),
    landingProducts(category, landing, chrome, ctx),
    getFilters(ctx, { categorySlug: category.globalKey, attributeFilters: selected }),
    getCategoryLandingPages(category.categoryId, ctx, modules),
  ]);
  const node = categoryNodeById(tree, category.categoryId);
  if (!node) return await notFoundOrRedirect();

  // As on a category page: past the first page the visitor is paging through products.
  const firstPage = chrome.cursor === undefined;
  return (
    <CategoryListing
      locale={locale}
      salesChannelCode={ctx.salesChannelCode}
      modules={modules}
      heading={landing.heading}
      productCount={null}
      trail={[
        { href: categoryPath, label: node.name },
        { href: landing.paths.canonical, label: landing.heading },
      ]}
      products={products}
      filters={filters}
      selected={selected}
      chrome={chrome}
      price={chrome.sort ? { sort: chrome.sort } : {}}
      basePath={landing.paths.canonical}
      filterPath={categoryPath}
      formAction={await localizedPath(categoryPath)}
      landingHref={landingHrefOf(siblings)}
      count={null}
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
  );
}

/** Whether `page` is one the category page answers "not found" for: no whole number in range, or a repeated one. */
function invalidPageNumber(search: ListingSearchParams): boolean {
  return readListingPageRequest(search, { textQuery: false }).param.kind === 'not-found';
}

/** The request's order, page size, view and cursor; a landing page takes no price bound. */
function listingChrome(search: ListingSearchParams): ListingChrome {
  const { minPrice: _min, maxPrice: _max, ...rest } = search;
  return parseChromeQuery(rest);
}

/** The page's products. The head and the page ask alike, so one render reads them once. */
function landingProducts(category: ResolvedCategory, landing: LandingPage, chrome: ListingChrome, ctx: RequestContext) {
  return listProducts(
    {
      categorySlug: category.globalKey,
      attributeFilters: landingAttributeFilters(landing),
      ...(chrome.sort ? { sort: chrome.sort } : {}),
      limit: chrome.limit ?? LISTING_DEFAULT_PAGE_SIZE,
      ...(chrome.cursor ? { cursor: chrome.cursor } : {}),
    },
    ctx,
  );
}
