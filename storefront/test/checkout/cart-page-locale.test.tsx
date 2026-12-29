import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { CartSummary } from '../../lib/api/cart';

/**
 * Issue #85 — the cart page speaks the page's language. Its copy was an inline
 * `locale.startsWith('pl') ? {…} : {…}` table; it is the `commerce.cart.*`
 * catalogue now, with the counted sentences in their plural forms.
 *
 * The page is an async server component: it is awaited and rendered with the
 * cart, the session and the request context mocked (as in
 * `test/account/quick-order-locale.test.tsx`).
 */
let locale = 'en-US';
let cart: CartSummary | 'cart-unavailable' = 'cart-unavailable';

let session: string | null = null;
let displayMode = 'net_only';

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => session,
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
// Issue #790 — `?listAdded=` carries the list's id; the page reads the name of the buyer's list.
vi.mock('../../lib/api/shopping-lists', () => ({
  listShoppingLists: async () => [{ id: 'sl-1', name: locale === 'pl-PL' ? 'Warsztat' : 'Workshop', isDefault: false }],
}));
vi.mock('../../lib/api/account', () => ({ getMe: async () => null }));
vi.mock('../../lib/api/pricing', () => ({
  PRICING_UNAVAILABLE: 'pricing-unavailable',
  getProductDisplayMode: async () => ({ displayMode }),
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

beforeEach(() => {
  locale = 'en-US';
  cart = 'cart-unavailable';
  session = null;
  displayMode = 'net_only';
});

describe('cart page — issue #85', () => {
  it.each([
    ['en-US', 'The cart is unavailable', 'Browse the catalog', 'aria-label="Breadcrumb"'],
    ['pl-PL', 'Koszyk jest niedostępny', 'Przejdź do katalogu', 'aria-label="Ścieżka nawigacji"'],
  ])('says the cart is unavailable in %s', async (l, heading, cta, crumb) => {
    locale = l;
    const html = await render();
    expect(html).toContain(heading);
    expect(html).toContain(cta);
    expect(html).toContain(crumb);
  });

  it.each([
    ['en-US', 'Your cart is empty.'],
    ['pl-PL', 'Twój koszyk jest pusty.'],
  ])('says the cart is empty in %s', async (l, sentence) => {
    locale = l;
    cart = summary([]);
    expect(await render()).toContain(sentence);
  });

  it('renders a filled cart in English, with no Polish in it', async () => {
    cart = summary([line('1', 1), line('2', 2), line('3', 3)]);
    session = 'session';
    const html = await render({ qrCreated: '1', listAdded: 'sl-1' });
    for (const text of [
      '<h1 class="m-0 text-[24px] font-semibold tracking-[-0.02em] text-fg">Your cart</h1>',
      '3 items ready for checkout.',
      'Continue shopping',
      'Convert to quote request',
      'Coupon code',
      'Proceed to checkout',
      'Taxes and delivery are calculated at checkout.',
      "We&#x27;ve sent your cart to sales as a new quote request.",
      'Saved line to your &quot;Workshop&quot; list.',
      'Summary',
    ]) {
      expect(html).toContain(text);
    }
    expect(html).not.toMatch(/[ąćęłńóśźż]/i);
  });

  it('renders a filled cart in Polish, with the plural forms Polish needs', async () => {
    locale = 'pl-PL';
    cart = summary([line('1', 1), line('2', 2), line('3', 3)]);
    session = 'session';
    const html = await render({ qrCreated: '1', listAdded: 'sl-1' });
    for (const text of [
      'Twój koszyk',
      '3 pozycje gotowe do kasy.',
      'Kontynuuj zakupy',
      'Zamień na zapytanie ofertowe',
      'Kupon rabatowy',
      'Przejdź do kasy',
      'Podatki i koszty dostawy zostaną naliczone w następnym kroku.',
      'Twój koszyk został wysłany do działu sprzedaży jako nowe zapytanie ofertowe.',
      'Pozycja została zapisana na liście „Warsztat”.',
      'Podsumowanie',
    ]) {
      expect(html).toContain(text);
    }
  });

  it.each([
    [1, '1 pozycja gotowa do kasy.'],
    [5, '5 pozycji gotowych do kasy.'],
    [12, '12 pozycji gotowych do kasy.'],
    [22, '22 pozycje gotowe do kasy.'],
  ])('counts %i lines in Polish', async (n, sentence) => {
    locale = 'pl-PL';
    cart = summary(Array.from({ length: n }, (_, i) => line(String(i), 1)));
    expect(await render()).toContain(sentence);
  });

  it('does not say that a cart with a sold-out line is ready for checkout (#3842)', async () => {
    locale = 'en-US';
    cart = {
      ...summary([line('1', 1), { ...line('2', 2), unavailable: true, unavailableReason: 'out_of_stock' }]),
    };
    const html = await render();
    expect(html).not.toContain('ready for checkout');
    expect(html).toContain('2 items in your cart.');
  });

  // Issue #3291 — amounts that carry their VAT have no tax left to calculate.
  it.each([
    ['en-US', 'Delivery is calculated at checkout.', 'Taxes and delivery'],
    ['pl-PL', 'Koszty dostawy zostaną naliczone w następnym kroku.', 'Podatki i koszty'],
  ])('names only the delivery where gross prices are shown, in %s', async (l, sentence, other) => {
    locale = l;
    displayMode = 'gross_only';
    cart = { ...summary([line('a', 3)]), vat: { net: 30, tax: 6.9, gross: 36.9 } as unknown as NonNullable<CartSummary['vat']> };
    const html = await render();
    expect(html).toContain(sentence);
    expect(html).not.toContain(other);
  });

  it('counts one line in English', async () => {
    cart = summary([line('1', 1)]);
    expect(await render()).toContain('1 item ready for checkout.');
  });

  // Issue #2436 — a language the catalogue does not ship reads the English group whole, with
  // English rules: Japanese has no `one`, so the reader's rules picked "1 items" (FR-015).
  it('counts one line in English for a locale the catalogue does not ship', async () => {
    locale = 'ja-JP';
    cart = summary([line('1', 1)]);
    const html = await render();
    expect(html).toContain('1 item ready for checkout.');
    expect(html).toContain('Subtotal (1 item)');
    expect(html).not.toContain('1 items');
  });
});
