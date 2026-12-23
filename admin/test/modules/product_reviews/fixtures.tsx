import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ReactElement } from 'react';
import type { RenderResult } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type {
  ProductReviewAdminDetail,
  ProductReviewAdminListResponse,
  ProductReviewAdminRow,
  ProductReviewAdminSummariesResponse,
} from '@endora-commerce/contracts';
import { ApiError } from '@endora-commerce/admin-kit/lib';
import { AppLanguageContext } from '@endora-commerce/admin-kit/i18n';
import { renderWithI18n } from '../../helpers/render-with-i18n';
import { adminSession, modulePresence, withSession } from '../../helpers/render-with-session';

/**
 * Shared fixtures of the product review screen tests (`specs/215-product-reviews/` T055, T058).
 *
 * **The screens are rendered over the shipped bundles**, the module's own `i18n/{en,pl}.json` and
 * `_i18n`'s, so a test names a control by the sentence an operator reads, through {@link en} — which
 * throws for a key the bundle does not carry.
 */

function shippedBundle(relativePath: string): Record<string, string> {
  return JSON.parse(readFileSync(resolve(process.cwd(), relativePath), 'utf8')) as Record<string, string>;
}

export const REVIEWS_EN = shippedBundle('../packages/modules/product_reviews/i18n/en.json');
export const REVIEWS_PL = shippedBundle('../packages/modules/product_reviews/i18n/pl.json');
const CORE_EN = shippedBundle('../packages/modules/_i18n/i18n/en.json');
const CORE_PL = shippedBundle('../packages/modules/_i18n/i18n/pl.json');

function fill(bundle: Record<string, string>, key: string, params: Record<string, string | number>): string {
  const template = bundle[key];
  if (template === undefined) throw new Error(`[product_reviews fixtures] the shipped bundle has no key "${key}".`);
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => (name in params ? String(params[name]) : whole));
}

/** The English sentence of one of the module's own keys. */
export function en(key: string, params: Record<string, string | number> = {}): string {
  return fill(REVIEWS_EN, key, params);
}

/** The Polish sentence of one of the module's own keys. */
export function pl(key: string, params: Record<string, string | number> = {}): string {
  return fill(REVIEWS_PL, key, params);
}

export const READ = ['product_reviews:read'];
export const MODERATE = ['product_reviews:read', 'product_reviews:moderate'];
/** The codes of the screens a review links to: the product, the customer and the order. */
export const LINKED = ['catalog:read', 'customers:read', 'orders:read'];

export const CHANNEL_ID = '00000000-0000-4000-8000-0000000c0001';
export const PRODUCT_ID = '00000000-0000-4000-8000-0000000b0001';
export const ACCOUNT_ID = '00000000-0000-4000-8000-0000000a0001';
export const ORDER_ID = '00000000-0000-4000-8000-0000000d0001';
export const REVIEW_A = '00000000-0000-4000-8000-0000000e0001';
export const REVIEW_B = '00000000-0000-4000-8000-0000000e0002';
export const REVIEW_C = '00000000-0000-4000-8000-0000000e0003';

export function row(overrides: Partial<ProductReviewAdminRow> = {}): ProductReviewAdminRow {
  return {
    id: REVIEW_A,
    rating: 4,
    title: 'Sturdy chair',
    body: 'Comfortable and well made.',
    displayName: 'Anna K.',
    language: 'pl',
    verification: 'order',
    imported: false,
    editedByShop: false,
    createdAt: '2026-12-20T10:00:00.000Z',
    reply: null,
    productId: PRODUCT_ID,
    productName: 'Oak chair',
    productSku: 'OAK-1',
    salesChannelId: CHANNEL_ID,
    status: 'pending',
    rejectionReason: null,
    internalNote: null,
    source: 'storefront',
    verificationBasis: 'order',
    verifiedOrderId: ORDER_ID,
    verifiedCheckedAt: '2026-12-21T08:00:00.000Z',
    verificationLost: false,
    redactedAt: null,
    redactionReason: null,
    externalSource: null,
    externalId: null,
    customerAccountId: ACCOUNT_ID,
    customerName: 'Anna Kowalska',
    openReportCount: 0,
    moderatedByAdminUserId: null,
    statusChangedAt: '2026-12-20T10:00:00.000Z',
    updatedAt: '2026-12-20T10:00:00.000Z',
    version: 3,
    ...overrides,
  };
}

export function detail(overrides: Partial<ProductReviewAdminDetail> = {}): ProductReviewAdminDetail {
  return { ...row(), reports: [], ...overrides };
}

export function page(reviews: ProductReviewAdminRow[], overrides: Partial<ProductReviewAdminListResponse> = {}): ProductReviewAdminListResponse {
  return {
    reviews,
    page: 1,
    pageSize: 25,
    total: reviews.length,
    pageCount: reviews.length === 0 ? 0 : 1,
    oldestPendingAt: null,
    ...overrides,
  };
}

export function summaries(channels: ProductReviewAdminSummariesResponse['channels']): ProductReviewAdminSummariesResponse {
  return { productId: PRODUCT_ID, channels };
}

export const CHANNELS = { items: [{ id: CHANNEL_ID, code: 'retail_pl', name: { en: 'Retail PL', pl: 'Detal PL' }, active: true }], total: 1 };

export function apiError(status: number, code: string, message = code): ApiError {
  return new ApiError(status, { error: { code, message } } as ConstructorParameters<typeof ApiError>[1]);
}

/** Mount a screen under the real session and presence providers, at `/product-reviews` by default. */
export function renderReviews(
  ui: ReactElement,
  options: { readonly permissions?: readonly string[]; readonly language?: 'en' | 'pl'; readonly path?: string } = {},
): RenderResult {
  const language = options.language ?? 'en';
  return renderWithI18n(
    withSession(
      <AppLanguageContext.Provider value={{ language, setLanguage: (): void => {} }}>
        <MemoryRouter initialEntries={[options.path ?? '/product-reviews']}>{ui}</MemoryRouter>
      </AppLanguageContext.Provider>,
      {
        session: adminSession({ permissions: options.permissions ?? [...MODERATE, ...LINKED], preferredLanguage: language }),
        presence: modulePresence({ present: ['product_reviews', 'catalog', 'customers', 'orders'] }),
        registry: [],
      },
    ),
    language === 'en' ? { core: CORE_EN, product_reviews: REVIEWS_EN } : { core: CORE_PL, product_reviews: REVIEWS_PL },
    { language },
  );
}
