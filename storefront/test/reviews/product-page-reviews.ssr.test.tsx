import { PassThrough } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToPipeableStream } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { ProductReviewsPage } from '@endora-commerce/contracts';
import { reviewDisagreements } from '../conformance/reviews-agree';
import { NO_REVIEWS, review, reviewsPage } from './fixtures';

/**
 * `specs/215-product-reviews/` T069, T082 — the product page with its reviews, as served: they are
 * streamed, so the page itself never waits for them, and one `Product` states their rating.
 */
let present = true;
let locale = 'en-US';
let answer: (path: string) => unknown;
const reads: string[] = [];
vi.mock('../../lib/session', () => ({ getSessionCookie: async () => null, getAnonCartCookie: async () => null, setAnonCartCookie: async () => undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }) }));
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: () => undefined,
  permanentRedirect: () => undefined,
  notFound: () => undefined,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { salesChannelCode: 'web' },
    modules: { isPresent: (id: string) => id === 'product_reviews' && present, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/api/client', async (original) => ({
  ...(await original<typeof import('../../lib/api/client')>()),
  apiGetForViewer: async (path: string) => {
    reads.push(path);
    return { data: await answer(path) };
  },
}));
vi.mock('../../app/(catalog)/p/[slug]/resolution', () => ({
  productIdForKey: async () => 'p1',
  productById: async () => ({
    id: 'p1', slug: 'bolt', name: 'Bolt', sku: 'BOLT-1', type: 'simple', categories: [], variants: [], assets: [], gallery: null,
    primaryAssetUrl: null, price: { amount: 10, currency: 'PLN' }, resolvedPrice: null, packagingUnits: [], minOrderQuantity: null,
    description: null, attributeValues: {}, links: null, paths: { canonical: '/p/bolt' },
    structuredDataJsonLd: { '@context': 'https://schema.org', '@type': 'Product', name: 'Bolt' },
  }),
  alternateLanguages: () => null,
}));
vi.mock('../../lib/api/rfq', () => ({ getStorefrontQuoteRequestSettings: async () => ({ showAddToQuoteOnPdp: false }) }));
vi.mock('../../lib/api/inventory', () => ({ getStorefrontProductStock: async () => null }));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'x', getResolvedPrice: async () => 'x' }));
vi.mock('../../lib/api/cart', () => ({ addCartItem: async () => ({}) }));
vi.mock('../../lib/api/quick-order', () => ({ getOneClickEligibility: async () => null, placeOneClickOrder: async () => ({}) }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));

const { default: ProductPage } = await import('../../app/(catalog)/p/[slug]/page');

/** The HTML sent before anything still loading, or the whole of it. */
async function serve(when: 'shell' | 'whole', searchParams: Record<string, string> = {}): Promise<string> {
  const page = (await ProductPage({ params: Promise.resolve({ slug: 'bolt' }), searchParams: Promise.resolve(searchParams) })) as ReactNode;
  return await new Promise((resolve, reject) => {
    let html = '';
    const out = new PassThrough();
    out.on('data', (chunk: Buffer) => (html += chunk.toString()));
    const send = (): void => {
      stream.pipe(out);
      setTimeout(() => resolve(html.replaceAll('<!-- -->', '')), 0);
    };
    const stream = renderToPipeableStream(<>{page}</>, {
      ...(when === 'shell' ? { onShellReady: send } : { onAllReady: send }),
      onError: reject,
    });
  });
}
const products = (html: string): Array<Record<string, any>> =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
    .map((match) => JSON.parse(match[1]!) as Record<string, any>)
    .filter((data) => data['@type'] === 'Product');

beforeEach(() => {
  present = true;
  locale = 'en-US';
  reads.length = 0;
  answer = () => reviewsPage() satisfies ProductReviewsPage;
});

describe('the product page', () => {
  it('serves the summary, the reviews and one Product that states the same count', async () => {
    const html = await serve('whole');
    expect(html).toContain('href="#reviews"');
    expect(html).toContain('id="reviews"');
    expect(html).toContain('27 reviews');
    expect(products(html)).toEqual([expect.objectContaining({ name: 'Bolt', aggregateRating: expect.objectContaining({ ratingCount: 27, ratingValue: 4.3 }) })]);
  });

  it('offers a visitor who is not signed in the way to the form', async () => {
    expect(await serve('whole')).toContain('/login?next=');
  });

  it('?reviewsPage=2 serves page 2 and lists its reviews in the structured data', async () => {
    answer = (path) => reviewsPage(path.endsWith('page=2') ? { page: 2, reviews: [review({ displayName: 'Second' })] } : {});
    const html = await serve('whole', { reviewsPage: '2' });
    expect(html).toContain('Page 2 of 3');
    expect(products(html)[0]!['review'].map((entry: any) => entry.author.name)).toEqual(['Second']);
  });

  describe('the judgement of the conformance suite (SC-003)', () => {
    const three = (): Partial<ProductReviewsPage> => ({
      reviews: [review({ displayName: 'Anna K.' }), review({ displayName: null }), review({ displayName: 'Jan "N."', title: null, body: 'A & B <c>' })],
    });

    it('finds nothing on the page as served, on any page of reviews and in both languages', async () => {
      answer = (path) => reviewsPage(path.endsWith('page=2') ? { ...three(), page: 2 } : three());
      expect(reviewDisagreements(await serve('whole'), 'en-US')).toEqual([]);
      expect(reviewDisagreements(await serve('whole', { reviewsPage: '2' }), 'en-US')).toEqual([]);
      locale = 'pl-PL';
      expect(reviewDisagreements(await serve('whole'), 'pl-PL')).toEqual([]);
    });

    it.each<[string, (html: string) => string, RegExp]>([
      ['another count in the structured data', (html) => html.replace('"ratingCount":27', '"ratingCount":26'), /counts 26/],
      ['another average in the structured data', (html) => html.replace('"ratingValue":4.3', '"ratingValue":4.9'), /states 4\.9/],
      ['a review missing from the list', (html) => html.replace(/(id="reviews"[\s\S]*?)<article[\s\S]*?<\/article>/, '$1'), /lists 1 named reviews and the structured data 2/],
      ['a review that says something else', (html) => html.replace('"name":"Anna K."', '"name":"Someone"'), /says “Someone”/],
      ['more reviews listed than stated', (html) => html.replaceAll('27 reviews', '1 review').replace('"ratingCount":27', '"ratingCount":1'), /lists 3 reviews and states 1/],
      ['no list', (html) => html.replace(/<ul class="[^"]*gap-5[\s\S]*?<\/ul>/, ''), /lists no review/],
      ['no section', (html) => html.replace('id="reviews"', 'id="other"'), /no reviews section/],
      ['no rating beside the number', (html) => html.replace('href="#reviews"', 'href="#other"'), /no rating beside/],
      ['no rating in the structured data', (html) => html.replace('"aggregateRating"', '"other"'), /states no rating/],
    ])('refuses %s', async (_, broken, sentence) => {
      answer = () => reviewsPage(three());
      const html = await serve('whole');
      expect(broken(html)).not.toBe(html);
      expect(reviewDisagreements(broken(html), 'en-US').join('\n')).toMatch(sentence);
    });
  });

  it('never waits for the reviews: everything else is sent while their read still runs', async () => {
    answer = () => new Promise(() => {});
    const started = performance.now();
    const html = await serve('shell');
    // Well before the read's own time limit, which would end the wait as well.
    expect(performance.now() - started).toBeLessThan(1_500);
    expect(html).toContain('Bolt</h1>');
    expect(html).toContain('BOLT-1');
    // The place of the stars and count is there from the start, so nothing under it moves.
    expect(html).toContain('data-reviews-summary');
    expect(html).not.toContain('id="reviews"');
  });

  it('a failed read costs the section only; the Product is stated without a rating', async () => {
    answer = () => {
      throw new Error('down');
    };
    const html = await serve('whole');
    expect(html).toContain('Bolt</h1>');
    expect(html).not.toContain('id="reviews"');
    expect(products(html)).toEqual([expect.not.objectContaining({ aggregateRating: expect.anything() })]);
  });

  it('states no rating for a product without reviews', async () => {
    answer = () => reviewsPage(NO_REVIEWS);
    const html = await serve('whole');
    expect(html).toContain('id="reviews"');
    expect(html).not.toContain('href="#reviews"');
    expect(products(html)).toEqual([expect.not.objectContaining({ aggregateRating: expect.anything() })]);
  });

  it('with the module off it asks nothing and shows nothing of it', async () => {
    present = false;
    const html = await serve('shell');
    expect(reads).toEqual([]);
    expect(html).not.toMatch(/review/i);
    // Issue #3213 — the page's own absolute address is stated beside the backend's object.
    expect(products(html)).toEqual([
      { '@context': 'https://schema.org', '@type': 'Product', name: 'Bolt', url: expect.stringMatching(/^https?:\/\/[^/]+\/p\/bolt$/) },
    ]);
  });
});
