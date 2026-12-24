import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CategoryKeyResolution, CategoryNode, ProductSummary } from '@endora-commerce/contracts';

/**
 * Feature 214 (T031; `specs/214-category-url-keys/contracts/storefront-api.md` §3; FR-010, FR-011,
 * FR-014) — the category page is the resolve's answer at the request's channel and language:
 *
 * - the canonical is `paths.canonical` and the `hreflang` alternates are `paths.alternates` plus
 *   `x-default`, as the backend built them — the page composes no category URL of its own;
 * - the listing is narrowed by the **Global key** (`globalKey`), the only key `filter[category]`
 *   knows, whatever key the page was opened by;
 * - the filter, sort and pagination links stay on the page's own effective key;
 * - the node is found by id, not by slug.
 */

const server = vi.hoisted(() => ({ locale: 'pl-PL' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    urlState: { languages: [], aliases: [], current: '' },
    locale: server.locale,
    ctx: { salesChannelCode: 'web', locale: server.locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    // No URL languages: the head's alternates are read as the backend gave them (issue #3041).
    urlState: { languages: [], aliases: [], current: server.locale },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
// Spec 213 — a 404 asks the lazy URL redirect set first (`notFoundOrRedirect`), and the not-found
// page reads the request headers for its log; an anonymous request with no headers stamped gets
// the plain not-found without asking.
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

class NotFoundSignal extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFoundSignal();
  },
  permanentRedirect: (to: string) => {
    throw new Error(`308 ${to}`);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/wiertarki',
}));

const DRILLS_ID = '11111111-1111-4111-8111-111111111111';
const TREE: CategoryNode[] = [
  // A node of another category holding the opened key as its Global key: the tree no longer decides.
  { id: '22222222-2222-4222-8222-222222222222', slug: 'wiertarki', urlKey: 'wiertarki-x', name: 'Other', productCount: 9, sortOrder: 0, children: [] },
  { id: DRILLS_ID, slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 3, sortOrder: 0, children: [] },
];

const catalog = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(),
  getFilters: vi.fn(async () => []),
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: async () => null,
  getCategoryPageContent: vi.fn(async () => null),
}));
vi.mock('../../lib/api/catalog', () => catalog);

const RESOLVED: CategoryKeyResolution = {
  kind: 'category',
  categoryId: DRILLS_ID,
  key: 'wiertarki',
  globalKey: 'drills',
  paths: {
    canonical: '/pl/c/wiertarki',
    alternates: [
      { languageCode: 'pl-PL', path: '/pl/c/wiertarki' },
      { languageCode: 'en-US', path: '/en/c/drills-en' },
    ],
    xDefault: '/c/wiertarki',
  },
};

function product(i: number): ProductSummary {
  return {
    id: `00000000-0000-4000-8000-00000000000${i}`,
    sku: `SKU-${i}`,
    type: 'simple',
    name: `Widget ${i}`,
    slug: `widget-${i}`,
    categorySlugs: ['drills'],
    primaryAssetUrl: null,
    price: null,
    stockIndicator: null,
    stockLevel: null,
  };
}

const page = await import('../../app/(catalog)/c/[slug]/page');

beforeEach(() => {
  server.locale = 'pl-PL';
  catalog.resolveCategoryKey.mockReset().mockResolvedValue(RESOLVED);
  catalog.getCategoryTree.mockReset().mockResolvedValue(TREE);
  catalog.listProducts.mockReset().mockResolvedValue({ data: [product(1)], pagination: { cursor: 'next-1', hasMore: true } });
});

describe('the category page\'s metadata', () => {
  it('canonical and alternates are the backend\'s paths, x-default included', async () => {
    const meta = await page.generateMetadata({ params: Promise.resolve({ slug: 'wiertarki' }) } as never);
    expect(catalog.resolveCategoryKey).toHaveBeenCalledWith('wiertarki', expect.objectContaining({ salesChannelCode: 'web' }));
    expect(meta.title).toBe('Wiertarki');
    expect(meta.alternates).toEqual({
      canonical: '/pl/c/wiertarki',
      languages: { 'pl-PL': '/pl/c/wiertarki', 'en-US': '/en/c/drills-en', 'x-default': '/c/wiertarki' },
    });
    expect(meta.robots).toBeUndefined();
  });

  it('a key that redirects has no metadata of its own and is not indexed', async () => {
    catalog.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent: true });
    const meta = await page.generateMetadata({ params: Promise.resolve({ slug: 'Wiertarki' }) } as never);
    expect(meta.alternates).toBeUndefined();
    expect(meta.robots).toEqual({ index: false, follow: true });
  });

  it('an unknown key is noindex, titled not-found', async () => {
    const { StorefrontApiError } = await import('../../lib/api/client');
    catalog.resolveCategoryKey.mockRejectedValue(new StorefrontApiError(404, 'CATEGORY_NOT_FOUND', 'Category not found.'));
    const meta = await page.generateMetadata({ params: Promise.resolve({ slug: 'nope' }) } as never);
    expect(meta.title).toBe('Nie znaleziono kategorii');
    expect(meta.robots).toEqual({ index: false, follow: false });
  });
});

describe('the category page', () => {
  it('lists by the Global key and links on the page\'s own effective key', async () => {
    const html = renderToString(
      <>{await page.default({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve({}) } as never)}</>,
    ).replaceAll('<!-- -->', '');
    expect(catalog.listProducts).toHaveBeenCalledWith(expect.objectContaining({ categorySlug: 'drills' }), expect.anything());
    expect(html).toContain('<h1>Wiertarki</h1>');
    expect(html).toContain('href="/c/wiertarki?cursor=next-1"');
    expect(html).not.toContain('/c/drills');
    expect(html).not.toContain('Other');
  });

  it('a key that redirects carries the request\'s filters, sort and cursor onto the redirect', async () => {
    catalog.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent: true });
    await expect(
      page.default({
        params: Promise.resolve({ slug: 'Wiertarki' }),
        searchParams: Promise.resolve({ sort: 'price_asc', cursor: 'abc' }),
      } as never),
    ).rejects.toThrow('308 /pl/c/wiertarki?sort=price_asc&cursor=abc');
  });

  it('a category the tree does not hold is not-found', async () => {
    catalog.getCategoryTree.mockResolvedValue([]);
    await expect(
      page.default({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve({}) } as never),
    ).rejects.toBeInstanceOf(NotFoundSignal);
  });
});
