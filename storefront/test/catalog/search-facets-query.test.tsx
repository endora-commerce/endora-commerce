import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import CatalogPage from '../../app/(catalog)/catalog/page';

/**
 * Issue #1326 — the catalogue listing asks for its filter counts with the
 * text query it lists, so `/search?q=…` (which renders this page) shows the
 * counts of its own result set rather than of the whole catalogue.
 */
const getProductCount = vi.fn(async (..._args: unknown[]): Promise<number | null> => null);
const getFilters = vi.fn(async (..._args: unknown[]): Promise<unknown[]> => []);

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { salesChannelCode: 'pl_retail', locale: 'en-US' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/api/catalog', () => ({
  listProducts: async () => ({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } }),
  getFilters: (...args: unknown[]) => getFilters(...args),
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: (...args: unknown[]) => getProductCount(...args),
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/catalog',
}));

beforeEach(() => {
  getFilters.mockClear();
  getProductCount.mockClear();
});

describe('catalog listing — filter counts follow the text query', () => {
  it('passes `q` to the filters read', async () => {
    await CatalogPage({ searchParams: Promise.resolve({ q: 'bearing' }) });

    expect(getFilters).toHaveBeenCalledTimes(1);
    expect(getFilters.mock.calls[0]).toEqual([
      { salesChannelCode: 'pl_retail', locale: 'en-US' },
      { q: 'bearing' },
    ]);
  });

  it('passes no query when browsing', async () => {
    await CatalogPage({ searchParams: Promise.resolve({}) });

    expect(getFilters.mock.calls[0]?.[1]).toEqual({});
  });

  // Issue #3437
  it('asks the counts and the total with the price range, and no total beside a text query', async () => {
    getProductCount.mockResolvedValueOnce(54);
    const page = await CatalogPage({ searchParams: Promise.resolve({ minPrice: '100', maxPrice: '101' }) });
    expect(getFilters.mock.calls[0]?.[1]).toEqual({ minPrice: 100, maxPrice: 101 });
    expect(getProductCount.mock.calls[0]?.[0]).toEqual({ minPrice: 100, maxPrice: 101 });
    expect(renderToStaticMarkup(<>{page}</>)).toContain('54 products');

    getProductCount.mockClear();
    await CatalogPage({ searchParams: Promise.resolve({ q: 'bearing', maxPrice: '101' }) });
    expect(getFilters.mock.calls[1]?.[1]).toEqual({ q: 'bearing', maxPrice: 101 });
    expect(getProductCount).not.toHaveBeenCalled();
  });

  // Issue #1380 — the selections narrow the other facets' counts as they narrow the list.
  it('SF4 — passes the selected filters beside `q`', async () => {
    await CatalogPage({
      searchParams: Promise.resolve({ q: 'bearing', 'filter[attr.color]': ['red', 'blue'], 'filter[attr.size]': 'M' }),
    });

    expect(getFilters.mock.calls[0]?.[1]).toEqual({
      q: 'bearing',
      attributeFilters: { color: ['red', 'blue'], size: ['M'] },
    });
  });
});
