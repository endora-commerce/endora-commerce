import { beforeEach, describe, expect, it, vi } from 'vitest';
import { hrefs, html, resetShop, shop, status } from './harness';

/**
 * `specs/218-filter-landing-pages/` T048 (US8; FR-050, FR-053; SC-004) — a hundred addresses answer
 * alike with the module off and with it on while no landing page exists: status, `Location`, head
 * and document. And both answer what a storefront without the module does: a category state renders
 * the category, a landing address is "not found", and nothing on the page speaks of landing pages.
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('./harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/seo-meta', () => ({ getSeoMetaOverrides: async () => null }));
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: async () => null }));
// The listing's review averages are another module's read (#2973): not what this test counts.
vi.mock('../../lib/api/product-reviews', async (original) => ({
  ...(await original<object>()),
  getProductReviewsListing: async () => false,
}));
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('404');
  },
}));
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({
  permanentRedirect: (to: string) => {
    throw new Error(`308 ${to}`);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/wiertarki',
}));
vi.mock('../../lib/api/catalog', async () => (await import('./harness')).shop);
// The API module itself, so what it asks the backend is seen.
const client = vi.hoisted(() => ({ apiGet: vi.fn() }));
vi.mock('../../lib/api/client', async (original) => ({ ...(await original<object>()), apiGet: client.apiGet }));

const { StorefrontApiError } = await import('../../lib/api/client');
const category = await import('../../app/(catalog)/c/[slug]/page');
const landing = await import('../../app/(catalog)/c/[slug]/[landing]/page');

type Search = Record<string, string | string[]>;
interface Address {
  readonly slug: string;
  readonly segment?: string;
  readonly search: Search;
}

const FILTERS: Search[] = [
  {},
  { 'filter[attr.brand]': 'bosch' },
  { 'filter[attr.brand]': ['bosch', 'makita'] },
  { 'filter[attr.brand]': 'bosch', 'filter[attr.voltage]': '18v' },
  { 'filter[attr.brand]': 'bosch', minPrice: '5' },
];
const CHROME: Search[] = [{}, { sort: 'name' }, { limit: '48', view: 'list' }, { cursor: 'abc' }, { utm_source: 'x', page: '2' }];
const ADDRESSES: Address[] = [
  ...['wiertarki', 'stare', 'drills'].flatMap((slug) => FILTERS.flatMap((filter) => CHROME.map((chrome) => ({ slug, search: { ...filter, ...chrome } })))),
  ...['bosch', 'BOSCH', 'makita', 'a%20b', 'x'].flatMap((segment) => CHROME.map((search) => ({ slug: 'wiertarki', segment, search }))),
];

async function answer({ slug, segment, search }: Address) {
  const props = (): never =>
    ({ params: Promise.resolve({ slug, ...(segment === undefined ? {} : { landing: segment }) }), searchParams: Promise.resolve(search) }) as never;
  const route = segment === undefined ? category : landing;
  let document = '';
  const code = await status(
    route.default(props()).then((node) => {
      document = html(node);
    }),
  );
  return { code, head: await route.generateMetadata(props()), document };
}

beforeEach(() => {
  resetShop();
  client.apiGet.mockReset().mockImplementation(async (path: string) => {
    if (path.includes('/resolve?')) throw new StorefrontApiError(404, 'FILTER_LANDING_PAGE_NOT_FOUND', 'x');
    return { data: { categoryId: 'x', languageCode: 'pl-PL', landingPages: [] } };
  });
});

describe('the storefront without a landing page', () => {
  it('covers a hundred addresses', () => {
    expect(ADDRESSES).toHaveLength(100);
  });

  it('answers alike with the module off, on with no page, and on while the backend says it is off', async () => {
    for (const address of ADDRESSES) {
      const name = JSON.stringify(address);
      shop.on = false;
      client.apiGet.mockClear();
      const off = await answer(address);
      expect(client.apiGet, name).not.toHaveBeenCalled();
      shop.on = true;
      expect(await answer(address), name).toEqual(off);
      const { apiGet } = client;
      const before = apiGet.getMockImplementation()!;
      apiGet.mockRejectedValue(new StorefrontApiError(503, 'MODULE_DISABLED', 'off'));
      expect(await answer(address), name).toEqual(off);
      apiGet.mockImplementation(before);

      if (address.segment !== undefined) expect(off.code, name).toBe('404');
      expect(off.document, name).not.toContain('popular-selections');
      expect(hrefs(off.document).filter((href) => /^\/c\/[^/?]+\//.test(href)), name).toEqual([]);
    }
  });
});
