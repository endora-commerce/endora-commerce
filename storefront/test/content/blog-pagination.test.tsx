import { renderToString } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { BlogIndexResponse, BlogPostCard } from '@endora-commerce/contracts';
import { BlogIndexPage } from '../../app/blog/_components/BlogIndexPage';

/**
 * Feature 171 (US2, FR-014, T034) — the blog index is paged by the channel's
 * posts-per-page: its own pagination links, and a page past the last is a 404 on the
 * index, a category and a tag alike.
 */

const CARD: BlogPostCard = {
  id: '11111111-2222-4333-8444-555555555555',
  slug: 'porady',
  name: 'Porady',
  publishedAt: null,
  excerpt: null,
  mainImageUrl: null,
  primaryCategorySlug: null,
  url: '/aktualnosci/porady',
};

function index(page: number, totalPages: number): BlogIndexResponse {
  return {
    urlPrefix: 'aktualnosci',
    url: '/aktualnosci',
    latestPosts: [CARD],
    posts: { data: [CARD], pagination: { page, perPage: 1, totalItems: totalPages, totalPages } },
    topLevelCategories: [],
  };
}

describe('the blog index pages (feature 171)', () => {
  it('links the other pages of the index under its own address', () => {
    const html = renderToString(<BlogIndexPage timeZone="Europe/Warsaw" payload={index(2, 3)} locale="pl-PL" />);
    // Page 1 has one address, without the parameter, for its number and for "Previous".
    expect(html.match(/href="\/aktualnosci"/g)).toHaveLength(2);
    expect(html).not.toContain('page=1"');
    expect(html).toContain('href="/aktualnosci?page=3"');
  });
});

const notFound = vi.fn(() => {
  throw new Error('NEXT_NOT_FOUND');
});
const permanentRedirect = vi.fn((target: string) => {
  throw new Error(`308 ${target}`);
});
const POST = { kind: 'post', post: { id: CARD.id, name: 'Porady', slug: 'porady', url: '/pl/aktualnosci/porady', relatedProductIds: [] } };

describe('a page past the last is a 404 (feature 171)', () => {
  vi.doMock('next/navigation', () => ({ notFound, permanentRedirect, redirect: vi.fn() }));
  // Spec 213 — a 404 asks the lazy URL redirect set first; an anonymous request does not ask.
  vi.doMock('next/headers', () => ({
    headers: async () => new Headers(),
    cookies: async () => ({ get: () => undefined }),
  }));
  const reportNotFound = vi.fn();
  vi.doMock('../../lib/redirects/telemetry', () => ({ reportNotFound }));
  vi.doMock('../../lib/server-context', () => ({
    getServerContext: async () => ({ ctx: { locale: 'pl-PL' }, locale: 'pl-PL', modules: { isPresent: () => false } }),
  }));
  vi.doMock('../../lib/api/blog', () => ({
    getBlogIndex: async (_ctx: unknown, page?: number) => index(page ?? 1, 2),
    getBlogBySlug: async (slug: string, _ctx: unknown, page?: number) => slug === 'brak' ? null : slug === 'wpis' ? POST : ({
      kind: 'category',
      category: {
        id: '33333333-2222-4333-8444-555555555555',
        name: 'Nowości',
        slug: 'nowosci',
        mainImageUrl: null,
        description: null,
        metaTitle: null,
        metaDescription: null,
        metaKeywords: null,
        childCategories: [],
        breadcrumb: [],
        url: '/aktualnosci/nowosci',
      },
      posts: { data: [], pagination: { page: page ?? 1, perPage: 1, totalItems: 2, totalPages: 2 } },
    }),
    getBlogTagByCode: async (_code: string, _ctx: unknown, page?: number) => ({
      tag: { id: '55555555-2222-4333-8444-555555555555', code: 'diy', name: 'DIY', description: null, url: '/aktualnosci/tag/diy' },
      posts: { data: [], pagination: { page: page ?? 1, perPage: 1, totalItems: 2, totalPages: 2 } },
      breadcrumb: [],
    }),
    getBlogRelatedProducts: async () => [],
  }));

  async function render(slug: string[] | undefined, page: string | string[], rest: Record<string, string> = {}): Promise<unknown> {
    const { default: Page } = await import('../../app/blog/[[...slug]]/page');
    return Page({ params: Promise.resolve(slug ? { slug } : {}), searchParams: Promise.resolve({ ...rest, page }) });
  }

  it('renders page 2 of 2 and refuses page 3 on the index, a category and a tag', async () => {
    await expect(render(undefined, '2')).resolves.toBeTruthy();
    for (const slug of [undefined, ['nowosci'], ['tag', 'diy']]) {
      notFound.mockClear();
      await expect(render(slug, '3')).rejects.toThrow('NEXT_NOT_FOUND');
      expect(notFound).toHaveBeenCalled();
    }
    // Issue #3262 — the not-found log keeps no query: it would list pages that exist.
    expect(reportNotFound).not.toHaveBeenCalled();
  });

  it('reports a slug that names nothing, whatever the page number', async () => {
    reportNotFound.mockClear();
    await expect(render(['brak'], '3')).rejects.toThrow('NEXT_NOT_FOUND');
    expect(reportNotFound).toHaveBeenCalledTimes(1);
  });

  /** Issue #3067 — `page` is read by the rules of the category pages (`readListingPageParam`). */
  const LISTS = [
    ['the index', undefined, '/aktualnosci'],
    ['a category', ['nowosci'], '/aktualnosci/nowosci'],
    ['a tag', ['tag', 'diy'], '/aktualnosci/tag/diy'],
  ] as const;

  it.each(LISTS)('%s: a respelt page is one permanent redirect to its address, the rest of the query kept', async (_name, slug, address) => {
    const at = (page: string, rest?: Record<string, string>) => render(slug as string[] | undefined, page, rest);
    await expect(at('1')).rejects.toThrow(`308 ${address}`);
    expect(permanentRedirect).toHaveBeenLastCalledWith(address);
    await expect(at('')).rejects.toThrow(`308 ${address}`);
    await expect(at('002')).rejects.toThrow(`308 ${address}?page=2`);
    await expect(at('01', { utm_source: 'x' })).rejects.toThrow(`308 ${address}?utm_source=x`);
  });

  it.each(LISTS)('%s: a malformed page is a 404, and is not reported as a missing address', async (_name, slug) => {
    reportNotFound.mockClear();
    for (const page of ['x', '7abc', '0', '-1', '1.5', ['1', '2']]) {
      await expect(render(slug as string[] | undefined, page), String(page)).rejects.toThrow('NEXT_NOT_FOUND');
    }
    expect(reportNotFound).not.toHaveBeenCalled();
  });

  it('a slug that names nothing is a 404 also with page 1, not a redirect to a 404', async () => {
    await expect(render(['brak'], '1')).rejects.toThrow('NEXT_NOT_FOUND');
  });

  it('a post is no list: its page renders whatever `page` says', async () => {
    for (const page of ['1', 'x', '3']) await expect(render(['wpis'], page), page).resolves.toBeTruthy();
  });
});
