import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { permanentRedirect, redirect } from 'next/navigation';
import { notFoundOrRedirect } from '../../../lib/redirects/lazy-resolve';
import { ProductGrid } from '../../../components/ProductGrid';
import { moduleActionPresence } from '../../../lib/module-action-presence';
import { FilterPanel } from '../../../components/FilterPanel';
import { Pagination } from '../../../components/Pagination';
import { NumberedListingPagination } from '../../../components/NumberedListingPagination';
import { Breadcrumbs } from '../../../components/Breadcrumbs';
import { CatalogToolbar } from '../../../components/CatalogToolbar';
import { MobileFilterSheet } from '../../../components/mobile/MobileFilterSheet';
import { listProducts, getFilters, getProductCount } from '../../../lib/api/catalog';
import { getServerContext } from '../../../lib/server-context';
import { tForLocale } from '../../../lib/i18n/messages';
import {
  parseCatalogPriceQuery,
  parsePriceBound,
  parseSortParam,
  priceControlsActive,
} from '../../../lib/catalog-price-query';
import { LISTING_DEFAULT_PAGE_SIZE, type ProductListSort } from '@endora-commerce/contracts';
import { seo } from './seo';
import { localizedAlternates, localizedPath } from '../../../lib/i18n/navigation';
import {
  hasTextQuery,
  listingPageCanonical,
  listingPageHeadFields,
  readListingPageRequest,
  withListingQuery,
} from '../../../lib/catalog/listing-page';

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
 * (FR-021). From page 2 there are no language alternates (FR-022), and the page's title and
 * description — the layout's, as on page 1 — end in " – page N" (FR-023). No robots of its own: the
 * channel's default is the middleware's (FR-024). Whether page N exists is the page component's to
 * decide (FR-003); a malformed `page` is not found whatever the listing holds.
 */
export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  // A caller that passes no query (a test, a tool) asks for page 1.
  const search = (await searchParams) ?? {};
  const pageRequest = readListingPageRequest(search, { textQuery: hasTextQuery(search) });
  if (pageRequest.param.kind === 'not-found') return { robots: { index: false, follow: false } };
  const { page } = pageRequest;
  const alternates = await localizedAlternates(seo.route);
  const head =
    page >= 2
      ? await (async () => {
          const t = tForLocale((await getServerContext()).locale);
          return listingPageHeadFields({ title: t('chrome.layout.title'), description: t('chrome.layout.description') }, page, t);
        })()
      : {};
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
 * Catalog listing — SSR, with a hidden-form filter panel that round-trips
 * through the URL. Same page handles `?q=…` search; the dedicated `/search`
 * route just defers to this listing.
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
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);

  // Spec 221 (FR-002, FR-003) — `page` before anything is read.
  const pageRequest = readListingPageRequest(params, { textQuery: hasTextQuery(params) });
  // Spec 213 — a redirect rule for the address (a former shop's paged URL) may still answer it.
  if (pageRequest.param.kind === 'not-found') return await notFoundOrRedirect();
  if (pageRequest.param.kind === 'redirect') {
    const target = withListingQuery(await localizedPath('/catalog'), pageRequest.param.query);
    if (pageRequest.param.permanent) permanentRedirect(target);
    redirect(target);
  }

  const query = parseQuery(params);
  const priceQuery = parseCatalogPriceQuery(params);
  // A cursor alone is today's listing (FR-005); `page` with a cursor was redirected above.
  const numbered = pageRequest.numbered && query.list.cursor === undefined;
  const { page } = pageRequest;
  // The query every link starts from: a view switch keeps `page` (FR-032); the control, the sort,
  // the page size and the filters drop it.
  if (page >= 2) query.baseQuery['page'] = String(page);
  const pageSize = query.list.limit ?? LISTING_DEFAULT_PAGE_SIZE;
  // Spec 221 (FR-033) — the count, beside the page and never before it; it never rejects.
  const countRead = numbered ? getProductCount({}, ctx).catch(() => null) : null;

  const [products, filters] = await Promise.all([
    // A numbered page is read by position at the page size shown, page 1 included, so its "next"
    // is page 2's address rather than a cursor.
    listProducts(numbered ? { ...query.list, page, limit: pageSize } : query.list, ctx),
    // Issue #1326 — the counts of the listed result set, not the catalogue's;
    // issue #1380 — under the selected filters too, as the listing is.
    getFilters(ctx, {
      ...(query.list.q !== undefined ? { q: query.list.q } : {}),
      ...(query.list.attributeFilters !== undefined ? { attributeFilters: query.list.attributeFilters } : {}),
    }),
  ]);
  // Spec 221 (FR-003) — a page that holds nothing for this visitor is not found: from the page read,
  // never from the count, and before the count's boundary is returned, so the status is 404.
  if (page >= 2 && products.data.length === 0) return await notFoundOrRedirect();
  // An older backend ignores `page` and sends no `pageInfo`: today's page, cursor and all.
  const pageInfo = numbered ? products.pageInfo : undefined;
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;

  const heading = query.list.q
    ? `${t('common.searchAction')}: ${query.list.q}`
    : t('catalog.heading');

  const selectedFilters = query.list.attributeFilters ?? {};
  const activeFilterCount = Object.values(selectedFilters).reduce((n, vs) => n + vs.length, 0);
  const clearHref = buildClearHref('/catalog', query.baseQuery);
  const filterLabels = {
    filters: t('catalog.filters'),
    clear: t('commerce.listing.clearFilters'),
    // The sheet fills `{count}`; the form is chosen here, where the count is known.
    applyTemplate: t.plural('commerce.listing.showResults', products.data.length, { count: '{count}' }),
    close: t('commerce.common.close'),
  };

  return (
    <div className="mx-auto max-w-[1360px] px-[24px]">
      <Breadcrumbs locale={locale}
        crumbs={[
          { href: '/', label: t('nav.home') },
          { href: '/catalog', label: t('catalog.heading') },
        ]}
      />
      <div className="industria-catalog">
        <div className="max-md:hidden">
          <FilterPanel
            filters={filters}
            selected={selectedFilters}
            baseQuery={query.baseQuery}
            basePath="/catalog"
            locale={locale}
            priceRange={priceOrdering}
            selectedPriceRange={{ min: priceQuery.minPrice, max: priceQuery.maxPrice }}
          />
        </div>
        <div>
          <div className="industria-catalog__title">
            <div>
              <h1>{heading}</h1>
              <p>
                {t.plural('commerce.listing.productCount', products.data.length)}
              </p>
            </div>
          </div>
          <CatalogToolbar
            shown={products.data.length}
            {...(pageInfo ? { page: pageInfo.page } : {})}
            sort={query.list.sort ?? 'relevance'}
            limit={query.list.limit ?? 24}
            view={query.view}
            baseQuery={query.baseQuery}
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
                  selected={selectedFilters}
                  baseQuery={query.baseQuery}
                  basePath="/catalog"
                  locale={locale}
                  priceRange={priceOrdering}
                  selectedPriceRange={{ min: priceQuery.minPrice, max: priceQuery.maxPrice }}
                  variant="sheet"
                />
              </MobileFilterSheet>
            }
          />
          <ProductGrid
            products={products.data}
            locale={locale}
            columns={3}
            view={query.view}
            salesChannelCode={ctx.salesChannelCode}
            more={products.pagination.hasMore}
            presence={moduleActionPresence(modules)}
          />
          {pageInfo && countRead ? (
            <NumberedListingPagination
              basePath="/catalog"
              baseQuery={query.baseQuery}
              page={pageInfo.page}
              hasMore={products.pagination.hasMore}
              count={countRead}
              pageSize={pageInfo.pageSize}
              locale={locale}
            />
          ) : (
            <Pagination
              basePath="/catalog"
              baseQuery={query.baseQuery}
              nextCursor={products.pagination.cursor}
              hasMore={products.pagination.hasMore}
              locale={locale}
            />
          )}
        </div>
      </div>
    </div>
  );
}

/**
 * Build the "clear all filters" href: keep the chrome query (sort/limit/q)
 * but drop the pagination cursor and page and every applied attribute filter.
 */
function buildClearHref(basePath: string, baseQuery: Record<string, string>): string {
  const params = new URLSearchParams(
    Object.entries(baseQuery).filter(([k]) => k !== 'cursor' && k !== 'page'),
  );
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function parseQuery(raw: Record<string, string | string[] | undefined>): {
  list: {
    q?: string | undefined;
    cursor?: string | undefined;
    sort?: ProductListSort | undefined;
    limit?: 24 | 48 | 96 | undefined;
    attributeFilters?: Record<string, string[]> | undefined;
    minPrice?: number | undefined;
    maxPrice?: number | undefined;
  };
  view: 'grid' | 'list';
  baseQuery: Record<string, string>;
} {
  const baseQuery: Record<string, string> = {};
  const attributeFilters: Record<string, string[]> = {};
  let q: string | undefined;
  let sort: ProductListSort | undefined;
  let limit: 24 | 48 | 96 | undefined;
  let view: 'grid' | 'list' = 'grid';
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    if (key === 'q' && typeof value === 'string') {
      q = value;
      baseQuery['q'] = value;
      continue;
    }
    if (key === 'sort' && typeof value === 'string') {
      const parsedSort = parseSortParam(value);
      if (parsedSort !== undefined) {
        sort = parsedSort;
        baseQuery['sort'] = parsedSort;
      }
      continue;
    }
    if ((key === 'minPrice' || key === 'maxPrice') && typeof value === 'string') {
      const bound = parsePriceBound(value);
      if (bound !== undefined) baseQuery[key] = String(bound);
      continue;
    }
    if (key === 'limit' && typeof value === 'string') {
      const n = Number(value);
      if (n === 24 || n === 48 || n === 96) {
        limit = n;
        baseQuery['limit'] = String(n);
      }
      continue;
    }
    if (key === 'view' && typeof value === 'string') {
      if (value === 'list') {
        view = 'list';
        baseQuery['view'] = 'list';
      }
      continue;
    }
    if (key === 'cursor' && typeof value === 'string') {
      baseQuery['cursor'] = value;
      continue;
    }
    const attrMatch = /^filter\[attr\.([^\]]+)\]$/.exec(key);
    if (attrMatch && attrMatch[1]) {
      const values = Array.isArray(value) ? value.map(String) : [String(value)];
      attributeFilters[attrMatch[1]] = values;
    }
  }
  const minPrice = parsePriceBound(raw['minPrice']);
  const maxPrice = parsePriceBound(raw['maxPrice']);
  return {
    list: {
      ...(q !== undefined ? { q } : {}),
      ...(sort !== undefined ? { sort } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...(minPrice !== undefined ? { minPrice } : {}),
      ...(maxPrice !== undefined ? { maxPrice } : {}),
      ...(baseQuery['cursor'] !== undefined ? { cursor: baseQuery['cursor'] } : {}),
      ...(Object.keys(attributeFilters).length > 0 ? { attributeFilters } : {}),
    },
    view,
    baseQuery,
  };
}
