import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CmsResolvedPage } from '@endora-commerce/contracts';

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
const redirects: string[] = [];

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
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
          { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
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
  getHomepageConfig: async () => ({ cmsPageSlug: null }),
}));
vi.mock('../../components/CmsPageRenderer', () => ({
  CmsPageRenderer: () => <div data-testid="page-body" />,
}));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({
  OrganizationJsonLd: () => null,
}));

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
 * Issue #3211 — an address in a language the page does not have answers as the sitemap treats it:
 * not found, as a product, a blog post and a filter landing page do. The backend serves such a
 * request in another of the page's languages; the storefront does not serve that as a second copy.
 */
describe('a CMS page asked for in a language it does not have', () => {
  const polishOnly = (): CmsResolvedPage =>
    page({ alternates: [{ language: 'pl-PL', url: '/pl/o-nas' }], languages: ['pl-PL'] });

  beforeEach(() => {
    contextLanguage = 'en-US';
  });
  afterEach(() => {
    contextLanguage = 'pl-PL';
  });

  it('answers not found rather than the Polish content under an English address', async () => {
    state.page = polishOnly();
    await expect(render(['o-nas'])).rejects.toThrow('NEXT_NOT_FOUND');
    expect(redirects).toEqual([]);
  });

  it('has the not-found head: not indexed, no canonical', async () => {
    state.page = polishOnly();
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: ['o-nas'] }) });
    expect(metadata.robots).toEqual({ index: false, follow: false });
    expect(metadata.alternates).toBeUndefined();
  });

  it('still serves a page that has the language', async () => {
    state.page = page({ language: 'en-US', url: '/en/about-us', path: 'about-us', name: 'About us' });
    const html = await render(['about-us']);
    expect(html).toContain('About us');
  });

  it('still serves an answer that names no languages (one cached before the field existed)', async () => {
    state.page = page({ alternates: undefined, path: 'o-nas' });
    const html = await render(['o-nas']);
    expect(html).toContain('O nas');
  });
});
