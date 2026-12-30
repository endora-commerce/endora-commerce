import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { StorefrontProductStock } from '@endora-commerce/contracts';

/** Issue #377 — the product page of a product sold in variants, as the server answers it for an address. */
let session: string | null = null;

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session, getAnonCartCookie: async () => null, setAnonCartCookie: async () => undefined }));
vi.mock('next/headers', () => ({ cookies: async () => ({ get: () => undefined }), headers: async () => new Headers() }));
class Redirected extends Error {}
vi.mock('next/navigation', () => ({
  usePathname: () => '/',
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  useSearchParams: () => new URLSearchParams(),
  redirect: (to: string) => {
    throw new Redirected(to);
  },
  permanentRedirect: () => undefined,
  notFound: () => undefined,
}));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { salesChannelCode: 'web' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
    storefrontOrigin: 'https://shop.example.com',
    urlState: { languages: [], aliases: [], current: 'en-US' },
  }),
}));
vi.mock('../../lib/api/catalog', async (original) => ({ ...(await original<object>()), getCategoryTree: async () => [] }));
let detail: Record<string, unknown>;
vi.mock('../../app/(catalog)/p/[slug]/resolution', () => ({
  productIdForKey: async () => 'p1',
  productById: async () => detail,
  alternateLanguages: () => null,
}));
vi.mock('../../lib/api/rfq', () => ({ getStorefrontQuoteRequestSettings: async () => ({ showAddToQuoteOnPdp: false }) }));
let stock: StorefrontProductStock | null;
vi.mock('../../lib/api/inventory', () => ({ getStorefrontProductStock: async () => stock }));
const asked: unknown[] = [];
vi.mock('../../lib/api/pricing', () => ({
  PRICING_UNAVAILABLE: 'x',
  getResolvedPrice: async (_id: string, { variantId }: { variantId: string }) => {
    asked.push(variantId);
    return { basePrice: { amount: '77.0000', currency: 'PLN' }, salePrice: null, displayMode: 'net_only' };
  },
}));
vi.mock('../../lib/api/cart', () => ({ addCartItem: async () => ({}) }));
vi.mock('../../lib/api/quick-order', () => ({ getOneClickEligibility: async () => (session ? { enabled: true } : null), placeOneClickOrder: async () => ({}) }));
vi.mock('../../components/Hook', () => ({ Hook: () => null }));

const { default: ProductPage } = await import('../../app/(catalog)/p/[slug]/page');

const variant = (colour: string, size: string, amount: string) => ({
  id: `${colour}-${size}`, sku: `TEE-${colour}-${size}`.toUpperCase(), variantAttributeValues: { colour, size }, values: { colour, size },
  stockLevel: null, offered: true, price: { amount, currency: 'PLN' },
});
const axis = (key: string, label: string, options: Record<string, string>) => ({
  key, label, valueType: 'select', options: Object.entries(options).map(([value, text]) => ({ value, label: text })),
});
const tee = (over: Record<string, unknown> = {}) => ({
  id: 'p1', slug: 'tee', name: 'Tee', sku: 'TEE', type: 'configurable', categories: [], assets: [], gallery: [], primaryAssetUrl: null,
  price: { amount: 50, currency: 'PLN' },
  resolvedPrice: { basePrice: { amount: '50.0000', currency: 'PLN' }, salePrice: null, displayMode: 'net_only' },
  variantAxes: [axis('colour', 'Colour', { red: 'Red', blue: 'Blue' }), axis('size', 'Size', { m: 'Medium', l: 'Large' })],
  variants: [variant('red', 'm', '50.0000'), variant('red', 'l', '80.0000'), variant('blue', 'l', '65.0000')],
  packagingUnits: [], minOrderQuantity: null, description: '', attributeValues: {}, links: null, paths: { canonical: '/p/tee' },
  seo: { metaTitle: 'Tee', metaDescription: '', openGraph: { title: 'Tee', description: '', imageUrl: null } },
  structuredDataJsonLd: { '@context': 'https://schema.org/', '@type': 'Product', name: 'Tee' },
  ...over,
});
const productStock = (soldOut: string[] | null): StorefrontProductStock => {
  const says = (isOutOfStock: boolean) =>
    ({ displayBand: isOutOfStock ? 'out_of_stock' : 'available', exactOnHand: null, isOutOfStock, showNotifyButton: isOutOfStock }) as const;
  return {
    productId: 'p1', manageStock: true, backorderEnabled: false, displayMode: 'available_or_not', ...says(false),
    ...(soldOut ? { variants: ['red-m', 'red-l', 'blue-l'].map((variantId) => ({ variantId, ...says(soldOut.includes(variantId)) })) } : {}),
  };
};
async function serve(query: Record<string, string> = {}): Promise<string> {
  const page = (await ProductPage({ params: Promise.resolve({ slug: 'tee' }), searchParams: Promise.resolve(query) })) as ReactNode;
  return renderToString(<>{page}</>).replaceAll('<!-- -->', '');
}
const checked = (html: string): string[] =>
  [...html.matchAll(/<input type="radio"[^>]*checked=""[^>]*>/g)].map(([tag]) => /value="([^"]*)"/.exec(tag)![1]!);
const chip = (html: string, label: string): string => html.split('<label').find((part) => part.includes(`>${label}</span>`))!.split('</label>')[0]!;

beforeEach(() => {
  detail = tee();
  stock = productStock(null);
  session = null;
  asked.length = 0;
});

describe('a product sold in variants', () => {
  it('asks for a choice before the way to buy, chooses nothing itself and shows the lowest price', async () => {
    const html = await serve();
    expect(checked(html)).toEqual([]);
    expect(html).toContain('Still to choose: Colour, Size');
    expect(html).toContain('from, depending on the variant');
    expect(html).toContain('50.00');
    expect(html).not.toContain('Add to cart');
    expect(html.indexOf('Still to choose')).toBeLessThan(html.indexOf('This product is sold in variants'));
    expect(asked).toEqual([]);
  });

  it('works as a form without JavaScript: to the product page itself, with a button', async () => {
    const html = await serve();
    const form = /<form[^>]*id="variants"[^>]*>/.exec(html)![0];
    expect(form).toContain('method="get"');
    expect(form).toContain('action="/p/tee#variants"');
    expect(html).toContain('Show selection');
    expect(html).toMatch(/<input type="radio"[^>]*name="opt\.colour"[^>]*value="red"/);
  });

  it('a choice in progress: the lowest price it leaves, and the options that do not go with it say so', async () => {
    const html = await serve({ 'opt.colour': 'blue' });
    expect(checked(html)).toEqual(['blue']);
    expect(html).toContain('65.00');
    expect(html).not.toContain('from, depending on the variant');
    expect(chip(html, 'Medium')).toContain('not available with your other choices');
    expect(chip(html, 'Large')).not.toContain('not available');
    expect(html).toContain('Still to choose: Size');
  });

  it('a new choice that does not go with an older one takes that back, and says so', async () => {
    const html = await serve({ 'opt.colour': 'blue', 'was.colour': 'red', 'opt.size': 'm', 'was.size': 'm' });
    expect(checked(html)).toEqual(['blue']);
    expect(html).toContain('Your choice “Size: Medium” was cleared');
  });

  it('a complete choice goes to the address of its variant', async () => {
    await expect(serve({ 'opt.colour': 'red', 'opt.size': 'l' })).rejects.toThrow(new Redirected('/p/tee?variant=TEE-RED-L'));
  });

  it('the address of a variant: its options, SKU and own price, and it can be bought', async () => {
    const html = await serve({ variant: 'TEE-RED-L' });
    expect(checked(html)).toEqual(['red', 'l']);
    expect(html).toContain('Chosen: Red · Large · SKU TEE-RED-L');
    expect(html).toContain('77.00');
    expect(html).toContain('Add to cart');
    expect(asked).toEqual(['red-l']);
  });

  it('says that the variant of an old link is gone', async () => {
    const html = await serve({ variant: 'GONE' });
    expect(html).toContain('The variant in this link is no longer available');
    expect(html).toContain('Still to choose: Colour, Size');
  });

  it('chooses the only variant for the buyer', async () => {
    detail = tee({ variants: [variant('red', 'm', '50.0000')], variantAxes: [axis('colour', 'Colour', { red: 'Red' }), axis('size', 'Size', { m: 'Medium' })] });
    const html = await serve();
    expect(html).toContain('Chosen: Red · Medium · SKU TEE-RED-M');
    expect(html).toContain('Add to cart');
    expect(html).not.toContain('type="radio"');
  });

  it('shows the stock of the variant, where each has its own', async () => {
    stock = productStock(['blue-l']);
    const open = await serve();
    expect(open).toContain('Availability depends on the variant');
    expect(chip(open, 'Blue')).toContain('Out of stock');
    expect(chip(open, 'Large')).not.toContain('Out of stock');
    const soldOut = await serve({ variant: 'TEE-BLUE-L' });
    expect(soldOut).toContain('Notify me');
    expect(soldOut).not.toContain('Add to cart');
    expect(await serve({ variant: 'TEE-RED-L' })).toContain('Add to cart');
  });

  it('offers one-click buying for a chosen variant only, with its unit, and not when it is sold out (#3810)', async () => {
    session = 'buyer';
    const unit = { id: '33333333-3333-4333-8333-333333333333', name: 'Box', baseQuantity: 6, position: 0, isDefault: true, minOrderUnits: null };
    detail = tee({ packagingUnits: [unit] });
    stock = productStock(['blue-l']);
    const button = 'Order with obligation to pay';
    for (const open of [{}, { 'opt.colour': 'red' }] as Array<Record<string, string>>) expect(await serve(open)).not.toContain(button);
    expect(await serve({ variant: 'TEE-BLUE-L' })).not.toContain(button);
    const chosen = await serve({ variant: 'TEE-RED-L' });
    const oneClick = chosen.split('<form').find((part) => part.includes(button))!;
    expect(oneClick).toContain('name="variantId" value="red-l"');
    expect(oneClick).toContain(`name="packagingUnitId" value="${unit.id}"`);
    expect(oneClick).toContain('name="quantity" value="1"');
  });

  it('shows no figure where prices are not shown', async () => {
    detail = tee({
      price: null,
      resolvedPrice: { basePrice: null, salePrice: null, displayMode: 'none' },
      variants: [variant('red', 'm', '50.0000'), variant('blue', 'l', '65.0000')].map((v) => ({ ...v, price: null })),
    });
    const html = await serve();
    expect(html).not.toContain('from, depending on the variant');
    expect(html).toContain('Still to choose: Colour, Size');
  });

  it('lists the variants where no axis tells them apart', async () => {
    detail = tee({ variantAxes: [] });
    const html = await serve();
    expect(html).toContain('href="/p/tee?variant=TEE-RED-M"');
    expect(html).not.toContain('Show selection');
    expect(html).not.toContain('colour');
    expect(html).not.toContain('Colour');
  });

  describe('its images', () => {
    const image = (id: string, labels: string[] = []) => ({ id, position: 0, labels, asset: { id, kind: 'image', url: `https://cdn.example.com/${id}.jpg` } });
    const shown = (html: string): string[] => [...html.matchAll(/data-gallery-slide="\d+"[^>]*>\s*<img[^>]*src="https:\/\/cdn\.example\.com\/(\w+)\.jpg"/g)].map(([, id]) => id!);
    const opening = (html: string): string => /data-active-src="https:\/\/cdn\.example\.com\/(\w+)\.jpg"/.exec(html)![1]!;
    beforeEach(() => {
      const own: Record<string, string[]> = { 'red-m': ['front', 'warm'], 'red-l': ['warm'], 'blue-l': [] };
      detail = tee({
        gallery: [image('size'), image('front', ['base_image']), image('warm')],
        variants: (tee().variants as Array<{ id: string }>).map((v) => ({ ...v, galleryItemIds: own[v.id] })),
      });
    });

    it('are all of the product before a choice, and for a variant without images of its own', async () => {
      for (const html of [await serve(), await serve({ variant: 'TEE-BLUE-L' }), await serve({ 'opt.colour': 'blue' })]) {
        expect(shown(html)).toEqual(['size', 'front', 'warm']);
        expect(opening(html)).toBe('front');
      }
    });

    it('are those of the variant, opening with the base image when it is one of them', async () => {
      const [medium, large] = [await serve({ variant: 'TEE-RED-M' }), await serve({ variant: 'TEE-RED-L' })];
      expect([shown(medium), opening(medium)]).toEqual([['front', 'warm'], 'front']);
      expect([shown(large), opening(large)]).toEqual([['warm'], 'warm']);
    });

    it('are those of the variants a choice in progress leaves', async () => {
      expect(shown(await serve({ 'opt.colour': 'red' }))).toEqual(['front', 'warm']);
    });
  });
});
