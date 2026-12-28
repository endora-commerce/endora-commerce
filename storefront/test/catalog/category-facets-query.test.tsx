import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CategoryPage from '../../app/(catalog)/c/[slug]/page';

/**
 * Issue #1380 — a category page counted its facets over the whole catalogue:
 * it asked `/catalog/filters` with nothing, so "Color (40)" sat beside a
 * category listing three products, and ticking a filter changed no other
 * facet's count. It now asks with the listing's own narrowing — the category
 * and the selected filters — and does not wait for the category tree to ask.
 * Feature 214: the category is named by its Global key, whatever key opened the page.
 */
const CTX = { salesChannelCode: 'pl_retail', locale: 'en-US' };

const TREE = [{ id: 'c1', slug: 'bolts', name: 'Bolts', productCount: 3, children: [] }];
let filtersStarted = false;
const getProductCount = vi.fn(async (..._args: unknown[]): Promise<number | null> => null);
let releaseTree: () => void = () => undefined;
const getFilters = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => {
  filtersStarted = true;
  releaseTree();
  return [];
});
// The tree answers only once the counts were asked for: a page that waits for
// the tree before asking never gets one.
const getCategoryTree = vi.fn(
  () =>
    new Promise<unknown[]>((resolve, reject) => {
      if (filtersStarted) return resolve(TREE);
      releaseTree = () => resolve(TREE);
      setTimeout(() => reject(new Error('the filters read waited for the category tree')), 1000);
    }),
);

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: CTX,
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
// Feature 214 — the page resolves the key it was opened by first; the counts narrow by the
// category's Global key, whichever key opened the page.
const resolveCategoryKey = vi.fn(async () => ({
  kind: 'category',
  categoryId: 'c1',
  key: 'sruby',
  globalKey: 'bolts',
  paths: { canonical: '/c/sruby', alternates: [], xDefault: '/c/sruby' },
}));
vi.mock('../../lib/api/catalog', () => ({
  resolveCategoryKey: () => resolveCategoryKey(),
  listProducts: async () => ({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } }),
  getFilters: (...args: unknown[]) => getFilters(...args),
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: (...args: unknown[]) => getProductCount(...args),
  getCategoryTree: () => getCategoryTree(),
  getCategoryPageContent: async () => null,
}));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/bolts',
}));

beforeEach(() => {
  filtersStarted = false;
  releaseTree = () => undefined;
  getFilters.mockClear();
  getProductCount.mockClear();
  getCategoryTree.mockClear();
});

describe('category page — filter counts follow the listing', () => {
  it('SF5 — asks the counts with the category and the selected filters', async () => {
    await CategoryPage({
      params: Promise.resolve({ slug: 'sruby' }),
      searchParams: Promise.resolve({ 'filter[attr.color]': ['red', 'blue'], sort: 'name' }),
    });

    expect(getFilters).toHaveBeenCalledTimes(1);
    expect(getFilters.mock.calls[0]).toEqual([
      CTX,
      { categorySlug: 'bolts', attributeFilters: { color: ['red', 'blue'] } },
    ]);
  });

  // Issue #3437 — a price range narrows the counts, and the heading counts what it leaves.
  it('asks the counts and the total with the price range', async () => {
    getProductCount.mockResolvedValueOnce(54);
    const page = await CategoryPage({
      params: Promise.resolve({ slug: 'sruby' }),
      searchParams: Promise.resolve({ 'filter[attr.color]': 'red', minPrice: '100', maxPrice: '101' }),
    });

    const narrowing = { categorySlug: 'bolts', attributeFilters: { color: ['red'] }, minPrice: 100, maxPrice: 101 };
    expect(getFilters.mock.calls[0]?.[1]).toEqual(narrowing);
    expect(getProductCount.mock.calls).toEqual([[narrowing, CTX]]);
    const html = renderToStaticMarkup(<>{page}</>);
    expect(html).toContain('54 products');
    expect(html).not.toContain('3 products');
  });

  it('shows no number under a price range that could not be counted', async () => {
    const page = await CategoryPage({ params: Promise.resolve({ slug: 'sruby' }), searchParams: Promise.resolve({ minPrice: '100' }) });
    expect(renderToStaticMarkup(<>{page}</>)).not.toMatch(/\d products?</);
  });

  it('asks with the category alone when nothing is selected', async () => {
    await CategoryPage({ params: Promise.resolve({ slug: 'sruby' }), searchParams: Promise.resolve({}) });

    expect(getFilters.mock.calls[0]?.[1]).toEqual({ categorySlug: 'bolts' });
  });
});
