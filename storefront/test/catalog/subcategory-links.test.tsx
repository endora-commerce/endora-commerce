import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CategoryNode } from '@endora-commerce/contracts';

/**
 * The links to a category's own subcategories on its page. The menu's HTML holds the children of
 * the first department only, so without these a crawler finds the others in the sitemap alone.
 */

const server = vi.hoisted(() => ({ locale: 'pl-PL' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: server.locale,
    ctx: { salesChannelCode: 'web', locale: server.locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: '' },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('404');
  },
  permanentRedirect: (to: string) => {
    throw new Error(`308 ${to}`);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/narzedzia',
}));

const node = (n: number, slug: string, urlKey: string, name: string, children: CategoryNode[] = []): CategoryNode => ({
  id: `11111111-1111-4111-8111-${String(n).padStart(12, '0')}`,
  slug,
  urlKey,
  name,
  productCount: 1,
  sortOrder: n,
  children,
});
// The operator's order, which is neither the names' nor the keys'.
const TOOLS = node(1, 'tools', 'narzedzia', 'Narzędzia', [
  node(2, 'saws', 'pily', 'Piły', [node(3, 'hand-saws', 'pily-reczne', 'Piły ręczne')]),
  node(4, 'drills', 'wiertarki', 'Wiertarki'),
]);

const catalog = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(),
  getProductCount: vi.fn(async () => 48),
  getFilters: vi.fn(async () => []),
  getCategoryPageContent: vi.fn(async () => ({ categoryId: '', language: null, content: null })),
}));
vi.mock('../../lib/api/catalog', () => catalog);

const page = await import('../../app/(catalog)/c/[slug]/page');

function show(category: CategoryNode): void {
  catalog.resolveCategoryKey.mockResolvedValue({
    kind: 'category',
    categoryId: category.id,
    key: category.urlKey,
    globalKey: category.slug,
    paths: { canonical: `/pl/c/${category.urlKey}`, alternates: [], xDefault: `/c/${category.urlKey}` },
  });
}

async function html(search: Record<string, string> = {}): Promise<string> {
  const element = await page.default({
    params: Promise.resolve({ slug: 'narzedzia' }),
    searchParams: Promise.resolve(search),
  } as never);
  return renderToString(<>{element}</>).replaceAll('<!-- -->', '');
}

/** The links of the subcategory navigation as `[address, name]`, or `null` where there is none. */
function subcategories(document: string, label = 'Podkategorie'): string[][] | null {
  const nav = new RegExp(`<nav[^>]*aria-labelledby="subcategories"[^>]*>(<h2[^>]*>${label}</h2>.*?)</nav>`, 's').exec(document);
  if (!nav) return null;
  return [...nav[1]!.matchAll(/<a [^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gs)].map((m) => [m[1]!, m[2]!]);
}

beforeEach(() => {
  server.locale = 'pl-PL';
  show(TOOLS);
  catalog.getCategoryTree.mockResolvedValue([TOOLS]);
  catalog.listProducts.mockImplementation(async (query: { page?: number }) => ({
    data: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        sku: 'SKU-1',
        type: 'simple',
        name: 'Widget',
        slug: 'widget',
        categorySlugs: ['drills'],
        primaryAssetUrl: null,
        price: null,
        stockIndicator: null,
        stockLevel: null,
      },
    ],
    pagination: { cursor: null, hasMore: false, limit: 24 },
    ...(query.page ? { pageInfo: { page: query.page, pageSize: 24 } } : {}),
  }));
});

describe('the subcategories of a category page', () => {
  it('links the direct children in the tree’s order, at their effective keys', async () => {
    expect(subcategories(await html())).toEqual([
      ['/c/pily', 'Piły'],
      ['/c/wiertarki', 'Wiertarki'],
    ]);
  });

  it('stands below the heading and is named in the page’s language', async () => {
    server.locale = 'en-US';
    const document = await html();
    expect(subcategories(document, 'Subcategories')).toHaveLength(2);
    expect(document.indexOf('id="subcategories"')).toBeGreaterThan(document.indexOf('</h1>'));
  });

  it('renders nothing on a category without children', async () => {
    show(TOOLS.children[1]!);
    expect(subcategories(await html())).toBeNull();
  });

  it('holds every link of a large department in the HTML, behind a button that says how many', async () => {
    const many = Array.from({ length: 24 }, (_, i) => node(100 + i, `s${i}`, `k${i}`, `Dział ${i}`));
    const department = { ...TOOLS, children: many };
    catalog.getCategoryTree.mockResolvedValue([department]);
    const document = await html();
    expect(subcategories(document)).toHaveLength(24);
    expect(document).toMatch(/<button[^>]*aria-expanded="false"[^>]*>Pokaż wszystkie \(24\)<\/button>/);
    // The cut and the button apply only where a script can undo them.
    expect(document.match(/[^ "]*max-h-\[[^ "]*/)?.[0]).toMatch(/^md:\[@media\(scripting:enabled\)\]:/);
  });

  it('stays in every order, page size and view of the first page', async () => {
    expect(subcategories(await html({ sort: 'newest', limit: '48', view: 'list' }))).toHaveLength(2);
  });

  it.each([
    ['page 2', { page: '2' }],
    ['a page reached by cursor', { sort: 'newest', cursor: 'after-1' }],
    ['a filtered listing', { 'filter[attr.color]': 'red' }],
    ['a listing with a lowest price', { minPrice: '10' }],
    ['a listing with a highest price', { maxPrice: '10' }],
  ])('renders nothing on %s', async (_state, search) => {
    const document = await html(search);
    expect(document).toContain('</h1>');
    expect(subcategories(document)).toBeNull();
  });
});

/** Issue #3213 — the trail of a category page names every category above it. */
describe('the breadcrumb of a category page', () => {
  /** The trail's links as `[address, name]`, and the current page's name last. */
  function trail(document: string): string[] {
    const nav = /<nav aria-label="[^"]*">(.*?)<\/nav>/s.exec(document);
    return nav ? [...nav[1]!.matchAll(/<li[^>]*>(.*?)<\/li>/gs)].map((m) => m[1]!.replace(/<script.*?<\/script>/gs, '').replace(/<[^>]+>/g, '')) : [];
  }

  it('names the categories above a nested category, root first', async () => {
    show(TOOLS.children[0]!.children[0]!);
    const document = await html();
    expect(trail(document)).toEqual(['Strona główna', 'Katalog', 'Narzędzia', 'Piły', 'Piły ręczne']);
    expect(document).toContain('href="/c/narzedzia"');
    expect(document).toContain('href="/c/pily"');
  });

  it('names the category alone under its root', async () => {
    show(TOOLS);
    expect(trail(await html())).toEqual(['Strona główna', 'Katalog', 'Narzędzia']);
  });
});
