import type { Metadata } from 'next';
import { withoutRedirectedAlternates } from '../../../../lib/seo/hreflang-redirects';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { CategoryContent } from '../../../../components/CategoryContent';
import { CategoryListing } from '../../../../components/CategoryListing';
import { LandingPageLinks } from '../../../../components/LandingPageLinks';
import { SubcategoryLinks } from '../../../../components/SubcategoryLinks';
import { listingNoindex } from '../../../../lib/seo/listing-metadata';
import { withSeoMetaOverrides } from '../../../../lib/seo/seo-meta-overrides';
import { getSeoMetaOverrides } from '../../../../lib/api/seo-meta';
import { getPageDirectives } from '../../../../lib/api/seo-directives';
import { pageHeadMetadata } from '../../../../lib/seo/page-head';
import {
  getCategoryPageContent,
  getCategoryTree,
  getProductCount,
  listProducts,
  resolveCategoryKey,
} from '../../../../lib/api/catalog';
import { getListingFilters } from '../../../../lib/catalog/listing-filters';
import {
  categoryLogicalPath,
  LISTING_DEFAULT_PAGE_SIZE,
  type CategoryKeyResolution,
} from '@endora-commerce/contracts';
import { PageLanguagePathsMarker } from '../../../../components/PageLanguagePathsMarker';
import { pageLanguagePaths } from '../../../../lib/i18n/page-languages';
import { getServerContext } from '../../../../lib/server-context';
import { notFoundOrRedirect } from '../../../../lib/redirects/lazy-resolve';
import { tForLocale } from '../../../../lib/i18n/messages';
import { parseCatalogPriceQuery } from '../../../../lib/catalog-price-query';
import { getCategoryLandingPages } from '../../../../lib/api/filter-landing-pages';
import { routeSegment } from '../../../../lib/route-segment';
import { categoryAncestorCrumbs, categoryNodeById } from '../../../../lib/catalog/category-tree';
import { landingHrefOf, landingRedirectFor } from '../../../../lib/catalog/landing-pages';
import { collectAttributeFilters, parseChromeQuery } from '../../../../lib/catalog/listing-query';
import { localizedPath } from '../../../../lib/i18n/navigation';
import { readProductRatings } from '../../../../lib/reviews/product-reviews-read';
import {
  listingPageCanonical,
  listingPageHeadFields,
  readListingPageRequest,
  withListingQuery,
} from '../../../../lib/catalog/listing-page';
import { categoryAlternateLanguages, categoryForKey } from './resolution';
import { pageOrigin } from '../../../../lib/seo/page-origin';

interface PageProps {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Indexable (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010/FR-012). The
 * canonical is the category's bare path: filters, sort and the cursor are
 * facets of one listing, and a crawler that indexed each combination would
 * index the same products dozens of times.
 *
 * Feature 214 — the key first: a category's key may differ per channel and per
 * channel language, so the canonical, the `hreflang` alternates and `x-default`
 * are the resolve's `paths`, built by the backend for the effective key in each
 * language. A key that redirects has no metadata of its own: the page answers
 * the redirect, so nothing here is indexed.
 *
 * A category that does not resolve is `noindex` rather than canonical —
 * `page.tsx` answers it with `notFound()`, and a canonical on a 404 would be a
 * statement about a page nobody may fetch.
 *
 * Issue #2688 — the title, description and sharing card take the operator's
 * SEO overrides for this category in the request language, where `seo` holds
 * them; every other field, and the whole head while `seo` is off, is the
 * category's own.
 *
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §3) — page N ≥ 2 of the plain series
 * (no filter, the default order, the default page size; any view) names itself canonical at
 * `<canonical>?page=N`; at another page size it names the bare listing (FR-020, FR-021). From page 2
 * there are no language alternates — another language may hold fewer products (FR-022) — and the
 * title, the description if there is one and the sharing card end in " – page N", after the SEO
 * overrides (FR-023).
 * That is page N's own head (S); spec 220's `resolvePageHead` then applies the category's own robots
 * directive and canonical override to it, as to every state of the listing (below). The channel's
 * default robots stays the middleware's, as on page 1 (FR-024). Whether page N
 * exists is never decided here — the page component reads it for the visitor (FR-003); a `page` that
 * is malformed is not found whatever the listing holds, so its head is `missing`.
 *
 * `specs/218-filter-landing-pages/` (`contracts/seo-listing-robots.md`) — with as many filters as the
 * channel's *Do not index filtered listings* names (two, unless an operator chose *Never*), a state is
 * `noindex, follow` and carries no canonical and no alternates.
 *
 * `specs/220-page-robots-canonical/` (`contracts/storefront-head.md`, `page-head-resolution.md` §3a,
 * FR-015) — every state of the listing (filters, sort, page size, view, cursor, page number) reads the
 * category's directives: its `noindex` makes the state `noindex` with no canonical and no alternates,
 * its active canonical override names the target with no alternates, page N included; otherwise
 * the state's own head, minus the excluded language versions. No directives (`seo` off, an older
 * backend, a failure) is the head as it was.
 */
export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const slug = routeSegment((await params).slug);
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const missing: Metadata = {
    title: t('commerce.listing.categoryNotFound'),
    robots: { index: false, follow: false },
  };
  // A caller that passes no query (a test, a tool) asks for page 1.
  const search = (await searchParams) ?? {};
  const pageRequest = readListingPageRequest(search, { textQuery: false });
  if (pageRequest.param.kind === 'not-found') return missing;
  const { page } = pageRequest;
  let resolution: CategoryKeyResolution;
  try {
    resolution = await resolveCategoryKey(slug, ctx);
  } catch {
    return missing;
  }
  if (resolution.kind === 'redirect') return { robots: { index: false, follow: true } };
  // Spec 220 — the category's own robots directive and canonical override, the same for every state
  // of its listing (FR-015). Started beside the tree; it never rejects, and `null` is today's head.
  const directivesRead = getPageDirectives({ entityType: 'category', entityId: resolution.categoryId }, ctx, modules);
  const node = categoryNodeById(await getCategoryTree(ctx), resolution.categoryId);
  if (!node) return missing;
  // Issue #3041 — no language at an address a public URL redirect rule covers; read beside the rest.
  const [overrides, directives, languages] = await Promise.all([
    getSeoMetaOverrides({ entityType: 'category', entityId: node.id }, ctx, modules),
    directivesRead,
    withoutRedirectedAlternates(page === 1 ? categoryAlternateLanguages(resolution.paths) : undefined),
  ]);
  const ownCanonical = listingPageCanonical(resolution.paths.canonical, page, pageRequest.canonical);
  // Spec 218's filter threshold, combined with the directives by the one resolver.
  const filtersNoindex = await listingNoindex('category', search);
  const pageHead = pageHeadMetadata({ canonical: ownCanonical, languages }, { listingNoindex: filtersNoindex, directives });
  // A category has a description only when an override gives it one, on every page number: `null`
  // keeps the layout's general sentence about the shop off a page about one category (issue #2955).
  // Issue #3213 — and a sharing card of its own, its name and its address, as a filter landing page
  // has, whatever is overridden: the SEO screen lists the name as its effective Open Graph title.
  const head = listingPageHeadFields(
    withSeoMetaOverrides({ title: node.name, description: null, openGraph: { title: node.name, url: ownCanonical } }, overrides),
    page,
    t,
  );
  return {
    title: head.title,
    description: head.description,
    openGraph: head.openGraph,
    // Spec 220 — `resolvePageHead` over this state's own canonical and alternates
    // (`page-head-resolution.md` §3a): the category's `noindex`, or spec 218's filter threshold, drops
    // both on every page number, its active canonical override replaces page N's own canonical too,
    // and otherwise page N keeps spec 221's (FR-020 – FR-022).
    ...(pageHead.robots !== undefined ? { robots: pageHead.robots } : {}),
    alternates: {
      canonical: pageHead.alternates.canonical,
      ...(pageHead.alternates.languages ? { languages: pageHead.alternates.languages } : {}),
    },
  };
}

/**
 * Category landing page. SSR over the catalog listing narrowed by
 * `categorySlug` — the category's Global key, the only key the listing's
 * `filter[category]` knows (feature 214, FR-014), whatever key the page was
 * opened by. The resolve and the tree are cached for 5 minutes; every category
 * write flushes `catalog:categories`.
 *
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §2, §5) — the plain listing (no
 * filter, the default order) is numbered: page N at `?page=N`, read by position with the count read
 * beside it. `page` is read first, before the key: a malformed one is not found, and every
 * respelling — with the key's own redirect when there is one — is **one** redirect. Page N ≥ 2 that
 * holds nothing for this visitor is not found, decided here from the page read and before anything
 * is returned, so before the boundary that waits for the count and before the status line is sent.
 * Filtered, re-ordered and price-bounded listings keep "Next" by cursor.
 */
export default async function CategoryPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const slug = routeSegment((await params).slug);
  const { ctx, locale, modules, urlState } = await getServerContext();
  const sp = await searchParams;

  // Spec 221 (FR-002 – FR-004) — `page` before the key, on the raw query.
  const pageRequest = readListingPageRequest(sp, { textQuery: false });
  // Spec 213 — like every 404 of this route, a redirect rule for the address may still answer it.
  if (pageRequest.param.kind === 'not-found') return await notFoundOrRedirect({ onlyPageNumber: true });
  const pageRedirect = pageRequest.param.kind === 'redirect' ? pageRequest.param : null;

  const priceQuery = parseCatalogPriceQuery(sp);
  const attributeFilters = collectAttributeFilters(sp);
  // Spec 218 (FR-014) — a filter state with a landing page of its own is that page's address, in one
  // redirect with the key's and `page`'s. Asked first, and only for a state that can equal one.
  const landingRedirect = await landingRedirectFor({
    key: slug,
    search: sp,
    attributeFilters,
    hasPriceBound: priceQuery.minPrice !== undefined || priceQuery.maxPrice !== undefined,
    ctx,
    modules,
  });
  if (landingRedirect) {
    if (landingRedirect.permanent) permanentRedirect(landingRedirect.path);
    redirect(landingRedirect.path);
  }

  // Feature 214 — the category this key names at this channel and language (or its redirect):
  // the tree no longer decides which category a key shows. A redirect keeps the request's
  // filters, sort and cursor — or carries the query `page` asks for, in the same hop; a key of no
  // category falls through to spec 213's redirects.
  const resolution = await categoryForKey(slug, ctx, sp, pageRedirect);
  if (pageRedirect) {
    const target = withListingQuery(await localizedPath(categoryLogicalPath(resolution.key)), pageRedirect.query);
    if (pageRedirect.permanent) permanentRedirect(target);
    redirect(target);
  }

  const parsed = parseChromeQuery(sp);
  const hasAttributeFilters = Object.keys(attributeFilters).length > 0;
  // A cursor alone is today's listing (FR-005); `page` with a cursor was redirected above.
  const numbered = pageRequest.numbered && parsed.cursor === undefined;
  const { page } = pageRequest;
  // The query every link starts from: a view switch keeps `page` (FR-032); the control, the sort,
  // the page size and the filters drop it.
  if (page >= 2) parsed.baseQuery['page'] = String(page);
  const pageSize = parsed.limit ?? LISTING_DEFAULT_PAGE_SIZE;
  // Spec 221 (FR-033) — the count, beside the page and never before it: the products do not wait
  // for it, and the control waits for it inside its own boundary. It never rejects.
  const countRead = numbered ? getProductCount({ categorySlug: resolution.globalKey }, ctx).catch(() => null) : null;

  // Issue #1380 — the counts of this category's listing under the selected
  // filters, not the whole catalogue's. Started before the tree is read: the
  // read needs the Global key, not the node. The no-op `catch` only keeps a page
  // that ends early (`notFound()`) from leaving it unhandled; it is awaited
  // with the listing below, where a refusal still fails the page.
  const { minPrice, maxPrice } = priceQuery;
  const priceRange = minPrice !== undefined || maxPrice !== undefined ? { minPrice, maxPrice } : null;
  const narrowing = {
    categorySlug: resolution.globalKey,
    ...(hasAttributeFilters ? { attributeFilters } : {}),
    ...priceRange,
  };
  const filtersRead = getListingFilters(ctx, narrowing);
  filtersRead.catch(() => undefined);
  // Issue #3437 — how many products a price range leaves in this category. Never rejects.
  const rangeCountRead = priceRange === null ? null : getProductCount(narrowing, ctx).catch(() => null);
  // Spec 218 — the category's landing pages, for the links. Never rejects; empty with the module off.
  const landingPagesRead = getCategoryLandingPages(resolution.categoryId, ctx, modules);

  const tree = await getCategoryTree(ctx);
  const node = categoryNodeById(tree, resolution.categoryId);
  // Spec 213 — a rule only this visitor may follow can still answer the address.
  if (!node) return notFoundOrRedirect();

  // The operator's content belongs to the category's landing view — the first
  // page of the listing. Past it, the visitor is paging through products and
  // the same introduction above every page is what pushes the grid out of
  // sight, so a request carrying a cursor, or for page 2 or more, does not read
  // it at all (spec 221 FR-014).
  const [products, pageContent, filters, landingPages, rangeCount] = await Promise.all([
    listProducts(
      {
        categorySlug: resolution.globalKey,
        ...(hasAttributeFilters ? { attributeFilters } : {}),
        ...(parsed.sort ? { sort: parsed.sort } : {}),
        // Always at the page size the toolbar shows, never the API's own default (FR-005). A
        // numbered page is read by position, page 1 included, so its "next" is page 2's address
        // rather than a cursor.
        limit: pageSize,
        ...(numbered ? { page } : {}),
        ...(parsed.cursor ? { cursor: parsed.cursor } : {}),
        ...(priceQuery.minPrice !== undefined ? { minPrice: priceQuery.minPrice } : {}),
        ...(priceQuery.maxPrice !== undefined ? { maxPrice: priceQuery.maxPrice } : {}),
      },
      ctx,
    ),
    parsed.cursor || page >= 2 ? null : getCategoryPageContent(node.id, ctx),
    filtersRead,
    landingPagesRead,
    rangeCountRead,
  ]);
  // Spec 221 (FR-003) — a page that holds nothing for this visitor is not found: from the page read,
  // never from the count, and here — before the count's boundary is returned — so the status is 404.
  if (page >= 2 && products.data.length === 0) return await notFoundOrRedirect({ onlyPageNumber: true });
  const ratings = await readProductRatings(products.data.map((product) => product.id), { ctx, modules });

  // The categories under this one belong to its landing view, like its content: not to page 2 and
  // further, and not to a listing the visitor has narrowed.
  const narrowed = hasAttributeFilters || priceRange !== null;
  const subcategories = parsed.cursor || page >= 2 || narrowed ? [] : node.children;

  // The page's own address: its effective key here, before the language prefix.
  const basePath = categoryLogicalPath(resolution.key);

  return (
    <>
      <PageLanguagePathsMarker paths={await pageLanguagePaths()} />
      <CategoryListing
        locale={locale}
        origin={(await pageOrigin()).toString()}
        urlState={urlState}
        salesChannelCode={ctx.salesChannelCode}
        modules={modules}
        heading={node.name}
        // Under a price range, the products it leaves; no number while that is not known.
        productCount={priceRange === null ? node.productCount : rangeCount}
        // Issue #3213 — every category above this one, then this one.
        trail={[...categoryAncestorCrumbs(tree, node.id), { href: basePath, label: node.name }]}
        products={products}
        ratings={ratings}
        filters={filters}
        selected={attributeFilters}
        chrome={parsed}
        price={priceQuery}
        basePath={basePath}
        filterPath={basePath}
        landingHref={landingHrefOf(landingPages)}
        count={countRead}
        intro={
          <>
            <SubcategoryLinks categories={subcategories} locale={locale} />
            <CategoryContent content={pageContent?.content} language={pageContent?.language} />
          </>
        }
        links={<LandingPageLinks pages={landingPages} locale={locale} />}
      />
    </>
  );
}
