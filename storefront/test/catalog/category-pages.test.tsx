import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import { prerender } from 'react-dom/static';
import type { CategoryKeyResolution, CategoryNode, ProductSummary } from '@endora-commerce/contracts';

/**
 * `specs/221-numbered-pagination/` T040 — numbered pages on the category page (`/c/<key>`) and on
 * `/catalog` (`contracts/listing-pages.md` §2, §5; FR-001 – FR-005, FR-010 – FR-015, FR-033;
 * SC-003, SC-005), with the API mocked.
 *
 * The status a page answers is the page component's: a redirect or a "not found" is a throw out of
 * `default(...)` itself, before any element is returned — which is what puts it outside the
 * `Suspense` boundary that waits for the count, and so before Next has flushed a status line. A
 * count that never resolves is how "pending or slow" is written here: a page that waited for it
 * would never settle, and the test would time out rather than pass.
 */

const server = vi.hoisted(() => ({
  locale: 'pl-PL',
  languages: [] as { languageCode: string; prefix: string; prefixed: boolean; isDefault: boolean }[],
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: server.locale,
    ctx: { salesChannelCode: 'web', locale: server.locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    urlState: { languages: server.languages, aliases: [], current: server.locale },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const { reportNotFound } = vi.hoisted(() => ({ reportNotFound: vi.fn() }));
vi.mock('../../lib/redirects/telemetry', () => ({ reportNotFound }));

class NotFoundSignal extends Error {}
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new NotFoundSignal('404');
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
  { id: DRILLS_ID, slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 3000, sortOrder: 0, children: [] },
];

const catalog = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(),
  getProductCount: vi.fn(),
  getFilters: vi.fn(async () => []),
  getCategoryPageContent: vi.fn(),
}));
vi.mock('../../lib/api/catalog', () => catalog);
vi.mock('../../lib/api/search', () => ({ recordPhrase: async () => undefined }));

const RESOLVED: CategoryKeyResolution = {
  kind: 'category',
  categoryId: DRILLS_ID,
  key: 'wiertarki',
  globalKey: 'drills',
  paths: { canonical: '/pl/c/wiertarki', alternates: [], xDefault: '/c/wiertarki' },
};

function product(i: number): ProductSummary {
  return {
    id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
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

/** A numbered page as the API answers it: `size` products from position `(page − 1) × size + 1`. */
function numberedAnswer(page: number, opts: { size?: number; shown?: number; hasMore?: boolean } = {}) {
  const size = opts.size ?? 24;
  const shown = opts.shown ?? size;
  const first = (page - 1) * size + 1;
  return {
    data: Array.from({ length: shown }, (_, i) => product(first + i)),
    pagination: { cursor: shown > 0 ? `after-${first + shown - 1}` : null, hasMore: opts.hasMore ?? shown === size, limit: size },
    pageInfo: { page, pageSize: size },
  };
}

/** Today's answer — no `pageInfo`: a cursor listing, or an older backend. */
function cursorAnswer(): unknown {
  return { data: [product(1), product(2)], pagination: { cursor: 'next-1', hasMore: true, limit: 50 } };
}

const never = (): Promise<number | null> => new Promise(() => undefined);

const category = await import('../../app/(catalog)/c/[slug]/page');
const catalogPage = await import('../../app/(catalog)/catalog/page');
const search = await import('../../app/(catalog)/search/page');

type Search = Record<string, string | string[] | undefined>;

function categoryPage(search: Search, slug = 'wiertarki'): Promise<ReactNode> {
  return category.default({ params: Promise.resolve({ slug }), searchParams: Promise.resolve(search) } as never);
}

function wholeCatalog(search: Search): Promise<ReactNode> {
  return catalogPage.default({ searchParams: Promise.resolve(search) } as never);
}

function searchPage(query: Search): Promise<ReactNode> {
  return search.default({ searchParams: Promise.resolve(query) } as never);
}

/** The first flush: what is ready before the count. */
function shell(node: ReactNode): string {
  return renderToString(<>{node}</>).replaceAll('<!-- -->', '');
}

/**
 * Every boundary resolved: what a crawler reads once the stream ends. A boundary that suspended
 * streams its fallback first and its content after it, for a script to swap in; the fallback is
 * dropped here, so what is left is the document as it stands at the end.
 */
async function complete(node: ReactNode): Promise<string> {
  const { prelude } = await prerender(<>{node}</>);
  return (await new Response(prelude).text())
    .replace(/<!--\$\?--><template id="B:\d+"><\/template>.*?<!--\/\$-->/gs, '')
    .replaceAll('<!-- -->', '');
}

interface Anchor {
  href: string;
  rel: string | null;
  text: string;
}

function anchors(html: string): Anchor[] {
  return [...html.matchAll(/<a ([^>]*)>(.*?)<\/a>/gs)].map((m) => {
    const attrs = m[1] ?? '';
    return {
      href: (/(?:^| )href="([^"]*)"/.exec(attrs)?.[1] ?? '').replaceAll('&amp;', '&'),
      rel: /(?:^| )rel="([^"]*)"/.exec(attrs)?.[1] ?? null,
      text: (m[2] ?? '').replace(/<[^>]+>/g, '').trim(),
    };
  });
}

/** The pagination control's links: inside the `nav` named "Paginacja"/"Pagination". */
function controlLinks(html: string): Anchor[] {
  const navs = [...html.matchAll(/<nav[^>]*aria-label="(?:Paginacja|Pagination|Stronicowanie)"[^>]*>(.*?)<\/nav>/gs)];
  return navs.flatMap((m) => anchors(m[1] ?? ''));
}

function numberLinks(html: string): number[] {
  return controlLinks(html)
    .filter((a) => a.rel === null)
    .map((a) => Number(a.text));
}

function itemList(html: string): { position: number; url: string }[] {
  const ld = [...html.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)]
    .map((m) => JSON.parse((m[1] ?? '').replaceAll('\\u003c', '<')) as { '@type'?: string; itemListElement?: { position: number; url: string }[] })
    .find((data) => data['@type'] === 'ItemList');
  return ld?.itemListElement ?? [];
}

function itemListPositions(html: string): number[] {
  return itemList(html).map((item) => item.position);
}

async function status(read: Promise<unknown>): Promise<string> {
  try {
    await read;
    return '200';
  } catch (err) {
    if (err instanceof NotFoundSignal) return '404';
    return (err as Error).message;
  }
}

beforeEach(() => {
  reportNotFound.mockReset();
  server.locale = 'pl-PL';
  server.languages = [];
  catalog.resolveCategoryKey.mockReset().mockResolvedValue(RESOLVED);
  catalog.getCategoryTree.mockReset().mockResolvedValue(TREE);
  catalog.listProducts.mockReset().mockImplementation(async (query: { page?: number; cursor?: string }) =>
    query.page !== undefined ? numberedAnswer(query.page) : cursorAnswer(),
  );
  catalog.getProductCount.mockReset().mockResolvedValue(3000);
  catalog.getFilters.mockClear();
  catalog.getCategoryPageContent.mockReset().mockResolvedValue({ categoryId: DRILLS_ID, language: null, content: null });
});

describe('/c/<key> — the addresses in its ItemList', () => {
  const PL = { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true };
  const EN = { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false };

  it.each([
    ['pl-PL', '/pl/p/widget-1'],
    ['en-US', '/en/p/widget-1'],
  ])('names each product at its address in %s, not at one that redirects', async (locale, path) => {
    server.locale = locale;
    server.languages = [PL, EN];
    const first = itemList(shell(await categoryPage({})))[0];
    expect(new URL(first!.url).pathname).toBe(path);
  });

  it('adds no prefix for a language served without one', async () => {
    server.languages = [{ ...PL, prefixed: false }, EN];
    const first = itemList(shell(await categoryPage({})))[0];
    expect(new URL(first!.url).pathname).toBe('/p/widget-1');
  });
});

describe.each([
  ['/c/<key>', categoryPage, '/c/wiertarki'],
  ['/catalog', wholeCatalog, '/catalog'],
] as const)('%s — a numbered page', (_route, open, address) => {
  it('page 2 answers 200 with positions 25 – 48, read by page and page size (FR-010, FR-015)', async () => {
    const html = shell(await open({ page: '2' }));
    expect(catalog.listProducts).toHaveBeenCalledTimes(1);
    expect(catalog.listProducts.mock.calls[0]![0]).toMatchObject({ page: 2, limit: 24 });
    expect(catalog.listProducts.mock.calls[0]![0]).not.toHaveProperty('cursor');
    expect(html).toContain('Widget 25');
    expect(html).toContain('Widget 48');
    expect(html).toContain('25–48');
    if (address !== '/catalog') expect(itemListPositions(html)).toEqual(Array.from({ length: 24 }, (_, i) => 25 + i));
  });

  it('page 1 is read as page 1, so its "next" is a numbered link', async () => {
    catalog.getProductCount.mockImplementation(never);
    const html = shell(await open({}));
    expect(catalog.listProducts.mock.calls[0]![0]).toMatchObject({ page: 1, limit: 24 });
    expect(controlLinks(html).find((a) => a.rel === 'next')?.href).toBe(`${address}?page=2`);
  });

  it('page 2 at 48 a page is read at 48, and its range is 49 – 96', async () => {
    catalog.listProducts.mockResolvedValue(numberedAnswer(2, { size: 48 }));
    const html = shell(await open({ page: '2', limit: '48' }));
    expect(catalog.listProducts.mock.calls[0]![0]).toMatchObject({ page: 2, limit: 48 });
    expect(html).toContain('49–96');
  });

  it('the products render while the count is pending, with previous and next only (FR-033, SC-003)', async () => {
    catalog.getProductCount.mockImplementation(never);
    const html = shell(await open({ page: '2' }));
    expect(html).toContain('Widget 25');
    expect(numberLinks(html)).toEqual([]);
    expect(controlLinks(html).find((a) => a.rel === 'prev')?.href).toBe(address);
    expect(controlLinks(html).find((a) => a.rel === 'next')?.href).toBe(`${address}?page=3`);
    // Issue #2876 — no page label either: it would flash before the numbers.
    expect(html).not.toMatch(/>(?:Page|Strona) 2</);
  });

  it('with the count known, the whole control is in the server HTML (FR-030)', async () => {
    const html = await complete(await open({ page: '2' }));
    // 3 000 products at 24 a page: 125 pages.
    expect(numberLinks(html)).toEqual([1, 3, 4, 12, 102, 125]);
    expect(html).toMatch(/aria-current="page"/);
    expect(catalog.getProductCount).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['null (timed out)', async () => null],
    ['a failure', async () => Promise.reject(new Error('count failed'))],
  ])('with the count %s, the page shows previous, its own number and next (FR-033, US1-8, #2876)', async (_label, count) => {
    catalog.getProductCount.mockImplementation(count);
    const html = await complete(await open({ page: '2' }));
    expect(html).toContain('Widget 25');
    expect(numberLinks(html)).toEqual([]);
    expect(controlLinks(html).map((a) => a.rel)).toEqual(['prev', 'next']);
    expect(html).toMatch(/<li[^>]*aria-current="page"[^>]*>(?:Page|Strona) 2<\/li>/);
  });

  it('a page past the end answers 404 while the count is still pending (FR-003, SC-003)', async () => {
    catalog.getProductCount.mockImplementation(never);
    catalog.listProducts.mockResolvedValue(numberedAnswer(126, { shown: 0, hasMore: false }));
    expect(await status(open({ page: '126' }))).toBe('404');
  });

  it('a page past the end answers 404 when the count is known, too', async () => {
    catalog.listProducts.mockResolvedValue(numberedAnswer(126, { shown: 0, hasMore: false }));
    expect(await status(open({ page: '126' }))).toBe('404');
    // Issue #3262 — the log keeps no query: it would list a listing that exists.
    expect(reportNotFound).not.toHaveBeenCalled();
  });

  it.each([['abc'], ['0'], ['-1'], ['1.5'], ['25001'], [['2', '3']]])(
    'page=%j answers not found before anything is read (FR-003)',
    async (value) => {
      expect(await status(open({ page: value }))).toBe('404');
      expect(reportNotFound).not.toHaveBeenCalled();
      expect(catalog.listProducts).not.toHaveBeenCalled();
      expect(catalog.resolveCategoryKey).not.toHaveBeenCalled();
    },
  );

  it.each([
    [{ page: '1' }, `308 ${address}`],
    [{ page: '' }, `308 ${address}`],
    [{ page: '1', view: 'list' }, `308 ${address}?view=list`],
    [{ page: '007' }, `308 ${address}?page=7`],
    [{ page: '2', cursor: 'abc' }, `308 ${address}?page=2`],
    [{ sort: 'price', page: '3' }, `307 ${address}?sort=price`],
    [{ sort: 'name', page: '3' }, `307 ${address}?sort=name`],
    [{ 'filter[attr.x]': 'y', page: '3' }, `307 ${address}?filter%5Battr.x%5D=y`],
    [{ minPrice: '10', page: '3' }, `307 ${address}?minPrice=10`],
  ])('%j answers one redirect: %s (FR-002, US6-2)', async (search, answer) => {
    expect(await status(open(search))).toBe(answer);
    expect(catalog.listProducts).not.toHaveBeenCalled();
  });

  it.each([[{ sort: 'price' }], [{ sort: 'name' }], [{ 'filter[attr.x]': 'y' }]])(
    '%j keeps "Next" by cursor (FR-012, US6-1)',
    async (search) => {
      const html = await complete(await open(search));
      expect(catalog.listProducts.mock.calls[0]![0]).not.toHaveProperty('page');
      expect(catalog.getProductCount).not.toHaveBeenCalled();
      expect(controlLinks(html).map((a) => a.href)).toEqual([expect.stringContaining('cursor=next-1')]);
      expect(numberLinks(html)).toEqual([]);
    },
  );

  it('?cursor= alone continues by cursor, at the shown page size (FR-005)', async () => {
    const html = await complete(await open({ cursor: 'abc' }));
    expect(catalog.listProducts.mock.calls[0]![0]).toMatchObject({ cursor: 'abc', limit: 24 });
    expect(catalog.listProducts.mock.calls[0]![0]).not.toHaveProperty('page');
    expect(catalog.getProductCount).not.toHaveBeenCalled();
    expect(controlLinks(html).map((a) => a.href)).toEqual([`${address}?cursor=next-1`]);
  });

  it.each([
    ['filtered', { 'filter[attr.brand]': 'acme' }],
    ['re-sorted', { sort: 'name' }],
    ['price-bounded', { minPrice: '10' }],
  ])('a %s listing is read at 24 products, or at the size picked (FR-005, FR-011)', async (_state, query) => {
    await open(query);
    await open({ ...query, limit: '48' });
    const reads = catalog.listProducts.mock.calls.map((call) => call[0] as { limit?: number; page?: number });
    expect(reads.map((read) => read.limit)).toEqual([24, 48]);
    expect(reads.every((read) => read.page === undefined)).toBe(true);
  });

  it('an answer without pageInfo — an older backend — renders today\'s page', async () => {
    catalog.listProducts.mockResolvedValue(cursorAnswer());
    const html = await complete(await open({ page: '2' }));
    expect(html).toContain('Widget 1');
    expect(numberLinks(html)).toEqual([]);
    expect(controlLinks(html).map((a) => a.href)).toEqual([expect.stringContaining('cursor=next-1')]);
  });

  it('a cached count above the listing: page 1 links the count\'s last page, which answers 404 (follow-up 5)', async () => {
    // The count says 240 products (10 pages); the listing has since shrunk to 100 (5 pages).
    catalog.getProductCount.mockResolvedValue(240);
    const first = await complete(await open({}));
    expect(numberLinks(first).at(-1)).toBe(10);
    catalog.listProducts.mockResolvedValue(numberedAnswer(10, { shown: 0, hasMore: false }));
    expect(await status(open({ page: '10' }))).toBe('404');
  });

  it('a cached count above the listing: its real last page links nothing past itself', async () => {
    catalog.getProductCount.mockResolvedValue(240);
    catalog.listProducts.mockResolvedValue(numberedAnswer(5, { shown: 4, hasMore: false }));
    const html = await complete(await open({ page: '5' }));
    expect(Math.max(...numberLinks(html))).toBeLessThan(5);
    expect(controlLinks(html).find((a) => a.rel === 'next')).toBeUndefined();
  });
});

describe('/c/<key> — the key and page in one redirect (FR-004)', () => {
  const formerKey: CategoryKeyResolution = { kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent: true };
  const otherLanguage: CategoryKeyResolution = { kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/pl/c/wiertarki', permanent: false };

  it.each([
    [formerKey, { page: '01' }, '308 /pl/c/wiertarki'],
    [formerKey, { page: '3' }, '308 /pl/c/wiertarki?page=3'],
    [formerKey, { page: '003', view: 'list' }, '308 /pl/c/wiertarki?page=3&view=list'],
    [formerKey, { sort: 'price', page: '3' }, '307 /pl/c/wiertarki?sort=price'],
    [otherLanguage, { page: '01' }, '307 /pl/c/wiertarki'],
    [otherLanguage, { page: '3' }, '307 /pl/c/wiertarki?page=3'],
  ] as const)('%j with %j answers %s', async (resolution, search, answer) => {
    catalog.resolveCategoryKey.mockResolvedValue(resolution);
    expect(await status(categoryPage({ ...search }, 'drills-old'))).toBe(answer);
  });
});

describe('/c/<key> — introduction on page 1 only (FR-014)', () => {
  it('page 1 reads the introduction', async () => {
    await categoryPage({});
    expect(catalog.getCategoryPageContent).toHaveBeenCalledTimes(1);
  });

  it('page 2 does not', async () => {
    await categoryPage({ page: '2' });
    expect(catalog.getCategoryPageContent).not.toHaveBeenCalled();
  });

  it('the count is asked with the category\'s Global key', async () => {
    await categoryPage({ page: '2' });
    expect(catalog.getProductCount).toHaveBeenCalledWith({ categorySlug: 'drills' }, expect.anything());
  });
});

describe('/catalog — search keeps "Next"', () => {
  it('?q=a&page=3 answers one 307 without page (US6-2)', async () => {
    expect(await status(wholeCatalog({ q: 'a', page: '3' }))).toBe('307 /catalog?q=a');
  });

  it('?q=drill renders the cursor control (US6-1)', async () => {
    const html = await complete(await wholeCatalog({ q: 'drill' }));
    expect(catalog.listProducts.mock.calls[0]![0]).not.toHaveProperty('page');
    expect(numberLinks(html)).toEqual([]);
    expect(controlLinks(html).map((a) => a.href)).toEqual([expect.stringContaining('cursor=next-1')]);
  });

  it('a blank q is no text query: the listing stays numbered', async () => {
    await wholeCatalog({ q: '  ', page: '2' });
    expect(catalog.listProducts.mock.calls[0]![0]).toMatchObject({ page: 2 });
  });

  it('the count is asked with no narrowing', async () => {
    await wholeCatalog({ page: '2' });
    expect(catalog.getProductCount).toHaveBeenCalledWith({}, expect.anything());
  });
});

describe('/search — no page numbers', () => {
  it.each([
    ['?page=1', { page: '1' }],
    ['?page=2', { page: '2' }],
    ['?q=drill&page=2', { q: 'drill', page: '2' }],
    ['?page=abc', { page: 'abc' }],
  ])('%s ignores page: no redirect, and "Next" by cursor', async (_address, query) => {
    const html = await complete(await searchPage(query));
    const read = catalog.listProducts.mock.calls.at(-1)![0];
    expect(read).toMatchObject({ limit: 24 });
    expect(read).not.toHaveProperty('page');
    expect(catalog.getProductCount).not.toHaveBeenCalled();
    expect(numberLinks(html)).toEqual([]);
    const links = controlLinks(html).map((a) => a.href);
    expect(links).toEqual([expect.stringContaining('cursor=next-1')]);
    expect(links[0]).not.toContain('page=');
  });
});
