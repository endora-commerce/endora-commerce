// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CartSummary } from '../../lib/api/cart';

/**
 * Issue #4015 — the cart page, the checkout's coupon field and its order review say the same about one
 * basket: the coupon with its own discount, the promotions without a code on a line of their own, and a
 * single discount row that names the code only where the whole discount is the coupon's.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const currency = 'PLN';
let cart: CartSummary;
let locale: string;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    currency,
    defaultCurrency: currency,
    ctx: { locale, salesChannelCode: 'pl-shop' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', async (original) => ({ ...(await original<object>()), localeRedirect: async () => undefined }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/api/cart', () => ({
  CART_UNAVAILABLE: 'cart-unavailable',
  getCart: async () => ({ cart }),
  getCartUpsells: async () => [],
  touchCart: async () => undefined,
}));
vi.mock('../../lib/api/shopping-lists', () => ({ listShoppingLists: async () => [] }));
vi.mock('../../lib/api/organization', () => ({ listAddresses: async () => [] }));
vi.mock('../../lib/api/sales-channel', () => ({ getPublicSalesChannel: async () => ({ defaultCurrency: currency }) }));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => [] }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => [],
  listPaymentMethods: async () => [],
  listPaymentMethodsForPayer: async () => [],
}));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [{ code: 'PL', label: 'Poland' }] }));
vi.mock('../../lib/api/orders', () => ({ previewOrderTotal: async () => Promise.reject(new Error('no method chosen')) }));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
vi.mock('../../lib/api/quick-order', () => ({ getResolvedQuickOrderDefaults: async () => null }));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { permissions: ['carts.create'], organizationRole: { kind: 'member' } },
    organization: { id: 'org-1', name: 'Acme', isPersonal: false, canTransact: true, status: 'approved', moderationMessage: null },
  }),
}));
vi.mock('../../lib/api/pricing', () => ({
  PRICING_UNAVAILABLE: 'pricing-unavailable',
  getProductDisplayMode: async () => ({ displayMode: 'gross_only' }),
}));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({ BeginCheckoutTracker: () => null, ViewCartTracker: () => null }));

const { default: CartPage } = await import('../../app/(commerce)/cart/page');
const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');

const applied = (code: string | null, amount: number) => ({ promotionId: `pr-${code}-${amount}`, couponId: null, code, amount, currency });

function basket(code: string | null, appliedPromotions: NonNullable<CartSummary['appliedPromotions']>): CartSummary {
  const off = appliedPromotions.reduce((sum, one) => sum + one.amount * 100, 0) / 100;
  return {
    id: 'c1',
    customerAccountId: 'acc-1',
    organizationId: 'org-1',
    anonymousCartToken: null,
    items: [{ id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 20, currency }, productName: 'Bolt' }],
    itemCount: 1,
    subtotal: { amount: 60, currency },
    discount: { code, amount: off, currency },
    appliedPromotions,
    grandTotal: { amount: 60 - off, currency },
  };
}

let host: HTMLElement;
let root: Root;

async function pages(): Promise<{ cartPage: string; checkout: string }> {
  const read = async (page: typeof CartPage | typeof CheckoutPage): Promise<string> => {
    const tree = await page({ searchParams: Promise.resolve({}) });
    await act(async () => root.render(<>{tree}</>));
    return host.textContent!.replaceAll('\u00a0', ' ');
  };
  return { cartPage: await read(CartPage), checkout: await read(CheckoutPage) };
}

beforeEach(() => {
  locale = 'en-US';
  host = document.body.appendChild(document.createElement('div'));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('a basket with a promotion that has no code (#4015)', () => {
  it('shows a coupon beside it with its own amount, in the cart and in the checkout', async () => {
    cart = basket('SAVE10', [applied(null, 8.79), applied('SAVE10', 10), applied(null, 1)]);
    const { cartPage, checkout } = await pages();
    expect(cartPage).toContain('active — −PLN 10.00');
    expect(checkout).toContain('Coupon SAVE10 applied — −PLN 10.00');
    for (const text of [cartPage, checkout]) {
      expect(text).toContain('Promotion — −PLN 9.79');
      expect(text).toMatch(/Discount−PLN 19\.79/);
      expect(text).not.toContain('(SAVE10');
      expect(text.match(/Remove(?!d)/g)?.length).toBeGreaterThan(0);
    }
  });

  it('says so in Polish', async () => {
    locale = 'pl-PL';
    cart = basket('SAVE10', [applied(null, 8.79), applied('SAVE10', 10)]);
    for (const text of Object.values(await pages())) expect(text).toContain('Promocja — −8,79 zł');
  });

  it('shows no coupon where none was entered', async () => {
    cart = basket(null, [applied(null, 8.79)]);
    const { cartPage, checkout } = await pages();
    for (const text of [cartPage, checkout]) expect(text).toContain('Promotion — −PLN 8.79');
    expect(cartPage).not.toContain('active — ');
    expect(checkout).not.toContain('applied — ');
  });

  it('names the code in the one row where the coupon is the whole discount', async () => {
    cart = basket('SAVE10', [applied('SAVE10', 10)]);
    for (const text of Object.values(await pages())) {
      expect(text).toMatch(/Discount \(SAVE10\)−PLN 10\.00/);
      expect(text).not.toContain('Promotion — ');
    }
  });
});
