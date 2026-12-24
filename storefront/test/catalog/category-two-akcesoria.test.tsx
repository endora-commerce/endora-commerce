import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CategoryKeyResolution, CategoryNode } from '@endora-commerce/contracts';

/**
 * Feature 214 (T034; US2; FR-010) — two categories that both answered `/c/akcesoria` before the
 * upgrade (the storefront showed whichever its tree walk met first) are both reachable afterwards,
 * each on its own key: `akcesoria` and `akcesoria-2`. The page shows what the resolve names, by
 * id; the tree's order no longer decides which category a key shows.
 */

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'pl-PL',
    ctx: { salesChannelCode: 'web', locale: 'pl-PL' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  permanentRedirect: (to: string) => {
    throw new Error(`308 ${to}`);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/c/akcesoria',
}));

const GARDEN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const WORKSHOP = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

/** As a stale tree read could still hold them: both under the spelling they shared. */
const TREE: CategoryNode[] = [
  {
    id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
    slug: 'ogrod',
    urlKey: 'ogrod',
    name: 'Ogród',
    productCount: 4,
    sortOrder: 0,
    children: [{ id: GARDEN, slug: 'akcesoria', urlKey: 'akcesoria', name: 'Akcesoria ogrodowe', productCount: 2, sortOrder: 0, children: [] }],
  },
  { id: WORKSHOP, slug: 'akcesoria', urlKey: 'akcesoria', name: 'Akcesoria warsztatowe', productCount: 5, sortOrder: 0, children: [] },
];

const answers: Record<string, CategoryKeyResolution> = {
  akcesoria: {
    kind: 'category',
    categoryId: GARDEN,
    key: 'akcesoria',
    globalKey: 'akcesoria',
    paths: { canonical: '/pl/c/akcesoria', alternates: [], xDefault: '/c/akcesoria' },
  },
  'akcesoria-2': {
    kind: 'category',
    categoryId: WORKSHOP,
    key: 'akcesoria-2',
    globalKey: 'akcesoria-2',
    paths: { canonical: '/pl/c/akcesoria-2', alternates: [], xDefault: '/c/akcesoria-2' },
  },
};

const catalog = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(async () => ({ data: [], pagination: { cursor: null, hasMore: false } })),
  getFilters: vi.fn(async () => []),
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: async () => null,
  getCategoryPageContent: vi.fn(async () => null),
}));
vi.mock('../../lib/api/catalog', () => catalog);

const page = await import('../../app/(catalog)/c/[slug]/page');

async function render(slug: string): Promise<string> {
  return renderToString(
    <>{await page.default({ params: Promise.resolve({ slug }), searchParams: Promise.resolve({}) } as never)}</>,
  ).replaceAll('<!-- -->', '');
}

beforeEach(() => {
  catalog.getCategoryTree.mockReset().mockResolvedValue(TREE);
  catalog.listProducts.mockClear();
  catalog.resolveCategoryKey.mockReset().mockImplementation(async (key: string) => {
    const answer = answers[key];
    if (!answer) throw new Error(`unexpected key ${key}`);
    return answer;
  });
});

describe('two categories once both at /c/akcesoria', () => {
  it.each([
    ['akcesoria', 'Akcesoria ogrodowe', 'akcesoria'],
    ['akcesoria-2', 'Akcesoria warsztatowe', 'akcesoria-2'],
  ])('/c/%s shows %s, listed by its own Global key', async (key, name, globalKey) => {
    const html = await render(key);
    expect(html).toContain(`<h1>${name}</h1>`);
    expect(catalog.listProducts).toHaveBeenCalledWith(expect.objectContaining({ categorySlug: globalKey }), expect.anything());
  });

  it('the tree\'s order does not decide: reversed, the same keys show the same categories', async () => {
    catalog.getCategoryTree.mockResolvedValue([...TREE].reverse());
    expect(await render('akcesoria')).toContain('<h1>Akcesoria ogrodowe</h1>');
    expect(await render('akcesoria-2')).toContain('<h1>Akcesoria warsztatowe</h1>');
  });
});
