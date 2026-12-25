import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Metadata } from 'next';
import type {
  CategoryKeyResolution,
  CategoryNode,
  CmsResolvedPage,
  StorefrontPageDirectives,
} from '@endora-commerce/contracts';
import type { UrlLanguageState } from '../../lib/i18n/locale-path';

/**
 * `specs/220-page-robots-canonical/` T053, T054, T026 — the product, CMS page and category heads
 * apply the page's stored robots directive and canonical override, and drop excluded language
 * versions from their alternates, through `resolvePageHead` (`contracts/storefront-head.md`,
 * `page-head-resolution.md` §3a, §3b; FR-010 – FR-015, FR-018, SC-001, SC-002, SC-006).
 *
 * The directives read is real here: only the HTTP call under it (`apiGet`) is replaced, so the
 * presence gate, the refusals that mean "no directives" and the path it asks are the pages' own.
 *
 * - Directives `null` — `seo` absent from the presence projection, `503`, `404`, a closed store, a
 *   failure — gives exactly today's head, written out literally below (SC-002, FR-031).
 * - `seo` absent gives the same head as `seo` present with nothing stored (SC-006, storefront half).
 * - The home page `/` never asks, and its head is unchanged with directives stored on the CMS page
 *   chosen as home (FR-018; `app/page.tsx` is not edited).
 * - Every state of a category's listing — filtered, sorted, page N, another page size — reads the
 *   category's own directives (FR-015). Page N follows spec 221 (its own canonical, no alternates)
 *   unless the category's `noindex` or active override decides (§3a).
 */

const PRODUCT_ID = '00000000-0000-4000-8000-0000000000a1';
const PAGE_ID = '00000000-0000-4000-8000-0000000000b1';
const HOME_PAGE_ID = '00000000-0000-4000-8000-0000000000b2';
const CATEGORY_ID = '00000000-0000-4000-8000-0000000000c1';

type Stored = Omit<StorefrontPageDirectives, 'entityType' | 'entityId' | 'language' | 'defaultLanguage'>;

const NOTHING_STORED: Stored = { robots: null, canonicalPath: null, excludedLanguages: [] };

const state: {
  seoPresent: boolean;
  /** The directives answer per entity id; an entity absent here answers as nothing stored. */
  directives: Record<string, Stored>;
  /** A refusal of the directives read, in place of an answer. */
  directivesFailure: (() => unknown) | null;
  cmsPage: CmsResolvedPage | null;
  homeSlug: string | null;
} = { seoPresent: true, directives: {}, directivesFailure: null, cmsPage: null, homeSlug: null };

const directivesReads: Array<{ path: string; ctx: unknown; options: unknown }> = [];

const apiGet = vi.fn(async (path: string, ctx: unknown, options: unknown): Promise<unknown> => {
  if (path.startsWith('/api/v1/storefront/seo/meta/')) {
    const [, entityType, entityId] = /\/meta\/([^/]+)\/([^/?]+)/.exec(path)!;
    return {
      data: { entityType, entityId, language: 'pl-PL', title: null, description: null, ogTitle: null, ogDescription: null, ogImageUrl: null },
    };
  }
  if (path.startsWith('/api/v1/storefront/seo/directives/')) {
    directivesReads.push({ path, ctx, options });
    if (state.directivesFailure) throw state.directivesFailure();
    const [, entityType, entityId] = /\/directives\/([^/]+)\/([^/?]+)/.exec(path)!;
    return {
      data: {
        entityType,
        entityId,
        language: 'pl-PL',
        defaultLanguage: 'en-US',
        ...(state.directives[entityId!] ?? NOTHING_STORED),
      },
    };
  }
  throw new Error(`unexpected read ${path}`);
});

vi.mock('../../lib/api/client', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/api/client')>()),
  apiGet: (path: string, ctx: unknown, options: unknown) => apiGet(path, ctx, options),
}));

const URL_STATE: UrlLanguageState = {
  languages: [
    { languageCode: 'en-US', prefix: 'en', prefixed: false, isDefault: true },
    { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: false },
    { languageCode: 'de-DE', prefix: 'de', prefixed: true, isDefault: false },
  ],
  aliases: [],
  current: 'pl-PL',
};

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    // A signed-in buyer: the head must still be read anonymously.
    ctx: { locale: 'pl-PL', salesChannelCode: 'web', viewerSession: 'buyer-session-token' },
    locale: 'pl-PL',
    urlState: URL_STATE,
    modules: { isPresent: (id: string) => id !== 'seo' || state.seoPresent, presentIds: [], absentIds: [] },
  }),
}));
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
  unstable_rethrow: () => undefined,
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/',
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));

const PRODUCT_PATHS = {
  canonical: '/pl/p/wiertarka',
  alternates: [
    { languageCode: 'en-US', path: '/p/drill' },
    { languageCode: 'pl-PL', path: '/pl/p/wiertarka' },
    { languageCode: 'de-DE', path: '/de/p/bohrer' },
  ],
  xDefault: '/p/drill',
};

const CATEGORY_RESOLUTION: CategoryKeyResolution = {
  kind: 'category',
  categoryId: CATEGORY_ID,
  key: 'wiertarki',
  globalKey: 'drills',
  paths: {
    canonical: '/pl/c/wiertarki',
    alternates: [
      { languageCode: 'en-US', path: '/c/drills' },
      { languageCode: 'pl-PL', path: '/pl/c/wiertarki' },
      { languageCode: 'de-DE', path: '/de/c/bohrer' },
    ],
    xDefault: '/c/drills',
  },
};

vi.mock('../../lib/api/catalog', () => ({
  resolveProductKey: async () => ({ kind: 'product', productId: PRODUCT_ID }),
  getProductBySlug: async () => ({
    id: PRODUCT_ID,
    paths: PRODUCT_PATHS,
    variants: [],
    seo: {
      metaTitle: 'Wiertarka',
      metaDescription: 'Wiertarka udarowa',
      openGraph: { title: 'Wiertarka', description: 'Wiertarka udarowa', imageUrl: null },
    },
  }),
  resolveCategoryKey: async () => CATEGORY_RESOLUTION,
  getCategoryTree: async (): Promise<CategoryNode[]> => [
    { id: CATEGORY_ID, slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 3000, sortOrder: 0, children: [] } as CategoryNode,
  ],
  getProductCount: async () => null,
  getCategoryPageContent: async () => ({ categoryId: CATEGORY_ID, language: null, content: null }),
  getFilters: async () => [],
  listProducts: async () => ({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } }),
}));
vi.mock('../../lib/api/cms', () => ({
  getCmsPageBySlug: async () => state.cmsPage,
  normalizeCmsUrlPath: (path: string) => path.replace(/^\/+|\/+$/g, ''),
}));
vi.mock('../../lib/api/homepage', () => ({
  getHomepageConfig: async () => ({ cmsPageSlug: state.homeSlug }),
}));

const productRoute = await import('../../app/(catalog)/p/[slug]/page');
const cmsRoute = await import('../../app/(content)/[...slug]/page');
const categoryRoute = await import('../../app/(catalog)/c/[slug]/page');
const homeRoute = await import('../../app/page');

function cmsPage(overrides: Partial<CmsResolvedPage> = {}): CmsResolvedPage {
  return {
    id: PAGE_ID,
    slug: 'o-nas',
    name: 'O nas',
    language: 'pl-PL',
    url: '/pl/o-nas',
    alternates: [
      { language: 'en-US', url: '/about' },
      { language: 'pl-PL', url: '/pl/o-nas' },
      { language: 'de-DE', url: '/de/uber-uns' },
    ],
    meta: { title: 'O firmie', description: 'Kim jesteśmy', keywords: null },
    content: { data: { root: { props: {} }, content: [] } },
    embeds: { blocks: {}, templates: {} },
    assets: {},
    breadcrumbs: { visible: true, scheme: 'light', trail: [] },
    share: { imageUrl: null },
    languages: ['en-US', 'pl-PL', 'de-DE'],
    ...overrides,
  } as CmsResolvedPage;
}

const productHead = () =>
  productRoute.generateMetadata({ params: Promise.resolve({ slug: 'wiertarka' }), searchParams: Promise.resolve({}) } as never);
const cmsHead = () => cmsRoute.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) } as never);
const homeHead = () => homeRoute.generateMetadata();
const categoryHead = (search: Record<string, string> = {}) =>
  categoryRoute.generateMetadata({ params: Promise.resolve({ slug: 'wiertarki' }), searchParams: Promise.resolve(search) } as never);

beforeEach(() => {
  state.cmsPage = cmsPage();
});

afterEach(() => {
  state.seoPresent = true;
  state.directives = {};
  state.directivesFailure = null;
  state.cmsPage = null;
  state.homeSlug = null;
  directivesReads.length = 0;
  apiGet.mockClear();
});

class Refusal extends Error {}

async function refusal(status: number, code: string): Promise<unknown> {
  const { StorefrontApiError } = await import('../../lib/api/client');
  return new StorefrontApiError(status, code, code);
}

/** Every way the directives come back `null`. */
const NULL_DIRECTIVES: ReadonlyArray<readonly [string, () => Promise<void>]> = [
  ['seo absent from the presence projection', async () => {
    state.seoPresent = false;
  }],
  ['503 MODULE_DISABLED', async () => {
    const error = await refusal(503, 'MODULE_DISABLED');
    state.directivesFailure = () => error;
  }],
  ['404 from an older backend', async () => {
    const error = await refusal(404, 'INTERNAL');
    state.directivesFailure = () => error;
  }],
  ['403 SALES_CHANNEL_SIGN_IN_REQUIRED', async () => {
    const error = await refusal(403, 'SALES_CHANNEL_SIGN_IN_REQUIRED');
    state.directivesFailure = () => error;
  }],
  ['a failure', async () => {
    state.directivesFailure = () => new Refusal('connect ECONNREFUSED');
  }],
];

// ---------------------------------------------------------------------------
// Product page
// ---------------------------------------------------------------------------

describe('product page head (220 T053)', () => {
  const today: Metadata = {
    title: 'Wiertarka',
    description: 'Wiertarka udarowa',
    alternates: {
      canonical: '/pl/p/wiertarka',
      languages: { 'en-US': '/p/drill', 'pl-PL': '/pl/p/wiertarka', 'de-DE': '/de/p/bohrer', 'x-default': '/p/drill' },
    },
    // Issue #3213 — the page's own address as `og:url`; issue #3209 — no image key without an image.
    openGraph: { title: 'Wiertarka', description: 'Wiertarka udarowa', url: '/pl/p/wiertarka' },
  };

  it.each(NULL_DIRECTIVES)('is today\'s head, byte for byte, with directives null: %s (SC-002)', async (_name, arrange) => {
    await arrange();
    const head = await productHead();
    expect(head).toStrictEqual(today);
    expect(Object.hasOwn(head, 'robots')).toBe(false);
  });

  it('with seo off equals the head with no override stored (SC-006)', async () => {
    const stored = await productHead();
    state.seoPresent = false;
    expect(await productHead()).toStrictEqual(stored);
  });

  it('asks the product\'s directives by its id, anonymously', async () => {
    await productHead();
    expect(directivesReads).toHaveLength(1);
    expect(directivesReads[0]!.path).toBe(`/api/v1/storefront/seo/directives/product/${PRODUCT_ID}`);
    expect(JSON.stringify(directivesReads[0]!.ctx)).not.toContain('buyer-session-token');
  });

  it('noindex: robots, no canonical, no alternates (FR-011)', async () => {
    state.directives[PRODUCT_ID] = { robots: { index: false, follow: true }, canonicalPath: null, excludedLanguages: ['pl-PL'] };
    const head = await productHead();
    expect(head.robots).toEqual({ index: false, follow: true });
    expect(head.alternates).toEqual({ canonical: null });
    expect(head.title).toBe('Wiertarka');
  });

  it('nofollow alone: nofollow, own canonical and alternates', async () => {
    state.directives[PRODUCT_ID] = { robots: { index: true, follow: false }, canonicalPath: null, excludedLanguages: [] };
    const head = await productHead();
    expect(head.robots).toEqual({ follow: false });
    expect(head.alternates).toEqual(today.alternates);
  });

  it('an active canonical override: the target, no alternates (FR-012)', async () => {
    state.directives[PRODUCT_ID] = { robots: null, canonicalPath: '/pl/p/wiertarka-pro', excludedLanguages: ['pl-PL'] };
    const head = await productHead();
    expect(Object.hasOwn(head, 'robots')).toBe(false);
    expect(head.alternates).toEqual({ canonical: '/pl/p/wiertarka-pro' });
  });

  it('one language excluded: it leaves the alternates (FR-013)', async () => {
    state.directives[PRODUCT_ID] = { robots: null, canonicalPath: null, excludedLanguages: ['de-DE'] };
    const head = await productHead();
    expect(Object.hasOwn(head, 'robots')).toBe(false);
    expect(head.alternates).toEqual({
      canonical: '/pl/p/wiertarka',
      languages: { 'en-US': '/p/drill', 'pl-PL': '/pl/p/wiertarka', 'x-default': '/p/drill' },
    });
  });

  it('the default language excluded: no x-default (C-1)', async () => {
    state.directives[PRODUCT_ID] = { robots: null, canonicalPath: null, excludedLanguages: ['en-US'] };
    expect((await productHead()).alternates).toEqual({
      canonical: '/pl/p/wiertarka',
      languages: { 'pl-PL': '/pl/p/wiertarka', 'de-DE': '/de/p/bohrer' },
    });
  });
});

// ---------------------------------------------------------------------------
// CMS page
// ---------------------------------------------------------------------------

describe('CMS page head (220 T053)', () => {
  const today: Metadata = {
    title: 'O firmie',
    description: 'Kim jesteśmy',
    keywords: undefined,
    alternates: {
      canonical: '/pl/o-nas',
      languages: { 'en-US': '/about', 'pl-PL': '/pl/o-nas', 'de-DE': '/de/uber-uns', 'x-default': '/about' },
    },
  };

  it.each(NULL_DIRECTIVES)('is today\'s head with directives null: %s (SC-002)', async (_name, arrange) => {
    const stored = await cmsHead();
    expect(stored).toMatchObject(today);
    await arrange();
    const head = await cmsHead();
    expect(head).toStrictEqual(stored);
    expect(head.alternates).toStrictEqual(today.alternates);
    expect(Object.hasOwn(head, 'robots')).toBe(false);
  });

  it('asks the page\'s directives by its id in the language it is served in', async () => {
    await cmsHead();
    expect(directivesReads.map((read) => read.path)).toEqual([`/api/v1/storefront/seo/directives/cms_page/${PAGE_ID}?language=pl-PL`]);
  });

  it('noindex, nofollow: robots, no canonical, no alternates', async () => {
    state.directives[PAGE_ID] = { robots: { index: false, follow: false }, canonicalPath: null, excludedLanguages: ['pl-PL'] };
    const head = await cmsHead();
    expect(head.robots).toEqual({ index: false, follow: false });
    expect(head.alternates).toEqual({ canonical: null });
  });

  it('an active canonical override: the target, no alternates', async () => {
    state.directives[PAGE_ID] = { robots: null, canonicalPath: '/pl/kontakt', excludedLanguages: ['pl-PL'] };
    expect((await cmsHead()).alternates).toEqual({ canonical: '/pl/kontakt' });
  });

  it('one language excluded: it leaves the alternates', async () => {
    state.directives[PAGE_ID] = { robots: null, canonicalPath: null, excludedLanguages: ['de-DE'] };
    expect((await cmsHead()).alternates).toEqual({
      canonical: '/pl/o-nas',
      languages: { 'en-US': '/about', 'pl-PL': '/pl/o-nas', 'x-default': '/about' },
    });
  });
});

// ---------------------------------------------------------------------------
// Home page — never asks (FR-018)
// ---------------------------------------------------------------------------

describe('home page head (220 T053, FR-018)', () => {
  it('is unchanged, and asks nothing, with directives stored on the CMS page chosen as home', async () => {
    state.homeSlug = 'start';
    state.cmsPage = cmsPage({ id: HOME_PAGE_ID, slug: 'start', name: 'Start', url: '/pl/start' });
    const today = await homeHead();
    state.directives[HOME_PAGE_ID] = { robots: { index: false, follow: false }, canonicalPath: '/pl/o-nas', excludedLanguages: ['pl-PL'] };
    const head = await homeHead();
    expect(head).toStrictEqual(today);
    expect(Object.hasOwn(head, 'robots')).toBe(false);
    expect(directivesReads).toHaveLength(0);
  });

  it.each(NULL_DIRECTIVES)('is the same head with directives null: %s (SC-002, SC-006)', async (_name, arrange) => {
    state.homeSlug = 'start';
    state.cmsPage = cmsPage({ id: HOME_PAGE_ID, slug: 'start', name: 'Start', url: '/pl/start' });
    const today = await homeHead();
    await arrange();
    expect(await homeHead()).toStrictEqual(today);
  });
});

// ---------------------------------------------------------------------------
// Category page — every listing state (T026, FR-015)
// ---------------------------------------------------------------------------

describe('category page head (220 T026)', () => {
  const ownLanguages = { 'en-US': '/c/drills', 'pl-PL': '/pl/c/wiertarki', 'de-DE': '/de/c/bohrer', 'x-default': '/c/drills' };

  /** Every state of the listing, and the canonical and alternates it has of its own (S). */
  const STATES: ReadonlyArray<readonly [string, Record<string, string>, Metadata['alternates']]> = [
    ['first page', {}, { canonical: '/pl/c/wiertarki', languages: ownLanguages }],
    ['page 3', { page: '3' }, { canonical: '/pl/c/wiertarki?page=3' }],
    ['page 3 at another page size', { page: '3', limit: '48' }, { canonical: '/pl/c/wiertarki' }],
    ['sorted', { sort: '-createdAt' }, { canonical: '/pl/c/wiertarki', languages: ownLanguages }],
    ['filtered', { 'filter[attr.color]': 'red' }, { canonical: '/pl/c/wiertarki', languages: ownLanguages }],
    ['a cursor', { cursor: 'abc' }, { canonical: '/pl/c/wiertarki', languages: ownLanguages }],
  ];

  describe.each(STATES)('%s', (_name, search, own) => {
    it.each(NULL_DIRECTIVES)('is today\'s head with directives null: %s (SC-002)', async (_reason, arrange) => {
      const stored = await categoryHead(search);
      expect(stored.alternates).toStrictEqual(own);
      await arrange();
      const head = await categoryHead(search);
      expect(head).toStrictEqual(stored);
      expect(Object.hasOwn(head, 'robots')).toBe(false);
    });

    it('reads the category\'s own directives', async () => {
      await categoryHead(search);
      expect(directivesReads.map((read) => read.path)).toEqual([`/api/v1/storefront/seo/directives/category/${CATEGORY_ID}`]);
    });

    it('the category\'s noindex: noindex, no canonical, no alternates', async () => {
      state.directives[CATEGORY_ID] = { robots: { index: false, follow: true }, canonicalPath: null, excludedLanguages: ['pl-PL'] };
      const head = await categoryHead(search);
      expect(head.robots).toEqual({ index: false, follow: true });
      expect(head.alternates).toEqual({ canonical: null });
    });

    it('the category\'s active override: the target, no alternates — page N included', async () => {
      state.directives[CATEGORY_ID] = { robots: null, canonicalPath: '/pl/c/wiertarki-akumulatorowe', excludedLanguages: ['pl-PL'] };
      const head = await categoryHead(search);
      expect(Object.hasOwn(head, 'robots')).toBe(false);
      expect(head.alternates).toEqual({ canonical: '/pl/c/wiertarki-akumulatorowe' });
    });

    it('the category\'s nofollow: nofollow on its own canonical and alternates', async () => {
      state.directives[CATEGORY_ID] = { robots: { index: true, follow: false }, canonicalPath: null, excludedLanguages: [] };
      const head = await categoryHead(search);
      expect(head.robots).toEqual({ follow: false });
      expect(head.alternates).toStrictEqual(own);
    });
  });

  it('first page, one language excluded: it leaves the alternates', async () => {
    state.directives[CATEGORY_ID] = { robots: null, canonicalPath: null, excludedLanguages: ['de-DE'] };
    expect((await categoryHead()).alternates).toEqual({
      canonical: '/pl/c/wiertarki',
      languages: { 'en-US': '/c/drills', 'pl-PL': '/pl/c/wiertarki', 'x-default': '/c/drills' },
    });
  });

  it('page 3, one language excluded: still its own canonical and no alternates (221 FR-022)', async () => {
    state.directives[CATEGORY_ID] = { robots: null, canonicalPath: null, excludedLanguages: ['de-DE'] };
    expect((await categoryHead({ page: '3' })).alternates).toEqual({ canonical: '/pl/c/wiertarki?page=3' });
  });

  it('keeps page N\'s suffixed title under an active override', async () => {
    const own = await categoryHead({ page: '3' });
    state.directives[CATEGORY_ID] = { robots: null, canonicalPath: '/pl/c/wiertarki-akumulatorowe', excludedLanguages: ['pl-PL'] };
    const head = await categoryHead({ page: '3' });
    expect(head.title).toBe(own.title);
    expect(head.openGraph).toStrictEqual(own.openGraph);
  });

  it('with seo off equals the head with no override stored, on every state (SC-006)', async () => {
    for (const [, search] of STATES) {
      state.seoPresent = true;
      const stored = await categoryHead(search);
      state.seoPresent = false;
      expect(await categoryHead(search)).toStrictEqual(stored);
    }
  });
});
