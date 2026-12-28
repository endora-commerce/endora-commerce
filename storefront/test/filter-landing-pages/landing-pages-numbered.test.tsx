import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_DESCRIPTION, resolvedDescriptions } from '../seo/resolved-head';
import { hrefs, html, landing, product, resetShop, shop, status } from './harness';

/**
 * `specs/221-numbered-pagination/` T050 (US3; FR-001 – FR-004, FR-014, FR-015, FR-020 – FR-026, FR-071)
 * — a filter landing page is numbered as a category is: its own filters do not end the numbering.
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('./harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/seo-meta', () => ({ getSeoMetaOverrides: async () => null }));
const { directives } = vi.hoisted(() => ({ directives: vi.fn() }));
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: directives }));
const { notFoundOrRedirect } = vi.hoisted(() => ({ notFoundOrRedirect: vi.fn() }));
vi.mock('../../lib/redirects/lazy-resolve', () => ({ notFoundOrRedirect }));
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
vi.mock('../../components/PageBuilderRender', () => ({
  PageBuilderRender: ({ data }: { data: { content: { props: { id: string } }[] } }) => <p>{`document ${data.content[0]?.props.id}`}</p>,
}));
vi.mock('../../lib/api/catalog', async () => (await import('./harness')).shop);
vi.mock('../../lib/api/filter-landing-pages', async () => (await import('./harness')).shop);

const route = await import('../../app/(catalog)/c/[slug]/[landing]/page');
const category = await import('../../app/(catalog)/c/[slug]/page');

type Search = Record<string, string | string[] | undefined>;
const BRAND = 'filter[attr.brand]';
const VOLTAGE = 'filter[attr.voltage]';
const props = (slug: string, segment: string, search: Search) =>
  ({ params: Promise.resolve({ slug, landing: segment }), searchParams: Promise.resolve(search) }) as never;
const open = (search: Search = {}, slug = 'wiertarki') => route.default(props(slug, 'bosch', search));
const head = (search: Search = {}) => route.generateMetadata(props('wiertarki', 'bosch', search));
const openCategory = (search: Search, slug = 'wiertarki') =>
  category.default({ params: Promise.resolve({ slug }), searchParams: Promise.resolve(search) } as never);

/** A backend holding `total` products of the page, answering `page` and `limit` as the listing does. */
function holds(total: number): void {
  shop.listProducts.mockImplementation(async (query: { page?: number; limit: number }) => {
    const page = query.page ?? 1;
    const from = (page - 1) * query.limit;
    const data = Array.from({ length: Math.max(0, Math.min(query.limit, total - from)) }, (_, i) => product(from + i + 1));
    return {
      data,
      pagination: { cursor: null, hasMore: from + data.length < total, limit: query.limit },
      capabilities: { priceOrdering: true },
      ...(query.page === undefined ? {} : { pageInfo: { page, pageSize: query.limit } }),
    };
  });
  shop.getProductCount.mockResolvedValue(total);
}

beforeEach(() => {
  resetShop();
  notFoundOrRedirect.mockReset().mockRejectedValue(new Error('404'));
  directives.mockReset().mockResolvedValue(null);
  holds(60);
});

describe('page N of a landing page', () => {
  it('lists its own products by position, with its own filters, and counts the same listing', async () => {
    const markup = html(await open({ page: '2' }));
    expect(shop.listProducts.mock.calls.map(([query]) => query)).toEqual([{ categorySlug: 'drills', attributeFilters: { brand: ['bosch'] }, limit: 24, page: 2 }]);
    expect(shop.getProductCount.mock.calls.map(([query]) => query)).toEqual([{ categorySlug: 'drills', attributeFilters: { brand: ['bosch'] } }]);
    expect(markup).toContain('Widget 25<');
    expect(markup).not.toContain('Widget 24<');
    expect(markup).toContain('"position":25');
  });

  it('links its neighbours on its own address, and its filters to the category without the page', async () => {
    const links = hrefs(html(await open({ page: '2', limit: '24', view: 'list' })));
    expect(links).toContain('/c/wiertarki/bosch?limit=24&view=list');
    expect(links).toContain('/c/wiertarki/bosch?limit=24&view=list&page=3');
    expect(links.filter((href) => href.startsWith('/c/wiertarki?'))).not.toEqual([]);
    expect(links.filter((href) => href.startsWith('/c/wiertarki?') && href.includes('page='))).toEqual([]);
  });

  it('page 1 links page 2 by number, not by cursor', async () => {
    const links = hrefs(html(await open()));
    expect(links).toContain('/c/wiertarki/bosch?page=2');
    expect(links.filter((href) => href.includes('cursor='))).toEqual([]);
  });

  it('shows the introduction and the footer on page 1 only (FR-014)', async () => {
    const block = (id: string) => ({ root: { props: {} }, content: [{ type: 'cms.Heading', props: { id, text: id, level: 2 } }], zones: {} });
    shop.resolveLandingPage.mockResolvedValue(landing({ introContent: block('intro'), footerContent: block('footer') }));
    expect(html(await open())).toContain('document intro');
    expect(html(await open({ page: '2' }))).not.toContain('document ');
  });

  it('is not found past the last page, for every page of an empty version but the first, and with the module off', async () => {
    expect(await status(open({ page: '4' }))).toBe('404');
    expect((await head({ page: '4' })).robots).toEqual({ index: false, follow: false });
    holds(0);
    expect(await status(open())).toBe('200');
    expect((await head()).robots).toEqual({ index: false, follow: true });
    expect(await status(open({ page: '2' }))).toBe('404');
    holds(60);
    shop.on = false;
    for (const search of [{}, { page: '2' }, { page: '1' }]) expect(await status(open(search))).toBe('404');
  });

  it('names a 404 the page number alone caused, so the log does not list a page that exists (issue #3262)', async () => {
    for (const page of ['4', 'abc']) {
      notFoundOrRedirect.mockClear();
      expect(await status(open({ page }))).toBe('404');
      expect(notFoundOrRedirect.mock.calls).toEqual([[{ onlyPageNumber: true }]]);
    }
    shop.on = false;
    notFoundOrRedirect.mockClear();
    expect(await status(open({ page: '2' }))).toBe('404');
    expect(notFoundOrRedirect.mock.calls).toEqual([[]]);
  });

  it('keeps the page where the query repeats its own filter', async () => {
    expect(await status(open({ page: '2', [BRAND]: 'bosch' }))).toBe('200');
    expect((await head({ page: '2', [BRAND]: 'bosch' })).alternates?.canonical).toBe('/c/wiertarki/bosch?page=2');
  });

  it('shows previous and next while the count is unknown', async () => {
    shop.getProductCount.mockResolvedValue(null);
    expect(hrefs(html(await open({ page: '2' })))).toEqual(expect.arrayContaining(['/c/wiertarki/bosch', '/c/wiertarki/bosch?page=3']));
  });
});

describe('the head of page N', () => {
  it('is its own canonical, without other languages, and ends in the page number', async () => {
    expect(await head({ page: '2', utm_source: 'x', view: 'list' })).toEqual({
      title: 'Wiertarki Bosch – sklep – strona 2',
      description: 'Wiertarki Bosch w magazynie. – strona 2',
      robots: { index: true, follow: true },
      openGraph: {
        title: 'Wiertarki Bosch – sklep – strona 2',
        description: 'Wiertarki Bosch w magazynie. – strona 2',
        url: '/c/wiertarki/bosch?page=2',
      },
      alternates: { canonical: '/c/wiertarki/bosch?page=2' },
    });
  });

  it('takes no directive of its category (FR-025)', async () => {
    directives.mockResolvedValue({ robots: 'noindex', canonical: null });
    const { robots, alternates } = await head({ page: '2' });
    expect(robots).toEqual({ index: true, follow: true });
    expect(alternates).toEqual({ canonical: '/c/wiertarki/bosch?page=2' });
    expect(directives).not.toHaveBeenCalled();
  });

  it('names the bare address at another page size (FR-021)', async () => {
    expect((await head({ page: '2', limit: '48' })).alternates).toEqual({ canonical: '/c/wiertarki/bosch' });
  });

  it('has no description where the operator gave none', async () => {
    shop.resolveLandingPage.mockResolvedValue(landing({ metaDescription: null }));
    for (const search of [{}, { page: '2' }]) expect(await resolvedDescriptions(await head(search), 'pl-PL')).toEqual(NO_DESCRIPTION);
  });

  it('reads the products the page reads, so one render reads them once', async () => {
    await head({ page: '2' });
    await open({ page: '2' });
    expect(shop.listProducts.mock.calls[0]).toEqual(shop.listProducts.mock.calls[1]);
  });
});

describe('one redirect (FR-004)', () => {
  it.each([
    [{ page: '1' }, 'wiertarki', '308 /c/wiertarki/bosch'],
    [{ page: '' }, 'wiertarki', '308 /c/wiertarki/bosch'],
    [{ page: '007', utm_source: 'x' }, 'wiertarki', '308 /c/wiertarki/bosch?page=7&utm_source=x'],
    [{ page: '3', cursor: 'abc' }, 'wiertarki', '308 /c/wiertarki/bosch?page=3'],
    [{ page: '3', sort: 'name' }, 'wiertarki', '307 /c/wiertarki/bosch?sort=name'],
    // With the address's own redirect: permanent only when both are.
    [{ page: '007' }, 'stare', '308 /c/wiertarki/bosch?page=7'],
    [{ page: '01' }, 'drills', '307 /c/wiertarki/bosch'],
    [{ page: '3', sort: 'name' }, 'stare', '307 /c/wiertarki/bosch?sort=name'],
    [{ page: '3' }, 'stare', '308 /c/wiertarki/bosch?page=3'],
    // With the state a further filter makes, which takes no page.
    [{ page: '007', [VOLTAGE]: '18v' }, 'wiertarki', '307 /c/wiertarki?filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v'],
  ])('%j at the key %s: %s', async (search, key, answer) => {
    expect(await status(open(search, key))).toBe(answer);
    expect(shop.listProducts).not.toHaveBeenCalled();
  });

  // The page's own slug respelt (spec 218 FR-013), or another language's: its redirect carries the page.
  it.each([
    [{ page: '3' }, true, '308 /c/wiertarki/bosch?page=3'],
    [{ page: '007' }, true, '308 /c/wiertarki/bosch?page=7'],
    [{ page: '01' }, false, '307 /c/wiertarki/bosch'],
  ])('%j at a slug that redirects, permanently: %s: %s', async (search, permanent, answer) => {
    shop.resolveLandingPage.mockResolvedValue({ kind: 'redirect', path: '/c/wiertarki/bosch', permanent });
    expect(await status(open(search))).toBe(answer);
    expect(shop.listProducts).not.toHaveBeenCalled();
  });

  it.each([
    [{ page: '3' }, 'wiertarki', '308 /c/wiertarki/bosch?page=3'],
    [{ page: '03', cursor: 'abc' }, 'wiertarki', '308 /c/wiertarki/bosch?page=3'],
    [{ page: '1' }, 'wiertarki', '308 /c/wiertarki/bosch'],
    [{ page: '3' }, 'drills', '307 /c/wiertarki/bosch?page=3'],
    [{ page: '3', sort: 'name' }, 'wiertarki', '307 /c/wiertarki/bosch?sort=name'],
  ])('from the category filtered to the same state, %j at the key %s: %s', async (search, key, answer) => {
    expect(await status(openCategory({ ...search, [BRAND]: 'bosch' }, key))).toBe(answer);
  });

  it('a category state without a landing page still drops the page', async () => {
    expect(await status(openCategory({ page: '3', [BRAND]: 'makita' }))).toBe('307 /c/wiertarki?filter%5Battr.brand%5D=makita');
  });
});
