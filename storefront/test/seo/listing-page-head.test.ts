import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NO_DESCRIPTION, resolvedDescriptions } from './resolved-head';
import type { Metadata } from 'next';
import type { CategoryKeyResolution, CategoryNode, StorefrontSeoMeta } from '@endora-commerce/contracts';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * `specs/221-numbered-pagination/` T041 — page N's head on the category page and on `/catalog`
 * (`contracts/listing-pages.md` §3; FR-020 – FR-024, FR-070; SC-001).
 *
 * Spec 220's `resolvePageHead` is not on this branch's base, so page N's head is its own S with the
 * inputs that exist (FR-024's rule until spec 220 is delivered): no page-level directives, no
 * canonical override. The channel's default robots is the middleware's, as today, so no head here
 * carries a robots directive of its own — and so none carries a `noindex` beside its canonical.
 */

const server = vi.hoisted(() => ({
  locale: 'pl-PL',
  seoPresent: true,
  urlState: { languages: [], aliases: [], current: 'pl-PL' } as UrlLanguageState,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: server.locale,
    ctx: { salesChannelCode: 'web', locale: server.locale },
    modules: { isPresent: (id: string) => id !== 'seo' || server.seoPresent, presentIds: [], absentIds: [] },
    urlState: server.urlState,
  }),
}));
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

const seo = vi.hoisted(() => ({ overrides: null as StorefrontSeoMeta | null }));
vi.mock('../../lib/api/seo-meta', () => ({
  getSeoMetaOverrides: async (_t: unknown, _ctx: unknown, modules: { isPresent(id: string): boolean }) =>
    modules.isPresent('seo') ? seo.overrides : null,
}));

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

const PL_EN: UrlLanguageState = {
  languages: [
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
    { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
  ],
  aliases: [],
  current: 'pl-PL',
};

const category = await import('../../app/(catalog)/c/[slug]/page');
const catalogPage = await import('../../app/(catalog)/catalog/page');

type Search = Record<string, string | string[] | undefined>;

function categoryHead(search: Search): Promise<Metadata> {
  return category.generateMetadata({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve(search) } as never);
}

function catalogHead(search: Search): Promise<Metadata> {
  return catalogPage.generateMetadata({ searchParams: Promise.resolve(search) } as never);
}

beforeEach(() => {
  server.locale = 'pl-PL';
  server.seoPresent = true;
  server.urlState = PL_EN;
  seo.overrides = null;
  catalog.resolveCategoryKey.mockReset().mockResolvedValue(RESOLVED);
  catalog.getCategoryTree.mockReset().mockResolvedValue(TREE);
  catalog.listProducts.mockReset();
  catalog.getProductCount.mockReset();
});

describe('category — page N\'s own head (S)', () => {
  it('page 1 is exactly today\'s head', async () => {
    const head = await categoryHead({});
    expect(head.title).toBe('Wiertarki');
    expect(head.alternates).toEqual({
      canonical: '/pl/c/wiertarki',
      languages: { 'pl-PL': '/pl/c/wiertarki', 'en-US': '/en/c/drills-en', 'x-default': '/c/wiertarki' },
    });
    expect(head.robots).toBeUndefined();
  });

  it.each([
    [{ page: '2' }, '/pl/c/wiertarki?page=2'],
    [{ page: '125' }, '/pl/c/wiertarki?page=125'],
    [{ page: '4', view: 'list' }, '/pl/c/wiertarki?page=4'],
    [{ page: '4', sort: '-createdAt' }, '/pl/c/wiertarki?page=4'],
    [{ page: '4', sort: 'relevance' }, '/pl/c/wiertarki?page=4'],
    [{ page: '4', limit: '24' }, '/pl/c/wiertarki?page=4'],
    // FR-021 — another page size names the bare listing.
    [{ page: '4', limit: '48' }, '/pl/c/wiertarki'],
    [{ page: '4', limit: '96' }, '/pl/c/wiertarki'],
  ])('%j: canonical %s, no alternates, suffixed title (FR-020 – FR-023)', async (search, canonical) => {
    const head = await categoryHead(search);
    expect(head.alternates).toEqual({ canonical });
    expect(head.title).toBe(`Wiertarki – strona ${String(search.page)}`);
    expect(head.robots).toBeUndefined();
  });

  it('the suffix follows the SEO overrides, and the sharing card equals the title and description (FR-023)', async () => {
    seo.overrides = { title: 'Najlepsze wiertarki', description: 'Wiertarki w dobrej cenie', ogTitle: 'Karta', ogDescription: null, ogImageUrl: null } as StorefrontSeoMeta;
    const head = await categoryHead({ page: '3' });
    expect(head.title).toBe('Najlepsze wiertarki – strona 3');
    expect(head.description).toBe('Wiertarki w dobrej cenie – strona 3');
    expect(head.openGraph).toMatchObject({ title: 'Najlepsze wiertarki – strona 3', description: 'Wiertarki w dobrej cenie – strona 3' });
    expect(head.alternates).toEqual({ canonical: '/pl/c/wiertarki?page=3' });
  });

  // Issue #2955 — never the layout's sentence about the shop, with or without the suffix.
  it.each(['pl-PL', 'en-US'])('no description override: no description on page 1 or 2, on the sharing card either (%s)', async (locale) => {
    server.locale = locale;
    for (const search of [{}, { page: '2' }]) {
      expect(await resolvedDescriptions(await categoryHead(search), locale)).toEqual(NO_DESCRIPTION);
    }
    seo.overrides = { title: null, description: null, ogTitle: 'Karta', ogDescription: null, ogImageUrl: null } as StorefrontSeoMeta;
    for (const search of [{}, { page: '2' }]) {
      expect(await resolvedDescriptions(await categoryHead(search), locale)).toEqual(NO_DESCRIPTION);
    }
  });

  it.each([['pl-PL', 'strona'], ['en-US', 'page']])('a description override is served on page 1, and with its suffix on page 2 (%s)', async (locale, word) => {
    server.locale = locale;
    seo.overrides = { title: null, description: 'Opis', ogTitle: null, ogDescription: null, ogImageUrl: null } as StorefrontSeoMeta;
    expect((await resolvedDescriptions(await categoryHead({}), locale)).description).toBe('Opis');
    expect((await resolvedDescriptions(await categoryHead({ page: '2' }), locale)).description).toBe(`Opis – ${word} 2`);
  });

  it('in English the suffix is " – page N"', async () => {
    server.locale = 'en-US';
    expect((await categoryHead({ page: '2' })).title).toBe('Wiertarki – page 2');
  });

  it('with the SEO module off, page N keeps its canonical and suffix (FR-070)', async () => {
    server.seoPresent = false;
    seo.overrides = { title: 'Never', description: null, ogTitle: null, ogDescription: null, ogImageUrl: null } as StorefrontSeoMeta;
    const head = await categoryHead({ page: '2' });
    expect(head.title).toBe('Wiertarki – strona 2');
    expect(head.alternates).toEqual({ canonical: '/pl/c/wiertarki?page=2' });
  });

  it('a malformed page is not found, so its head is noindex without a canonical', async () => {
    const head = await categoryHead({ page: 'abc' });
    expect(head.robots).toEqual({ index: false, follow: false });
    expect(head.alternates).toBeUndefined();
  });

  it('decides nothing from the listing or the count (FR-003)', async () => {
    await categoryHead({ page: '9999' });
    expect(catalog.listProducts).not.toHaveBeenCalled();
    expect(catalog.getProductCount).not.toHaveBeenCalled();
  });
});

describe('/catalog — page N\'s own head (S)', () => {
  it('page 1 carries the listing\'s own title and its alternates', async () => {
    const head = await catalogHead({});
    expect(head.alternates).toEqual({
      canonical: '/pl/catalog',
      languages: { 'pl-PL': '/pl/catalog', 'en-US': '/en/catalog', 'x-default': '/catalog' },
    });
    // Not the layout's, which is the home page's.
    expect(head.title).toBe('Katalog');
    expect(head).not.toHaveProperty('description');
  });

  it.each([
    [{ page: '2' }, '/pl/catalog?page=2'],
    [{ page: '7', view: 'list' }, '/pl/catalog?page=7'],
    [{ page: '7', sort: '-createdAt' }, '/pl/catalog?page=7'],
    [{ page: '7', limit: '48' }, '/pl/catalog'],
  ])('%j: canonical %s, no alternates, suffixed title and description', async (search, canonical) => {
    const head = await catalogHead(search);
    expect(head.alternates).toEqual({ canonical });
    expect(head.title).toBe(`Katalog – strona ${String(search.page)}`);
    expect(String(head.description)).toMatch(new RegExp(` – strona ${String(search.page)}$`));
    expect(head.robots).toBeUndefined();
  });

  it('without URL languages the canonical is the logical path with page', async () => {
    server.urlState = { languages: [], aliases: [], current: 'pl-PL' };
    expect((await catalogHead({ page: '2' })).alternates).toEqual({ canonical: '/catalog?page=2' });
  });
});

describe('SC-001 — never a noindex beside a canonical', () => {
  const states: Search[] = [
    {}, { page: '2' }, { page: '2', limit: '48' }, { page: '2', view: 'list' }, { page: 'x' }, { page: '0' },
    { page: '1' }, { cursor: 'abc' }, { sort: 'price' }, { 'filter[attr.x]': 'y' },
  ];
  it.each(states)('category %j', async (search) => {
    const head = await categoryHead(search);
    const robots = head.robots as { index?: boolean } | undefined;
    if (robots?.index === false) expect(head.alternates?.canonical).toBeUndefined();
  });
  it.each(states)('/catalog %j', async (search) => {
    const head = await catalogHead(search);
    const robots = head.robots as { index?: boolean } | undefined;
    if (robots?.index === false) expect(head.alternates?.canonical).toBeUndefined();
  });
});
