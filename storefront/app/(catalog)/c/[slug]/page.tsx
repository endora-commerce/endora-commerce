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
import { withSeoMetaOverrides } from '../../../../lib/seo/seo-meta-overrides';
import { getSeoMetaOverrides } from '../../../../lib/api/seo-meta';
import {
  getCategoryPageContent,
  getCategoryTree,
  getFilters,
  listProducts,
  resolveCategoryKey,
} from '../../../../lib/api/catalog';
import {
  categoryLogicalPath,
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
 */
export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const missing: Metadata = {
    title: tForLocale(locale)('commerce.listing.categoryNotFound'),
    robots: { index: false, follow: false },
  };
  let resolution: CategoryKeyResolution;
  try {
    resolution = await resolveCategoryKey(slug, ctx);
  } catch {
    return missing;
  }
  if (resolution.kind === 'redirect') return { robots: { index: false, follow: true } };
  const node = categoryNodeById(await getCategoryTree(ctx), resolution.categoryId);
  if (!node) return missing;
  const languages = categoryAlternateLanguages(resolution.paths);
  const overrides = await getSeoMetaOverrides({ entityType: 'category', entityId: node.id }, ctx, modules);
  const head = withSeoMetaOverrides({ title: node.name }, overrides, {
    title: node.name,
    url: resolution.paths.canonical,
  });
  return {
    title: head.title,
    // Only when an override holds one: a `description` key set to `undefined` would replace
    // the layout's default with nothing (issue #2781).
    ...(head.description !== undefined ? { description: head.description } : {}),
    openGraph: head.openGraph,
    alternates: {
      canonical: resolution.paths.canonical,
      ...(languages ? { languages } : {}),
    },
  };
}

/**
 * Category landing page. SSR over the catalog listing narrowed by
 * `categorySlug` — the category's Global key, the only key the listing's
 * `filter[category]` knows (feature 214, FR-014), whatever key the page was
 * opened by. The resolve and the tree are cached for 5 minutes; every category
 * write flushes `catalog:categories`.
 */
export default async function CategoryPage({ params, searchParams }: PageProps): Promise<ReactNode> {
  const { slug } = await params;
  const { ctx, locale, modules } = await getServerContext();
  const t = tForLocale(locale);
  const sp = await searchParams;

  // Feature 214 — the category this key names at this channel and language (or its redirect):
  // the tree no longer decides which category a key shows. A redirect keeps the request's
  // filters, sort and cursor; a key of no category falls through to spec 213's redirects.
  const resolution = await categoryForKey(slug, ctx, sp);

  const parsed = parseChromeQuery(sp);
  const priceQuery = parseCatalogPriceQuery(sp);
  const attributeFilters = collectAttributeFilters(sp);
  const hasAttributeFilters = Object.keys(attributeFilters).length > 0;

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
  // sight, so a request carrying a cursor does not read it at all.
  const [products, pageContent, filters] = await Promise.all([
    listProducts(
      {
        categorySlug: resolution.globalKey,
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

  // The page's own address: its effective key here, before the language prefix.
  const basePath = categoryLogicalPath(resolution.key);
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
            basePath={basePath}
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
