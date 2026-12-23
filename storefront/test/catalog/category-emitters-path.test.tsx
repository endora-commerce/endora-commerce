import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CategoryNode, ChannelUrlLanguage } from '@endora-commerce/contracts';

/**
 * Feature 214 (T032; FR-011) — every storefront page that links a category links it on
 * `categoryLogicalPath(urlKey)` — the tree node's effective key at the request's channel and
 * language — never on its Global key (`slug`); no path travels on the wire: the home page's department tiles, the 404 page's popular categories, the storefront
 * sitemap (asked in each channel language, as product keys are) and the product page's breadcrumb.
 */

const plEn: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

/** One category whose effective key differs from its Global key in each language. */
function tree(language: string | undefined): CategoryNode[] {
  const urlKey = language === 'en-US' ? 'fasteners-en' : 'laczniki';
  return [
    {
      id: '11111111-1111-4111-8111-111111111111',
      slug: 'fasteners',
      urlKey,
      name: 'Łączniki',
      productCount: 4,
      sortOrder: 0,
      children: [
        {
          id: '22222222-2222-4222-8222-222222222222',
          slug: 'bolts',
          urlKey: `${urlKey}-sruby`,
          name: 'Śruby',
          productCount: 2,
          sortOrder: 0,
          children: [],
        },
      ],
    },
  ];
}

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'pl-PL',
    ctx: { salesChannelCode: 'web', locale: 'pl-PL' },
    anonymousAccess: true,
    urlState: { languages: plEn, aliases: [], current: 'pl-PL' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/api/catalog', () => ({
  getCategoryTree: async (ctx: { locale?: string }) => tree(ctx.locale),
  listProducts: async () => ({ data: [], pagination: { limit: 4, cursor: null, hasMore: false } }),
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));
vi.mock('../../lib/api/cms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/cms')>()),
  getCmsPageBySlug: async () => null,
  getCmsPageIndex: async () => ({ pages: [] }),
}));
vi.mock('../../lib/api/blog', () => ({ getBlogIndex: async () => null }));
vi.mock('../../lib/api/shop', () => ({ getShopInfo: async () => ({ supportEmail: '', contactEmail: '', phone: '' }) }));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({ OrganizationJsonLd: () => null }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
// Spec 213 — a 404 asks the lazy URL redirect set first (`notFoundOrRedirect`), and the not-found
// page reads the request headers for its log; an anonymous request with no headers stamped gets
// the plain not-found without asking.
vi.mock('next/headers', () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ get: () => undefined }),
}));

const html = async (node: Promise<unknown>): Promise<string> => renderToString(<>{(await node) as never}</>);

describe('storefront category links on the tree\'s urlKey (feature 214)', () => {
  it('the home page\'s department tiles', async () => {
    const { default: HomePage } = await import('../../app/page');
    const out = await html(HomePage({}));
    expect(out).toContain('href="/c/laczniki"');
    expect(out).not.toContain('href="/c/fasteners"');
  });

  it('the 404 page\'s popular categories', async () => {
    const { default: NotFound } = await import('../../app/not-found');
    const out = await html(NotFound());
    expect(out).toContain('href="/c/laczniki"');
    expect(out).not.toContain('href="/c/fasteners"');
  });

  it('the sitemap: each language on its own effective key, every level of the tree', async () => {
    vi.stubEnv('NEXT_PUBLIC_SITE_URL', 'https://shop.example.com');
    const { default: sitemap } = await import('../../app/sitemap');
    const urls = (await sitemap()).map((entry) => entry.url.replace('https://shop.example.com', ''));
    expect(urls).toEqual(expect.arrayContaining(['/pl/c/laczniki', '/pl/c/laczniki-sruby', '/en/c/fasteners-en', '/en/c/fasteners-en-sruby']));
    expect(urls).not.toContain('/en/c/laczniki');
    expect(urls.filter((url) => /\/c\/(fasteners|bolts)$/.test(url))).toEqual([]);
  });

  it('the product page\'s breadcrumb links its primary category on categoryLogicalPath(urlKey)', () => {
    const source = readFileSync(resolve(import.meta.dirname, '../../app/(catalog)/p/[slug]/page.tsx'), 'utf8');
    expect(source).toMatch(/href: categoryLogicalPath\(primaryCategory\.urlKey\)/);
  });
});
