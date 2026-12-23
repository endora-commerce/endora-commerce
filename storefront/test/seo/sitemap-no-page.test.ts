import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CategoryNode } from '@endora-commerce/contracts';

/**
 * `specs/221-numbered-pagination/` T042, FR-027 — no sitemap entry carries `page`. Numbered pages
 * are a second path to the products, which stay in the sitemap themselves (spec 217 FR-018, ruling
 * OQ-8: entries are bare paths). An assertion, not a change: every source is given enough rows that
 * a paginating sitemap would have written a page 2.
 */

const ORIGIN = 'https://shop.example.com';

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL' },
    anonymousAccess: true,
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
  }),
}));

const tree: CategoryNode[] = Array.from({ length: 30 }, (_, i) => ({
  id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
  slug: `category-${i}`,
  urlKey: `kategoria-${i}`,
  name: `Category ${i}`,
  productCount: 500,
  sortOrder: i,
  children: [],
}));

vi.mock('../../lib/api/catalog', () => ({
  listProducts: async (query: { cursor?: string }) => {
    const n = query.cursor === undefined ? 0 : Number(query.cursor);
    const data = Array.from({ length: 100 }, (_, i) => ({ slug: `product-${n * 100 + i}` }));
    return { data, pagination: { cursor: n < 2 ? String(n + 1) : null, hasMore: n < 2, limit: 100 } };
  },
  getCategoryTree: async () => tree,
}));
vi.mock('../../lib/api/blog', () => ({
  getBlogIndex: async () => ({
    posts: Array.from({ length: 40 }, (_, i) => ({ slug: `post-${i}`, updatedAt: '2026-12-01T00:00:00.000Z' })),
    categories: [],
  }),
}));
vi.mock('../../lib/api/cms', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../lib/api/cms')>()),
  getCmsPageIndex: async () => null,
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));
vi.mock('../../lib/api/url-redirects', () => ({ getPublicRedirectMap: async () => null }));

describe('the sitemap lists no paginated address (FR-027)', () => {
  beforeEach(() => {
    process.env['NEXT_PUBLIC_SITE_URL'] = ORIGIN;
  });
  afterEach(() => {
    delete process.env['NEXT_PUBLIC_SITE_URL'];
  });

  it('every entry is a bare path: no page, no cursor', async () => {
    const { default: sitemap } = await import('../../app/sitemap');
    const urls = (await sitemap()).map((entry) => entry.url);
    expect(urls.some((url) => url.startsWith(`${ORIGIN}/c/`))).toBe(true);
    expect(urls.some((url) => url.startsWith(`${ORIGIN}/p/`))).toBe(true);
    for (const url of urls) {
      const parsed = new URL(url);
      expect(parsed.searchParams.has('page'), url).toBe(false);
      expect(parsed.searchParams.has('cursor'), url).toBe(false);
    }
  });
});
