import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { hrefs, html, product, resetShop, serverContext, shop, status } from '../filter-landing-pages/harness';

/**
 * `specs/215-product-reviews/` T075 (FR-037, FR-004) — every listing of the storefront shows the
 * averages of its products from one batched read, and asks for nothing while the module is off.
 * The read itself is real here down to the HTTP client, so the requests a page makes are counted.
 */

let reviewsOn = true;
const reads: Array<{ path: string; options: { tags?: string[]; revalidate?: number } }> = [];
let summaries: Record<string, { averageRating: number; reviewCount: number }> = {};
let down = false;

/**
 * The channel's setting is answered here, and every other request is refused and remembered. A page
 * goes on without a read that fails, so only the list of refused requests shows one this file misses.
 */
const SETTING = '/api/v1/product-reviews/listing';
const refused: string[] = [];
vi.stubGlobal('fetch', async (input: string | URL | Request) => {
  const url = new URL(input instanceof Request ? input.url : input);
  if (url.pathname === SETTING) return Response.json({ data: { listingStars: true } });
  refused.push(url.pathname);
  throw new Error(`no answer prepared for ${url.pathname}`);
});

vi.mock('../../lib/api/client', async (original) => ({
  ...(await original<typeof import('../../lib/api/client')>()),
  apiGetForViewer: async (path: string, _ctx: unknown, options: never) => {
    reads.push({ path, options });
    if (down) throw new Error('down');
    return { data: { summaries } };
  },
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => {
    const context = serverContext();
    const { isPresent } = context.modules;
    return { ...context, modules: { ...context.modules, isPresent: (id: string) => (id === 'product_reviews' ? reviewsOn : isPresent(id)) } };
  },
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/search', () => ({ recordPhrase: async () => undefined }));
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('404');
  },
}));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined }),
  usePathname: () => '/c/wiertarki',
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../lib/api/catalog', async () => (await import('../filter-landing-pages/harness')).shop);
vi.mock('../../lib/api/filter-landing-pages', async () => (await import('../filter-landing-pages/harness')).shop);

const catalog = await import('../../app/(catalog)/catalog/page');
const search = await import('../../app/(catalog)/search/page');
const category = await import('../../app/(catalog)/c/[slug]/page');
const landing = await import('../../app/(catalog)/c/[slug]/[landing]/page');

type Search = Record<string, string>;
const props = (params: object, searchParams: Search) => ({ params: Promise.resolve(params), searchParams: Promise.resolve(searchParams) }) as never;
const LISTINGS: ReadonlyArray<readonly [string, (search?: Search) => Promise<ReactNode>]> = [
  ['the catalogue', async (query = {}) => await catalog.default(props({}, query))],
  ['the search results', async (query = {}) => await search.default(props({}, query))],
  ['a category page', async (query = {}) => await category.default(props({ slug: 'wiertarki' }, query))],
  ['a filter landing page', async (query = {}) => await landing.default(props({ slug: 'wiertarki', landing: 'bosch' }, query))],
];
const reviewLinks = (markup: string): string[] => hrefs(markup).filter((href) => href.endsWith('#reviews'));

beforeEach(() => {
  resetShop();
  reviewsOn = true;
  down = false;
  reads.length = 0;
  refused.length = 0;
  summaries = { [product(2).id]: { averageRating: 4.5, reviewCount: 3 } };
});
afterEach(() => expect(refused).toEqual([]));

describe.each(LISTINGS)('%s', (_name, open) => {
  it.each(['grid', 'list'])('shows the averages of its products from one read (%s)', async (view) => {
    const markup = html(await open({ view }));
    expect(reads).toEqual([
      {
        path: `/api/v1/product-reviews/summaries?productIds=${product(1).id},${product(2).id}`,
        // The tag every review event drops: an approved review shows without waiting for the minute.
        options: { revalidate: 60, tags: ['product_reviews:summaries', 'product_reviews:all'] },
      },
    ]);
    expect(reviewLinks(markup)).toEqual(['/p/widget-2#reviews']);
  });

  it('asks for nothing while the module is off, and is the page it is without a review', async () => {
    summaries = {};
    const unrated = html(await open());
    expect(reads).toHaveLength(1);
    expect(reviewLinks(unrated)).toEqual([]);
    reads.length = 0;
    reviewsOn = false;
    expect(html(await open())).toBe(unrated);
    expect(reads).toEqual([]);
  });

  it('is served without averages when they cannot be read', async () => {
    down = true;
    const markup = html(await open());
    expect(markup).toContain('Widget 2<');
    expect(reviewLinks(markup)).toEqual([]);
  });
});

it.each(LISTINGS.filter(([name]) => name !== 'the search results'))('%s asks for no averages past its last page', async (_name, open) => {
  shop.listProducts.mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 }, pageInfo: { page: 9, pageSize: 24 } });
  expect(await status(open({ page: '9' }))).toBe('404');
  expect(reads).toEqual([]);
});
