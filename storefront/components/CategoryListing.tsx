import type { ReactNode } from 'react';
import { LISTING_DEFAULT_PAGE_SIZE, type FilterDefinition } from '@endora-commerce/contracts';
import { Breadcrumbs } from './Breadcrumbs';
import { CatalogToolbar } from './CatalogToolbar';
import { FilterPanel, type FilterPanelProps } from './FilterPanel';
import { Hook } from './Hook';
import { ListingHeading } from './ListingHeading';
import { NumberedListingPagination } from './NumberedListingPagination';
import { listingPageHref, Pagination } from './Pagination';
import { ProductGrid } from './ProductGrid';
import { MobileFilterSheet } from './mobile/MobileFilterSheet';
import type { listProducts } from '../lib/api/catalog';
import type { ModulePresenceSet } from '../lib/api/module-presence';
import type { ListingChrome } from '../lib/catalog/listing-query';
import { priceControlsActive, priceFieldBasis, type parseCatalogPriceQuery } from '../lib/catalog-price-query';
import { localizePath, type UrlLanguageState } from '../lib/i18n/locale-path';
import { tForLocale } from '../lib/i18n/messages';
import { moduleActionPresence } from '../lib/module-action-presence';
import type { ProductRatings } from '../lib/reviews/product-reviews-read';
import { JsonLd } from '../lib/seo/JsonLd';

export interface CategoryListingProps {
  locale: string;
  /** The page's origin (`pageOrigin()`), for the `ItemList` and the trail's structured data. */
  origin: string;
  urlState: UrlLanguageState;
  salesChannelCode: string | undefined;
  modules: ModulePresenceSet;
  /** The `h1`, and the name of the listing's `ItemList`. */
  heading: string;
  /** The number under the heading, or `null` for none. */
  productCount: number | null;
  /** The breadcrumb trail after "Home" and "Catalogue". */
  trail: { href: string; label: string }[];
  products: Awaited<ReturnType<typeof listProducts>>;
  /** The products' average ratings, from `readProductRatings`. */
  ratings: ProductRatings;
  /** `null`: the backend could not count them in time. */
  filters: FilterDefinition[] | null;
  /** The filter values the listing is narrowed by, shown as selected in the panel. */
  selected: Record<string, string[]>;
  chrome: ListingChrome;
  price: ReturnType<typeof parseCatalogPriceQuery>;
  /** The page's own address before the language prefix: what the pagination links. */
  basePath: string;
  /** The category's address: where removing a filter leads. The page's own on a category page. */
  filterPath: string;
  /** Where the filter form submits to, when that is not the page itself. */
  formAction?: string;
  /** The address of a filter state that has a page of its own (spec 218 FR-015). */
  landingHref?: FilterPanelProps['landingHref'];
  /** The count of a numbered listing (spec 221), read beside the page; `null` for a cursor listing. */
  count: Promise<number | null> | null;
  /** Below the heading, above the toolbar. */
  intro?: ReactNode;
  /** Between the introduction and the toolbar. */
  links?: ReactNode;
  /** Below the products and their pagination. */
  footer?: ReactNode;
}

/**
 * The listing of a category: the body of the category page and of a filter landing page
 * (`specs/218-filter-landing-pages/` T043). It reads nothing: the route resolves its address, reads
 * the products and decides the status before it renders this.
 */
export function CategoryListing(props: CategoryListingProps): ReactNode {
  const { locale, products, filters, chrome, basePath, filterPath } = props;
  const t = tForLocale(locale);
  const pageSize = chrome.limit ?? LISTING_DEFAULT_PAGE_SIZE;
  // An older backend ignores `page` and sends no `pageInfo`: today's page, cursor and all.
  const pageInfo = props.count ? products.pageInfo : undefined;
  const firstPosition = pageInfo ? (pageInfo.page - 1) * pageInfo.pageSize + 1 : 1;
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;
  const priceBasis = priceFieldBasis(products.capabilities);
  const activeFilterCount = Object.values(props.selected).reduce((n, vs) => n + vs.length, 0);
  const clearParams = new URLSearchParams(Object.entries(chrome.baseQuery).filter(([k]) => k !== 'cursor' && k !== 'page'));
  const clearHref = clearParams.toString() ? `${filterPath}?${clearParams.toString()}` : filterPath;
  const filterLabels = {
    filters: t('catalog.filters'),
    clear: t('commerce.listing.clearFilters'),
    // The sheet fills `{count}`; the form is chosen here, where the count is known.
    applyTemplate: t.plural('commerce.listing.showResults', products.data.length, { count: '{count}' }),
    close: t('commerce.common.close'),
  };
  const filterTarget = {
    ...(props.formAction !== undefined ? { formAction: props.formAction } : {}),
    ...(props.landingHref ? { landingHref: props.landingHref } : {}),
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
          name: props.heading,
          numberOfItems: products.data.length,
          itemListElement: products.data.map((product, index) => ({
            '@type': 'ListItem',
            position: firstPosition + index,
            // The address the card links to: the page's language, no redirect in between.
            url: new URL(localizePath(`/p/${product.slug}`, props.urlState), props.origin).toString(),
            name: product.name,
          })),
        }}
      />
      <Breadcrumbs locale={locale} origin={props.origin}
        crumbs={[
          { href: '/', label: t('nav.home') },
          { href: '/catalog', label: t('catalog.heading') },
          ...props.trail,
        ]}
      />
      <Hook code="category.top" />
      <div className="industria-catalog">
        <div className="max-md:hidden">
          <FilterPanel
            filters={filters}
            selected={props.selected}
            baseQuery={chrome.baseQuery}
            basePath={filterPath}
            {...filterTarget}
            locale={locale}
            priceRange={priceOrdering}
            priceBasis={priceBasis}
            selectedPriceRange={{ min: props.price.minPrice, max: props.price.maxPrice }}
          />
        </div>
        <div>
          <div className={`industria-catalog__title${props.productCount === null ? ' mb-4' : ''}`}>
            <div>
              <ListingHeading listing={listingPageHref(basePath, chrome.baseQuery, 1)} page={pageInfo?.page}>
                {props.heading}
              </ListingHeading>
              {props.productCount === null ? null : <p>{t.plural('commerce.listing.productCount', props.productCount)}</p>}
            </div>
          </div>
          {/*
            Below the heading and above the toolbar and the grid: the page's
            `h1` stays the listing's heading, and the authored content reads as
            the introduction to the listing it sits on. Nothing is rendered
            when the operator authored nothing.
          */}
          {props.intro}
          {props.links}
          <CatalogToolbar
            shown={products.data.length}
            {...(pageInfo ? { page: pageInfo.page } : {})}
            sort={chrome.sort ?? 'relevance'}
            limit={pageSize}
            view={chrome.view}
            baseQuery={chrome.baseQuery}
            locale={locale}
            priceOrdering={priceOrdering}
            ratingOrdering={products.capabilities?.ratingOrdering === true}
            priceControlsActive={priceOrdering && priceControlsActive(props.price)}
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
                  selected={props.selected}
                  priceRange={priceOrdering}
                  priceBasis={priceBasis}
                  selectedPriceRange={{ min: props.price.minPrice, max: props.price.maxPrice }}
                  baseQuery={chrome.baseQuery}
                  basePath={filterPath}
                  {...filterTarget}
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
            view={chrome.view}
            salesChannelCode={props.salesChannelCode}
            more={products.pagination.hasMore}
            presence={moduleActionPresence(props.modules)}
            ratings={props.ratings}
          />
          {pageInfo && props.count ? (
            <NumberedListingPagination
              basePath={basePath}
              baseQuery={chrome.baseQuery}
              page={pageInfo.page}
              hasMore={products.pagination.hasMore}
              count={props.count}
              pageSize={pageInfo.pageSize}
              locale={locale}
            />
          ) : (
            <Pagination
              basePath={basePath}
              baseQuery={chrome.baseQuery}
              nextCursor={products.pagination.cursor}
              hasMore={products.pagination.hasMore}
              locale={locale}
            />
          )}
          {props.footer}
        </div>
      </div>
      <Hook code="category.bottom" />
    </div>
  );
}
