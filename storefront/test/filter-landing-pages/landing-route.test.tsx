import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LANDING_REDIRECT_COMPOSITION_VECTORS } from '@endora-commerce/contracts/filter-landing-pages.vectors';
import { StorefrontApiError } from '../../lib/api/client';
import { tForLocale } from '../../lib/i18n/messages';
import { NO_DESCRIPTION, resolvedDescriptions } from '../seo/resolved-head';
import { BOSCH, CATEGORY, DRILLS_ID, hrefs, html, indexEntry, landing, resetShop, shop, status, url } from './harness';

/**
 * `specs/218-filter-landing-pages/` T041, T041a (US1; FR-010 – FR-013, FR-018, FR-019, FR-023) — the
 * landing route: what an address answers, its head, and what it renders.
 */

vi.mock('../../lib/server-context', async () => ({ getServerContext: async () => (await import('./harness')).serverContext() }));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock('next/headers', () => ({ headers: async () => new Headers(request.headers), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/api/seo-meta', () => ({ getSeoMetaOverrides: async () => null }));
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('404');
  },
}));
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
// The blocks themselves are the CMS renderer's tests; here only where the two documents stand.
vi.mock('../../components/PageBuilderRender', () => ({
  PageBuilderRender: ({ data }: { data: { content: { props: { id: string } }[] } }) => <p>{`document ${data.content[0]?.props.id}`}</p>,
}));
vi.mock('../../lib/api/catalog', async () => (await import('./harness')).shop);vi.mock('../../lib/api/filter-landing-pages', async () => (await import('./harness')).shop);

const route = await import('../../app/(catalog)/c/[slug]/[landing]/page');
const category = await import('../../app/(catalog)/c/[slug]/page');

type Search = Record<string, string | string[] | undefined>;
const props = (slug: string, segment: string, search: Search) =>
  ({ params: Promise.resolve({ slug, landing: segment }), searchParams: Promise.resolve(search) }) as never;
const open = (search: Search = {}, slug = 'wiertarki', segment = 'bosch') => route.default(props(slug, segment, search));
const head = (search: Search = {}, slug = 'wiertarki', segment = 'bosch') => route.generateMetadata(props(slug, segment, search));

beforeEach(() => {
  request.headers = {};
  return resetShop();
});

describe('what the address answers', () => {
  it.each(LANDING_REDIRECT_COMPOSITION_VECTORS)('category key $category, slug $resolve: $answer', async ({ category, resolve, answer }) => {
    if (resolve !== 'none') shop.resolveLandingPage.mockResolvedValue({ kind: 'redirect', path: '/c/wiertarki/bosch', permanent: resolve === 'permanent' });
    const key = { none: 'wiertarki', permanent: 'stare', temporary: 'drills' }[category];
    expect(await status(open({}, key))).toBe(answer === 'render' ? '200' : `${answer} /c/wiertarki/bosch`);
  });

  it('is temporary for the category key of another language', async () => {
    expect(await status(open({}, 'drills'))).toBe('307 /c/wiertarki/bosch');
  });

  // The App Router hands a page its segments percent-encoded.
  it('resolves an old category spelling outside ASCII as the key it spells', async () => {
    shop.resolveCategoryKey.mockImplementation(async (key: string) => {
      if (key === 'Śruby_M8') return { kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/c/wiertarki', permanent: true };
      if (key === 'wiertarki') return CATEGORY;
      throw new StorefrontApiError(404, 'CATEGORY_NOT_FOUND', 'x');
    });
    expect(await status(open({}, encodeURIComponent('Śruby_M8')))).toBe('308 /c/wiertarki/bosch');
  });

  it('carries the query over the redirect', async () => {
    expect(await status(open({ sort: 'name', utm_source: 'x y' }, 'stare'))).toBe('308 /c/wiertarki/bosch?sort=name&utm_source=x+y');
  });

  it.each(['//evil.example/x', 'https://evil.example/c/a/b', '/cart', '/c/wiertarki', '/c/a/b\\c'])('never follows a redirect to %s', async (path) => {
    shop.resolveLandingPage.mockResolvedValue({ kind: 'redirect', path, permanent: true });
    expect(await status(open())).toBe('404');
  });

  it('is not found for no landing page, for a key of no category, and for a category the tree does not hold', async () => {
    shop.resolveLandingPage.mockResolvedValue(null);
    expect(await status(open())).toBe('404');
    expect(await status(open({}, 'nie-ma'))).toBe('404');
    shop.resolveLandingPage.mockResolvedValue(landing());
    shop.getCategoryTree.mockResolvedValue([]);
    expect(await status(open())).toBe('404');
  });

  it.each(['abc', '0', '-1', '1.5', '99999999', ['2', '3']])('is not found for page %j, as the category is', async (page) => {
    expect(await status(open({ page }))).toBe('404');
    expect((await head({ page })).robots).toEqual({ index: false, follow: false });
    expect(await status(category.default({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve({ page }) } as never))).toBe('404');
    expect(shop.resolveLandingPage).not.toHaveBeenCalled();
  });

  it('is not found with the module off, and asks nothing', async () => {
    shop.on = false;
    expect(await status(open())).toBe('404');
    expect(shop.resolveCategoryKey).not.toHaveBeenCalled();
    expect(shop.resolveLandingPage).not.toHaveBeenCalled();
  });

  // Not found would tell a search engine to drop the page.
  it('fails, and is not "not found", while the backend does not answer', async () => {
    shop.resolveLandingPage.mockRejectedValue(new StorefrontApiError(503, 'SERVICE_UNAVAILABLE', 'x'));
    expect(await status(open())).toMatch(/^error SERVICE_UNAVAILABLE/);
    resetShop();
    shop.resolveCategoryKey.mockRejectedValue(new TypeError('fetch failed'));
    expect(await status(open())).toBe('error fetch failed');
    resetShop();
    shop.listProducts.mockRejectedValue(new TypeError('fetch failed'));
    expect(await status(open())).toBe('error fetch failed');
  });

  it('asks for the page at the request\'s channel and language', async () => {
    await open();
    expect(shop.resolveLandingPage).toHaveBeenCalledWith(DRILLS_ID, 'bosch', { salesChannelCode: 'retail', locale: 'pl-PL' }, expect.anything());
  });
});

describe('filters in the query of the landing address (spec.md § Edge Cases)', () => {
  const VOLTAGE = 'filter[attr.voltage]';
  it('lead in one temporary redirect to the category with both, keeping the rest', async () => {
    expect(await status(open({ utm_source: 'x', [VOLTAGE]: '18v', sort: 'name', cursor: 'abc', page: '2' }))).toBe(
      '307 /c/wiertarki?utm_source=x&sort=name&filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v',
    );
    expect(await status(open({ 'filter[attr.brand]': 'makita' }))).toBe('307 /c/wiertarki?filter%5Battr.brand%5D=bosch&filter%5Battr.brand%5D=makita');
    expect(shop.listProducts).not.toHaveBeenCalled();
  });

  it('count a price bound', async () => {
    expect(await status(open({ maxPrice: '100' }))).toBe('307 /c/wiertarki?maxPrice=100&filter%5Battr.brand%5D=bosch');
  });

  it('lead straight to the landing page of the state they make', async () => {
    shop.getCategoryLandingPages.mockResolvedValue([BOSCH, indexEntry(3, { signature: 'brand=bosch;voltage=18v' })]);
    expect(await status(open({ [VOLTAGE]: '18v', sort: 'name' }))).toBe('307 /c/wiertarki/b3?sort=name');
  });

  it.each(['//evil.example/x', '/cart', '/c/wiertarki'])('never lead to %s', async (path) => {
    shop.getCategoryLandingPages.mockResolvedValue([indexEntry(3, { signature: 'brand=bosch;voltage=18v', path })]);
    expect(await status(open({ [VOLTAGE]: '18v' }))).toBe('307 /c/wiertarki?filter%5Battr.brand%5D=bosch&filter%5Battr.voltage%5D=18v');
  });

  it('change nothing where they repeat the page\'s own', async () => {
    expect(await status(open({ 'filter[attr.brand]': ['bosch', 'bosch'], [VOLTAGE]: '' }))).toBe('200');
  });
});

describe('the head', () => {
  it('is the operator\'s, indexable, with the page\'s own canonical and languages', async () => {
    expect(await head()).toEqual({
      title: 'Wiertarki Bosch – sklep',
      description: 'Wiertarki Bosch w magazynie.',
      robots: { index: true, follow: true },
      openGraph: { title: 'Wiertarki Bosch – sklep', description: 'Wiertarki Bosch w magazynie.', url: '/c/wiertarki/bosch' },
      alternates: {
        canonical: '/c/wiertarki/bosch',
        languages: { 'pl-PL': '/c/wiertarki/bosch', 'en-US': '/en/c/drills/bosch-drills', 'x-default': '/c/wiertarki/bosch' },
      },
    });
  });

  // Issue #3208 — a page in one language names no alternates, as its sitemap entry names none.
  it('names no alternates for a page in one language, and no description it was not given', async () => {
    const only = landing({ metaDescription: null, paths: { canonical: '/en/c/drills/x', alternates: [{ languageCode: 'en-US', path: '/en/c/drills/x' }], xDefault: null } });
    shop.resolveLandingPage.mockResolvedValue(only);
    const metadata = await head();
    expect(metadata.alternates).toEqual({ canonical: '/en/c/drills/x' });
    expect(await resolvedDescriptions(metadata, 'pl-PL')).toEqual(NO_DESCRIPTION);
  });

  const PARAMETERS: Search = { sort: 'name', limit: '48', view: 'list', cursor: 'abc', utm_source: 'x', gclid: 'y', whatever: 'z', 'filter[attr.brand]': 'bosch' };
  it.each([...Object.entries(PARAMETERS).map(([name, value]) => [name, { [name]: value }] as const), ['all of them', PARAMETERS] as const])(
    'keeps the bare canonical with %s (FR-018)',
    async (_name, search) => {
      expect((await head(search)).alternates?.canonical).toBe('/c/wiertarki/bosch');
    },
  );

  it.each([2, 3, 8])('is indexable with %i filter values (FR-019)', async (count) => {
    shop.resolveLandingPage.mockResolvedValue(landing({ filters: [{ attributeKey: 'brand', values: Array.from({ length: count }, (_, i) => `v${i}`) }] }));
    expect((await head()).robots).toEqual({ index: true, follow: true });
  });

  it('is indexable whatever threshold the channel has for filtered listings (FR-019)', async () => {
    const own = await head();
    request.headers = { 'x-robots-filtered-listings': '1' };
    shop.resolveLandingPage.mockResolvedValue(landing({ filters: [{ attributeKey: 'brand', values: ['a', 'b', 'c'] }] }));
    expect(await head()).toEqual(own);
  });

  it('asks not to be indexed while it lists no product, naming no canonical and no language (FR-023)', async () => {
    shop.listProducts.mockResolvedValue({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } });
    expect(await status(open())).toBe('200');
    const metadata = await head();
    expect(metadata.robots).toEqual({ index: false, follow: true });
    expect(metadata.title).toBe('Wiertarki Bosch – sklep');
    expect(metadata).not.toHaveProperty('alternates');
  });

  it('declares nothing to index for an address that redirects, is missing or could not be read', async () => {
    expect((await head({}, 'stare')).alternates).toBeUndefined();
    shop.resolveLandingPage.mockResolvedValue(null);
    expect((await head()).robots).toEqual({ index: false, follow: false });
    shop.resolveLandingPage.mockRejectedValue(new TypeError('fetch failed'));
    expect((await head()).robots).toEqual({ index: false, follow: false });
  });

  it('reads the products the page reads, so one render reads them once', async () => {
    const search = { sort: 'name', limit: '48', cursor: 'abc' };
    await head(search);
    await open(search);
    expect(shop.listProducts.mock.calls[0]).toEqual(shop.listProducts.mock.calls[1]);
  });
});

describe('what it renders', () => {
  it('lists the category narrowed by its own filters, whatever the query repeats of them', async () => {
    await open({ 'filter[attr.brand]': 'bosch', minPrice: 'x', sort: 'name', limit: '48', cursor: 'abc' });
    expect(shop.listProducts.mock.calls.map(([query]) => query)).toEqual([
      { categorySlug: 'drills', attributeFilters: { brand: ['bosch'] }, sort: 'name', limit: 48, cursor: 'abc' },
    ]);
    expect(shop.getFilters.mock.calls[0]?.[1]).toEqual({ categorySlug: 'drills', attributeFilters: { brand: ['bosch'] } });
  });

  it('shows the heading, the trail through the category and its two pieces of content around the products', async () => {
    shop.resolveLandingPage.mockResolvedValue(landing({ introContent: block('intro'), footerContent: block('footer') }));
    const markup = html(await open());
    expect(/<h1>(.*?)<\/h1>/.exec(markup)?.[1]).toBe('Wiertarki Bosch');
    const order = ['document intro', 'Widget 1</', 'document footer'].map((part) => markup.indexOf(part));
    expect(order).not.toContain(-1);
    expect(order).toEqual([...order].sort((x, y) => x - y));
    const data = [...markup.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((match) => JSON.parse((match[1] ?? '').replaceAll('\\u003c', '<')));
    expect(data.map((one) => one['@type']).sort()).toEqual(['BreadcrumbList', 'ItemList']);
    expect(data.find((one) => one['@type'] === 'BreadcrumbList').itemListElement.map((item: { name: string }) => item.name).slice(-2)).toEqual(['Wiertarki', 'Wiertarki Bosch']);
  });

  // Issue #3213 — the trail names every category above the page's category, as the category page does.
  it('walks the trail through every category above the page\'s category', async () => {
    shop.getCategoryTree.mockResolvedValue([
      {
        id: '11111111-1111-4111-8111-000000000001', slug: 'tools', urlKey: 'narzedzia', name: 'Narzędzia', productCount: 40, sortOrder: 0,
        children: [{ id: DRILLS_ID, slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 40, sortOrder: 0, children: [] }],
      },
    ]);
    const markup = html(await open());
    const data = [...markup.matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((match) => JSON.parse((match[1] ?? '').replaceAll('\\u003c', '<')));
    const names = data.find((one) => one['@type'] === 'BreadcrumbList').itemListElement.map((item: { name: string }) => item.name);
    expect(names.slice(-3)).toEqual(['Narzędzia', 'Wiertarki', 'Wiertarki Bosch']);
  });

  it('names each product in its ItemList at its address in the page\'s language', async () => {
    url.state = {
      languages: [
        { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
        { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
      ],
      aliases: [],
      current: 'pl-PL',
    };
    const data = [...html(await open()).matchAll(/<script type="application\/ld\+json"[^>]*>(.*?)<\/script>/gs)].map((match) => JSON.parse((match[1] ?? '').replaceAll('\\u003c', '<')));
    const items = data.find((one) => one['@type'] === 'ItemList').itemListElement as { url: string }[];
    expect(items.map((item) => new URL(item.url).pathname)).toEqual(['/pl/p/widget-1', '/pl/p/widget-2']);
  });

  it('keeps the toolbar off the heading, which has no product count under it', async () => {
    expect(html(await open())).toMatch(/<div class="industria-catalog__title mb-4"><div><h1>/);
  });

  it('says the figures are unit prices while sorted by price, as the category does', async () => {
    const note = tForLocale('pl-PL')('catalog.price.unitNote');
    expect(html(await open({ sort: 'price' }))).toContain(note);
    expect(html(await open({ sort: 'name' }))).not.toContain(note);
  });

  it('shows the content on the first page only', async () => {
    shop.resolveLandingPage.mockResolvedValue(landing({ introContent: block('intro'), footerContent: block('footer') }));
    expect(html(await open({ cursor: 'abc' }))).not.toContain('document ');
  });

  it('keeps the next page here, and sends the filters to the category', async () => {
    const markup = html(await open({ sort: 'name' }));
    const links = hrefs(markup);
    expect(links).toContain('/c/wiertarki/bosch?sort=name&cursor=next-1');
    // Removing "Bosch", and clearing, lead to the category in the same order.
    expect(links.filter((href) => href === '/c/wiertarki?sort=name').length).toBeGreaterThanOrEqual(2);
    expect([...markup.matchAll(/<form action="([^"]*)" method="GET">/g)].map((match) => match[1])).toEqual(expect.arrayContaining(['/c/wiertarki']));
  });

  it('links the category\'s other landing pages, not itself, and one whose filters are left when a value is removed', async () => {
    shop.resolveLandingPage.mockResolvedValue(landing({ filters: [{ attributeKey: 'brand', values: ['bosch'] }, { attributeKey: 'voltage', values: ['18v'] }], id: indexEntry(7).id }));
    shop.getCategoryLandingPages.mockResolvedValue([BOSCH, indexEntry(7)]);
    const markup = html(await open());
    const block = /<nav aria-labelledby="popular-selections".*?<\/nav>/s.exec(markup)?.[0] ?? '';
    expect(hrefs(block)).toEqual(['/c/wiertarki/bosch']);
    // The chip that removes "18 V".
    expect(hrefs(markup.replace(block, ''))).toContain('/c/wiertarki/bosch');
  });
});

function block(id: string) {
  return { root: { props: {} }, content: [{ type: 'cms.Heading', props: { id, text: id, level: 2 } }], zones: {} };
}
