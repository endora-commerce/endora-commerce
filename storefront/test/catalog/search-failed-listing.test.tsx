import { beforeEach, expect, it, vi } from 'vitest';
import { resetShop, shop } from '../filter-landing-pages/harness';

/**
 * Issue #3552 — the API refuses a text search that reaches the listing's time limit. The page is then
 * the ordinary "could not load, try again" (`app/error.tsx`), which a rejected render leads to, and
 * never a listing without products, which would read as "nothing found".
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('../filter-landing-pages/harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
const recordPhrase = vi.fn(async () => undefined);
vi.mock('../../lib/api/search', () => ({ recordPhrase }));
vi.mock('../../lib/reviews/product-reviews-read', () => ({ readProductRatings: async () => ({}) }));
vi.mock('../../lib/api/catalog', async () => (await import('../filter-landing-pages/harness')).shop);

const catalog = await import('../../app/(catalog)/catalog/page');
const search = await import('../../app/(catalog)/search/page');

beforeEach(() => resetShop());

it.each([
  ['/catalog?q=', catalog.default],
  ['/search', search.default],
] as const)('%s fails as a page when the listing was refused', async (_name, open) => {
  const refused = new Error('HTTP 500');
  shop.listProducts.mockRejectedValue(refused);
  await expect(open({ searchParams: Promise.resolve({ q: 'drill' }) } as never)).rejects.toBe(refused);
  // A search that failed is not recorded as one that found nothing.
  expect(recordPhrase).not.toHaveBeenCalled();
});
