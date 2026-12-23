import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CmsResolvedPage } from '@endora-commerce/contracts';

/**
 * Hierarchical CMS page addresses on the storefront
 * (`specs/163-page-builder-marketing-pages/` R19D, T285).
 *
 * - A page is canonical at `/<path>`, the path the backend resolved for the
 *   request's channel; the flat slug of a nested page answers a permanent
 *   redirect there.
 * - The breadcrumb links are the ancestors' paths.
 * - The canonical link and `og:url` are the path.
 */

const state: { page: CmsResolvedPage | null; homeSlug: string | null; homeFails?: boolean } = { page: null, homeSlug: null };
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
// The visitor-only redirect rules have their own tests (`test/redirects/`).
vi.mock('../../lib/redirects/lazy-resolve', () => ({
  notFoundOrRedirect: async () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    // Feature 167 — no URL languages known: paths stay as written.
    urlState: { languages: [], aliases: [], current: 'en-US' },
    ctx: { locale: 'en-US', salesChannelCode: 'web' },
    locale: 'en-US',
  }),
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
vi.mock('../../lib/api/homepage', () => ({
  getHomepageConfig: async () => {
    if (state.homeFails) throw new Error('HTTP 500');
    return { cmsPageSlug: state.homeSlug };
  },
}));
vi.mock('../../components/CmsPageRenderer', () => ({
  CmsPageRenderer: () => <div data-testid="page-body" />,
}));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({
  OrganizationJsonLd: () => null,
}));

const route = await import('../../app/(content)/[...slug]/page');
const CmsContentPage = route.default;

const ORIGIN = 'https://shop.example.com';

function page(overrides: Partial<CmsResolvedPage> = {}): CmsResolvedPage {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    slug: 'workshops',
    path: 'services/consulting/workshops',
    name: 'Workshops',
    language: 'en-US',
    meta: { title: null, description: null, keywords: null },
    content: { data: { root: { props: {} }, content: [] } },
    embeds: { blocks: {}, templates: {} },
    assets: {},
    breadcrumbs: {
      visible: true,
      scheme: 'light',
      trail: [
        { name: 'Services', slug: 'services', path: 'services' },
        { name: 'Consulting', slug: 'consulting', path: 'services/consulting' },
      ],
    },
    share: { imageUrl: null },
    languages: ['en-US'],
    ...overrides,
  };
}

async function render(segments: string[]): Promise<string> {
  return renderToString(await CmsContentPage({ params: Promise.resolve({ slug: segments }) }));
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_SITE_URL', ORIGIN);
});

afterEach(() => {
  vi.unstubAllEnvs();
  state.page = null;
  state.homeSlug = null;
  state.homeFails = false;
  redirects.length = 0;
});

describe('a nested CMS page', () => {
  it('renders at its path, linking each crumb to its ancestor path', async () => {
    state.page = page();
    const html = await render(['services', 'consulting', 'workshops']);
    expect(redirects).toEqual([]);
    expect(html).toContain('href="/services"');
    expect(html).toContain('href="/services/consulting"');
    expect(html).not.toContain('href="/consulting"');
    expect(html).toContain(`${ORIGIN}/services/consulting/workshops`);
  });

  it('does not depend on the home page setting: unread, a page is shown and a missing one is a 404', async () => {
    state.homeFails = true;
    state.page = page();
    expect(await render(['services', 'consulting', 'workshops'])).toContain('page-body');
    state.page = null;
    await expect(render(['no-such-page'])).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('redirects its flat slug permanently to its path', async () => {
    state.page = page();
    await expect(render(['workshops'])).rejects.toThrow('NEXT_REDIRECT');
    expect(redirects).toEqual(['/services/consulting/workshops']);
  });

  it('keeps a flat page where it is — no redirect, crumbs on their slugs, when the answer has no path', async () => {
    state.page = page({
      slug: 'about',
      path: undefined,
      breadcrumbs: { visible: true, scheme: 'light', trail: [{ name: 'Services', slug: 'services' }] },
    });
    const html = await render(['about']);
    expect(redirects).toEqual([]);
    expect(html).toContain('href="/services"');
  });

  it('still sends the selected home page to /, by its path or its flat slug', async () => {
    state.page = page();
    state.homeSlug = 'workshops';
    await expect(render(['services', 'consulting', 'workshops'])).rejects.toThrow('NEXT_REDIRECT');
    expect(redirects).toEqual(['/']);
  });

  it('declares its path as the canonical address and og:url', async () => {
    state.page = page();
    const metadata = await route.generateMetadata({ params: Promise.resolve({ slug: ['workshops'] }) });
    expect(metadata.alternates).toMatchObject({ canonical: '/services/consulting/workshops' });
    expect(metadata.openGraph).toMatchObject({ url: expect.stringContaining('/services/consulting/workshops') });
  });
});
