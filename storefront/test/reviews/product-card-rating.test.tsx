import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactNode } from 'react';
import type { ProductSummary } from '@endora-commerce/contracts';
import { ProductGrid } from '../../components/ProductGrid';
import { moduleActionPresence } from '../../lib/module-action-presence';

/** `specs/215-product-reviews/` T070 — averages in product lists (FR-037). */
vi.mock('next/navigation', () => ({
  usePathname: () => '/catalog',
  useRouter: () => ({ refresh: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(),
}));
const PRODUCTS = [
  { id: '00000000-0000-4000-8000-000000000001', slug: 'bolt', name: 'Bolt', sku: 'B-1', price: null },
  { id: '00000000-0000-4000-8000-000000000002', slug: 'nut', name: 'Nut', sku: 'N-1', price: null },
] as unknown as ProductSummary[];
const RATINGS = { [PRODUCTS[0]!.id]: { averageRating: 4.5, reviewCount: 3 } };

let present = true;
const asked: string[][] = [];
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', ctx: {}, modules: { isPresent: () => present, presentIds: [], absentIds: [] } }),
}));
vi.mock('../../lib/api/catalog', async (original) => ({
  ...(await original<object>()),
  listProducts: async () => ({ data: PRODUCTS, pagination: { hasMore: false, cursor: null }, capabilities: {} }),
  getFilters: async () => ({ data: [], attributes: [], categories: [] }),
}));
vi.mock('../../components/FilterPanel', () => ({ FilterPanel: () => null }));
vi.mock('../../lib/reviews/product-reviews-read', () => ({
  readProductRatings: async (ids: string[]) => {
    asked.push(ids);
    return RATINGS;
  },
}));
const { default: CatalogPage } = await import('../../app/(catalog)/catalog/page');

const presence = moduleActionPresence({ isPresent: () => true });
const text = (node: ReactNode): string => renderToString(<>{node}</>).replaceAll('<!-- -->', '');

beforeEach(() => {
  present = true;
  asked.length = 0;
});

describe.each(['grid', 'list'] as const)('a product list (%s)', (view) => {
  it('shows stars and the count as one link to the reviews, only for a rated product', () => {
    const html = text(<ProductGrid products={PRODUCTS} locale="en-US" view={view} salesChannelCode={undefined} presence={presence} ratings={RATINGS} />);
    const links = [...html.matchAll(/<a [^>]*href="([^"]*#reviews)"[^>]*>(.*?)<\/a>/gs)];
    expect(links.map((link) => link[1])).toEqual(['/p/bolt#reviews']);
    expect(links[0]![2]).toContain('Rated 4.5 out of 5');
    expect(links[0]![2]).toContain('3 reviews');
  });

  it('shows nothing without ratings', () => {
    const html = text(<ProductGrid products={PRODUCTS} locale="en-US" view={view} salesChannelCode={undefined} presence={presence} />);
    expect(html).not.toContain('Rated');
    expect(html).not.toContain('#reviews');
  });
});

describe('the catalogue page', () => {
  it('asks once for the averages of the products it lists and hands them to the cards', async () => {
    const html = text((await CatalogPage({ searchParams: Promise.resolve({}) })) as ReactNode);
    expect(asked).toEqual([PRODUCTS.map((product) => product.id)]);
    expect(html).toContain('href="/p/bolt#reviews"');
  });
});
