// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CheckoutPayer } from '@endora-commerce/contracts';
import type { CartSummary } from '../../lib/api/cart';
import type { CreditLimitView } from '../../lib/api/credit-limit';
import type { DeliveryMethodSummary, PaymentMethodSummary } from '../../lib/api/methods';
import type { OrderTotalPreview } from '../../lib/api/orders';

/**
 * Issue #1250 — the coupon *Apply* and *Remove* buttons sat inside the checkout form and
 * submitted it to the coupon actions, which then reloaded `/checkout`: React resets a form once
 * its action settles, and the reload re-rendered the page, so the new delivery address, the
 * chosen shipping and payment method and the note the buyer had entered were gone.
 *
 * The page is awaited with its data mocked and mounted in jsdom; after each coupon action the
 * page is awaited again and rendered into the same root, which is what the router does with the
 * refreshed tree.
 */
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let cart: CartSummary;
let locale: string;
let payers: CheckoutPayer[];
let payments: PaymentMethodSummary[];
let creditLimit: CreditLimitView | null;
let addresses: Array<{ id: string; kind: 'billing' | 'delivery'; recipientName: string; street: string; city: string; postalCode: string; country: string; phone: string | null }>;
let checkoutDefaults: { billingAddressId?: string } | null;
let couponWait: Promise<void> | undefined;
let couponOutcome: { outcome: 'applied' } | { outcome: 'rejected'; reason: string } = {
  outcome: 'applied',
};
const placeOrder = vi.fn(async () => ({ id: 'o1' }));
const createAddress = vi.fn(async () => ({ id: 'a1' }));
const applyCartCoupon = vi.fn(async (_jar: unknown, code: string) => {
  await couponWait;
  if (couponOutcome.outcome === 'applied') {
    cart = {
      ...cart,
      discount: { code, amount: 3, currency: 'PLN' },
      grandTotal: { amount: 27, currency: 'PLN' },
    };
  }
  return couponOutcome;
});
const clearCartCoupon = vi.fn(async () => {
  await couponWait;
  const { discount: _discount, ...rest } = cart;
  cart = { ...rest, grandTotal: { amount: 30, currency: 'PLN' } };
});

type PreviewInput = Parameters<typeof import('../../lib/api/orders').previewOrderTotal>[1];
const previewOrderTotal = vi.fn<(session: string, input: PreviewInput) => Promise<OrderTotalPreview>>();

function preview(overrides: Partial<OrderTotalPreview> = {}): OrderTotalPreview {
  return { subtotal: 30, discountTotal: cart.discount?.amount ?? 0, taxTotal: 0,
    deliveryTotal: 0, paymentSurcharge: 0, total: cart.grandTotal?.amount ?? 30, currency: 'PLN', ...overrides };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    defaultCurrency: 'PLN',
    ctx: { locale, salesChannelCode: 'pl-shop' },
    modules: { isPresent: () => true, presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({ localeRedirect: async () => undefined }));
vi.mock('next/cache', () => ({ revalidatePath: () => undefined }));
vi.mock('../../lib/api/cart', () => ({
  CART_UNAVAILABLE: 'cart-unavailable',
  getCart: async () => ({ cart }),
  applyCartCoupon,
  clearCartCoupon,
}));
vi.mock('../../lib/api/organization', () => ({
  listAddresses: async () => addresses,
  createAddress,
}));
vi.mock('../../lib/api/sales-channel', () => ({
  getPublicSalesChannel: async () => ({ defaultCurrency: 'PLN' }),
}));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => payers }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => [delivery('d1', 'Courier'), delivery('d2', 'Pallet freight')],
  listPaymentMethods: async () => payments,
  listPaymentMethodsForPayer: async () => [payment('y1', 'Payer transfer'), payment('y2', 'Payer cash')],
}));
vi.mock('../../lib/api/dictionary', () => ({
  listCountries: async () => [
    { code: 'PL', label: 'Poland' },
    { code: 'DE', label: 'Germany' },
  ],
}));
vi.mock('../../lib/api/orders', () => ({ placeOrder, previewOrderTotal }));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => creditLimit }));
vi.mock('../../lib/api/quick-order', () => ({ getResolvedQuickOrderDefaults: async () => checkoutDefaults }));
vi.mock('../../lib/api/account', () => ({ getMe: async () => ({ organization: { name: 'Acme', isPersonal: false } }) }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({
  BeginCheckoutTracker: () => null,
}));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');

function delivery(id: string, name: string): DeliveryMethodSummary {
  return {
    id,
    code: id,
    name: { default: name },
    cost: { amount: 0, currency: 'PLN' },
    status: 'active',
    adapter: 'flat',
    rendererKey: null,
  };
}
function payment(id: string, name: string, additionalPrice = 0): PaymentMethodSummary {
  return {
    id,
    code: id,
    name: { default: name },
    kind: 'bank_transfer',
    status: 'active',
    adapter: 'bank_transfer',
    additionalPrice,
    rendererKey: null,
  };
}

function basket(): CartSummary {
  return {
    id: 'c1',
    customerAccountId: 'acc-1',
    organizationId: 'org-1',
    anonymousCartToken: null,
    items: [
      {
        id: 'l1',
        productId: 'p1',
        variantId: null,
        quantity: 3,
        unitPrice: { amount: 10, currency: 'PLN' },
        productName: 'Bolt',
      },
    ],
    itemCount: 1,
    subtotal: { amount: 30, currency: 'PLN' },
    grandTotal: { amount: 30, currency: 'PLN' },
  };
}

let host: HTMLElement;
let root: Root;

/** Await the page and render it into the same root — what the router does with a refreshed tree. */
async function renderPage(): Promise<void> {
  const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
  await act(async () => root.render(<>{tree}</>));
}

function field<T extends HTMLElement>(selector: string): T {
  const el = host.querySelector<T>(selector);
  if (!el) throw new Error(`no ${selector}`);
  return el;
}

function type(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void {
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

function button(label: string): HTMLButtonElement {
  const found = [...host.querySelectorAll('button')].find((b) => b.textContent?.trim() === label);
  if (!found) throw new Error(`no button "${label}"`);
  return found;
}

async function press(label: string): Promise<void> {
  await act(async () => {
    button(label).click();
  });
  // The action settles in a transition; let it, then hand the router's refreshed tree in.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  await renderPage();
}

const ENTERED = {
  delivery_recipientName: 'Anna Nowak',
  delivery_street: 'Prosta 1',
  delivery_postalCode: '00-001',
  delivery_city: 'Warszawa',
  delivery_phone: '+48 600 000 000',
};

async function fillCheckout(): Promise<void> {
  await act(async () => {
    for (const [name, value] of Object.entries(ENTERED)) type(field(`[name="${name}"]`), value);
    type(field<HTMLSelectElement>('[name="delivery_country"]'), 'DE');
    field<HTMLInputElement>('input[name="deliveryMethodId"][value="d2"]').click();
    field<HTMLInputElement>('input[name="paymentMethodId"][value="p2"]').click();
    type(
      field<HTMLTextAreaElement>('textarea[name="customerNote"]'),
      'Please call before delivery.',
    );
  });
}

function checkoutForm() {
  return field<HTMLTextAreaElement>('textarea[name="customerNote"]').form!;
}

function fillAddress() {
  for (const [name, value] of Object.entries(ENTERED)) type(field(`[name="${name}"]`), value);
  type(field<HTMLSelectElement>('[name="delivery_country"]'), 'DE');
}

function expectCheckoutKept(): void {
  for (const [name, value] of Object.entries(ENTERED)) {
    expect(field<HTMLInputElement>(`[name="${name}"]`).value, name).toBe(value);
  }
  expect(field<HTMLSelectElement>('[name="delivery_country"]').value).toBe('DE');
  expect(field<HTMLInputElement>('input[name="deliveryMethodId"][value="d2"]').checked).toBe(true);
  expect(field<HTMLInputElement>('input[name="paymentMethodId"][value="p2"]').checked).toBe(true);
  expect(field<HTMLTextAreaElement>('textarea[name="customerNote"]').value).toBe(
    'Please call before delivery.',
  );
}

beforeEach(async () => {
  cart = basket();
  locale = 'en-US';
  payers = [];
  payments = [payment('p1', 'Bank transfer'), payment('p2', 'Cash on pickup')];
  creditLimit = null;
  addresses = [];
  checkoutDefaults = null;
  couponWait = undefined;
  couponOutcome = { outcome: 'applied' };
  placeOrder.mockClear();
  createAddress.mockClear();
  previewOrderTotal.mockReset().mockImplementation(async () => preview());
  applyCartCoupon.mockClear();
  clearCartCoupon.mockClear();
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
  await renderPage();
});

describe('checkout preview and placement use the same state (#2151)', () => {
  it.each(['Apply', 'Remove'] as const)('blocks button and form submission while %s is pending', async (intent) => {
    await act(async () => fillAddress());
    if (intent === 'Remove') {
      await act(async () => type(field('input[name="couponCode"]'), 'SPRING'));
      await press('Apply');
    } else {
      await act(async () => type(field('input[name="couponCode"]'), 'SPRING'));
    }
    expect(button('Place order').disabled).toBe(false);
    const mutation = deferred<void>();
    couponWait = mutation.promise;
    try {
      await act(async () => button(intent).click());
      expect.soft(button('Place order').disabled).toBe(true);
      // Exercise the form submit path without relying on the disabled submit button.
      await act(async () => checkoutForm().requestSubmit());
      expect.soft(placeOrder).not.toHaveBeenCalled();
    } finally {
      await act(async () => mutation.resolve());
    }
  });

  it('keeps non-default payer, delivery and payment through refresh and blocks form submission until their preview settles', async () => {
    payers = [{ payerOrganizationId: 'payer-y', name: 'Payer Y', taxId: 'PL1234567890', commercialTerms: 'buyer',
      paymentMethodIds: null, creditAvailable: null, creditCurrency: null,
      billingAddresses: [{ id: 'payer-address', recipientName: 'Payer Y', street: 'Main St 1', city: 'Berlin', postalCode: '10115', country: 'DE', phone: null }] }];
    await renderPage();
    await act(async () => {
      fillAddress();
      type(field('select[name="payerOrganizationId"]'), 'payer-y');
    });
    await act(async () => {
      field<HTMLInputElement>('input[name="deliveryMethodId"][value="d2"]').click();
      field<HTMLInputElement>('input[name="paymentMethodId"][value="y2"]').click();
    });
    const selected = { deliveryMethodId: 'd2', paymentMethodId: 'y2', payerOrganizationId: 'payer-y', billingAddressId: 'payer-address' };
    expect(previewOrderTotal).toHaveBeenLastCalledWith('sess', selected, expect.anything());
    expect(button('Place order').disabled).toBe(false);

    const refreshed = deferred<OrderTotalPreview>();
    previewOrderTotal.mockImplementation(async (_session, input) => input.paymentMethodId === 'y2' ? refreshed.promise : preview());
    try {
      await act(async () => type(field('input[name="couponCode"]'), 'SPRING'));
      await press('Apply');
      expect(field<HTMLSelectElement>('[name="payerOrganizationId"]').value).toBe('payer-y');
      expect(field<HTMLInputElement>('[name="paymentMethodId"][value="y2"]').checked).toBe(true);
      expect(field<HTMLInputElement>('[name="deliveryMethodId"][value="d2"]').checked).toBe(true);
      expect(previewOrderTotal).toHaveBeenLastCalledWith('sess', selected, expect.anything());
      expect(button('Place order').disabled).toBe(true);
      await act(async () => checkoutForm().requestSubmit());
      expect(placeOrder).not.toHaveBeenCalled();
    } finally {
      await act(async () => refreshed.resolve(preview({ deliveryTotal: 5, total: 32 })));
    }
    expect(button('Place order').disabled).toBe(false);
    expect(host.textContent).toContain('32.00');
    await act(async () => checkoutForm().requestSubmit());
    expect(placeOrder).toHaveBeenCalledTimes(1);
    expect(placeOrder).toHaveBeenCalledWith('sess', expect.objectContaining(selected), expect.anything());
  });

  it('checks the submitted form even if its delivery value changed before a change event was observed', async () => {
    await act(async () => fillAddress());
    expect(button('Place order').disabled).toBe(false);
    field<HTMLInputElement>('[name="deliveryMethodId"][value="d2"]').checked = true;
    await act(async () => checkoutForm().requestSubmit());
    expect(placeOrder).not.toHaveBeenCalled();
    expect(createAddress).not.toHaveBeenCalled();
  });

  it('reuses identical inputs within one snapshot, but rechecks after coupon success before the page refresh', async () => {
    previewOrderTotal.mockClear();
    await act(async () => {
      // New address mode is already selected, so there is no effective input change.
      field('[name="shippingMode"]').dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(previewOrderTotal).not.toHaveBeenCalled();

    const reply = deferred<OrderTotalPreview>();
    previewOrderTotal.mockReturnValueOnce(reply.promise);
    await act(async () => type(field('[name="couponCode"]'), 'SPRING'));
    try {
      await act(async () => button('Apply').click());
      expect(previewOrderTotal).toHaveBeenCalledTimes(1);
      expect(previewOrderTotal).toHaveBeenLastCalledWith('sess', { deliveryMethodId: 'd1', paymentMethodId: 'p1' }, expect.anything());
      expect(button('Place order').disabled).toBe(true);
    } finally {
      await act(async () => reply.resolve(preview()));
    }
    expect(button('Place order').disabled).toBe(false);
    expect(host.textContent).toContain('27.00');
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it.each([
    { stored: 100, storedCurrency: 'EUR', gross: 50, limitCurrency: 'PLN', eligible: true },
    { stored: 30, storedCurrency: 'PLN', gross: 60, limitCurrency: 'PLN', eligible: false },
    { stored: 30, storedCurrency: 'PLN', gross: 40, limitCurrency: 'EUR', eligible: false },
  ])('checks a credit-only order against preview gross and grant currency ($stored $storedCurrency stored, $gross PLN preview, $limitCurrency grant)',
    async ({ stored, storedCurrency, gross, limitCurrency, eligible }) => {
      cart = { ...cart, subtotal: { amount: stored, currency: storedCurrency } };
      payments = [{ ...payment('credit', 'Credit limit'), kind: 'credit_limit' }];
      creditLimit = { organizationId: 'org-1', grantedAmount: 50, availableAmount: 50, currency: limitCurrency,
        activeReservationCount: 0, activeReservations: [], grantedAt: '2026-12-01' };
      previewOrderTotal.mockClear().mockImplementation(async () => preview({ subtotal: 30, taxTotal: 7, deliveryTotal: gross - 37, total: gross }));
      if (limitCurrency === 'PLN' && gross === 60) {
        addresses = [
          { id: 'saved-delivery', kind: 'delivery', recipientName: 'Buyer', street: 'Main St 1', city: 'Berlin', postalCode: '10115', country: 'DE', phone: null },
          { id: 'saved-billing', kind: 'billing', recipientName: 'Buyer', street: 'Main St 1', city: 'Berlin', postalCode: '10115', country: 'DE', phone: null },
        ];
        checkoutDefaults = { billingAddressId: 'saved-billing' };
      }
      await renderPage();
      if (limitCurrency === 'PLN' && gross === 60) {
        await selectSavedBillingAddress();
        expect.soft(previewOrderTotal).toHaveBeenLastCalledWith('sess', {
          deliveryMethodId: 'd1', paymentMethodId: 'credit', billingAddressId: 'saved-billing',
        }, expect.anything());
      } else {
        expect.soft(previewOrderTotal).toHaveBeenLastCalledWith('sess', { deliveryMethodId: 'd1', paymentMethodId: 'credit' }, expect.anything());
      }
      expect.soft(button('Place order').disabled, host.textContent).toBe(!eligible);
      if (!eligible) {
        if (!(limitCurrency === 'PLN' && gross === 60)) await act(async () => fillAddress());
        await act(async () => checkoutForm().requestSubmit());
        expect(placeOrder).not.toHaveBeenCalled();
      }
    });

  it.each([
    ['en-US', /Estimated total to pay/i, /tax may change.*billing address/i, 'Place order'],
    ['pl-PL', /Szacunkowa kwota do zapłaty/i, /podatek może się zmienić.*adres/i, 'Złóż zamówienie'],
  ])('qualifies the total for an unsaved billing country in %s without writing an address', async (language, estimate, advice, label) => {
    locale = language;
    await renderPage();
    await act(async () => fillAddress()); // Germany, used for billing too; no address ID yet.
    expect(previewOrderTotal).toHaveBeenLastCalledWith('sess', { deliveryMethodId: 'd1', paymentMethodId: 'p1' }, expect.anything());
    expect.soft(host.textContent).toMatch(estimate);
    expect.soft(host.textContent).toMatch(advice);
    expect(button(label).disabled).toBe(false);
    expect(createAddress).not.toHaveBeenCalled();
  });

  async function selectSavedBillingAddress(): Promise<void> {
    addresses = [
      { id: 'saved-delivery', kind: 'delivery', recipientName: 'Buyer', street: 'Main St 1', city: 'Berlin', postalCode: '10115', country: 'DE', phone: null },
      { id: 'saved-billing', kind: 'billing', recipientName: 'Buyer', street: 'Main St 1', city: 'Berlin', postalCode: '10115', country: 'DE', phone: null },
    ];
    checkoutDefaults = { billingAddressId: 'saved-billing' };
    await renderPage();
    await act(async () => {
      field<HTMLInputElement>('input[name="shippingMode"]').click();
      field<HTMLInputElement>('input[name="billingSameAsShipping"]').click();
      field<HTMLInputElement>('input[name="billingMode"]').click();
    });
  }

  it('does not block explicit credit placement using an estimated gross that exceeds current credit', async () => {
    payments = [{ ...payment('credit', 'Credit limit'), kind: 'credit_limit' }];
    creditLimit = { organizationId: 'org-1', grantedAmount: 200, availableAmount: 115, currency: 'PLN', activeReservationCount: 0, activeReservations: [], grantedAt: '2026-12-01' };
    previewOrderTotal.mockResolvedValue(preview({ subtotal: 100, taxTotal: 23, total: 123 }));
    await renderPage();
    await act(async () => fillAddress());

    expect(host.textContent).toMatch(/Estimated total to pay/);
    expect(button('Place order').disabled).toBe(false);
    await act(async () => checkoutForm().requestSubmit());
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('keeps the definitive credit amount blocker with a saved billing address', async () => {
    payments = [{ ...payment('credit', 'Credit limit'), kind: 'credit_limit' }];
    creditLimit = { organizationId: 'org-1', grantedAmount: 200, availableAmount: 115, currency: 'PLN', activeReservationCount: 0, activeReservations: [], grantedAt: '2026-12-01' };
    previewOrderTotal.mockResolvedValue(preview({ total: 123 }));
    await selectSavedBillingAddress();

    expect(button('Place order').disabled).toBe(true);
    expect(host.textContent).toContain('does not cover this order');
    await act(async () => checkoutForm().requestSubmit());
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('allows a credit-only checkout when the definitive gross is within available credit', async () => {
    payments = [{ ...payment('credit', 'Credit limit'), kind: 'credit_limit' }];
    creditLimit = { organizationId: 'org-1', grantedAmount: 200, availableAmount: 115, currency: 'PLN', activeReservationCount: 0, activeReservations: [], grantedAt: '2026-12-01' };
    previewOrderTotal.mockResolvedValue(preview({ total: 110 }));
    await selectSavedBillingAddress();

    expect(button('Place order').disabled).toBe(false);
    await act(async () => checkoutForm().requestSubmit());
    expect(placeOrder).toHaveBeenCalledTimes(1);
  });

  it('keeps missing-grant and currency refusals enforced for estimated totals', async () => {
    payments = [{ ...payment('credit', 'Credit limit'), kind: 'credit_limit' }];
    creditLimit = null;
    await renderPage();
    expect(button('Place order').disabled).toBe(true);
    expect(placeOrder).not.toHaveBeenCalled();

    creditLimit = { organizationId: 'org-1', grantedAmount: 200, availableAmount: 115, currency: 'PLN', activeReservationCount: 0, activeReservations: [], grantedAt: '2026-12-01' };
    previewOrderTotal.mockResolvedValue(preview({ currency: 'EUR', total: 100 }));
    await renderPage();
    await act(async () => fillAddress());
    expect(button('Place order').disabled).toBe(true);
    expect(host.textContent).toContain('currency');
  });

  it('labels a nonzero payment surcharge in the resolved channel currency, not stale cart currency', async () => {
    cart = { ...cart, subtotal: { amount: 30, currency: 'EUR' } };
    payments = [payment('p1', 'Bank transfer', 5)];
    previewOrderTotal.mockResolvedValue(preview({ paymentSurcharge: 5, total: 35 }));
    await renderPage();

    expect(host.textContent).toContain('+PLN\u00a05.00');
    expect(host.textContent).not.toContain('+€5.00');
  });
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

describe('checkout coupon — issue #1250', () => {
  it('the coupon control does not belong to the checkout form', () => {
    const checkout = field<HTMLInputElement>('textarea[name="customerNote"]').form;
    expect(checkout).not.toBeNull();
    expect(field<HTMLInputElement>('input[name="couponCode"]').form).not.toBe(checkout);
    expect(button('Apply').form).not.toBe(checkout);
  });

  it('keeps the address, the methods and the note through applying and removing a coupon', async () => {
    await fillCheckout();
    expectCheckoutKept();

    await act(async () => type(field('input[name="couponCode"]'), 'SPRING'));
    await press('Apply');
    expect(applyCartCoupon).toHaveBeenCalledWith(expect.anything(), 'SPRING');
    expect(host.textContent).toContain('Discount (SPRING)');
    expectCheckoutKept();

    await press('Remove');
    expect(clearCartCoupon).toHaveBeenCalledTimes(1);
    expect(host.textContent).not.toContain('Discount (SPRING)');
    expectCheckoutKept();
    expect(placeOrder).not.toHaveBeenCalled();
  });

  it('keeps them, and the code typed, when the coupon is refused — and says why', async () => {
    couponOutcome = { outcome: 'rejected', reason: 'expired' };
    await fillCheckout();
    await act(async () => type(field('input[name="couponCode"]'), 'OLD10'));
    await press('Apply');
    expectCheckoutKept();
    expect(field<HTMLInputElement>('input[name="couponCode"]').value).toBe('OLD10');
    const alert = field('[role="alert"]');
    expect(alert.textContent).toBe('This coupon has expired.');
    expect(
      field<HTMLInputElement>('input[name="couponCode"]').getAttribute('aria-describedby'),
    ).toContain(alert.id);
    expect(field<HTMLInputElement>('input[name="couponCode"]').getAttribute('aria-invalid')).toBe(
      'true',
    );
  });

  it('announces the applied and the removed coupon in a status region present before either', async () => {
    const status = field('[role="status"]');
    expect(status.textContent).toBe('');
    await act(async () => type(field('input[name="couponCode"]'), 'SPRING'));
    await press('Apply');
    expect(field('[role="status"]')).toBe(status);
    expect(status.textContent).toContain('SPRING');
    await press('Remove');
    expect(field('[role="status"]')).toBe(status);
    expect(status.textContent).toBe('Coupon removed.');
  });
});
