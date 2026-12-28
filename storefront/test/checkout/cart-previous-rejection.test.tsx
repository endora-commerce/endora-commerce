import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CartSummary } from '../../lib/api/cart';
import { tForLocale } from '../../lib/i18n/messages';

/**
 * Issue #650 — a buyer whose basket was rejected is told so, and why. The
 * rejection closed that basket, so the cart page shows a new one — empty, or
 * refilled — and the notice comes from the answer's `previousRejection`, through
 * `CartApprovalBanner`'s rejected variant.
 *
 * Rendered as `cart-page-locale.test.tsx` renders the page: awaited, with the
 * cart, the session and the request context mocked.
 */
let locale = 'en-US';
let cart: CartSummary | 'cart-unavailable' = 'cart-unavailable';

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => null,
  getAnonCartCookie: async () => 'anon',
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: {}, modules: { isPresent: () => true, presentIds: [], absentIds: [] } }),
}));
vi.mock('../../lib/api/cart', () => ({
  CART_UNAVAILABLE: 'cart-unavailable',
  getCart: async () => (cart === 'cart-unavailable' ? cart : { cart }),
  getCartUpsells: async () => [],
  touchCart: async () => undefined,
  removeCartItem: async () => ({}),
  updateCartItem: async () => ({}),
  applyCartCoupon: async () => ({}),
  clearCartCoupon: async () => undefined,
  convertCartToQuoteRequest: async () => ({}),
  submitCartForApproval: async () => undefined,
  saveCartItemToShoppingList: async () => undefined,
}));
vi.mock('../../lib/api/shopping-lists', () => ({ listShoppingLists: async () => [] }));
vi.mock('../../lib/api/account', () => ({ getMe: async () => null }));
vi.mock('../../lib/api/pricing', () => ({
  PRICING_UNAVAILABLE: 'pricing-unavailable',
  getProductDisplayMode: async () => ({ displayMode: 'net_only' }),
}));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));

const { default: CartPage } = await import('../../app/(commerce)/cart/page');

function line(id: string, quantity: number): CartSummary['items'][number] {
  return {
    id,
    productId: `p-${id}`,
    variantId: null,
    quantity,
    unitPrice: { amount: 10, currency: 'PLN' },
    productName: `Bolt ${id}`,
    productSku: `BOLT-${id}`,
  };
}

function summary(items: CartSummary['items']): CartSummary {
  return {
    id: 'c1',
    customerAccountId: null,
    organizationId: null,
    anonymousCartToken: 'anon',
    items,
    itemCount: items.length,
    subtotal: { amount: 30, currency: 'PLN' },
  };
}

async function render(searchParams: Record<string, string> = {}): Promise<string> {
  const tree = await CartPage({ searchParams: Promise.resolve(searchParams) });
  return renderToString(<>{tree}</>).replaceAll('<!-- -->', '');
}

const REJECTION = {
  cartId: '00000000-0000-4000-8000-000000000650',
  rejectedAt: '2026-11-03T10:00:00.000Z',
  reason: 'Over the quarterly budget',
};

beforeEach(() => {
  locale = 'en-US';
  cart = 'cart-unavailable';
});

describe('cart page — the rejection of the previous basket (issue #650)', () => {
  it.each([
    ['en-US', 'Your previous cart was rejected by an approver in your organization. Reason: Over the quarterly budget'],
    ['pl-PL', 'Twój poprzedni koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji. Powód: Over the quarterly budget'],
  ])('tells the buyer on the empty basket that replaced it, in %s', async (l, sentence) => {
    locale = l;
    cart = { ...summary([]), previousRejection: REJECTION };
    const html = await render();
    expect(html).toContain(sentence);
    expect(html).toContain('role="alert"');
  });

  it('tells them on a refilled basket too', async () => {
    cart = { ...summary([line('1', 1)]), approvalStatus: 'not_required', previousRejection: REJECTION };
    const html = await render();
    expect(html).toContain('Your previous cart was rejected by an approver in your organization. Reason: Over the quarterly budget');
    expect(html).toContain('Proceed to checkout');
  });

  it('says it without a reason when none was stored', async () => {
    cart = { ...summary([]), previousRejection: { ...REJECTION, reason: null } };
    const html = await render();
    expect(html).toContain('Your previous cart was rejected by an approver in your organization.');
    expect(html).not.toContain('Reason:');
  });

  // Issue #755 — the rejected basket's lines are restored into the next one.
  it.each([
    [
      'en-US',
      'Your previous cart was rejected by an approver in your organization. Reason: Over the quarterly budget Its items have been restored to this cart so you can change it and submit it again.',
    ],
    [
      'pl-PL',
      'Twój poprzedni koszyk został odrzucony przez osobę zatwierdzającą w Twojej organizacji. Powód: Over the quarterly budget Jego pozycje zostały przywrócone do tego koszyka, więc możesz go poprawić i wysłać ponownie.',
    ],
  ])('says the items were restored when they were, in %s', async (l, sentence) => {
    locale = l;
    cart = {
      ...summary([line('1', 1)]),
      approvalStatus: 'not_required',
      previousRejection: { ...REJECTION, restoredLineCount: 1, skippedLines: [] },
    };
    expect(await render()).toContain(sentence);
  });

  it('does not say so when nothing was restored', async () => {
    cart = { ...summary([]), previousRejection: { ...REJECTION, restoredLineCount: 0, skippedLines: [] } };
    expect(await render()).not.toContain('restored');
  });

  it('names the lines that could not be restored', async () => {
    cart = {
      ...summary([line('1', 1)]),
      approvalStatus: 'not_required',
      previousRejection: {
        ...REJECTION,
        restoredLineCount: 1,
        skippedLines: [{ productId: 'p-gone', productName: 'Retired bolt', reason: 'not_purchasable' }],
      },
    };
    const html = await render();
    expect(html).toContain('Some lines were skipped');
    expect(html).toContain('Retired bolt');
    expect(html).toContain('no longer available');
  });

  it.each([
    ['null', { previousRejection: null }],
    ['absent', {}],
  ] as const)('says nothing when there is no rejection (%s)', async (_label, field) => {
    cart = { ...summary([line('1', 1)]), approvalStatus: 'not_required', ...field };
    const html = await render();
    expect(html).not.toContain('was rejected');
    expect(html).not.toContain('role="alert"');
  });
});

describe('cart page — the buyer changed organization (issue #3375)', () => {
  const skipped = [{ productId: 'p-gone', productName: 'Retired bolt', reason: 'not_purchasable' as const }];
  it.each([
    ['en-US', 1, false, 'We moved the products in your cart; the prices and availability are those of your new organization.'],
    ['pl-PL', 1, false, 'Produkty z koszyka przenieśliśmy; obowiązują dla nich ceny i dostępność nowej organizacji.'],
    ['en-US', 0, false, 'The products in your previous cart cannot be bought there.'],
    ['pl-PL', 0, false, 'Produktów z poprzedniego koszyka nie można w niej kupić.'],
    ['en-US', 0, true, 'Your previous cart was made from a quote for your previous organization, so it was not moved.'],
    ['pl-PL', 0, true, 'Poprzedni koszyk powstał z oferty dla poprzedniej organizacji, dlatego nie został przeniesiony.'],
  ])('says in %s what came along (%i lines, quote: %s)', async (l, carriedLineCount, quoteLeftBehind, sentence) => {
    locale = l;
    cart = {
      ...summary(carriedLineCount > 0 ? [line('1', 1)] : []),
      previousOrganization: { carriedLineCount, quoteLeftBehind, skippedLines: quoteLeftBehind ? [] : skipped },
    };
    const html = await render();
    expect(html).toContain(sentence);
    expect(html.includes('Retired bolt')).toBe(!quoteLeftBehind);
  });

  it.each([
    ['en-US', 'Your role in the new organization does not allow creating a cart, so the products in your previous cart were not moved.'],
    ['pl-PL', 'Twoja rola w nowej organizacji nie pozwala tworzyć koszyków, dlatego produkty z poprzedniego koszyka nie zostały przeniesione.'],
  ])('says in %s that the new role may not create a cart', async (l, sentence) => {
    locale = l;
    cart = {
      ...summary([]),
      previousOrganization: { carriedLineCount: 0, quoteLeftBehind: false, skippedLines: [], creationNotAllowed: true },
    };
    expect(await render()).toContain(sentence);
  });
});

describe('cart page — an approved cart back with its approver', () => {
  it.each([
    ['en-US', 'The coupon SPRING no longer applies', 'Your cart is awaiting approval in your organization.'],
    ['pl-PL', 'Kupon SPRING już nie obowiązuje', 'Twój koszyk oczekuje na akceptację w Twojej organizacji.'],
  ])('names the coupon that stopped applying, in %s', async (l, why, waiting) => {
    locale = l;
    const pending: CartSummary = { ...summary([line('1', 1)]), approvalStatus: 'pending', primaryCta: 'awaiting_approval' };
    cart = pending;
    expect(await render()).toContain(waiting);
    cart = {
      ...pending,
      approvalReturn: { cause: 'coupon_dropped', code: 'SPRING', reason: 'expired', returnedAt: '2026-12-28T09:00:00.000Z' },
    };
    expect(await render()).toContain(why);
    cart = { ...pending, approvalReturn: { cause: 'prices_updated', returnedAt: '2026-12-28T09:00:00.000Z' } };
    expect(await render()).not.toContain(waiting);
  });

  it.each([
    ['en-US', 'Your cart changed after it was approved', 'you have to send the cart for approval again', 'Your role requires approval'],
    ['pl-PL', 'Twój koszyk zmienił się po akceptacji', 'trzeba będzie wysłać koszyk do akceptacji jeszcze raz', 'Twoja rola wymaga akceptacji'],
  ])('warns before a change and says after it that the approval is gone, with the button, in %s', async (l, gone, warning, plain) => {
    locale = l;
    cart = { ...summary([line('1', 1)]), approvalStatus: 'approved', primaryCta: 'checkout' };
    expect(await render()).toContain(warning);
    cart = {
      ...cart,
      approvalStatus: 'not_required',
      primaryCta: 'submit_for_approval',
      approvalReturn: { cause: 'cart_changed', returnedAt: '2026-12-28T09:00:00.000Z' },
    };
    const html = await render();
    expect(html).toContain(gone);
    expect(html).toContain(tForLocale(l)('commerce.common.submitForApproval'));
    expect(html).not.toContain(plain);
  });
});
