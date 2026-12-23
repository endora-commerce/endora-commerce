import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { Breadcrumbs } from '../../../../components/Breadcrumbs';
import { FilterPanel } from '../../../../components/FilterPanel';
import { ProductGrid } from '../../../../components/ProductGrid';
import { moduleActionPresence } from '../../../../lib/module-action-presence';
import { Pagination } from '../../../../components/Pagination';
import { NumberedListingPagination } from '../../../../components/NumberedListingPagination';
import { CatalogToolbar } from '../../../../components/CatalogToolbar';
import { CategoryContent } from '../../../../components/CategoryContent';
import { MobileFilterSheet } from '../../../../components/mobile/MobileFilterSheet';
import { Hook } from '../../../../components/Hook';
import { JsonLd } from '../../../../lib/seo/JsonLd';
import { absoluteUrl } from '../../../../lib/seo/site-url';
import { withSeoMetaOverrides } from '../../../../lib/seo/seo-meta-overrides';
import { getSeoMetaOverrides } from '../../../../lib/api/seo-meta';
import { getPageDirectives } from '../../../../lib/api/seo-directives';
import { pageHeadMetadata } from '../../../../lib/seo/page-head';
import {
  getCategoryPageContent,
  getCategoryTree,
  getFilters,
  getProductCount,
  listProducts,
  resolveCategoryKey,
} from '../../../../lib/api/catalog';
import {
  categoryLogicalPath,
  LISTING_DEFAULT_PAGE_SIZE,
  type CategoryKeyResolution,
  type CategoryNode,
  type ProductListSort,
} from '@endora-commerce/contracts';
import { getServerContext } from '../../../../lib/server-context';
import { notFoundOrRedirect } from '../../../../lib/redirects/lazy-resolve';
import { tForLocale } from '../../../../lib/i18n/messages';
import {
  parseCatalogPriceQuery,
  parsePriceBound,
  parseSortParam,
  priceControlsActive,
} from '../../../../lib/catalog-price-query';
import { localizedPath } from '../../../../lib/i18n/navigation';
import {
  listingPageCanonical,
  listingPageHeadFields,
  readListingPageRequest,
  withListingQuery,
} from '../../../../lib/catalog/listing-page';
import { categoryAlternateLanguages, categoryForKey } from './resolution';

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
 * title, the description and the sharing card end in " – page N", after the SEO overrides (FR-023).
 * That is page N's own head (S); spec 220's `resolvePageHead` then applies the category's own robots
 * directive and canonical override to it, as to every state of the listing (below). The channel's
 * default robots stays the middleware's, as on page 1 (FR-024). Whether page N
 * exists is never decided here — the page component reads it for the visitor (FR-003); a `page` that
 * is malformed is not found whatever the listing holds, so its head is `missing`.
 *
 * `specs/220-page-robots-canonical/` (`contracts/storefront-head.md`, `page-head-resolution.md` §3a,
 * FR-015) — every state of the listing (filters, sort, page size, view, cursor, page number) reads the
 * category's directives: its `noindex` makes the state `noindex` with no canonical and no alternates,
 * its active canonical override names the target with no alternates, page N included; otherwise
 * the state's own head, minus the excluded language versions. No directives (`seo` off, an older
 * backend, a failure) is the head as it was.
 */
export async function generateMetadata({ params, searchParams }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const missing: Metadata = {
    title: t('commerce.listing.categoryNotFound'),
    robots: { index: false, follow: false },
  };
  // A caller that passes no query (a test, a tool) asks for page 1.
  const pageRequest = readListingPageRequest((await searchParams) ?? {}, { textQuery: false });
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
  const languages = page === 1 ? categoryAlternateLanguages(resolution.paths) : undefined;
  const [overrides, directives] = await Promise.all([
    getSeoMetaOverrides({ entityType: 'category', entityId: node.id }, ctx, modules),
    directivesRead,
  ]);
  const ownCanonical = listingPageCanonical(resolution.paths.canonical, page, pageRequest.canonical);
  // `listingNoindex` is spec 218's filter threshold (`listingIsNoindex`), which is not on this
  // route's base yet: `false` until spec 218 PR-9 lands and folds `listingMetadata` in here.
  const pageHead = pageHeadMetadata({ canonical: ownCanonical, languages }, { listingNoindex: false, directives });
  // Page 1 without an override shows the layout's description; page N shows the same one with its
  // suffix, so no two pages of the series share a description (FR-023).
  const ownHead = page >= 2 ? { title: node.name, description: t('chrome.layout.description') } : { title: node.name };
  const head = listingPageHeadFields(
    withSeoMetaOverrides(ownHead, overrides, {
      title: node.name,
      url: ownCanonical,
    }),
    page,
    t,
  );
  return {
    title: head.title,
    // Only when an override holds one: a `description` key set to `undefined` would replace
    // the layout's default with nothing (issue #2781).
    ...(head.description !== undefined ? { description: head.description } : {}),
    openGraph: head.openGraph,
    // Spec 220 — `resolvePageHead` over this state's own canonical and alternates
    // (`page-head-resolution.md` §3a): the category's `noindex` drops both on every page number, its
    // active canonical override replaces page N's own canonical too, and otherwise page N keeps
    // spec 221's (FR-020 – FR-022).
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
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const sp = await searchParams;

  // Spec 221 (FR-002 – FR-004) — `page` before the key, on the raw query.
  const pageRequest = readListingPageRequest(sp, { textQuery: false });
  // Spec 213 — like every 404 of this route, a redirect rule for the address may still answer it.
  if (pageRequest.param.kind === 'not-found') return await notFoundOrRedirect();
  const pageRedirect = pageRequest.param.kind === 'redirect' ? pageRequest.param : null;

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
  const priceQuery = parseCatalogPriceQuery(sp);
  const attributeFilters = collectAttributeFilters(sp);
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
  // with the listing below, where a failure still fails the page.
  const filtersRead = getFilters(ctx, {
    categorySlug: resolution.globalKey,
    ...(hasAttributeFilters ? { attributeFilters } : {}),
  });
  filtersRead.catch(() => undefined);

  const tree = await getCategoryTree(ctx);
  const node = categoryNodeById(tree, resolution.categoryId);
  // Spec 213 — a rule only this visitor may follow can still answer the address.
  if (!node) return notFoundOrRedirect();

  // The operator's content belongs to the category's landing view — the first
  // page of the listing. Past it, the visitor is paging through products and
  // the same introduction above every page is what pushes the grid out of
  // sight, so a request carrying a cursor, or for page 2 or more, does not read
  // it at all (spec 221 FR-014).
  const [products, pageContent, filters] = await Promise.all([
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
  ]);
  // Spec 221 (FR-003) — a page that holds nothing for this visitor is not found: from the page read,
  // never from the count, and here — before the count's boundary is returned — so the status is 404.
  if (page >= 2 && products.data.length === 0) return await notFoundOrRedirect();
  // An older backend ignores `page` and sends no `pageInfo`: today's page, cursor and all.
  const pageInfo = numbered ? products.pageInfo : undefined;
  const firstPosition = pageInfo ? (pageInfo.page - 1) * pageInfo.pageSize + 1 : 1;
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;

  // The page's own address: its effective key here, before the language prefix.
  const basePath = categoryLogicalPath(resolution.key);
  const activeFilterCount = Object.values(attributeFilters).reduce((n, vs) => n + vs.length, 0);
  const clearParams = new URLSearchParams(
    Object.entries(parsed.baseQuery).filter(([k]) => k !== 'cursor' && k !== 'page'),
  );
  const clearHref = clearParams.toString() ? `${basePath}?${clearParams.toString()}` : basePath;
  const filterLabels = {
    filters: t('catalog.filters'),
    clear: t('commerce.listing.clearFilters'),
    // The sheet fills `{count}`; the form is chosen here, where the count is known.
    applyTemplate: t.plural('commerce.listing.showResults', products.data.length, { count: '{count}' }),
    close: t('commerce.common.close'),
  };

  return (
    <div className="mx-auto max-w-[1360px] px-[24px]">
      {/*
        `ItemList` over the products this page actually listed, in the order it
        listed them — the second type `seo.ts` declares. The trail beside it is
        `Breadcrumbs`' own `BreadcrumbList`.
      */}
      <JsonLd
        data={{
          '@context': 'https://schema.org',
          '@type': 'ItemList',
          name: node.name,
          numberOfItems: products.data.length,
          itemListElement: products.data.map((product, index) => ({
            '@type': 'ListItem',
            position: firstPosition + index,
            url: absoluteUrl(`/p/${product.slug}`),
            name: product.name,
          })),
        }}
      />
      <Breadcrumbs locale={locale}
        crumbs={[
          { href: '/', label: t('nav.home') },
          { href: '/catalog', label: t('catalog.heading') },
          { href: basePath, label: node.name },
        ]}
      />
      <Hook code="category.top" />
      <div className="industria-catalog">
        <div className="max-md:hidden">
          <FilterPanel
            filters={filters}
            selected={attributeFilters}
            baseQuery={parsed.baseQuery}
            basePath={basePath}
            locale={locale}
            priceRange={priceOrdering}
            selectedPriceRange={{ min: priceQuery.minPrice, max: priceQuery.maxPrice }}
          />
        </div>
        <div>
          <div className="industria-catalog__title">
            <div>
              <h1>{node.name}</h1>
              <p>
                {t.plural('commerce.listing.productCount', node.productCount)}
              </p>
            </div>
          </div>
          {/*
            Below the heading and above the toolbar and the grid: the page's
            `h1` stays the category's name, and the authored content reads as
            the introduction to the listing it sits on. Nothing is rendered
            when the operator authored nothing.
          */}
          <CategoryContent content={pageContent?.content} language={pageContent?.language} />
          <CatalogToolbar
            shown={products.data.length}
            {...(pageInfo ? { page: pageInfo.page } : {})}
            sort={parsed.sort ?? 'relevance'}
            limit={pageSize}
            view={parsed.view}
            baseQuery={parsed.baseQuery}
            locale={locale}
            priceOrdering={priceOrdering}
            priceControlsActive={priceOrdering && priceControlsActive(priceQuery)}
            filtersSlot={
              <MobileFilterSheet
                key="mobile-filter-sheet"
                resultCount={products.data.length}
                locale={locale}
                activeFilterCount={activeFilterCount}
                clearHref={clearHref}
                labels={filterLabels}
              >
                <FilterPanel
                  filters={filters}
                  selected={attributeFilters}
                  priceRange={priceOrdering}
                  selectedPriceRange={{ min: priceQuery.minPrice, max: priceQuery.maxPrice }}
                  baseQuery={parsed.baseQuery}
                  basePath={basePath}
                  locale={locale}
                  variant="sheet"
                />
              </MobileFilterSheet>
            }
          />
          <ProductGrid
            products={products.data}
            locale={locale}
            columns={3}
            view={parsed.view}
            salesChannelCode={ctx.salesChannelCode}
            more={products.pagination.hasMore}
            presence={moduleActionPresence(modules)}
          />
          {pageInfo && countRead ? (
            <NumberedListingPagination
              basePath={basePath}
              baseQuery={parsed.baseQuery}
              page={pageInfo.page}
              hasMore={products.pagination.hasMore}
              count={countRead}
              pageSize={pageInfo.pageSize}
              locale={locale}
            />
          ) : (
            <Pagination
              basePath={basePath}
              baseQuery={parsed.baseQuery}
              nextCursor={products.pagination.cursor}
              hasMore={products.pagination.hasMore}
              locale={locale}
            />
          )}
        </div>
      </div>
      <Hook code="category.bottom" />
    </div>
  );
}

function categoryNodeById(tree: readonly CategoryNode[], id: string): CategoryNode | null {
  for (const node of tree) {
    if (node.id === id) return node;
    const child = categoryNodeById(node.children, id);
    if (child) return child;
  }
  return null;
}

function collectAttributeFilters(
  raw: Record<string, string | string[] | undefined>,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    const m = /^filter\[attr\.([^\]]+)\]$/.exec(key);
    if (m && m[1]) {
      out[m[1]] = Array.isArray(value) ? value.map(String) : [String(value)];
    }
  }
  return out;
}

function parseChromeQuery(raw: Record<string, string | string[] | undefined>): {
  sort?: ProductListSort;
  limit?: 24 | 48 | 96;
  cursor?: string;
  view: 'grid' | 'list';
  baseQuery: Record<string, string>;
} {
  const baseQuery: Record<string, string> = {};
  const sort = parseSortParam(raw['sort']);
  let limit: 24 | 48 | 96 | undefined;
  let cursor: string | undefined;
  let view: 'grid' | 'list' = 'grid';
  if (sort !== undefined) baseQuery['sort'] = sort;
  for (const key of ['minPrice', 'maxPrice'] as const) {
    const bound = parsePriceBound(raw[key]);
    if (bound !== undefined) baseQuery[key] = String(bound);
  }
  if (typeof raw['limit'] === 'string') {
    const n = Number(raw['limit']);
    if (n === 24 || n === 48 || n === 96) {
      limit = n;
      baseQuery['limit'] = String(n);
    }
  }
  if (typeof raw['view'] === 'string' && raw['view'] === 'list') {
    view = 'list';
    baseQuery['view'] = 'list';
  }
  if (typeof raw['cursor'] === 'string') {
    cursor = raw['cursor'];
    baseQuery['cursor'] = cursor;
  }
  return {
    ...(sort !== undefined ? { sort } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
    view,
    baseQuery,
  };
}
