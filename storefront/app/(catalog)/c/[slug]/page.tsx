import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { Breadcrumbs } from '../../../../components/Breadcrumbs';
import { FilterPanel } from '../../../../components/FilterPanel';
import { ProductGrid } from '../../../../components/ProductGrid';
import { moduleActionPresence } from '../../../../lib/module-action-presence';
import { Pagination } from '../../../../components/Pagination';
import { CatalogToolbar } from '../../../../components/CatalogToolbar';
import { CategoryContent } from '../../../../components/CategoryContent';
import { MobileFilterSheet } from '../../../../components/mobile/MobileFilterSheet';
import { Hook } from '../../../../components/Hook';
import { JsonLd } from '../../../../lib/seo/JsonLd';
import { absoluteUrl } from '../../../../lib/seo/site-url';
import { canonicalPath } from '../../../../lib/seo/route-seo';
import { withSeoMetaOverrides } from '../../../../lib/seo/seo-meta-overrides';
import { getSeoMetaOverrides } from '../../../../lib/api/seo-meta';
import { seo } from './seo';
import {
  getCategoryPageContent,
  getCategoryTree,
  getFilters,
  listProducts,
} from '../../../../lib/api/catalog';
import type { CategoryNode, ProductListSort } from '@endora-commerce/contracts';
import { getServerContext } from '../../../../lib/server-context';
import { notFoundOrRedirect } from '../../../../lib/redirects/lazy-resolve';
import { tForLocale } from '../../../../lib/i18n/messages';
import {
  parseCatalogPriceQuery,
  parsePriceBound,
  parseSortParam,
  priceControlsActive,
} from '../../../../lib/catalog-price-query';
import { localizedAlternates } from '../../../../lib/i18n/navigation';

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
 * A category that does not resolve is `noindex` rather than canonical —
 * `page.tsx` answers it with `notFound()`, and a canonical on a 404 would be a
 * statement about a page nobody may fetch.
 *
 * Issue #2688 — the title, description and sharing card take the operator's
 * SEO overrides for this category in the request language, where `seo` holds
 * them; every other field, and the whole head while `seo` is off, is the
 * category's own.
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const node = findCategory(await getCategoryTree(ctx), slug);
  if (!node) {
    return { title: tForLocale(locale)('commerce.listing.categoryNotFound'), robots: { index: false, follow: false } };
  }
  // Feature 167 — canonical under the language prefix, hreflang alternates, x-default.
  const [alternates, overrides] = await Promise.all([
    localizedAlternates(canonicalPath(seo.route, { slug: node.slug })),
    getSeoMetaOverrides({ entityType: 'category', entityId: node.id }, ctx, modules),
  ]);
  const head = withSeoMetaOverrides({ title: node.name }, overrides, {
    title: node.name,
    url: alternates.canonical,
  });
  return {
    title: head.title,
    // Only when an override holds one: a `description` key set to `undefined` would replace
    // the layout's default with nothing (issue #2781).
    ...(head.description !== undefined ? { description: head.description } : {}),
    openGraph: head.openGraph,
    alternates: { ...alternates, canonical: alternates.canonical },
  };
}

/**
 * Category landing page. SSR over the catalog listing narrowed by
 * `categorySlug`. The category tree is cached for 5 minutes; mutations
 * in the admin can `revalidateTag('catalog:categories')` to flush.
 */
export default async function CategoryPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const sp = await searchParams;

  const parsed = parseChromeQuery(sp);
  const priceQuery = parseCatalogPriceQuery(sp);
  const attributeFilters = collectAttributeFilters(sp);
  const hasAttributeFilters = Object.keys(attributeFilters).length > 0;

  // Issue #1380 — the counts of this category's listing under the selected
  // filters, not the whole catalogue's. Started before the tree is read: the
  // read needs the slug, not the node. The no-op `catch` only keeps a page
  // that ends early (`notFound()`) from leaving it unhandled; it is awaited
  // with the listing below, where a failure still fails the page.
  const filtersRead = getFilters(ctx, {
    categorySlug: slug,
    ...(hasAttributeFilters ? { attributeFilters } : {}),
  });
  filtersRead.catch(() => undefined);

  const tree = await getCategoryTree(ctx);
  const node = findCategory(tree, slug);
  // Spec 213 — a rule only this visitor may follow can still answer the address.
  if (!node) return notFoundOrRedirect();

  // The operator's content belongs to the category's landing view — the first
  // page of the listing. Past it, the visitor is paging through products and
  // the same introduction above every page is what pushes the grid out of
  // sight, so a request carrying a cursor does not read it at all.
  const [products, pageContent, filters] = await Promise.all([
    listProducts(
      {
        categorySlug: slug,
        ...(hasAttributeFilters ? { attributeFilters } : {}),
        ...(parsed.sort ? { sort: parsed.sort } : {}),
        ...(parsed.limit ? { limit: parsed.limit } : {}),
        ...(parsed.cursor ? { cursor: parsed.cursor } : {}),
        ...(priceQuery.minPrice !== undefined ? { minPrice: priceQuery.minPrice } : {}),
        ...(priceQuery.maxPrice !== undefined ? { maxPrice: priceQuery.maxPrice } : {}),
      },
      ctx,
    ),
    parsed.cursor ? null : getCategoryPageContent(node.id, ctx),
    filtersRead,
  ]);
  // FR-023 — the server's answer, never the storefront's guess.
  const priceOrdering = products.capabilities?.priceOrdering === true;

  const basePath = `/c/${node.slug}`;
  const activeFilterCount = Object.values(attributeFilters).reduce((n, vs) => n + vs.length, 0);
  const clearParams = new URLSearchParams(
    Object.entries(parsed.baseQuery).filter(([k]) => k !== 'cursor'),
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
            position: index + 1,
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
            sort={parsed.sort ?? 'relevance'}
            limit={parsed.limit ?? 24}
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
          <Pagination
            basePath={`/c/${node.slug}`}
            baseQuery={parsed.baseQuery}
            nextCursor={products.pagination.cursor}
            hasMore={products.pagination.hasMore}
            locale={locale}
          />
        </div>
      </div>
      <Hook code="category.bottom" />
    </div>
  );
}

function findCategory(tree: CategoryNode[], slug: string): CategoryNode | null {
  for (const node of tree) {
    if (node.slug === slug) return node;
    const child = findCategory(node.children, slug);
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
