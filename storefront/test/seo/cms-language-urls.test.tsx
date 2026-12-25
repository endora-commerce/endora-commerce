import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CmsResolvedPage } from '@endora-commerce/contracts';
import { vectorMap, vectorRule } from '@endora-commerce/contracts/url-redirect-matcher.vectors';
import type { RedirectMapRead } from '../../lib/redirects/redirect-map';

/**
 * A CMS page's address per language on the storefront
 * (`specs/163-page-builder-marketing-pages/` R24, issue #521).
 *
 * - Feature 167: the language is the path's (`/en/about-us`); `?lang=` is not read.
 * - The backend answers the page at its address in the served language (`path`) and
 *   the URL built for it (`url`, under the language prefix); a request under another
 *   address — the slug of the language the reader switched away from — answers a
 *   permanent redirect to that URL.
 * - The canonical is `url`; every language is an `hreflang` alternate, plus
 *   `x-default` — the default language's URL without its prefix.
 */

const state: { page: CmsResolvedPage | null; calls: unknown[] } = { page: null, calls: [] };
/** The language of the request's path (feature 167). */
let contextLanguage = 'pl-PL';
let homePageSlug: string | null = null;
const redirects: string[] = [];
const temporaryRedirects: string[] = [];
let requestSearch = '';
/** Whether the channel puts a prefix on its default language, Polish. */
let polishPrefixed = true;

/** The channel's public redirect rules, as this process reads them. */
const NO_REDIRECTS: Promise<RedirectMapRead> = Promise.resolve({ kind: 'none' });
let redirectRules = NO_REDIRECTS;
vi.mock('../../lib/redirects/redirect-map', () => ({
  createRedirectMapReader: () => ({ read: async () => null, readKnown: () => redirectRules }),
}));

vi.mock('next/headers', () => ({ headers: async () => new Headers(requestSearch ? { 'x-search': requestSearch } : {}) }));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
  redirect: (url: string) => {
    temporaryRedirects.push(url);
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
  permanentRedirect: (url: string) => {
    redirects.push(url);
    throw new Error(`NEXT_REDIRECT ${url}`);
  },
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async (...args: unknown[]) => {
    state.calls.push(args);
    return {
      ctx: { locale: contextLanguage, salesChannelCode: 'web' },
      locale: contextLanguage,
      urlState: {
        languages: [
          { languageCode: 'pl-PL', prefix: 'pl', prefixed: polishPrefixed, isDefault: true },
          { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
        ],
        aliases: [],
        current: contextLanguage,
      },
    };
  },
}));
// Issue #2688 — no SEO override for the page: its head is its own
// (`test/seo/category-cms-seo-overrides.test.ts` covers the overrides).
vi.mock('../../lib/api/seo-meta', () => ({ getSeoMetaOverrides: async () => null }));
// Spec 220 — no page directives: the head as it was (`test/seo/page-directives-heads.test.ts`).
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: async () => null }));
vi.mock('../../lib/api/cms', () => ({
  getCmsPageBySlug: async () => state.page,
  normalizeCmsUrlPath: (path: string) => path.replace(/^\/+|\/+$/g, ''),
}));
// Spec 213 — a page this request does not serve may still be answered by a redirect rule; here none.
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('../../lib/api/homepage', () => ({
  getHomepageConfig: async () => ({ cmsPageSlug: homePageSlug }),
}));
vi.mock('../../components/CmsPageRenderer', () => ({
  CmsPageRenderer: () => <div data-testid="page-body" />,
}));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({
  OrganizationJsonLd: () => null,
}));

const { parseLocalePath } = await import('../../lib/i18n/locale-path');
const route = await import('../../app/(content)/[...slug]/page');
const CmsContentPage = route.default;

function page(overrides: Partial<CmsResolvedPage> = {}): CmsResolvedPage {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'about-us',
    path: 'o-nas',
    url: '/pl/o-nas',
    alternates: [
      { language: 'pl-PL', url: '/pl/o-nas' },
      { language: 'en-US', url: '/en/about-us' },
    ],
    name: 'O nas',
    language: 'pl-PL',
    meta: { title: null, description: null, keywords: null },
    content: { data: { root: { props: {} }, content: [] } },
    embeds: { blocks: {}, templates: {} },
    assets: {},
    breadcrumbs: { visible: true, scheme: 'light', trail: [] },
    share: { imageUrl: null },
    languages: ['en-US', 'pl-PL'],
    ...overrides,
  };
}

async function render(segments: string[], lang?: string): Promise<string> {
  return renderToString(
    await CmsContentPage({
      params: Promise.resolve({ slug: segments }),
      searchParams: Promise.resolve(lang ? { lang } : {}),
    }),
  );
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com');
});

afterEach(() => {
  vi.unstubAllEnvs();
  state.page = null;
  state.calls.length = 0;
  redirects.length = 0;
  temporaryRedirects.length = 0;
  requestSearch = '';
  polishPrefixed = true;
  homePageSlug = null;
  redirectRules = NO_REDIRECTS;
});

describe('a CMS page in several languages', () => {
  it('renders at its address in the served language, named in it', async () => {
    state.page = page();
    const html = await render(['o-nas'], 'pl-PL');
    expect(redirects).toEqual([]);
    expect(html).toContain('O nas');
    // WCAG 3.1.2: the page marks the language it is written in.
    expect(html).toContain('lang="pl-PL"');
  });

  it('reads no ?lang= override: the path decides the language (feature 167)', async () => {
    state.page = page();
    await render(['o-nas'], 'en-US');
    expect(state.calls.every((args) => (args as unknown[]).length === 0)).toBe(true);
  });

  it('redirects the slug of another language permanently to the URL of the served one', async () => {
    state.page = page();
    await expect(render(['about-us'])).rejects.toThrow('NEXT_REDIRECT');
    expect(redirects).toEqual(['/pl/o-nas']);
  });

  it('declares the served language URL canonical and every language as an hreflang alternate', async () => {
    state.page = page();
    const metadata = await route.generateMetadata({
      params: Promise.resolve({ slug: ['o-nas'] }),
      searchParams: Promise.resolve({ lang: 'pl-PL' }),
    });
    expect(metadata.alternates).toEqual({
      canonical: '/pl/o-nas',
      languages: { 'pl-PL': '/pl/o-nas', 'en-US': '/en/about-us', 'x-default': '/o-nas' },
    });
    expect(metadata.openGraph).toMatchObject({ url: '/pl/o-nas' });
    expect(metadata.title).toBe('O nas');
  });

  it('names no language alternates for a page in one language, as its sitemap entry names none (issue #3208)', async () => {
    state.page = page({ alternates: [{ language: 'pl-PL', url: '/pl/o-nas' }], languages: ['pl-PL'] });
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) });
    expect(metadata.alternates).toEqual({ canonical: '/pl/o-nas' });
  });
});

/**
 * Issue #3211 — a page asked for under the prefix of a language it does not have leads to the
 * version it has. The redirect is temporary: the missing version may be written later.
 */
describe('a CMS page asked for in a language it does not have', () => {
  const polishOnly = (overrides: Partial<CmsResolvedPage> = {}): CmsResolvedPage =>
    page({ alternates: [{ language: 'pl-PL', url: '/pl/o-nas' }], languages: ['pl-PL'], ...overrides });

  beforeEach(() => {
    contextLanguage = 'en-US';
  });
  afterEach(() => {
    contextLanguage = 'pl-PL';
  });

  it('leads temporarily to the existing version, the query kept', async () => {
    state.page = polishOnly();
    requestSearch = '?utm_source=mail&a=%C5%82';
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_REDIRECT');
    expect(temporaryRedirects).toEqual(['/pl/o-nas?utm_source=mail&a=%C5%82']);
    expect(redirects).toEqual([]);
  });

  it('is temporary for the slug of another language and for a nested page\'s flat slug too', async () => {
    state.page = polishOnly();
    await expect(render(['about-us'])).rejects.toThrow('NEXT_REDIRECT');
    expect(temporaryRedirects).toEqual(['/pl/o-nas']);
    expect(redirects).toEqual([]);
  });

  it('never sends the visitor back: a `lang` in the query is not kept, and the target renders', async () => {
    polishPrefixed = false;
    state.page = polishOnly({ url: '/o-nas', alternates: [{ language: 'pl-PL', url: '/o-nas' }] });
    requestSearch = '?lang=en&a=1';
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_REDIRECT');
    expect(temporaryRedirects).toEqual(['/o-nas?a=1']);

    const languages = [
      { languageCode: 'pl-PL', prefix: 'pl', prefixed: false, isDefault: true },
      { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
    ];
    const target = parseLocalePath({ pathname: '/o-nas', search: '?a=1', acceptLanguage: 'en', langCookie: 'en-US', languages, aliases: [] });
    expect(target).toMatchObject({ kind: 'render', languageCode: 'pl-PL', logicalPath: '/o-nas' });
    contextLanguage = 'pl-PL';
    expect(await render(['o-nas'])).toContain('O nas');
    expect(temporaryRedirects).toHaveLength(1);
  });

  it('names the existing version as canonical and no hreflang', async () => {
    state.page = polishOnly();
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) });
    expect(metadata.alternates).toEqual({ canonical: '/pl/o-nas' });
  });

  it.each([
    ['an exact rule', '/pl/o-nas', true, { sourcePath: '/pl/o-nas', target: { kind: 'path', path: '/en/o-nas' } }],
    ['a prefix rule', '/pl/o-nas', true, { sourcePath: '/pl', matchType: 'prefix', target: { kind: 'path', path: '/en' } }],
    ['an exact rule, no prefix on the default language', '/o-nas', false, { sourcePath: '/o-nas', target: { kind: 'path', path: '/en/o-nas' } }],
    ['a prefix rule, no prefix on the default language', '/firma/o-nas', false, { sourcePath: '/firma', matchType: 'prefix', target: { kind: 'path', path: '/en/firma' } }],
  ] as const)('serves the page where it is when %s covers the existing version, so the two never loop', async (_name, url, prefixed, rule) => {
    polishPrefixed = prefixed;
    redirectRules = Promise.resolve({ kind: 'map', map: vectorMap([vectorRule(rule as never)], { languages: ['pl-PL', 'en-US'] }) });
    const path = url.replace(/^\/pl/, '').slice(1);
    state.page = polishOnly({ path, url, alternates: [{ language: 'pl-PL', url }] });
    expect(await render(path.split('/'))).toContain('O nas');
    expect([...redirects, ...temporaryRedirects]).toEqual([]);
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: path.split('/') }) });
    expect(metadata.alternates).toEqual({ canonical: url });
  });

  it.each([
    ['cannot be read', () => Promise.resolve({ kind: 'unknown' } as const)],
    ['do not come in time', () => new Promise<never>(() => undefined)],
  ])('serves the page where it is when the rules %s', async (_name, read) => {
    redirectRules = read();
    state.page = polishOnly();
    expect(await render(['o-nas'])).toContain('O nas');
    expect(temporaryRedirects).toEqual([]);
  });

  it('asks the rules about the address with the query it keeps', async () => {
    const rule = { sourcePath: '/pl/o-nas', queryHandling: 'match', sourceQuery: [['ref', 'x']], target: { kind: 'path', path: '/en/o-nas' } };
    redirectRules = Promise.resolve({ kind: 'map', map: vectorMap([vectorRule(rule as never)], { languages: ['pl-PL', 'en-US'] }) });
    state.page = polishOnly();
    requestSearch = '?ref=x&lang=en';
    expect(await render(['o-nas'])).toContain('O nas');
    expect(temporaryRedirects).toEqual([]);
    requestSearch = '?ref=y';
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_REDIRECT');
    expect(temporaryRedirects).toEqual(['/pl/o-nas?ref=y']);
  });

  it('redirects past rules for other addresses', async () => {
    redirectRules = Promise.resolve({ kind: 'map', map: vectorMap([vectorRule({ sourcePath: '/pl/inna' })], { languages: ['pl-PL', 'en-US'] }) });
    state.page = polishOnly();
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_REDIRECT');
    expect(temporaryRedirects).toEqual(['/pl/o-nas']);
  });

  it('leaves the home page at `/`', async () => {
    homePageSlug = 'o-nas';
    state.page = polishOnly();
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_REDIRECT');
    expect(redirects).toEqual(['/en']);
    expect(temporaryRedirects).toEqual([]);
  });

  it('serves a page in none of the channel\'s languages where it is, with no hreflang', async () => {
    state.page = page({ language: 'de-DE', alternates: [], languages: ['de-DE'] });
    expect(await render(['o-nas'])).toContain('O nas');
    expect([...redirects, ...temporaryRedirects]).toEqual([]);
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) });
    expect(metadata.alternates).toEqual({ canonical: '/pl/o-nas' });
  });
});
