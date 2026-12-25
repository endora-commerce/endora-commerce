import { beforeEach, describe, expect, it, vi } from 'vitest';
import { html, resetShop, shop } from '../filter-landing-pages/harness';

/**
 * `specs/221-numbered-pagination/` (`contracts/listing-pages.md` §4) — the whole catalogue's listing
 * never gives the number of products on the page as the number in the listing.
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('../filter-landing-pages/harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/search', () => ({ recordPhrase: async () => undefined }));
vi.mock('../../lib/reviews/product-reviews-read', () => ({ readProductRatings: async () => ({}) }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/catalog',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../lib/api/catalog', async () => (await import('../filter-landing-pages/harness')).shop);

const catalog = await import('../../app/(catalog)/catalog/page');
const search = await import('../../app/(catalog)/search/page');

beforeEach(() => resetShop());

describe('the heading of the whole catalogue', () => {
  it.each([
    ['/catalog', catalog.default, {}],
    ['/catalog, filtered', catalog.default, { 'filter[attr.brand]': 'bosch' }],
    ['/catalog?q=', catalog.default, { q: 'wiertarka' }],
    ['/search', search.default, { q: 'wiertarka' }],
  ] as const)('%s is followed by no number of products', async (_name, open, query) => {
    const markup = html(await open({ searchParams: Promise.resolve(query) } as never));
    // The page holds two of the listing's forty.
    expect(shop.listProducts).toHaveBeenCalled();
    expect(markup).toMatch(/<div class="industria-catalog__title mb-4"><div><h1[^>]*>[^<]*<\/h1><\/div><\/div>/);
    expect(markup).not.toContain('2 produkty');
  });
});
