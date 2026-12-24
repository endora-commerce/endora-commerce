import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { ProductGrid } from '../../../components/ProductGrid';
import { moduleActionPresence } from '../../../lib/module-action-presence';
import { FilterPanel } from '../../../components/FilterPanel';
import { Pagination } from '../../../components/Pagination';
import { Breadcrumbs } from '../../../components/Breadcrumbs';
import { CatalogToolbar } from '../../../components/CatalogToolbar';
import { MobileFilterSheet } from '../../../components/mobile/MobileFilterSheet';
import { listProducts, getFilters } from '../../../lib/api/catalog';
import { getServerContext } from '../../../lib/server-context';
import { readProductRatings } from '../../../lib/reviews/product-reviews-read';
import { tForLocale } from '../../../lib/i18n/messages';
import {
  parseCatalogPriceQuery,
  parsePriceBound,
  parseSortParam,
  priceControlsActive,
} from '../../../lib/catalog-price-query';
import type { ProductListSort } from '@endora-commerce/contracts';
import { seo } from './seo';
import { localizedAlternates } from '../../../lib/i18n/navigation';

/**
 * Indexable (`specs/098-storefront-ssr-seo-a11y-suite/`, FR-010/FR-012). The
 * canonical is the bare path: the filter, sort and pagination query strings
 * this page accepts are facets of one listing, and pointing every one of them
 * at the same canonical is what stops a crawler indexing them as separate
 * pages.
 */
export async function generateMetadata(): Promise<Metadata> {
  const [alternates, { locale }] = await Promise.all([localizedAlternates(seo.route), getServerContext()]);
  return {
    // Its own, or the page carries the layout's title, which is the home page's.
    title: tForLocale(locale)('catalog.heading'),
    // Feature 167 — canonical under the language prefix, with hreflang alternates.
    alternates: { ...alternates, canonical: alternates.canonical },
  };
}

interface PageProps {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

/**
 * Catalog listing — SSR, with cursor pagination and a hidden-form filter
 * panel that round-trips through the URL. Same page handles `?q=…`
 * search; the dedicated `/search` route just defers to this listing.
 */
export default async function CatalogPage({ searchParams }: PageProps): Promise<ReactNode> {
  const params = await searchParams;
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const query = parseQuery(params);
  const priceQuery = parseCatalogPriceQuery(params);

  const [products, filters] = await Promise.all([
    listProducts(query.list, ctx),
    // Issue #1326 — the counts of the listed result set, not the catalogue's;
    // issue #1380 — under the selected filters too, as the listing is.
    getFilters(ctx, {
      ...(query.list.q !== undefined ? { q: query.list.q } : {}),
      ...(query.list.attributeFilters !== undefined ? { attributeFilters: query.list.attributeFilters } : {}),
    }),
  ]);
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;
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
            ratings={ratings}
          />
          <Pagination
            basePath="/catalog"
            baseQuery={query.baseQuery}
            nextCursor={products.pagination.cursor}
            hasMore={products.pagination.hasMore}
            locale={locale}
          />
        </div>
      </div>
    </div>
  );
}

/**
 * Build the "clear all filters" href: keep the chrome query (sort/limit/q)
 * but drop the pagination cursor and every applied attribute filter.
 */
function buildClearHref(basePath: string, baseQuery: Record<string, string>): string {
  const params = new URLSearchParams(
    Object.entries(baseQuery).filter(([k]) => k !== 'cursor'),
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
