import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToReadableStream } from 'react-dom/server.edge';
import type { ReactNode } from 'react';
import type { ProductSummary } from '@endora-commerce/contracts';

/**
 * Issue #3053 — the tiles of the built-in home page and of a blog article's related products show the
 * averages the catalogue's tiles show: one read for the page, none while *Product reviews* is off, and
 * the page is sent without waiting for it.
 */
const PRODUCTS = [
  { id: '00000000-0000-4000-8000-000000000001', slug: 'bolt', name: 'Bolt', sku: 'B-1', price: null },
  { id: '00000000-0000-4000-8000-000000000002', slug: 'nut', name: 'Nut', sku: 'N-1', price: null },
] as unknown as ProductSummary[];
const SUMMARIES = { [PRODUCTS[0]!.id]: { averageRating: 4.5, reviewCount: 3 } };
const POST = {
  kind: 'post',
  post: { id: '1', name: 'How to choose a bolt', slug: 'bolts', url: '/blog/bolts', publishedAt: null, metaDescription: null, content: null, author: null, tags: [], relatedPosts: [], relatedProductIds: PRODUCTS.map((product) => product.id), breadcrumb: [] },
};

let present = true;
let listed = PRODUCTS;
let summaries: () => Promise<typeof SUMMARIES>;
const asked: string[][] = [];

vi.mock('next/navigation', async (original) => ({
  ...(await original<object>()),
  usePathname: () => '/',
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => null }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'en-US' },
    locale: 'en-US',
    language: 'en-US',
    timeZone: 'Europe/Warsaw',
    modules: { isPresent: (id: string) => id !== 'product_reviews' || present, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/api/product-reviews', async (original) => ({
  ...(await original<object>()),
  getProductReviewsListing: async () => true,
  getProductReviewSummaries: async (ids: string[]) => {
    asked.push(ids);
    return await summaries();
  },
}));
vi.mock('../../lib/api/catalog', () => ({
  getCategoryTree: async () => [],
  listProducts: async () => ({ data: listed, pagination: { limit: 4, cursor: null, hasMore: false } }),
}));
vi.mock('../../lib/api/homepage', () => ({ getHomepageConfig: async () => ({ cmsPageSlug: null }) }));
vi.mock('../../lib/api/cms', () => ({ getCmsPageBySlug: async () => null }));
vi.mock('../../components/seo/OrganizationJsonLd', () => ({ OrganizationJsonLd: () => null }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));
vi.mock('../../lib/api/blog', async (original) => ({
  ...(await original<object>()),
  getBlogBySlug: async () => POST,
  getBlogRelatedProducts: async () => listed,
}));
vi.mock('../../app/blog/_components/BlogPostBody', () => ({ BlogPostBody: () => null }));
vi.mock('../../lib/i18n/page-languages', async (original) => ({ ...(await original<object>()), pageLanguagePaths: async () => ({}) }));
vi.mock('../../components/PageLanguagePathsMarker', () => ({ PageLanguagePathsMarker: () => null }));
vi.mock('../../lib/seo/page-origin', () => ({ pageOrigin: async () => new URL('https://shop.example.com/') }));

const { default: HomePage } = await import('../../app/page');
const { default: BlogPage } = await import('../../app/blog/[[...slug]]/page');

/** The page as the browser gets it: `first` is what is sent until the stream pauses, `whole` the full answer. */
async function open(page: ReactNode): Promise<{ first: string; whole: () => Promise<string> }> {
  const reader = (await renderToReadableStream(<>{page}</>)).getReader();
  const decoder = new TextDecoder();
  let html = '';
  const done = (async () => {
    for (let part = await reader.read(); !part.done; part = await reader.read()) html += decoder.decode(part.value, { stream: true });
  })();
  await new Promise((resolve) => setTimeout(resolve, 50));
  return { first: html, whole: () => done.then(() => html) };
}

beforeEach(() => {
  present = true;
  listed = PRODUCTS;
  summaries = async () => SUMMARIES;
  asked.length = 0;
});

describe.each([
  ['the built-in home page', async () => (await HomePage({})) as ReactNode],
  ['a blog article', async () => (await BlogPage({ params: Promise.resolve({ slug: ['bolts'] }), searchParams: Promise.resolve({}) })) as ReactNode],
])('%s', (_name, page) => {
  it('shows stars and the count of a rated product, from one read for all its tiles', async () => {
    const html = await (await open(await page())).whole();
    expect(asked).toEqual([PRODUCTS.map((product) => product.id)]);
    expect([...html.matchAll(/href="([^"]*#reviews)"/g)].map((link) => link[1])).toEqual(['/p/bolt#reviews']);
    expect(html).toContain('Rated 4.5 out of 5');
    expect(html).toContain('3 reviews');
  });

  it('is sent with its tiles before the averages are there', async () => {
    let answer: (value: typeof SUMMARIES) => void = () => {};
    summaries = () => new Promise((resolve) => (answer = resolve));
    const { first, whole } = await open(await page());
    expect(first).toContain('href="/p/bolt"');
    // The line is there from the start, so the price does not move when the average comes.
    expect(first.match(/data-tile-rating=""/g)).toHaveLength(2);
    expect(first).not.toContain('#reviews');
    answer(SUMMARIES);
    expect(await whole()).toContain('href="/p/bolt#reviews"');
  });

  it('is whole without the averages when they fail or never come', async () => {
    for (const read of [() => Promise.reject(new Error('down')), () => new Promise<never>(() => {})]) {
      summaries = read;
      const html = await (await open(await page())).whole();
      expect(html).toContain('href="/p/bolt"');
      expect(html).not.toContain('#reviews');
    }
  });

  it('asks nothing and holds no place while Product reviews is off, or without a product', async () => {
    present = false;
    expect(await (await open(await page())).whole()).not.toContain('data-tile-rating');
    present = true;
    listed = [];
    expect(await (await open(await page())).whole()).not.toContain('data-tile-rating');
    expect(asked).toEqual([]);
  });
});
