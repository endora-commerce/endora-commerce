import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Issue #2880 — the page's own address per language, asked for before the page renders, so the
 * header's language links need no redirect. Anything that names no page of its own is an empty
 * answer: the switcher then swaps the language prefix, and the header never fails.
 */

const requestHeaders = new Map<string, string>();
vi.mock('next/headers', () => ({ headers: async () => ({ get: (name: string) => requestHeaders.get(name) ?? null }) }));

const languages = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];
const ctx = { locale: 'en-US', salesChannelCode: 'web', viewerSession: 'session' };
const modules = { isPresent: (id: string) => id !== 'filter_landing_pages' || landingPagesOn };
let landingPagesOn = true;
const context = { ctx, modules, urlState: { languages, aliases: [], current: 'en-US' } };
vi.mock('../../lib/server-context', () => ({ getServerContext: async () => context }));

const api = vi.hoisted(() => ({
  resolveCategoryKey: vi.fn(),
  resolveProductKey: vi.fn(),
  getProductBySlug: vi.fn(),
  getBlogBySlug: vi.fn(),
  getCmsPageBySlug: vi.fn(),
  resolveLandingPage: vi.fn(),
}));
vi.mock('../../lib/api/catalog', () => api);
vi.mock('../../lib/api/blog', () => api);
vi.mock('../../lib/api/filter-landing-pages', () => api);
vi.mock('../../lib/api/cms', () => ({
  getCmsPageBySlug: api.getCmsPageBySlug,
  normalizeCmsUrlPath: (path: string) => path,
}));

const routing = { defaultPrefix: 'news', prefixes: { 'pl-PL': 'aktualnosci', 'en-US': 'news' }, formerPrefixes: [] };
const readBlogRouting = vi.hoisted(() => vi.fn());
vi.mock('../../lib/blog/blog-routing', async (importActual) => ({
  ...(await importActual<typeof import('../../lib/blog/blog-routing')>()),
  readBlogRouting,
}));

const { pageHasOwnPages, pageLanguagePaths } = await import('../../lib/i18n/page-languages');
const { landingAddress } = await import('../../app/(catalog)/c/[slug]/[landing]/resolution');
const { productById, productIdForKey } = await import('../../app/(catalog)/p/[slug]/resolution');

function visit(path: string, extra: Record<string, string> = {}): Promise<Readonly<Record<string, string>>> {
  requestHeaders.set('x-pathname', path);
  for (const [name, value] of Object.entries(extra)) requestHeaders.set(name, value);
  return pageLanguagePaths();
}

const pair = (pl: string, en: string) => ({ 'pl-PL': pl, 'en-US': en });
const alternates = (pl: string, en: string) => [
  { languageCode: 'pl-PL', path: pl },
  { languageCode: 'en-US', path: en },
];

beforeEach(() => {
  requestHeaders.clear();
  vi.resetAllMocks();
  readBlogRouting.mockResolvedValue(null);
  context.urlState.languages = languages;
  landingPagesOn = true;
});

describe('pageHasOwnPages', () => {
  it.each([
    ['/news', true],
    ['/news/tools', true],
    ['/news/tag/offers', true],
    ['/c/drill-drivers', false],
    ['/search', false],
    ['/', false],
  ])('tells the blog, under the operator\'s own prefix, from the other lists: %s', async (path, expected) => {
    readBlogRouting.mockResolvedValue(routing);
    requestHeaders.set('x-pathname', path);
    expect(await pageHasOwnPages()).toBe(expected);
  });

  it('is false when it cannot be told', async () => {
    expect(await pageHasOwnPages()).toBe(false);
    readBlogRouting.mockRejectedValue(new Error('down'));
    requestHeaders.set('x-pathname', '/news');
    expect(await pageHasOwnPages()).toBe(false);
  });
});

describe('pageLanguagePaths', () => {
  it('answers a category with the paths of its key in each language', async () => {
    api.resolveCategoryKey.mockResolvedValue({
      kind: 'category',
      paths: { alternates: alternates('/pl/c/wiertarki', '/en/c/drill-drivers') },
    });
    expect(await visit('/c/drill-drivers')).toEqual(pair('/pl/c/wiertarki', '/en/c/drill-drivers'));
    expect(api.resolveCategoryKey).toHaveBeenCalledWith('drill-drivers', ctx);
  });

  it('answers a product from the two reads the product page itself makes, so the page waits for no other', async () => {
    api.resolveProductKey.mockResolvedValue({ kind: 'product', productId: 'id-1', key: 'drill' });
    api.getProductBySlug.mockResolvedValue({ paths: { alternates: alternates('/pl/p/wiertarka', '/en/p/drill') } });
    expect(await visit('/p/drill')).toEqual(pair('/pl/p/wiertarka', '/en/p/drill'));

    const page = context.ctx as unknown as Parameters<typeof productById>[1];
    await productById(await productIdForKey('drill', page), page);
    for (const read of [api.resolveProductKey, api.getProductBySlug]) {
      expect(read).toHaveBeenCalledTimes(2);
      expect(read.mock.calls[1]).toEqual(read.mock.calls[0]);
    }
  });

  describe('on a filter landing page', () => {
    const category = { kind: 'category', categoryId: 'id-1', paths: { alternates: alternates('/pl/c/wiertarki', '/en/c/drill-drivers') } };
    const landing = (paths: { languageCode: string; path: string }[]) => ({ kind: 'landing', paths: { canonical: '/en/c/drill-drivers/bosch-drills', alternates: paths } });

    it.each([
      ['from English', '/c/drill-drivers/bosch-drills', ['drill-drivers', 'bosch-drills']],
      ['from Polish', '/c/wiertarki/bosch', ['wiertarki', 'bosch']],
    ])('answers its address in each language, %s, from the reads the page itself makes', async (_name, path, [key, segment]) => {
      api.resolveCategoryKey.mockResolvedValue(category);
      api.resolveLandingPage.mockResolvedValue(landing(alternates('/pl/c/wiertarki/bosch', '/en/c/drill-drivers/bosch-drills')));
      expect(await visit(path)).toEqual(pair('/pl/c/wiertarki/bosch', '/en/c/drill-drivers/bosch-drills'));

      await landingAddress(key!, segment!, context.ctx, context.modules as never);
      for (const read of [api.resolveCategoryKey, api.resolveLandingPage]) {
        expect(read).toHaveBeenCalledTimes(2);
        expect(read.mock.calls[1]).toEqual(read.mock.calls[0]);
      }
    });

    it('answers the category in a language that has no version of the page', async () => {
      api.resolveCategoryKey.mockResolvedValue(category);
      api.resolveLandingPage.mockResolvedValue(landing([{ languageCode: 'en-US', path: '/en/c/drill-drivers/bosch-drills' }]));
      expect(await visit('/c/drill-drivers/bosch-drills')).toEqual(pair('/pl/c/wiertarki', '/en/c/drill-drivers/bosch-drills'));
    });

    it('is empty for an address that redirects, names no page or could not be read, and asks nothing with the module off', async () => {
      api.resolveCategoryKey.mockResolvedValue(category);
      for (const answer of [{ kind: 'redirect', path: '/en/c/drill-drivers/new', permanent: true }, null]) {
        api.resolveLandingPage.mockResolvedValue(answer);
        expect(await visit('/c/drill-drivers/old')).toEqual({});
      }
      api.resolveLandingPage.mockRejectedValue(new Error('backend down'));
      expect(await visit('/c/drill-drivers/bosch-drills')).toEqual({});
      vi.resetAllMocks();
      landingPagesOn = false;
      expect(await visit('/c/drill-drivers/bosch-drills')).toEqual({});
      expect(api.resolveCategoryKey).not.toHaveBeenCalled();
    });
  });

  it('answers a blog entry under the operator\'s own blog prefix, on the page of the list asked for', async () => {
    api.getBlogBySlug.mockResolvedValue({
      kind: 'category',
      category: { alternates: { languages: pair('/pl/aktualnosci/narzedzia', '/en/news/tools'), xDefault: null } },
    });
    readBlogRouting.mockResolvedValue(routing);
    const paths = await visit('/news/tools', { 'x-search': '?page=2' });
    expect(paths).toEqual(pair('/pl/aktualnosci/narzedzia', '/en/news/tools'));
    expect(api.getBlogBySlug).toHaveBeenCalledWith('tools', ctx, 2);
    expect(api.getCmsPageBySlug).not.toHaveBeenCalled();
  });

  it('answers the blog index and a tag with each language\'s own blog prefix', async () => {
    readBlogRouting.mockResolvedValue(routing);
    expect(await visit('/news')).toEqual({ ...pair('/pl/aktualnosci', '/en/news'), 'x-default': '/aktualnosci' });
    expect(await visit('/news/tag/diy')).toMatchObject(pair('/pl/aktualnosci/tag/diy', '/en/news/tag/diy'));
    expect(api.getBlogBySlug).not.toHaveBeenCalled();
  });

  it('answers a nested content page with its own path per language', async () => {
    api.getCmsPageBySlug.mockResolvedValue({
      alternates: [
        { language: 'pl-PL', url: '/pl/o-nas/zespol' },
        { language: 'en-US', url: '/en/about-us/team' },
      ],
    });
    expect(await visit('/about-us/team')).toEqual(pair('/pl/o-nas/zespol', '/en/about-us/team'));
    expect(api.getCmsPageBySlug).toHaveBeenCalledWith('about-us/team', ctx);
  });

  it.each(['/', '/cart', '/catalog', '/search', '/blog', '/blog/tag/news', '/c', '/account/security'])(
    'reads nothing for %s, whose path is the same in every language',
    async (path) => {
      expect(await visit(path)).toEqual({});
      for (const read of Object.values(api)) expect(read).not.toHaveBeenCalled();
    },
  );

  it('reads nothing for a channel with one language', async () => {
    context.urlState.languages = [languages[0]!];
    expect(await visit('/c/drill-drivers')).toEqual({});
    expect(api.resolveCategoryKey).not.toHaveBeenCalled();
  });

  it('is empty for an address that redirects or names no page', async () => {
    api.resolveCategoryKey.mockResolvedValue({ kind: 'redirect', path: '/en/c/new' });
    api.resolveProductKey.mockResolvedValue({ kind: 'redirect', path: '/en/p/new' });
    api.getBlogBySlug.mockResolvedValue({ kind: 'redirect', path: '/en/blog/new' });
    api.getCmsPageBySlug.mockResolvedValue(null);
    for (const path of ['/c/old', '/p/old', '/blog/old', '/no-such-page']) expect(await visit(path), path).toEqual({});
  });

  it('is empty when the read fails, and when the address cannot be decoded', async () => {
    api.resolveCategoryKey.mockRejectedValue(new Error('backend down'));
    expect(await visit('/c/drill-drivers')).toEqual({});
    expect(await visit('/%E0%A4%A')).toEqual({});
  });
});
