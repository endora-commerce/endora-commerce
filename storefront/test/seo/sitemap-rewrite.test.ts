import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { isProtectedPath, normalizeRequestPath } from '@endora-commerce/contracts/url-redirect-matcher';
import type { ChannelUrlLanguage } from '@endora-commerce/contracts';
import type { ChannelIdentityRead } from '../../lib/channel/channel-identity';

/**
 * The sitemap files at the host root (`specs/217-sitemap-index/` T054;
 * `contracts/storefront-sitemap-api.md` §5): a `beforeFiles` rewrite maps every valid file name to
 * `app/seo-sitemaps/[file]/route.ts`, and the middleware treats the names as files — no language
 * parsing, no language redirect — as it treats `/sitemap.xml`.
 */

const state: { identity: ChannelIdentityRead } = { identity: { kind: 'none' } };

vi.mock('../../lib/seo/crawler-policy', () => ({ readRobotsPolicy: vi.fn(async () => ({ kind: 'none' })) }));
vi.mock('../../lib/channel/channel-identity', () => ({ readChannelIdentity: vi.fn(async () => state.identity) }));
vi.mock('../../lib/blog/blog-routing', () => ({ readBlogRouting: vi.fn(async () => null), blogRouteDecision: vi.fn(() => null) }));
vi.mock('../../lib/redirects/redirect-map', () => ({ readRedirectMap: vi.fn(async () => null) }));
vi.mock('../../lib/api/backend-reachability', () => ({ backendReachability: vi.fn(async () => 'reachable') }));

const { middleware } = await import('../../middleware');
const { isDocumentPath } = await import('../../lib/seo/robots-directive');
const { RESERVED_TOP_LEVEL_SEGMENTS, LANGUAGE_NEUTRAL_SEGMENTS } = await import('../../app/reserved-segments');
const { default: nextConfig } = await import('../../next.config.js');
// @ts-expect-error -- Next's compiled copy ships no types; it is the matcher Next applies to `source`.
const { pathToRegexp } = (await import('next/dist/compiled/path-to-regexp')) as unknown as {
  pathToRegexp: (path: string, keys?: unknown[], options?: Record<string, unknown>) => RegExp;
};

const plEn: ChannelUrlLanguage[] = [
  { languageCode: 'pl-PL', prefix: 'pl', prefixed: true, isDefault: true },
  { languageCode: 'en-US', prefix: 'en', prefixed: true, isDefault: false },
];

beforeEach(() => {
  // Every language prefixed: a document without a prefix would be redirected to one.
  state.identity = {
    kind: 'value',
    value: { code: 'retail', anonymousAccess: true, prefixDefaultLanguage: true, urlLanguages: plEn, urlLanguageAliases: [], storefrontOrigin: null },
  };
});

type Rewrite = { source: string; destination: string };

async function beforeFiles(): Promise<Rewrite[]> {
  const rewrites = (await (nextConfig as { rewrites?: () => Promise<unknown> }).rewrites?.()) as
    | { beforeFiles?: Rewrite[] }
    | undefined;
  return rewrites?.beforeFiles ?? [];
}

describe('next.config.js — the beforeFiles rewrite', () => {
  it('maps every valid file name at the root to /seo-sitemaps/:file', async () => {
    const rules = await beforeFiles();
    const rule = rules.find((candidate) => candidate.destination === '/seo-sitemaps/:file');
    expect(rule).toBeDefined();
    const pattern = pathToRegexp(rule!.source, [], { strict: true, sensitive: false, delimiter: '/' });
    for (const path of ['/sitemap-products-3.xml', '/sitemap-pages.xml', '/sitemap-blog-1.xml', '/sitemap-categories-99999.xml']) {
      expect(pattern.test(path), path).toBe(true);
    }
    for (const path of ['/sitemap-x.html', '/a/sitemap-products-1.xml', '/sitemap.xml', '/sitemap-products-0.xml', '/sitemap-p.xml']) {
      expect(pattern.test(path), path).toBe(false);
    }
  });
});

describe('the middleware — sitemap files are files', () => {
  it.each(['/sitemap-products-3.xml', '/sitemap-pages.xml', '/seo-sitemaps/sitemap-products-3.xml'])(
    'isDocumentPath(%s) is false, as for /sitemap.xml',
    (path) => {
      expect(isDocumentPath(path)).toBe(false);
      expect(isDocumentPath('/sitemap.xml')).toBe(false);
    },
  );

  it.each(['/sitemap-x.html', '/a/sitemap-products-1.xml', '/sitemap-products-0.xml', '/seo-sitemaps', '/seo-sitemapsx/a'])(
    'isDocumentPath(%s) is unchanged: a document',
    (path) => {
      expect(isDocumentPath(path)).toBe(true);
    },
  );

  it.each(['/sitemap-products-3.xml', '/sitemap-pages.xml'])(
    'passes %s on with no language redirect and no language header',
    async (path) => {
      const response = await middleware(new NextRequest(`http://shop.test${path}`, { headers: { 'accept-language': 'en' } }));
      expect(response.headers.get('x-middleware-next')).toBe('1');
      expect(response.headers.has('location')).toBe(false);
      expect(response.headers.has('x-middleware-rewrite')).toBe(false);
      const overridden = (response.headers.get('x-middleware-override-headers') ?? '').split(',');
      expect(overridden).not.toContain('x-storefront-language');
      // The control: a document on this channel is redirected to its language prefix.
      const page = await middleware(new NextRequest('http://shop.test/catalog', { headers: { 'accept-language': 'en' } }));
      expect(page.headers.get('location')).toMatch(/\/(pl|en)\/catalog$/);
    },
  );
});

describe('the middleware — a language prefix before a sitemap address', () => {
  // Kept from before the index: a sitemap submitted under a language prefix keeps answering. It is
  // the same document — it names the files at the host root — and nothing links to the prefixed address.
  it('serves /en/sitemap.xml as /sitemap.xml', async () => {
    const response = await middleware(new NextRequest('http://shop.test/en/sitemap.xml'));
    expect(response.headers.get('x-middleware-rewrite')).toBe('http://shop.test/sitemap.xml');
    expect(response.headers.has('location')).toBe(false);
  });
});

describe('reserved segments and protected paths', () => {
  it('reserves sitemap.xml and seo-sitemaps as top-level segments, both language-neutral', () => {
    for (const segment of ['sitemap.xml', 'seo-sitemaps']) {
      expect(RESERVED_TOP_LEVEL_SEGMENTS).toContain(segment);
      expect(LANGUAGE_NEUTRAL_SEGMENTS).toContain(segment);
    }
  });

  it('no URL redirect rule may name a sitemap file or the internal route (spec 213 PROTECTED_PATHS)', () => {
    const protectedPath = (path: string) => isProtectedPath(normalizeRequestPath(path, { caseSensitive: false })!.folded);
    for (const path of ['/sitemap.xml', '/sitemap-products-3.xml', '/sitemap-pages.xml', '/seo-sitemaps/sitemap-products-1.xml']) {
      expect(protectedPath(path), path).toBe(true);
    }
    for (const path of ['/sitemap-x.html', '/a/sitemap-products-1.xml', '/sitemaps', '/p/sitemap-products-1.xml']) {
      expect(protectedPath(path), path).toBe(false);
    }
  });
});
