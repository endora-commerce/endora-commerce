import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { tForLocale } from '../../lib/i18n/messages';
import { NO_DESCRIPTION, resolvedDescriptions } from './resolved-head';
import {
  SEO_META_STOREFRONT_CACHE_TAGS,
  type CategoryNode,
  type CmsResolvedPage,
  type StorefrontSeoMeta,
} from '@endora-commerce/contracts';

/**
 * Issue #2688 — a category page and a CMS page take their head from `seo`'s overrides
 * (`GET /api/v1/storefront/seo/meta/:entityType/:entityId`) for the page's language: title,
 * description, Open Graph title, description and image, each field the override where one is in
 * force and the page's own value where none is. With no override, and with `seo` switched off, the
 * head is exactly what the page rendered before overrides reached it (Constitution XVII).
 *
 * The seo read itself is real here; only the HTTP call under it (`apiGet`) is replaced, so the
 * presence gate, the `MODULE_DISABLED` answer, the cache tag and the language it names are the
 * ones the page uses.
 */

const CATEGORY_ID = '00000000-0000-4000-8000-0000000000c1';
const PAGE_ID = '00000000-0000-4000-8000-000000000001';
const IMAGE = 'https://cdn.example.com/assets/file/share.png?v=1';

const state: {
  seoPresent: boolean;
  overrides: Partial<StorefrontSeoMeta> | null;
  seoError: unknown;
  page: CmsResolvedPage | null;
  homeSlug: string | null;
} = { seoPresent: true, overrides: null, seoError: null, page: null, homeSlug: null };

const apiGet = vi.fn(async (path: string, _ctx: unknown, _options: unknown): Promise<unknown> => {
  if (!path.startsWith('/api/v1/storefront/seo/meta/')) throw new Error(`unexpected read ${path}`);
  if (state.seoError) throw state.seoError;
  const [, entityType, entityId] = /\/meta\/([^/]+)\/([^/?]+)/.exec(path)!;
  return {
    data: {
      entityType,
      entityId,
      language: 'pl-PL',
      title: null,
      description: null,
      ogTitle: null,
      ogDescription: null,
      ogImageUrl: null,
      ...state.overrides,
    },
  };
});

vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('../../lib/api/client', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/api/client')>()),
  apiGet: (path: string, ctx: unknown, options: unknown) => apiGet(path, ctx, options),
}));
// Spec 220 — the page directives read is held by `page-directives-heads.test.ts`; here it answers
// none, so the only read these tests see is the meta overrides' one.
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: async () => null }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL', salesChannelCode: 'web' },
    locale: 'pl-PL',
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
    modules: { isPresent: (id: string) => id !== 'seo' || state.seoPresent, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/api/catalog', () => ({
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: async () => null,
  // Feature 214 — the head is built for the category the key resolves to, at the resolve's canonical.
  resolveCategoryKey: async () => ({
    kind: 'category',
    categoryId: CATEGORY_ID,
    key: 'zawory',
    globalKey: 'zawory',
    paths: { canonical: '/c/zawory', alternates: [], xDefault: '/c/zawory' },
  }),
  getCategoryTree: async (): Promise<CategoryNode[]> => [
    { id: CATEGORY_ID, slug: 'zawory', name: 'Zawory', productCount: 3, children: [] } as unknown as CategoryNode,
  ],
  getCategoryPageContent: async () => ({ categoryId: CATEGORY_ID, language: null, content: null }),
  getFilters: async () => [],
  listProducts: async () => ({ data: [], pagination: { cursor: null, hasMore: false, limit: 24 } }),
}));
vi.mock('../../lib/api/cms', () => ({
  getCmsPageBySlug: async () => state.page,
  normalizeCmsUrlPath: (path: string) => path.replace(/^\/+|\/+$/g, ''),
}));
vi.mock('../../lib/api/homepage', () => ({
  getHomepageConfig: async () => ({ cmsPageSlug: state.homeSlug }),
}));

const categoryRoute = await import('../../app/(catalog)/c/[slug]/page');
const cmsRoute = await import('../../app/(content)/[...slug]/page');
const homeRoute = await import('../../app/page');

const FULL = {
  title: 'Zawory przemysłowe — sklep',
  description: 'Zawory kulowe i zwrotne od ręki.',
  ogTitle: 'Zawory na każdą instalację',
  ogDescription: 'Sprawdź zawory w naszym sklepie.',
  ogImageUrl: '/media/zawory-og.png',
};

function page(overrides: Partial<CmsResolvedPage> = {}): CmsResolvedPage {
  return {
    id: PAGE_ID,
    slug: 'o-nas',
    name: 'O nas',
    language: 'pl-PL',
    meta: { title: 'O firmie', description: 'Kim jesteśmy', keywords: null },
    content: { data: { root: { props: {} }, content: [] } },
    embeds: { blocks: {}, templates: {} },
    assets: {},
    breadcrumbs: { visible: true, scheme: 'light', trail: [] },
    share: { imageUrl: IMAGE },
    languages: ['pl-PL', 'en-US'],
    ...overrides,
  };
}

const categoryMetadata = () =>
  categoryRoute.generateMetadata({ params: Promise.resolve({ slug: 'zawory' }), searchParams: Promise.resolve({}) });
const cmsMetadata = () => cmsRoute.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) });
const homeMetadata = () => homeRoute.generateMetadata();

beforeEach(() => {
  state.page = page();
});

afterEach(() => {
  state.seoPresent = true;
  state.overrides = null;
  state.seoError = null;
  state.page = null;
  state.homeSlug = null;
  apiGet.mockClear();
});

describe('category page head (#2688)', () => {
  // Issue #3213 — a category has a sharing card of its own: its name and its address, as a filter
  // landing page has. The SEO screen lists the name as the effective Open Graph title.
  const today = {
    title: 'Zawory',
    description: null,
    openGraph: { title: 'Zawory', url: '/c/zawory' },
    alternates: { canonical: '/c/zawory' },
  };

  it('is its own head without an override: title, no description, and its own sharing card', async () => {
    expect(await categoryMetadata()).toEqual(today);
  });

  // Issue #2955 — a page about one category never says the layout's sentence about the shop.
  it('has no description, on the sharing card either, when no override holds one', async () => {
    expect(await resolvedDescriptions(await categoryMetadata(), 'pl-PL')).toEqual(NO_DESCRIPTION);
    state.overrides = { ogImageUrl: FULL.ogImageUrl };
    expect(await resolvedDescriptions(await categoryMetadata(), 'pl-PL')).toEqual(NO_DESCRIPTION);
    state.overrides = { description: FULL.description };
    expect(await resolvedDescriptions(await categoryMetadata(), 'pl-PL')).toMatchObject({ description: FULL.description });
  });

  it('takes every field from the override in force', async () => {
    state.overrides = FULL;
    expect(await categoryMetadata()).toEqual({
      ...today,
      title: FULL.title,
      description: FULL.description,
      openGraph: {
        title: FULL.ogTitle,
        description: FULL.ogDescription,
        url: '/c/zawory',
        images: [{ url: FULL.ogImageUrl }],
      },
    });
  });

  // PR #2710 review — a card the override changes still carries the page's title and canonical URL
  // rather than the image alone; since issue #3213 that card is the category's own.
  it('keeps its own value for every field the override does not hold, on the page’s own card', async () => {
    state.overrides = { ogImageUrl: FULL.ogImageUrl };
    expect(await categoryMetadata()).toEqual({
      ...today,
      openGraph: { title: 'Zawory', url: '/c/zawory', images: [{ url: FULL.ogImageUrl }] },
    });
  });

  // Issue #3213 (comment) — a title override alone used to leave the page with no Open Graph tags,
  // while the SEO screen listed the name as its Open Graph title.
  it('keeps its own sharing card when only the title or description is overridden', async () => {
    state.overrides = { title: FULL.title, description: FULL.description };
    expect(await categoryMetadata()).toEqual({
      ...today,
      title: FULL.title,
      description: FULL.description,
      openGraph: { title: 'Zawory', url: '/c/zawory' },
    });
  });

  it('asks seo for this category, in the request language, under its own cache tag', async () => {
    await categoryMetadata();
    expect(apiGet).toHaveBeenCalledOnce();
    const [path, ctx, options] = apiGet.mock.calls[0]!;
    expect(path).toBe(`/api/v1/storefront/seo/meta/category/${CATEGORY_ID}`);
    expect(ctx).toMatchObject({ locale: 'pl-PL' });
    expect(options).toMatchObject({ tags: [SEO_META_STOREFRONT_CACHE_TAGS.entity('category', CATEGORY_ID)] });
  });

  it('is what it was, without asking, while seo is switched off', async () => {
    state.seoPresent = false;
    state.overrides = FULL;
    expect(await categoryMetadata()).toEqual(today);
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('is what it was when seo answers MODULE_DISABLED (the presence window lagging)', async () => {
    const { StorefrontApiError } = await import('../../lib/api/client');
    state.seoError = new StorefrontApiError(503, 'MODULE_DISABLED', 'off');
    expect(await categoryMetadata()).toEqual(today);
  });
});

describe('CMS page head (#2688)', () => {
  it('is what it was without an override', async () => {
    const metadata = await cmsMetadata();
    expect(metadata).toMatchObject({
      title: 'O firmie',
      description: 'Kim jesteśmy',
      openGraph: { title: 'O firmie', description: 'Kim jesteśmy', images: [{ url: IMAGE }] },
      twitter: { card: 'summary_large_image', title: 'O firmie', images: [IMAGE] },
    });
  });

  it('takes every field from the override in force, the sharing card with it', async () => {
    state.overrides = FULL;
    const metadata = await cmsMetadata();
    expect(metadata).toMatchObject({
      title: FULL.title,
      description: FULL.description,
      openGraph: {
        title: FULL.ogTitle,
        description: FULL.ogDescription,
        images: [{ url: FULL.ogImageUrl }],
        // What the override does not touch stays the page's.
        locale: 'pl_PL',
        alternateLocale: ['en_US'],
      },
      twitter: {
        card: 'summary_large_image',
        title: FULL.ogTitle,
        description: FULL.ogDescription,
        images: [FULL.ogImageUrl],
      },
    });
  });

  it('keeps its own value for every field the override does not hold', async () => {
    state.overrides = { description: FULL.description };
    const metadata = await cmsMetadata();
    expect(metadata).toMatchObject({
      title: 'O firmie',
      description: FULL.description,
      openGraph: { title: 'O firmie', description: 'Kim jesteśmy', images: [{ url: IMAGE }] },
    });
  });

  it('gives a page without a sharing image the override image and the large card', async () => {
    state.page = page({ share: { imageUrl: null } });
    state.overrides = { ogImageUrl: FULL.ogImageUrl };
    const metadata = await cmsMetadata();
    expect(metadata.openGraph).toMatchObject({ images: [{ url: FULL.ogImageUrl }] });
    expect(metadata.twitter).toMatchObject({ card: 'summary_large_image', images: [FULL.ogImageUrl] });
  });

  it('asks seo for this page in the language it was served in', async () => {
    state.page = page({ language: 'en-US' });
    await cmsMetadata();
    expect(apiGet).toHaveBeenCalledOnce();
    const [path, , options] = apiGet.mock.calls[0]!;
    expect(path).toBe(`/api/v1/storefront/seo/meta/cms_page/${PAGE_ID}?language=en-US`);
    expect(options).toMatchObject({ tags: [SEO_META_STOREFRONT_CACHE_TAGS.entity('cms_page', PAGE_ID)] });
  });

  it('is what it was, without asking, while seo is switched off', async () => {
    state.seoPresent = false;
    state.overrides = FULL;
    const metadata = await cmsMetadata();
    expect(metadata).toMatchObject({ title: 'O firmie', openGraph: { title: 'O firmie', images: [{ url: IMAGE }] } });
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('is what it was when the seo read fails', async () => {
    state.seoError = new Error('connect ECONNREFUSED');
    state.overrides = FULL;
    expect(await cmsMetadata()).toMatchObject({ title: 'O firmie', description: 'Kim jesteśmy' });
  });

  // Issue #2955 — a content page has its own description or none. Served as the home page it is the
  // shop's own page, and the layout's sentence about the shop stands.
  it('has no description when neither the page nor an override holds one, except as the home page', async () => {
    state.page = page({ meta: { title: 'O firmie', description: null, keywords: null } });
    expect(await resolvedDescriptions(await cmsMetadata(), 'pl-PL')).toEqual(NO_DESCRIPTION);
    state.overrides = { ogImageUrl: FULL.ogImageUrl };
    expect(await resolvedDescriptions(await cmsMetadata(), 'pl-PL')).toEqual(NO_DESCRIPTION);

    state.homeSlug = 'o-nas';
    state.overrides = null;
    expect(Object.hasOwn(await homeMetadata(), 'description')).toBe(false);
    expect((await resolvedDescriptions(await homeMetadata(), 'pl-PL')).description).toBe(tForLocale('pl-PL')('chrome.layout.description'));
  });

  it('a CMS page served as the home page carries its overrides at /', async () => {
    state.homeSlug = 'o-nas';
    state.overrides = FULL;
    const metadata = await homeMetadata();
    expect(metadata).toMatchObject({
      title: FULL.title,
      description: FULL.description,
      alternates: { canonical: '/' },
      openGraph: { title: FULL.ogTitle, images: [{ url: FULL.ogImageUrl }] },
    });
  });
});
