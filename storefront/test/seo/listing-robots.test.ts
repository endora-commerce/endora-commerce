import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LISTING_ROBOTS_VECTORS } from '@endora-commerce/contracts/seo-listing-robots.vectors';
import type { Metadata } from 'next';
import type { CategoryKeyResolution, CategoryNode, PageHeadDirectives, StorefrontSeoMeta } from '@endora-commerce/contracts';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * `specs/218-filter-landing-pages/` T106, SC-008 — the robots policy of filtered listings over the
 * two pages' real `generateMetadata` (`contracts/seo-listing-robots.md` §3 – §5; FR-070 – FR-075).
 * Every shared vector: either `noindex, follow` with no canonical and no alternates, or the head the
 * page has with no policy at all. Never both.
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
const request = vi.hoisted(() => ({ headers: {} as Record<string, string> }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('next/headers', () => ({
  headers: async () => new Headers(request.headers),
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

const seo = vi.hoisted(() => ({ overrides: null as StorefrontSeoMeta | null, directives: null as PageHeadDirectives | null }));
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: async () => seo.directives }));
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
  request.headers = {};
  server.locale = 'pl-PL';
  server.seoPresent = true;
  server.urlState = PL_EN;
  seo.overrides = null;
  seo.directives = null;
  catalog.resolveCategoryKey.mockReset().mockResolvedValue(RESOLVED);
  catalog.getCategoryTree.mockReset().mockResolvedValue(TREE);
  catalog.listProducts.mockReset();
  catalog.getProductCount.mockReset();
});

const headOf = (surface: 'category' | 'catalog', search: Search) => (surface === 'category' ? categoryHead(search) : catalogHead(search));
const searchOf = (search: Readonly<Record<string, string | readonly string[]>>): Search =>
  Object.fromEntries(Object.entries(search).map(([name, value]) => [name, typeof value === 'string' ? value : [...value]]));
/** The header as the middleware writes it for a policy. */
const headersFor = (policy: { readonly noindexFromFilterCount: number | null } | undefined): Record<string, string> =>
  policy?.noindexFromFilterCount == null ? {} : { 'x-robots-filtered-listings': String(policy.noindexFromFilterCount) };

describe('the robots policy of filtered listings (SC-008)', () => {
  it.each(LISTING_ROBOTS_VECTORS)('$name', async ({ surface, state, policy, noindex }) => {
    request.headers = headersFor(policy);
    const head = await headOf(surface, searchOf(state.search));
    if (noindex) {
      expect(head.robots).toEqual({ index: false, follow: true });
      // The category page writes `canonical: null` (spec 220's `resolvePageHead`), `/catalog` nothing.
      expect(head.alternates ?? { canonical: null }).toEqual({ canonical: null });
      return;
    }
    expect(head.robots).toBeUndefined();
    expect(head.alternates?.canonical).toBe(surface === 'category' ? '/pl/c/wiertarki' : '/pl/catalog');
    expect(Object.keys(head.alternates?.languages ?? {}).sort()).toEqual(['en-US', 'pl-PL', 'x-default']);
    // Today's head, whatever the policy.
    request.headers = {};
    expect(head).toEqual(await headOf(surface, searchOf(state.search)));
  });

  it('keeps the title and the sharing card of a state it takes out of search', async () => {
    const search = { 'filter[attr.color]': ['red', 'blue'] };
    const { alternates: _alternates, ...own } = await categoryHead(search);
    request.headers = { 'x-robots-filtered-listings': '2' };
    expect(await categoryHead(search)).toEqual({ ...own, robots: { index: false, follow: true }, alternates: { canonical: null } });
  });

  it('combines with the category\'s own directives: the strictest robots, and no canonical override', async () => {
    seo.directives = { robots: { index: true, follow: false }, canonicalPath: '/pl/c/inna', excludedLanguages: [], defaultLanguage: 'pl-PL' };
    const search = { 'filter[attr.color]': ['red', 'blue'] };
    expect(await categoryHead(search)).toMatchObject({ robots: { follow: false }, alternates: { canonical: '/pl/c/inna' } });
    request.headers = { 'x-robots-filtered-listings': '2' };
    expect(await categoryHead(search)).toMatchObject({ robots: { index: false, follow: false }, alternates: { canonical: null } });
  });

  it('counts no price bound the listing ignores', async () => {
    request.headers = { 'x-robots-filtered-listings': '1' };
    for (const search of [{ minPrice: 'abc' }, { maxPrice: '-1' }, { minPrice: '' }]) {
      expect((await categoryHead(search)).robots, JSON.stringify(search)).toBeUndefined();
      expect((await catalogHead(search)).robots, JSON.stringify(search)).toBeUndefined();
    }
  });

  it('leaves a numbered page to its own canonical', async () => {
    request.headers = { 'x-robots-filtered-listings': '2' };
    expect((await categoryHead({ page: '2' })).alternates).toEqual({ canonical: '/pl/c/wiertarki?page=2' });
    expect((await catalogHead({ page: '2' })).alternates).toEqual({ canonical: '/pl/catalog?page=2' });
  });

  it('does not loosen the head of a page that is not found', async () => {
    request.headers = { 'x-robots-filtered-listings': '1' };
    const search = { page: 'x', 'filter[attr.color]': ['red', 'blue'] };
    expect((await categoryHead(search)).robots).toEqual({ index: false, follow: false });
    expect((await catalogHead(search)).robots).toEqual({ index: false, follow: false });
  });
});

/**
 * Spec 218's filter threshold beside spec 220's page directives: both reach the category head through
 * `resolvePageHead` (input F, `listingNoindex`), so neither loosens the other.
 */
describe('the filter threshold with the category\'s own directives (specs 218 and 220)', () => {
  const TWO_FILTERS = { 'filter[attr.color]': ['red', 'blue'] };
  const own = (robots: PageHeadDirectives['robots'], canonicalPath: string | null = null): PageHeadDirectives => ({
    robots,
    canonicalPath,
    excludedLanguages: [],
    defaultLanguage: 'pl-PL',
  });

  it('keeps the category\'s own nofollow on a state the threshold takes out of search', async () => {
    request.headers = { 'x-robots-filtered-listings': '2' };
    seo.directives = own({ index: true, follow: false });
    const head = await categoryHead(TWO_FILTERS);
    expect(head.robots).toEqual({ index: false, follow: false });
    // No canonical (an explicit `null`, so the layout's own does not apply) and no alternates.
    expect(head.alternates).toEqual({ canonical: null });
  });

  it('names no canonical override target on a state the threshold takes out of search', async () => {
    request.headers = { 'x-robots-filtered-listings': '2' };
    seo.directives = own(null, '/pl/c/narzedzia');
    const head = await categoryHead(TWO_FILTERS);
    expect(head.robots).toEqual({ index: false, follow: true });
    // No canonical (an explicit `null`, so the layout's own does not apply) and no alternates.
    expect(head.alternates).toEqual({ canonical: null });
  });

  it('applies the category\'s own directives below the threshold, as with no policy', async () => {
    request.headers = { 'x-robots-filtered-listings': '2' };
    seo.directives = own(null, '/pl/c/narzedzia');
    expect((await categoryHead({ 'filter[attr.color]': 'red' })).alternates).toEqual({ canonical: '/pl/c/narzedzia' });
    seo.directives = own({ index: false, follow: true });
    const head = await categoryHead({ 'filter[attr.color]': 'red' });
    expect(head.robots).toEqual({ index: false, follow: true });
    expect(head.alternates).toEqual({ canonical: null });
  });
});
