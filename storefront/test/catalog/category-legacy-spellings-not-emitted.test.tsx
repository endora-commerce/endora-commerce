import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CategoryKeyResolution, CategoryNode, ChannelUrlLanguage } from '@endora-commerce/contracts';

/**
 * Feature 214 (T070; ruling OQ-5 condition 4) — a spelling the upgrade respelled is an address that
 * still answers (a 308 to the category's effective address), never one the storefront emits: not in
 * a category page's canonical, `hreflang` alternates or `x-default` — also when
 * the visitor arrived through the legacy 308 — and not in a link the page renders. The sitemap is the
 * backend's since `specs/217-sitemap-index/`, and lists effective keys only.
 *
 * The fixture: `Akcesoria_Ogrod` was the category's slug before the upgrade; it is now `akcesoria-ogrod`
 * (Global key), `akcesoria-ogrodowe` in Polish and `garden-accessories` in English on this channel.
 */

const LEGACY = 'Akcesoria_Ogrod';
const ID = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

const plEn: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

const server = vi.hoisted(() => ({ locale: 'pl-PL' }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: server.locale,
    ctx: { salesChannelCode: 'web', locale: server.locale },
    anonymousAccess: true,
    urlState: { languages: plEn, aliases: [], current: server.locale },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => 'sess' }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/blog', () => ({ getBlogIndex: async () => null }));
vi.mock('../../lib/api/cms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/cms')>()),
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));

class PermanentRedirect extends Error {
  constructor(readonly path: string) {
    super(`308 ${path}`);
  }
}
vi.mock('next/headers', () => ({ headers: async () => new Headers(), cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('not found');
  },
  permanentRedirect: (to: string) => {
    throw new PermanentRedirect(to);
  },
  redirect: (to: string) => {
    throw new Error(`307 ${to}`);
  },
  useRouter: () => ({ push: () => undefined }),
  usePathname: () => '/pl/c/akcesoria-ogrodowe',
}));

function node(language: string): CategoryNode {
  const urlKey = language === 'en-US' ? 'garden-accessories' : 'akcesoria-ogrodowe';
  return { id: ID, slug: 'akcesoria-ogrod', urlKey, name: 'Akcesoria ogrodowe', productCount: 2, sortOrder: 0, children: [] };
}

function answer(key: string, language: string): CategoryKeyResolution {
  const effective = node(language).urlKey;
  if (key === effective) {
    return {
      kind: 'category',
      categoryId: ID,
      key: effective,
      globalKey: 'akcesoria-ogrod',
      paths: {
        canonical: `/${language === 'en-US' ? 'en' : 'pl'}/c/${effective}`,
        alternates: [
          { languageCode: 'pl-PL', path: '/pl/c/akcesoria-ogrodowe' },
          { languageCode: 'en-US', path: '/en/c/garden-accessories' },
        ],
        xDefault: '/c/akcesoria-ogrodowe',
      },
    };
  }
  if (key === LEGACY) {
    return { kind: 'redirect', key: effective, languageCode: language, path: `/${language === 'en-US' ? 'en' : 'pl'}/c/${effective}`, permanent: true };
  }
  throw new Error(`unexpected key ${key}`);
}

const catalog = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(async () => ({ data: [], pagination: { cursor: 'c-2', hasMore: true } })),
  getFilters: vi.fn(async () => []),
  // Spec 221 — numbered pages read the product count beside the listing; unknown here.
  getProductCount: async () => null,
  getCategoryPageContent: vi.fn(async () => null),
}));
vi.mock('../../lib/api/catalog', () => catalog);

const page = await import('../../app/(catalog)/c/[slug]/page');

beforeEach(() => {
  server.locale = 'pl-PL';
  catalog.getCategoryTree.mockReset().mockImplementation(async (ctx: { locale?: string }) => [node(ctx.locale ?? 'pl-PL')]);
  catalog.resolveCategoryKey.mockReset().mockImplementation(async (key: string, ctx: { locale?: string }) => answer(key, ctx.locale ?? 'pl-PL'));
});

const mentionsLegacy = (text: string): boolean => text.toLowerCase().includes(LEGACY.toLowerCase());

describe('an old spelling outside ASCII', () => {
  // The App Router hands a page its segment percent-encoded; the backend is asked for the key itself.
  it('is resolved as the key it spells, and answers its 308', async () => {
    const key = 'Śruby_M8';
    catalog.resolveCategoryKey.mockImplementation(async (asked: string, ctx: { locale?: string }) =>
      answer(asked === key ? LEGACY : asked, ctx.locale ?? 'pl-PL'),
    );
    const params = Promise.resolve({ slug: encodeURIComponent(key) });
    await expect(page.default({ params, searchParams: Promise.resolve({}) } as never)).rejects.toMatchObject({
      path: '/pl/c/akcesoria-ogrodowe',
    });
    await page.generateMetadata({ params } as never);
    expect(catalog.resolveCategoryKey.mock.calls.map(([asked]) => asked)).toEqual([key, key]);
  });
});

describe('no recorded old spelling is emitted by the storefront', () => {
  it.each(['pl-PL', 'en-US'])('the page reached through the legacy 308 (%s) declares no old spelling', async (language) => {
    server.locale = language;
    // The old spelling answers the 308 and has no metadata of its own.
    await expect(
      page.default({ params: Promise.resolve({ slug: LEGACY }), searchParams: Promise.resolve({}) } as never),
    ).rejects.toBeInstanceOf(PermanentRedirect);
    const legacyMeta = await page.generateMetadata({ params: Promise.resolve({ slug: LEGACY }) } as never);
    expect(legacyMeta.alternates).toBeUndefined();

    // The page it lands on: canonical, alternates, x-default and links, none on the old spelling.
    const target = node(language).urlKey;
    const meta = await page.generateMetadata({ params: Promise.resolve({ slug: target }) } as never);
    expect(mentionsLegacy(JSON.stringify(meta))).toBe(false);
    expect(meta.alternates?.canonical).toBe(`/${language === 'en-US' ? 'en' : 'pl'}/c/${target}`);
    const html = renderToString(
      <>{await page.default({ params: Promise.resolve({ slug: target }), searchParams: Promise.resolve({}) } as never)}</>,
    );
    expect(mentionsLegacy(html)).toBe(false);
    expect(html).toContain(`/c/${target}?cursor=c-2`);
  });
});
