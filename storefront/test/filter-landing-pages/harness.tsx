import type { UrlLanguageState } from '../../lib/i18n/locale-path';
import { vi, type Mock } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { CategoryKeyResolution, CategoryNode, ProductSummary, StorefrontLandingResolution } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';

/**
 * The shop the route tests of `specs/218-filter-landing-pages/` run against: one category,
 * "Wiertarki" (`wiertarki` in Polish, `drills` in English), and its landing pages, behind mocks of the
 * two API modules. A status is what the page throws: `308 <to>`, `307 <to>`, `404`, or renders.
 */

export const DRILLS_ID = '11111111-1111-4111-8111-111111111111';
export const BOSCH_ID = '22222222-2222-4222-8222-222222222222';
export const TREE: CategoryNode[] = [
  { id: DRILLS_ID, slug: 'drills', urlKey: 'wiertarki', name: 'Wiertarki', productCount: 40, sortOrder: 0, children: [] },
];

export const CATEGORY: CategoryKeyResolution = {
  kind: 'category',
  categoryId: DRILLS_ID,
  key: 'wiertarki',
  globalKey: 'drills',
  paths: { canonical: '/c/wiertarki', alternates: [{ languageCode: 'pl-PL', path: '/c/wiertarki' }], xDefault: '/c/wiertarki' },
};

export type Landing = Extract<StorefrontLandingResolution, { kind: 'landing' }>;

export function landing(overrides: Partial<Landing> = {}): Landing {
  return {
    kind: 'landing',
    id: BOSCH_ID,
    categoryId: DRILLS_ID,
    languageCode: 'pl-PL',
    filters: [{ attributeKey: 'brand', values: ['bosch'] }],
    title: 'Wiertarki Bosch – sklep',
    metaDescription: 'Wiertarki Bosch w magazynie.',
    heading: 'Wiertarki Bosch',
    introContent: null,
    footerContent: null,
    paths: {
      canonical: '/c/wiertarki/bosch',
      alternates: [
        { languageCode: 'pl-PL', path: '/c/wiertarki/bosch' },
        { languageCode: 'en-US', path: '/en/c/drills/bosch-drills' },
      ],
      xDefault: '/c/wiertarki/bosch',
    },
    ...overrides,
  };
}

export const indexEntry = (n: number, overrides: object = {}) => ({
  id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`,
  signature: `brand=b${n}`,
  path: `/c/wiertarki/b${n}`,
  heading: `Marka ${n}`,
  position: n,
  ...overrides,
});
export const BOSCH = indexEntry(0, { id: BOSCH_ID, signature: 'brand=bosch', path: '/c/wiertarki/bosch', heading: 'Wiertarki Bosch' });

export function product(i: number): ProductSummary {
  return {
    id: `00000000-0000-4000-9000-${String(i).padStart(12, '0')}`,
    sku: `SKU-${i}`,
    type: 'simple',
    name: `Widget ${i}`,
    slug: `widget-${i}`,
    categorySlugs: ['drills'],
    primaryAssetUrl: null,
    price: null,
    stockIndicator: null,
    stockLevel: null,
  };
}

type Read =
  | 'resolveCategoryKey'
  | 'getCategoryTree'
  | 'listProducts'
  | 'getProductCount'
  | 'getFilters'
  | 'getCategoryPageContent'
  | 'getCategoryLandingPages'
  | 'resolveLandingPage';

export const shop: { on: boolean } & Record<Read, Mock> = {
  on: true,
  resolveCategoryKey: vi.fn(),
  getCategoryTree: vi.fn(),
  listProducts: vi.fn(),
  getProductCount: vi.fn(),
  getFilters: vi.fn(),
  getCategoryPageContent: vi.fn(),
  getCategoryLandingPages: vi.fn(),
  resolveLandingPage: vi.fn(),
};

export const FILTERS = [
  { attributeKey: 'brand', label: 'Marka', valueType: 'select', options: [{ value: 'bosch', label: 'Bosch', count: 3 }, { value: 'makita', label: 'Makita', count: 2 }] },
  { attributeKey: 'voltage', label: 'Napięcie', valueType: 'select', options: [{ value: '18v', label: '18 V', count: 1 }] },
];

export function resetShop(): void {
  shop.on = true;
  url.state = NO_URL_LANGUAGES;
  shop.resolveCategoryKey.mockReset().mockImplementation(async (key: string) => {
    if (key === 'wiertarki') return CATEGORY;
    if (key === 'stare') return { kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/c/wiertarki', permanent: true };
    if (key === 'drills') return { kind: 'redirect', key: 'wiertarki', languageCode: 'pl-PL', path: '/c/wiertarki', permanent: false };
    throw new StorefrontApiError(404, 'CATEGORY_NOT_FOUND', 'x');
  });
  shop.getCategoryTree.mockReset().mockResolvedValue(TREE);
  shop.listProducts.mockReset().mockResolvedValue({
    data: [product(1), product(2)],
    pagination: { cursor: 'next-1', hasMore: true, limit: 24 },
    capabilities: { priceOrdering: true },
  });
  shop.getProductCount.mockReset().mockResolvedValue(40);
  shop.getFilters.mockReset().mockResolvedValue(FILTERS);
  shop.getCategoryPageContent.mockReset().mockResolvedValue({ categoryId: DRILLS_ID, language: null, content: null });
  shop.getCategoryLandingPages.mockReset().mockResolvedValue([BOSCH]);
  shop.resolveLandingPage.mockReset().mockResolvedValue(landing());
}

export const html = (node: ReactNode): string => renderToString(<>{node}</>).replaceAll('<!-- -->', '');

/** `200`, `404`, `307 <to>`, `308 <to>`, or `error <message>` for a page that failed. */
export async function status(read: Promise<unknown>): Promise<string> {
  try {
    await read;
    return '200';
  } catch (error) {
    const { message } = error as Error;
    return /^(30[78] |404$)/.test(message) ? message : `error ${message}`;
  }
}

export function hrefs(markup: string): string[] {
  return [...markup.matchAll(/<a [^>]*?href="([^"]*)"/g)].map((match) => (match[1] ?? '').replaceAll('&amp;', '&'));
}

const NO_URL_LANGUAGES: UrlLanguageState = { languages: [], aliases: [], current: '' };
/** The request's URL languages; `resetShop` takes them away. */
export const url: { state: UrlLanguageState } = { state: NO_URL_LANGUAGES };

export function serverContext() {
  return {
    locale: 'pl-PL',
    ctx: { salesChannelCode: 'retail', locale: 'pl-PL' },
    modules: { isPresent: (id: string) => id !== 'filter_landing_pages' || shop.on, presentIds: [], absentIds: [] },
    urlState: url.state,
  };
}
