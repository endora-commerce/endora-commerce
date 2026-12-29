import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { StorefrontProductStock } from '@endora-commerce/contracts';

/**
 * Issue #3213 — what the product page states about itself:
 *
 * - its `Product` structured data names no empty value (`"description": ""`), and names the page's
 *   own absolute address and an image a crawler can fetch (issue #3209's rule), where it has them;
 * - its breadcrumb walks the whole category tree down to the product's category, so a product in
 *   *Bolts* shows *Fasteners*, the category above it.
 *
 * Issue #3572 — its offer states the availability the page shows, and none where the page shows none.
 */

const SVG = 'data:image/svg+xml,%3Csvg%2F%3E';
const PARENT = '00000000-0000-4000-8000-0000000000a1';
const CHILD = '00000000-0000-4000-8000-0000000000a2';

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => null, getAnonCartCookie: async () => null, setAnonCartCookie: async () => undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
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
    locale: 'en-US',
    ctx: { salesChannelCode: 'web' },
    modules: { isPresent: () => false, presentIds: [], absentIds: [] },
    storefrontOrigin: 'https://shop.example.com',
  }),
}));
let tree: unknown[] = [];
vi.mock('../../lib/api/catalog', async (original) => ({
  ...(await original<object>()),
  getCategoryTree: async () => tree,
}));
let detail: Record<string, unknown>;
vi.mock('../../app/(catalog)/p/[slug]/resolution', () => ({
  productIdForKey: async () => 'p1',
  productById: async () => detail,
  alternateLanguages: () => null,
}));
vi.mock('../../lib/api/rfq', () => ({ getStorefrontQuoteRequestSettings: async () => ({ showAddToQuoteOnPdp: false }) }));
let stock: StorefrontProductStock | null = null;
vi.mock('../../lib/api/inventory', () => ({ getStorefrontProductStock: async () => stock }));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'x', getResolvedPrice: async () => 'x' }));
vi.mock('../../lib/api/cart', () => ({ addCartItem: async () => ({}) }));
vi.mock('../../lib/api/quick-order', () => ({ getOneClickEligibility: async () => null, placeOneClickOrder: async () => ({}) }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));

const { default: ProductPage } = await import('../../app/(catalog)/p/[slug]/page');

function product(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'p1', slug: 'bolt', name: 'Bolt M8', sku: 'BOLT-1', type: 'simple', categories: [], variants: [], assets: [], gallery: [],
    primaryAssetUrl: SVG, price: { amount: 10, currency: 'PLN' }, resolvedPrice: null, packagingUnits: [], minOrderQuantity: null,
    description: '', attributeValues: {}, links: null, paths: { canonical: '/en/p/bolt' },
    seo: { metaTitle: 'Bolt M8', metaDescription: '', openGraph: { title: 'Bolt M8', description: '', imageUrl: SVG } },
    structuredDataJsonLd: { '@context': 'https://schema.org/', '@type': 'Product', name: 'Bolt M8', sku: 'BOLT-1', description: '' },
    ...over,
  };
}

async function serve(query: Record<string, string> = {}): Promise<string> {
  const page = (await ProductPage({ params: Promise.resolve({ slug: 'bolt' }), searchParams: Promise.resolve(query) })) as ReactNode;
  return renderToString(<>{page}</>).replaceAll('<!-- -->', '');
}

const productData = (html: string): Record<string, unknown> =>
  [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)]
    .map((match) => JSON.parse(match[1]!) as Record<string, unknown>)
    .find((data) => data['@type'] === 'Product')!;

describe('the product page structured data', () => {
  it('names no empty description, and names the page address and a fetchable image', async () => {
    detail = product({
      gallery: [
        { id: 'g1', position: 0, labels: ['base_image'], asset: { id: 'a1', kind: 'image', url: SVG } },
        { id: 'g2', position: 1, labels: [], asset: { id: 'a2', kind: 'image', url: 'https://cdn.example.com/2.jpg' } },
      ],
    });
    const data = productData(await serve());
    expect(data).not.toHaveProperty('description');
    expect(data['url']).toBe('https://shop.example.com/en/p/bolt');
    expect(data['image']).toEqual(['https://cdn.example.com/2.jpg']);
    expect(data['name']).toBe('Bolt M8');
  });

  it('names no image when none can be fetched', async () => {
    detail = product();
    expect(productData(await serve())).not.toHaveProperty('image');
  });

  it('keeps a description that has text', async () => {
    detail = product({
      structuredDataJsonLd: { '@context': 'https://schema.org/', '@type': 'Product', name: 'Bolt M8', description: 'Zinc plated' },
    });
    expect(productData(await serve())['description']).toBe('Zinc plated');
  });
});

describe('the availability of the offer (issue #3572)', () => {
  const offer = { '@type': 'Offer', price: 10, priceCurrency: 'PLN' };
  const withOffer = () =>
    product({ structuredDataJsonLd: { '@context': 'https://schema.org/', '@type': 'Product', name: 'Bolt M8', offers: offer } });
  const answer = (over: Partial<StorefrontProductStock>): StorefrontProductStock => ({
    productId: 'p1', manageStock: true, backorderEnabled: false, displayMode: 'available_or_not', displayBand: 'available',
    exactOnHand: null, isOutOfStock: false, showNotifyButton: false, ...over,
  });

  it.each([
    ['in stock', answer({}), 'InStock', 'In stock'],
    ['out of stock', answer({ displayBand: 'out_of_stock', isOutOfStock: true, showNotifyButton: true }), 'OutOfStock', 'Out of stock'],
    ['sold below stock', answer({ displayBand: 'out_of_stock', isOutOfStock: true, backorderEnabled: true }), 'BackOrder', 'Out of stock'],
    ['stock not tracked', answer({ manageStock: false }), 'InStock', 'In stock'],
  ])('%s: the offer says what the page says', async (_label, given, availability, shown) => {
    stock = given;
    detail = withOffer();
    const html = await serve();
    expect(html).toContain(`>${shown}</span>`);
    expect(productData(html)['offers']).toEqual({ ...offer, availability: `https://schema.org/${availability}` });
  });

  it('a chosen variant with its own stock: the offer says that of the variant (issue #377)', async () => {
    const own = (variantId: string, isOutOfStock: boolean) =>
      ({ variantId, displayBand: isOutOfStock ? 'out_of_stock' : 'available', exactOnHand: null, isOutOfStock, showNotifyButton: isOutOfStock }) as const;
    stock = answer({ variants: [own('v1', false), own('v2', true)] });
    detail = {
      ...withOffer(), type: 'configurable',
      variants: ['v1', 'v2'].map((id) => ({ id, sku: id.toUpperCase(), variantAttributeValues: {}, stockLevel: null, offered: true, price: null })),
    };
    const availability = async (variant: string) => (productData(await serve({ variant }))['offers'] as { availability: string }).availability;
    expect(await availability('V1')).toBe('https://schema.org/InStock');
    expect(await availability('V2')).toBe('https://schema.org/OutOfStock');
  });

  it('no stock on the page, as with the module inventory switched off: no availability', async () => {
    stock = null;
    detail = withOffer();
    expect(productData(await serve())['offers']).toEqual(offer);
  });

  it('no offer where the page shows no price: none is made up for the stock', async () => {
    stock = answer({});
    detail = product();
    expect(productData(await serve())).not.toHaveProperty('offers');
    stock = null;
  });
});

describe('the product page breadcrumb', () => {
  it('names every category above the product’s own', async () => {
    tree = [
      {
        id: PARENT, name: 'Fasteners', slug: 'fasteners', urlKey: 'fasteners', sortOrder: 0, productCount: 1,
        children: [{ id: CHILD, name: 'Bolts', slug: 'bolts', urlKey: 'bolts', sortOrder: 0, productCount: 1, children: [] }],
      },
    ];
    detail = product({ categories: [{ id: CHILD, name: 'Bolts', slug: 'bolts', urlKey: 'bolts' }] });
    const html = await serve();
    const trail = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    expect(trail).toMatch(/Fasteners[\s\S]*Bolts[\s\S]*Bolt M8/);
    expect(trail).toContain('href="/c/fasteners"');
  });

  it('keeps the product’s category alone when the tree cannot be read', async () => {
    tree = [];
    detail = product({ categories: [{ id: CHILD, name: 'Bolts', slug: 'bolts', urlKey: 'bolts' }] });
    const html = await serve();
    const trail = html.slice(html.indexOf('<nav'), html.indexOf('</nav>'));
    expect(trail).toMatch(/Bolts[\s\S]*Bolt M8/);
    expect(trail).not.toContain('Fasteners');
  });
});
