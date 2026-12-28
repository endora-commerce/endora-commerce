import { beforeEach, describe, expect, it, vi } from 'vitest';
import { StorefrontApiError } from '../../lib/api/client';
import { BackendReadTimeoutError } from '../../lib/api/read-timeout';
import { html, resetShop, shop } from '../filter-landing-pages/harness';

/**
 * Issue #3576 — the API refuses a text search that reaches the listing's time limit. The page is then
 * the ordinary "could not load, try again" (`app/error.tsx`), which a rejected render leads to, and
 * never a listing without products, which would read as "nothing found".
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('../filter-landing-pages/harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
const recordPhrase = vi.fn(async (_opts: { phrase: string; resultCount: number }) => undefined);
vi.mock('../../lib/api/search', () => ({ recordPhrase }));
vi.mock('../../lib/reviews/product-reviews-read', () => ({ readProductRatings: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/catalog',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../lib/api/catalog', async () => (await import('../filter-landing-pages/harness')).shop);

const catalog = await import('../../app/(catalog)/catalog/page');
const search = await import('../../app/(catalog)/search/page');

beforeEach(() => {
  resetShop();
  recordPhrase.mockClear();
});

it.each([
  ['/catalog?q=', catalog.default],
  ['/search', search.default],
] as const)('%s fails as a page when the listing was refused', async (_name, open) => {
  const refused = new StorefrontApiError(503, 'CATALOG_LISTING_TIMED_OUT', 'x');
  shop.listProducts.mockRejectedValue(refused);
  await expect(open({ searchParams: Promise.resolve({ q: 'drill' }) } as never)).rejects.toBe(refused);
  // A search that failed is not recorded as one that found nothing.
  expect(recordPhrase).not.toHaveBeenCalled();
});

describe('/search reads its listing once and records what it lists', () => {
  const open = async (query: Record<string, string>) => html(await search.default({ searchParams: Promise.resolve(query) } as never));

  it('one product read, and its number is the recorded one', async () => {
    await open({ q: ' drill ' });
    expect(shop.listProducts).toHaveBeenCalledTimes(1);
    expect(recordPhrase).toHaveBeenCalledTimes(1);
    expect(recordPhrase.mock.calls[0]![0]).toMatchObject({ phrase: 'drill', resultCount: 2 });
  });

  it('a search that found nothing is recorded with 0', async () => {
    shop.listProducts.mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } });
    await open({ q: 'drill' });
    expect(recordPhrase.mock.calls[0]![0]).toMatchObject({ phrase: 'drill', resultCount: 0 });
  });

  it.each([
    ['the next page', { cursor: 'next-1' }],
    ['a filter', { 'filter[attr.brand]': 'bosch' }],
    ['a price range', { minPrice: '10' }],
  ])('%s shows a part of the results, so it is not recorded as the search', async (_name, part) => {
    shop.listProducts.mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } });
    await open({ q: 'drill', ...part });
    expect(shop.listProducts).toHaveBeenCalledTimes(1);
    expect(recordPhrase).not.toHaveBeenCalled();
  });

  it.each([['sort', '-createdAt'], ['limit', '48'], ['view', 'list']])(
    'a chosen %s shows the same search again, so it is not recorded a second time (issue #3605)',
    async (param, value) => {
      await open({ q: 'drill', [param]: value });
      expect(shop.listProducts).toHaveBeenCalledTimes(1);
      expect(recordPhrase).not.toHaveBeenCalled();
    },
  );
});

describe('filters that could not be counted', () => {
  it.each([
    ['refused', new StorefrontApiError(503, 'CATALOG_LISTING_TIMED_OUT', 'x')],
    ['not answered in time', new BackendReadTimeoutError('/api/v1/catalog/filters')],
  ])('%s: the products are shown and the selection is kept', async (_name, failure) => {
    shop.getFilters.mockRejectedValue(failure);
    const markup = html(await catalog.default({ searchParams: Promise.resolve({ q: 'drill', 'filter[attr.brand]': 'bosch' }) } as never));
    expect(markup).toContain('Widget 1');
    expect(markup).toContain('Nie udało się wczytać filtrów. Spróbuj ponownie za chwilę.');
    // What the form sends next still carries the selected filter.
    expect(markup).toMatch(/<input type="hidden" name="filter\[attr\.brand\]" value="bosch"/);
    expect(markup).toContain('Aktywne (1)');
  });

  it('a refused filter still fails the page', async () => {
    const refused = new StorefrontApiError(400, 'FILTER_NOT_ALLOWED', 'x');
    shop.getFilters.mockRejectedValue(refused);
    await expect(catalog.default({ searchParams: Promise.resolve({ 'filter[attr.x]': 'y' }) } as never)).rejects.toBe(refused);
  });

  it('a listing without filters says nothing of the kind', async () => {
    shop.getFilters.mockResolvedValue([]);
    expect(html(await catalog.default({ searchParams: Promise.resolve({}) } as never))).not.toContain('Nie udało się wczytać filtrów');
  });
});
