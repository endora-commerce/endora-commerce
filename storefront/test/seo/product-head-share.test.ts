import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The product page's head:
 *
 * - issue #3209 — `og:image` is an image a link preview can fetch, never a `data:` URI: the next
 *   product image is taken, and with none there is no image tag;
 * - issue #3213 — `og:url` is the page's own address, as on a CMS page and a filter landing page;
 * - issue #377 — the address of a choice of variant in progress is not indexed;
 * - issue #3208 — a product left with one language names no alternates, as its sitemap entry.
 */

const SVG = 'data:image/svg+xml,%3Csvg%2F%3E';

vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    ctx: { locale: 'pl-PL' },
    anonymousAccess: true,
    locale: 'pl-PL',
    modules: { isPresent: () => false, presentIds: [], absentIds: [] },
    urlState: { languages: [], aliases: [], current: 'pl-PL' },
  }),
}));

let directives: unknown = null;
vi.mock('../../lib/api/seo-directives', () => ({ getPageDirectives: async () => directives }));

type Detail = Record<string, unknown>;
let detail: Detail;
vi.mock('../../lib/api/catalog', async (original) => ({
  ...(await original<object>()),
  resolveProductKey: async () => ({ kind: 'product', productId: 'p1' }),
  getProductBySlug: async () => detail,
}));

const { generateMetadata } = await import('../../app/(catalog)/p/[slug]/page');
const head = async (query: Record<string, string> = {}) =>
  await generateMetadata({ params: Promise.resolve({ slug: 'wiertarka' }), searchParams: Promise.resolve(query) } as never);

function product(over: Detail = {}): Detail {
  return {
    variants: [],
    assets: [],
    gallery: [],
    primaryAssetUrl: SVG,
    paths: {
      canonical: '/pl/p/wiertarka',
      alternates: [
        { languageCode: 'pl-PL', path: '/pl/p/wiertarka' },
        { languageCode: 'en-US', path: '/en/p/drill' },
      ],
      xDefault: '/p/wiertarka',
    },
    seo: { metaTitle: 'Wiertarka', metaDescription: 'Opis', openGraph: { title: 'Wiertarka', description: 'Opis', imageUrl: SVG } },
    ...over,
  };
}

beforeEach(() => {
  directives = null;
  detail = product();
});

describe('the product head — og:image (issue #3209)', () => {
  it('names the next product image when the derived one is a data: URI', async () => {
    detail = product({
      gallery: [
        { id: 'g1', position: 0, labels: ['base_image'], asset: { id: 'a1', kind: 'image', url: SVG } },
        { id: 'g2', position: 1, labels: [], asset: { id: 'a2', kind: 'image', url: 'https://cdn.example.com/2.jpg' } },
      ],
    });
    expect((await head()).openGraph?.images).toEqual(['https://cdn.example.com/2.jpg']);
  });

  it('names no image when none qualifies', async () => {
    const og = (await head()).openGraph ?? {};
    expect(og).not.toHaveProperty('images');
  });
});

describe('the product head — og:url (issue #3213)', () => {
  it('is the product page’s own address', async () => {
    expect((await head()).openGraph).toMatchObject({ url: '/pl/p/wiertarka' });
  });
});

describe('the product head — alternates (issue #3208)', () => {
  it('names both languages and x-default for a product in two', async () => {
    expect((await head()).alternates).toEqual({
      canonical: '/pl/p/wiertarka',
      languages: { 'pl-PL': '/pl/p/wiertarka', 'en-US': '/en/p/drill', 'x-default': '/p/wiertarka' },
    });
  });

  it('names none once its English version is kept out (a canonical pointing elsewhere)', async () => {
    directives = { robots: null, canonicalPath: null, excludedLanguages: ['en-US'], defaultLanguage: 'pl-PL' };
    expect((await head()).alternates).toEqual({ canonical: '/pl/p/wiertarka' });
  });
});

describe('the product head — a choice of variant in progress (issue #377)', () => {
  it('is no page for a search engine, and its canonical is the product', async () => {
    expect(await head({ 'opt.colour': 'red' })).toMatchObject({
      robots: { index: false, follow: true },
      alternates: { canonical: '/pl/p/wiertarka' },
    });
    expect((await head({ variant: 'ANY' })).robots).toBeUndefined();
  });
});

describe('the product head — the address of a variant (issue #377)', () => {
  const image = (id: string, labels: string[] = []) => ({ id, position: 0, labels, asset: { id, kind: 'image', url: `https://cdn.example.com/${id}.jpg` } });
  it('shares the image chosen for the variant, else the image of the product', async () => {
    detail = product({
      gallery: [image('front', ['base_image']), image('warm')],
      variants: [
        { id: 'r', sku: 'RED', galleryItemIds: ['warm'] },
        { id: 'b', sku: 'BLUE', galleryItemIds: [] },
      ],
    });
    const shared = async (query: Record<string, string>) => (await head(query)).openGraph?.images;
    expect(await shared({ variant: 'RED' })).toEqual(['https://cdn.example.com/warm.jpg']);
    expect(await shared({ variant: 'BLUE' })).toEqual(await shared({}));
    expect(await shared({})).toEqual(['https://cdn.example.com/front.jpg']);
  });
});
