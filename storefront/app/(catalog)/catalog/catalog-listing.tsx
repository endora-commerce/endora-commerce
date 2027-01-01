import type { ReactNode } from 'react';
import { LISTING_DEFAULT_PAGE_SIZE, type ProductListSort } from '@endora-commerce/contracts';
import { ProductGrid } from '../../../components/ProductGrid';
import { FilterPanel } from '../../../components/FilterPanel';
import { ListingHeading } from '../../../components/ListingHeading';
import { listingPageHref, Pagination } from '../../../components/Pagination';
import { NumberedListingPagination } from '../../../components/NumberedListingPagination';
import { Breadcrumbs } from '../../../components/Breadcrumbs';
import { CatalogToolbar } from '../../../components/CatalogToolbar';
import { MobileFilterSheet } from '../../../components/mobile/MobileFilterSheet';
import { listProducts, getProductCount, type ListProductsResponse } from '../../../lib/api/catalog';
import { getListingFilters } from '../../../lib/catalog/listing-filters';
import type { ListingPageRequest, ListingSearchParams } from '../../../lib/catalog/listing-page';
import {
  parseCatalogPriceQuery,
  parsePriceBounds,
  parseSortParam,
  priceControlsActive,
  priceFieldBasis,
} from '../../../lib/catalog-price-query';
import { tForLocale } from '../../../lib/i18n/messages';
import { moduleActionPresence } from '../../../lib/module-action-presence';
import { notFoundOrRedirect } from '../../../lib/redirects/lazy-resolve';
import { readProductRatings } from '../../../lib/reviews/product-reviews-read';
import { getServerContext } from '../../../lib/server-context';
import { pageOrigin } from '../../../lib/seo/page-origin';

/**
 * The whole catalogue's listing, as `/catalog` and `/search` render it — SSR, with a hidden-form
 * filter panel that round-trips through the URL. Await it in the page component, before anything is
 * returned: it decides whether page N exists (`specs/221-numbered-pagination/`, FR-003).
 *
 * `pageRequest` is what the route read from `page`; `null` is a route with no page numbers
 * (`/search`), whose listing always keeps "Next" by cursor and ignores `page`.
 *
 * `onProducts` is handed the page's own product read, so that a caller which needs it reads nothing twice.
 */
export async function catalogListing(
  params: ListingSearchParams,
  pageRequest: ListingPageRequest | null,
  onProducts?: (products: ListProductsResponse) => void,
): Promise<ReactNode> {
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);

  const query = parseQuery(params);
  const priceQuery = parseCatalogPriceQuery(params);
  // A cursor alone is today's listing (FR-005); `page` with a cursor was redirected above.
  const numbered = pageRequest !== null && pageRequest.numbered && query.list.cursor === undefined;
  const page = pageRequest?.page ?? 1;
  // The query every link starts from: a view switch keeps `page` (FR-032); the control, the sort,
  // the page size and the filters drop it.
  if (page >= 2) query.baseQuery['page'] = String(page);
  const pageSize = query.list.limit ?? LISTING_DEFAULT_PAGE_SIZE;
  // Spec 221 (FR-033) — the count, beside the page and never before it; it never rejects.
  const countRead = numbered ? getProductCount({}, ctx).catch(() => null) : null;
  const { minPrice, maxPrice } = priceQuery;
  const priceRange = minPrice !== undefined || maxPrice !== undefined ? { minPrice, maxPrice } : null;
  const { attributeFilters } = query.list;

  const [products, filters, rangeCount] = await Promise.all([
    // Always at the page size the toolbar shows, never the API's own default (FR-005). A numbered
    // page is read by position, page 1 included, so its "next" is page 2's address, not a cursor.
    listProducts({ ...query.list, limit: pageSize, ...(numbered ? { page } : {}) }, ctx),
    // Issue #1326 — the counts of the listed result set, not the catalogue's;
    // issue #1380 — under the selected filters too, as the listing is.
    getListingFilters(ctx, {
      ...(query.list.q !== undefined ? { q: query.list.q } : {}),
      ...(attributeFilters !== undefined ? { attributeFilters } : {}),
      ...priceRange,
    }),
    // Issue #3437 — how many products a price range leaves. No count takes a text query.
    priceRange !== null && !query.list.q?.trim()
      ? getProductCount({ ...(attributeFilters !== undefined ? { attributeFilters } : {}), ...priceRange }, ctx).catch(() => null)
      : null,
  ]);
  onProducts?.(products);
  // Spec 221 (FR-003) — a page that holds nothing for this visitor is not found: from the page read,
  // never from the count, and before the count's boundary is returned, so the status is 404.
  if (page >= 2 && products.data.length === 0) return await notFoundOrRedirect({ onlyPageNumber: true });
  // An older backend ignores `page` and sends no `pageInfo`: today's page, cursor and all.
  const pageInfo = numbered ? products.pageInfo : undefined;
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;
  const priceBasis = priceFieldBasis(products.capabilities);
  const ratings = await readProductRatings(products.data.map((product) => product.id), { ctx, modules });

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
      <Breadcrumbs locale={locale} origin={(await pageOrigin()).toString()}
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
            priceBasis={priceBasis}
            selectedPriceRange={{ min: priceQuery.minPrice, max: priceQuery.maxPrice }}
          />
        </div>
        <div>
          <div className={`industria-catalog__title${rangeCount === null ? ' mb-4' : ''}`}>
            <div>
              <ListingHeading listing={listingPageHref('/catalog', query.baseQuery, 1)} page={pageInfo?.page}>
                {heading}
              </ListingHeading>
              {rangeCount === null ? null : <p>{t.plural('commerce.listing.productCount', rangeCount)}</p>}
            </div>
          </div>
          <CatalogToolbar
            shown={products.data.length}
            {...(pageInfo ? { page: pageInfo.page } : {})}
            sort={query.list.sort ?? 'relevance'}
            limit={pageSize}
            view={query.view}
            baseQuery={query.baseQuery}
            locale={locale}
            priceOrdering={priceOrdering}
            ratingOrdering={products.capabilities?.ratingOrdering === true}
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
                  priceBasis={priceBasis}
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
            ratings={ratings}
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
  const priceBounds = parsePriceBounds(raw);
  for (const [key, bound] of Object.entries(priceBounds)) baseQuery[key] = String(bound);
  return {
    list: {
      ...(q !== undefined ? { q } : {}),
      ...(sort !== undefined ? { sort } : {}),
      ...(limit !== undefined ? { limit } : {}),
      ...priceBounds,
      ...(baseQuery['cursor'] !== undefined ? { cursor: baseQuery['cursor'] } : {}),
      ...(Object.keys(attributeFilters).length > 0 ? { attributeFilters } : {}),
    },
    view,
    baseQuery,
  };
}
