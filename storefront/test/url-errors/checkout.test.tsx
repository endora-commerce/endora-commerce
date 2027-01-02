// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { CheckoutPayer } from '@endora-commerce/contracts';
import type { CartSummary } from '../../lib/api/cart';
import type { DeliveryMethodSummary, PaymentMethodSummary } from '../../lib/api/methods';
import type { OrderTotalPreview } from '../../lib/api/orders';
import { StorefrontApiError } from '../../lib/api/client';
import { formatMoney } from '../../lib/i18n/money';
import { visibleText } from '../account/i18n/text';
import { actionsOf, form, redirectOf } from './actions';

/**
 * Issue #745 (and its comment) — checkout sent the placement refusal to
 * `/checkout/failure?reason=<sentence>`, and the failure page rendered it, so
 * a crafted link put any text under "We could not complete your order". The
 * reason is a code now. The same holds for `/checkout?couponError=`, and for
 * the failure page's pay-again, which lands on `/orders/:id?error=`.
 */

let locale = 'en-US';
let failure: Error | null = null;
let methodsAvailable = false;
let displayMode = 'net_only';
let cart: CartSummary;
let deliveryMethods: DeliveryMethodSummary[];
let paymentMethods: PaymentMethodSummary[];
let checkoutPayers: CheckoutPayer[];
let payerPaymentMethods: PaymentMethodSummary[];
let previewReply: (deliveryMethodId: string, paymentMethodId: string) => Response | Promise<Response>;
let placementReply: (() => Response) | null;
let retry: { opened: boolean; nextAction: { kind: string; url?: string } } = { opened: true, nextAction: { kind: 'none' } };

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let removedCoupon: string | null = null;
vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
  setRemovedCouponFlash: async (code: string | null) => {
    removedCoupon = code;
  },
  readRemovedCouponFlash: async () => removedCoupon,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale, salesChannelCode: 'pl-shop', viewerSession: 'sess' }, modules: { isPresent: (id: string) => id !== 'product_reviews', presentIds: [], absentIds: [] } }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/cart', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api/cart')>(),
  getCart: async () => ({ cart }),
  applyCartCoupon: async () => ({ outcome: 'rejected', reason: 'expired' }),
  clearCartCoupon: async () => undefined,
}));
vi.mock('../../lib/api/organization', () => ({
  listAddresses: async () => [],
  createAddress: async () => ({ id: 'a1' }),
}));
// `specs/182-related-payers/` — no related payers: the checkout without a *Paid by* choice.
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => checkoutPayers }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => methodsAvailable ? deliveryMethods : [],
  listPaymentMethods: async () => methodsAvailable ? paymentMethods : [],
  listPaymentMethodsForPayer: async () => payerPaymentMethods,
}));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'pricing_unavailable', getProductDisplayMode: async () => ({ displayMode }) }));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [] }));
vi.mock('../../lib/api/orders', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api/orders')>(),
  getMyOrder: async (_session: string, id: string) => ({
    id,
    businessId: 'ORD-1',
    paymentStatus: 'failed',
    paymentMethod: { kind: 'gateway' },
  }),
}));
vi.mock('../../lib/api/payments', () => ({
  retryOrderPayment: async () => {
    if (failure) throw failure;
    return retry;
  },
}));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
// Issue #3642 — the checkout draft has its own suite (`test/checkout/checkout-draft.test.tsx`);
// here it is held still so the requests these cases count are the ones they are about.
vi.mock('../../lib/api/checkout-draft', () => ({
  readCheckoutDraft: async () => null,
  writeCheckoutDraft: async () => undefined,
  clearCheckoutDraft: async () => undefined,
}));
vi.mock('../../lib/api/quick-order', () => ({ getResolvedQuickOrderDefaults: async () => null }));
vi.mock('../../lib/api/account', () => ({ getMe: async () => ({ organization: { name: 'Acme', isPersonal: false } }) }));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({ BeginCheckoutTracker: () => null }));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');
const { default: FailurePage } = await import('../../app/(commerce)/checkout/failure/page');

function basket(currencies: string[] = ['PLN']): CartSummary {
  const subtotal = 30 * currencies.length;
  return {
    id: 'c1',
    customerAccountId: 'acc-1',
    organizationId: 'org-1',
    anonymousCartToken: null,
    items: currencies.map((currency, i) => ({ id: `l${i + 1}`, productId: `p${i + 1}`, variantId: null, quantity: 3,
      unitPrice: { amount: 10, currency }, productName: i === 0 ? 'Bolt' : 'Nut' })),
    itemCount: currencies.length,
    subtotal: { amount: subtotal, currency: currencies[0]! },
    grandTotal: { amount: subtotal, currency: currencies[0]! },
  };
}

function delivery(id: string, currency: string): DeliveryMethodSummary {
  return { id, code: id, name: { default: id }, cost: { amount: 0, currency }, status: 'active', adapter: 'personal_pickup', rendererKey: null };
}

function okPreview(totals: Partial<OrderTotalPreview> = {}): Response {
  return Response.json({ data: {
    subtotal: cart.subtotal.amount, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0,
    total: cart.subtotal.amount, currency: 'PLN', belowMinimumLines: [], quoteCommitmentRefusal: null,
    ...totals,
  } });
}

function orderPlaced(): Response {
  return Response.json({ data: { id: 'o1', nextAction: { kind: 'none' } } }, { status: 201 });
}

const backendSentence = 'Raw backend explanation must not be shown.';
function refusal(code: string, details?: StorefrontApiError['details'], status = 409, message = backendSentence): Response {
  return Response.json({ error: { code, message, details, requestId: 'req_checkout' } }, { status });
}

const previewPath = '/api/v1/orders/preview-total';
const placementPath = '/api/v1/orders';
const requests: Array<{ path: string; method: string | undefined; body: Record<string, unknown> }> = [];
const fetchBackend = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
  requests.push({ path, method: init?.method, body });
  if (path === previewPath && init?.method === 'POST') return previewReply(String(body.deliveryMethodId), String(body.paymentMethodId));
  if (path === placementPath && init?.method === 'POST') {
    if (placementReply) return placementReply();
    if (failure instanceof StorefrontApiError) return refusal(failure.code, failure.details, failure.status, failure.message);
    throw failure ?? new Error('fetch failed');
  }
  throw new Error(`Unexpected checkout test request: ${init?.method} ${path}`);
});

function checkoutPage(sp: Record<string, string> = {}) {
  return CheckoutPage({ searchParams: Promise.resolve(sp) });
}

async function checkoutText(sp: Record<string, string>): Promise<string> {
  return visibleText(renderToString(<>{await checkoutPage(sp)}</>));
}

async function failureText(sp: Record<string, string | string[]>): Promise<string> {
  const tree = await FailurePage({ searchParams: Promise.resolve(sp) });
  return visibleText(renderToString(<>{tree}</>));
}

beforeEach(() => {
  locale = 'en-US';
  removedCoupon = null;
  failure = null;
  methodsAvailable = false;
  displayMode = 'net_only';
  cart = basket();
  deliveryMethods = [delivery('delivery-1', 'PLN')];
  paymentMethods = [{ id: 'payment-1', code: 'transfer', name: { 'en-US': 'Transfer' }, kind: 'bank_transfer', status: 'active', adapter: 'bank_transfer', additionalPrice: 0, rendererKey: null }];
  checkoutPayers = [];
  payerPaymentMethods = [];
  previewReply = () => okPreview();
  placementReply = null;
  requests.length = 0;
  vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
  vi.stubGlobal('fetch', fetchBackend);
  retry = { opened: true, nextAction: { kind: 'none' } };
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

const deliveryMismatch = { orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' };
const mixedMismatch = { orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] };
const offDefaultMismatch = { orderCurrency: 'PLN', lineCurrencies: ['EUR'] };
const untrustedDetail = 'UNTRUSTED_CURRENCY_DIAGNOSTIC';
const malformedMismatchDetails = [
  { orderCurrency: untrustedDetail, lineCurrencies: ['EUR'], deliveryMethodCurrency: 'EUR' },
  { ...offDefaultMismatch, deliveryMethodCurrency: untrustedDetail },
  { ...offDefaultMismatch, lineCurrencies: [untrustedDetail] },
];
const lineRefusals = [
  ['mixed', mixedMismatch],
  ['homogeneous off-default', offDefaultMismatch],
] as const;
const copy = [
  { language: 'en-US', delivery: /choose (?:a|another) delivery method\b[^.!]*\bPLN/i,
    chooseDelivery: /(?:choose|select|change)\b[^.!]*delivery method/i,
    previewFallback: 'The selected delivery method no longer matches your basket’s currency',
    several: /(?:different|multiple|several) currencies|more than one currency/i, cartChanged: 'Your cart changed while you were ordering', busy: 'Nothing was ordered or sent, and nothing was charged', cartOrdered: 'The order from this cart has already been placed', changed: 'The prices in your cart have changed',
    offDefault: /(?:cannot|can[’']t) (?:be )?order(?:ed)?\b[^.!]*\b(?:shop|store)[^.!]*\bcurrent currency/i,
    seller: /contact (?:the|your) seller/i, tryAgain: 'Try again', backToCart: 'Back to cart',
    subtotal: 'Products net', netTotal: 'Net total', placeOrder: 'Place order' },
  { language: 'pl-PL', delivery: /wybierz\b[^.!]*metodę dostawy\b[^.!]*\bPLN/i,
    chooseDelivery: /(?:wybierz|zmień)\b[^.!]*metodę dostawy/i,
    previewFallback: 'Wybrana metoda dostawy nie odpowiada już walucie koszyka',
    several: /(?:różnych|wielu|kilku) walutach|więcej niż jednej walucie/i, cartChanged: 'Twój koszyk zmienił się w trakcie składania zamówienia', busy: 'Nic nie zostało zamówione ani wysłane i nie pobrano żadnej opłaty', cartOrdered: 'Zamówienie z tego koszyka zostało już złożone', changed: 'Ceny w Twoim koszyku uległy zmianie',
    offDefault: /nie (?:można|możesz)\b[^.!]*(?:zamówić|złożyć zamówienia)[^.!]*\b(?:aktualnej|obecnej|bieżącej) walucie sklepu/i,
    seller: /skontaktuj się ze? sprzedawcą/i, tryAgain: 'Spróbuj ponownie', backToCart: 'Wróć do koszyka',
    subtotal: 'Produkty netto', netTotal: 'Razem netto', placeOrder: 'Złóż zamówienie' },
] as const;

function expectLineGuidance(out: string, kind: (typeof lineRefusals)[number][0], words: (typeof copy)[number]) {
  if (kind === 'mixed') {
    expect.soft(out).toMatch(words.several);
    expect.soft(out).toMatch(/\bPLN\b/);
  } else {
    expect.soft(out).toMatch(words.offDefault);
    expect.soft(out).toMatch(words.seller);
    expect.soft(out).not.toMatch(words.several);
  }
  expect.soft(out).not.toMatch(words.chooseDelivery);
  expect.soft(out).not.toContain(backendSentence);
}

function previewedDeliveryIds() {
  return requests.filter(({ path }) => path === previewPath).map(({ body }) => body.deliveryMethodId);
}

function placementRequests() {
  return requests.filter(({ path }) => path === placementPath);
}

function placeButton(host: ParentNode, label: string) {
  return [...host.querySelectorAll<HTMLButtonElement>('button[type="submit"]')].find((button) => button.textContent?.trim() === label);
}

function pln(amount: number): string {
  return formatMoney(amount, 'PLN', locale).replace(/\s+/g, ' ');
}

function markup(tree: ReactNode) {
  const host = document.createElement('div');
  host.innerHTML = renderToString(<>{tree}</>);
  return host;
}

function checkoutDisplay(host: HTMLElement): string {
  // DOM serialization writes the formatter's nonbreaking space as &nbsp;.
  return visibleText(host.innerHTML.replaceAll('&nbsp;', ' '));
}

async function checkoutMarkup() {
  return markup(await checkoutPage());
}

function submitCheckout(page: ReactNode, deliveryMethodId: string): Promise<string> {
  const action = actionsOf(page).get('submitAction')!;
  return redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on',
    deliveryMethodId, paymentMethodId: 'payment-1' }) as never));
}

describe.each(copy)('checkout currency recovery ($language)', (words) => {
  beforeEach(() => {
    locale = words.language;
    methodsAvailable = true;
  });

  it('explains a delivery refusal and rechecks the actual compatible radio selection', async () => {
    // Simulate an option cached by the buyer just before its currency changed.
    const formerSelection = 'delivery-old';
    const compatible = 'delivery-pln';
    deliveryMethods = [delivery(formerSelection, 'PLN'), delivery(compatible, 'PLN')];
    previewReply = (methodId) => methodId === compatible
      ? okPreview({ subtotal: 42.75, total: 42.75 })
      : refusal('ORDER_CURRENCY_MISMATCH', deliveryMismatch);
    const page = await checkoutPage();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => root.render(page));
      expect(previewedDeliveryIds()[0]).toBe(formerSelection);
      const refused = visibleText(host.innerHTML);
      expect.soft(refused).toMatch(words.delivery);
      expect.soft(refused).not.toMatch(words.several);
      expect.soft(refused).not.toMatch(words.seller);
      expect.soft(refused).not.toContain(backendSentence);
      expect.soft(refused).not.toContain(words.subtotal);
      expect.soft(refused).not.toContain(words.netTotal);
      expect.soft(placeButton(host, words.placeOrder)?.disabled).toBe(true);

      const radio = host.querySelector<HTMLInputElement>(`input[name="deliveryMethodId"][value="${compatible}"]`);
      expect(radio?.disabled).toBe(false);
      await act(async () => radio!.click());
      expect(radio!.checked).toBe(true);
      expect.soft(previewedDeliveryIds()).toContain(compatible);
      const recovered = checkoutDisplay(host);
      expect.soft(recovered).not.toMatch(words.chooseDelivery);
      expect.soft(recovered).not.toContain(words.previewFallback);
      expect.soft(recovered).toContain(words.subtotal);
      expect.soft(recovered).toContain(pln(42.75));
      expect.soft(placeButton(host, words.placeOrder)?.disabled).toBe(false);
      expect.soft(placementRequests()).toEqual([]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('drops a stale paid method, previews the free alternative and keeps delivery selected', async () => {
    paymentMethods = [
      { ...paymentMethods[0]!, additionalPrice: 5, currency: 'PLN' },
      { ...paymentMethods[0]!, id: 'payment-2', code: 'free', name: { 'en-US': 'Free method' }, currency: null },
    ];
    previewReply = (_deliveryId, paymentId) => paymentId === 'payment-1'
      ? refusal('ORDER_CURRENCY_MISMATCH', {
          code: 'payment_surcharge_currency_mismatch', methodType: 'payment', orderCurrency: 'PLN',
          paymentCurrency: 'EUR', lineCurrencies: ['PLN'],
        }) : okPreview({ subtotal: 42.75, total: 42.75 });
    const host = await checkoutMarkup();
    expect(previewedDeliveryIds()).toEqual(['delivery-1', 'delivery-1']);
    expect(requests.filter(({ path }) => path === previewPath).map(({ body }) => body.paymentMethodId))
      .toEqual(['payment-1', 'payment-2']);
    expect(host.querySelector('input[value="payment-1"]')).toBeNull();
    expect(host.querySelector<HTMLInputElement>('input[value="payment-2"]')?.checked).toBe(true);
    expect(host.querySelector<HTMLInputElement>('input[value="delivery-1"]')?.checked).toBe(true);
    expect(checkoutDisplay(host)).toContain(pln(42.75));
    expect(placeButton(host, words.placeOrder)?.disabled).toBe(false);
    expect(placementRequests()).toEqual([]);
  });

  it('blocks with a payment notice when no compatible buyer method remains, then recovers with a payer', async () => {
    paymentMethods = [{ ...paymentMethods[0]!, additionalPrice: 5, currency: 'PLN' }];
    payerPaymentMethods = [{ ...paymentMethods[0]!, id: 'payer-free', additionalPrice: 0, currency: null }];
    checkoutPayers = [{
      payerOrganizationId: 'payer-1', name: 'Payer', taxId: 'PL1234567890', commercialTerms: 'buyer',
      billingAddresses: [{ id: 'payer-billing', recipientName: 'Payer', street: 'Street 1',
        city: 'City', postalCode: '00-001', country: 'PL', phone: null }],
      paymentMethodIds: null, creditAvailable: null, creditCurrency: null,
    }];
    previewReply = (_deliveryId, paymentId) => paymentId === 'payment-1'
      ? refusal('ORDER_CURRENCY_MISMATCH', {
          code: 'payment_surcharge_currency_mismatch', methodType: 'payment', orderCurrency: 'PLN',
          paymentCurrency: 'EUR', lineCurrencies: ['PLN'],
        }) : okPreview();
    const page = await checkoutPage();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => root.render(page));
      expect(placeButton(host, words.placeOrder)?.dataset.blocked).toBe('no-payment-method');
      const payer = host.querySelector<HTMLSelectElement>('select[name="payerOrganizationId"]')!;
      await act(async () => { payer.value = 'payer-1'; payer.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(host.querySelector<HTMLInputElement>('input[value="payer-free"]')?.checked).toBe(true);
      expect(placeButton(host, words.placeOrder)?.disabled).toBe(false);
      await act(async () => { payer.value = ''; payer.dispatchEvent(new Event('change', { bubbles: true })); });
      expect(placeButton(host, words.placeOrder)?.dataset.blocked).toBe('no-payment-method');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it.each(lineRefusals)('explains %s basket prices without suggesting another delivery method', async (kind, details) => {
    cart = basket(details.lineCurrencies);
    previewReply = () => refusal('ORDER_CURRENCY_MISMATCH', details);
    const host = await checkoutMarkup();
    const out = visibleText(host.innerHTML);
    const guidance = [...host.querySelectorAll('[role="alert"]')].map((alert) => alert.textContent).join(' ');

    expect.soft(previewedDeliveryIds()).toContain('delivery-1');
    expectLineGuidance(guidance, kind, words);
    expect.soft(guidance).not.toContain(words.previewFallback);
    expect.soft(out).not.toContain(words.subtotal);
    expect.soft(out).not.toContain(words.netTotal);
    expect.soft(placeButton(host, words.placeOrder)?.disabled).toBe(true);
    expect.soft(placementRequests()).toEqual([]);
  });

  it('uses successful preview totals for stale mixed snapshots and only places on explicit submission', async () => {
    cart = basket(['PLN', 'EUR']);
    cart.grandTotal = { amount: 58, currency: 'PLN' };
    const priced = { subtotal: 54, taxTotal: 12.42, total: 66.42, currency: 'PLN' };
    previewReply = () => okPreview(priced);
    placementReply = orderPlaced;
    const page = await checkoutPage();
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => root.render(page));
      const out = checkoutDisplay(host);
      expect.soft(previewedDeliveryIds()).toContain('delivery-1');
      expect.soft(host.querySelector<HTMLInputElement>('input[name="deliveryMethodId"][value="delivery-1"]')?.checked).toBe(true);
      expect.soft(out).not.toMatch(words.several);
      expect.soft(out).not.toMatch(words.chooseDelivery);
      expect.soft(out).not.toMatch(words.offDefault);
      expect.soft(out).not.toContain(words.changed);
      expect.soft(out).not.toContain(words.previewFallback);
      expect.soft(out).toContain(words.subtotal);
      expect.soft(out).toContain(pln(priced.subtotal));
      expect.soft(out).toContain(pln(priced.total));
      expect.soft(out).not.toContain(pln(cart.subtotal.amount));
      expect.soft(out).not.toContain(pln(cart.grandTotal.amount));
      expect.soft(placeButton(host, words.placeOrder)?.disabled).toBe(false);
      expect(placementRequests()).toEqual([]);

      expect(await submitCheckout(page, 'delivery-1')).toBe('/checkout/success?id=o1');
      expect(placementRequests()).toMatchObject([{ method: 'POST', body: { deliveryMethodId: 'delivery-1' } }]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });

  it('returns through the localized failure page to the basket refreshed by placement', async () => {
    cart = basket(['PLN', 'PLN']);
    const lines = [{ productId: 'p2', variantId: null, quantity: 3,
      previousUnitPrice: '10.0000', currentUnitPrice: '8.0000', currency: 'PLN' }];
    previewReply = () => okPreview({ subtotal: 54, total: 54 });
    placementReply = () => {
      // The backend refuses the POST, rolls back, and refreshes the stored basket.
      cart = { ...cart, items: cart.items.map((item) => item.id === 'l2'
        ? { ...item, unitPrice: { amount: 8, currency: 'PLN' } } : item),
      subtotal: { amount: 54, currency: 'PLN' }, grandTotal: { amount: 54, currency: 'PLN' } };
      placementReply = orderPlaced;
      return refusal('CART_PRICE_CHANGED', { lines });
    };

    const checkout = await checkoutPage();
    expect(placementRequests()).toEqual([]);
    const target = new URL(await submitCheckout(checkout, 'delivery-1'), 'http://store.test');
    expect(target.pathname).toBe('/checkout/failure');
    expect(target.searchParams.get('reason')).toBe('CART_PRICE_CHANGED');
    const failurePage = markup(await FailurePage({ searchParams: Promise.resolve(Object.fromEntries(target.searchParams)) }));
    expect(visibleText(failurePage.innerHTML)).toContain(words.changed);
    expect(visibleText(failurePage.innerHTML)).not.toContain(backendSentence);
    expect(failurePage.querySelector('a[href="/checkout"]')?.textContent).toContain(words.tryAgain);
    expect(failurePage.querySelector('a[href="/cart"]')?.textContent).toContain(words.backToCart);
    expect(placementRequests()).toHaveLength(1);

    // Follow Try again: a fresh preview, not a write or an automatic second placement.
    const retriedPage = await checkoutPage();
    const retried = markup(retriedPage);
    expect(previewedDeliveryIds()).toEqual(['delivery-1', 'delivery-1']);
    expect(checkoutDisplay(retried)).toContain(pln(54));
    expect(checkoutDisplay(retried)).not.toContain(words.changed);
    expect(placeButton(retried, words.placeOrder)?.disabled).toBe(false);
    expect(requests.map(({ path }) => path)).toEqual([previewPath, placementPath, previewPath]);
    expect(cart.items.map(({ quantity }) => quantity)).toEqual([3, 3]);
    expect(await submitCheckout(retriedPage, 'delivery-1')).toBe('/checkout/success?id=o1');
    expect(placementRequests()).toHaveLength(2);
  });

  it('tells that the cart changed, shows it as it is now, and places the order at the second attempt', async () => {
    cart = basket(['PLN', 'PLN']);
    placementReply = () => {
      // Another request changed the cart while the order was being placed; nothing was started.
      cart = { ...cart, items: cart.items.slice(0, 1), subtotal: { amount: 30, currency: 'PLN' }, grandTotal: { amount: 30, currency: 'PLN' } };
      placementReply = orderPlaced;
      return refusal('VERSION_CONFLICT', { code: 'cart_changed', cartId: 'c1' });
    };

    const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
    expect(target.pathname).toBe('/checkout/failure');
    expect(target.searchParams.get('reason')).toBe('VERSION_CONFLICT.cart_changed');
    const failurePage = markup(await FailurePage({ searchParams: Promise.resolve(Object.fromEntries(target.searchParams)) }));
    expect(visibleText(failurePage.innerHTML)).toContain(words.cartChanged);
    expect(failurePage.querySelector('a[href="/checkout"]')?.textContent).toContain(words.tryAgain);

    const again = await checkoutPage();
    expect(checkoutDisplay(markup(again))).toContain(pln(30));
    expect(await submitCheckout(again, 'delivery-1')).toBe('/checkout/success?id=o1');
    expect(placementRequests()).toHaveLength(2);
  });

  it('tells that nothing was ordered or charged when the shop is too busy, and leads back to the checkout', async () => {
    placementReply = () => {
      placementReply = orderPlaced;
      return refusal('VERSION_CONFLICT', { code: 'checkout_busy' });
    };
    const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
    expect(target.searchParams.get('reason')).toBe('VERSION_CONFLICT.checkout_busy');
    const failurePage = markup(await FailurePage({ searchParams: Promise.resolve(Object.fromEntries(target.searchParams)) }));
    expect(visibleText(failurePage.innerHTML)).toContain(words.busy);
    expect(failurePage.querySelector('a[href="/checkout"]')?.textContent).toContain(words.tryAgain);
    expect(await submitCheckout(await checkoutPage(), 'delivery-1')).toBe('/checkout/success?id=o1');
  });

  it('tells that the order is already placed and leads to the orders, not to a second one', async () => {
    placementReply = () => refusal('VERSION_CONFLICT', { code: 'cart_ordered', cartId: 'c1' });
    const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
    expect(target.searchParams.get('reason')).toBe('VERSION_CONFLICT.cart_ordered');
    const failurePage = markup(await FailurePage({ searchParams: Promise.resolve(Object.fromEntries(target.searchParams)) }));
    expect(visibleText(failurePage.innerHTML)).toContain(words.cartOrdered);
    expect(failurePage.querySelector('a[href="/orders"]')).not.toBeNull();
    expect(failurePage.querySelector('a[href="/checkout"]')).toBeNull();
  });
});

it.each([undefined, ...malformedMismatchDetails])('hides totals and keeps generic guidance for unusable preview details (%j)', async (details) => {
  methodsAvailable = true;
  previewReply = () => refusal('ORDER_CURRENCY_MISMATCH', details);
  const host = await checkoutMarkup();
  const out = visibleText(host.innerHTML);
  expect(out).toContain(copy[0].previewFallback);
  expect(out).not.toContain(untrustedDetail);
  expect(out).not.toContain('Subtotal');
  expect(out).not.toContain('Products net');
  expect(out).not.toContain('Net total');
  expect(placeButton(host, 'Place order')?.disabled).toBe(true);
});

it('labels the review’s line amounts net on a gross-only channel, and only there', async () => {
  methodsAvailable = true;
  const amount = formatMoney(cart.items[0]!.unitPrice.amount * cart.items[0]!.quantity, 'PLN', 'en-US').replace(/\s+/g, ' ');
  for (const [mode, labelled] of [['gross_only', true], ['net_only', false], ['both', false], ['none', false]] as const) {
    displayMode = mode;
    const text = (await checkoutText({})).replace(/\s+/g, ' ');
    expect(text, mode).toContain(amount);
    expect(text.includes(`${amount} net`), mode).toBe(labelled);
  }
});

it('keeps a newer delivery preview when an older selection finishes last', async () => {
  methodsAvailable = true;
  deliveryMethods = ['delivery-1', 'delivery-2', 'delivery-3'].map((id) => delivery(id, 'PLN'));
  let resolveOlder!: (response: Response) => void;
  const older = new Promise<Response>((resolve) => { resolveOlder = resolve; });
  previewReply = (id) => id === 'delivery-2' ? older : okPreview({ subtotal: 42.75, total: 42.75 });
  const page = await checkoutPage();
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  const radio = (id: string) => host.querySelector<HTMLInputElement>(`input[name="deliveryMethodId"][value="${id}"]`)!;
  try {
    await act(async () => root.render(page));
    await act(async () => radio('delivery-2').click());
    expect(previewedDeliveryIds()).toEqual(['delivery-1', 'delivery-2']);
    expect(placeButton(host, 'Place order')?.disabled).toBe(true);
    expect(checkoutDisplay(host)).not.toContain('Subtotal');
    expect(checkoutDisplay(host)).not.toContain('Products net');

    await act(async () => radio('delivery-3').click());
    expect(previewedDeliveryIds()).toEqual(['delivery-1', 'delivery-2', 'delivery-3']);
    await act(async () => resolveOlder(refusal('ORDER_CURRENCY_MISMATCH', deliveryMismatch)));
    expect(radio('delivery-3').checked).toBe(true);
    expect(placeButton(host, 'Place order')?.disabled).toBe(false);
    expect(checkoutDisplay(host)).toContain(pln(42.75));
    expect(checkoutDisplay(host)).not.toMatch(copy[0].chooseDelivery);
    expect(placementRequests()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

it('blocks checkout and hides stored totals when preview cannot confirm an orderable price', async () => {
  methodsAvailable = true;
  previewReply = () => refusal('CART_PRODUCT_UNPRICED', undefined, 422);
  const host = await checkoutMarkup();
  expect(placeButton(host, 'Place order')?.disabled).toBe(true);
  expect(checkoutDisplay(host)).not.toContain('Subtotal');
  expect(checkoutDisplay(host)).not.toContain('Products net');
  expect(checkoutDisplay(host)).not.toContain(backendSentence);
  expect(placementRequests()).toEqual([]);
});

it('previews when an Apple Pay-only checkout gains a selectable method after hydration', async () => {
  methodsAvailable = true;
  paymentMethods = [{ ...paymentMethods[0]!, code: 'acme_apple_pay', kind: 'gateway' }];
  vi.stubGlobal('ApplePaySession', { canMakePayments: () => true, supportsVersion: () => true });
  const page = await checkoutPage();
  expect(previewedDeliveryIds()).toEqual([]);
  const host = document.body.appendChild(document.createElement('div'));
  const root = createRoot(host);
  try {
    await act(async () => root.render(page));
    expect(requests).toMatchObject([{ path: previewPath, body: { paymentMethodId: 'payment-1' } }]);
    expect(placeButton(host, 'Place order')?.disabled).toBe(false);
    expect(placementRequests()).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});

describe('a crafted ?reason= never reaches the checkout failure page', () => {
  it.each(['Twoja rola wymaga akceptacji… zadzwoń pod 555 000 111', 'SOMETHING_ELSE', 'constructor'])(
    '%s',
    async (crafted) => {
      const out = await failureText({ reason: crafted });
      expect(out).not.toContain(crafted);
      expect(out).toContain('Something went wrong while placing your order');
    },
  );
});

describe('each placement code reads in English and Polish on the failure page', () => {
  it.each([
    [
      'ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted',
      'Your role requires approval of this cart before it can be ordered. Send it for approval first; a cart changed after it was approved must be sent again.',
      'Twoja rola wymaga akceptacji tego koszyka przed zamówieniem. Najpierw wyślij go do akceptacji; koszyk zmieniony po akceptacji trzeba wysłać ponownie.',
    ],
    [
      'CART_PRICE_CHANGED',
      'The prices in your cart have changed. Review your cart and place the order again.',
      'Ceny w Twoim koszyku uległy zmianie. Sprawdź koszyk i złóż zamówienie ponownie.',
    ],
    [
      'ORDER_CURRENCY_MISMATCH',
      'The basket prices and delivery method must use one currency. Review the basket; if its prices match, choose a delivery method in that currency.',
      'Ceny w koszyku i metoda dostawy muszą być w jednej walucie. Sprawdź koszyk; jeśli ceny są w jednej walucie, wybierz metodę dostawy w tej walucie.',
    ],
    [
      'LIMIT_INSUFFICIENT',
      'The available credit limit does not cover this order. Reduce the order or choose a different payment method.',
      'Dostępny limit kredytowy nie pokrywa wartości tego zamówienia. Zmniejsz zamówienie albo wybierz inną metodę płatności.',
    ],
    ['PLACE_FAILED', 'Could not place the order.', 'Nie udało się złożyć zamówienia.'],
  ])('%s', async (code, en, pl) => {
    expect(await failureText({ reason: code })).toContain(en);
    locale = 'pl-PL';
    expect(await failureText({ reason: code })).toContain(pl);
  });
});

/**
 * Issue #791 — the figures the backend's sentences carried come back as typed
 * values, validated when the page reads them; one out of shape is dropped and
 * the code reads as its bare sentence.
 */
describe('the failure page reads a refusal’s figures as typed values (issue #791)', () => {
  const limit = { reason: 'LIMIT_INSUFFICIENT', available: '1000.00', total: '1250.50', currency: 'PLN' };

  it('a credit-limit refusal names both amounts, in English and Polish', async () => {
    const en = await failureText(limit);
    expect(en).toContain('The available credit limit (PLN 1,000.00) does not cover this order (PLN 1,250.50).');
    locale = 'pl-PL';
    const pl = await failureText(limit);
    expect(pl).toContain('Dostępny limit kredytowy (1000,00 zł) nie pokrywa wartości tego zamówienia (1250,50 zł).');
  });

  it.each([
    { available: 'abc' },
    { available: '-50.00' },
    { total: 'NaN' },
    { total: '1e3' },
    { currency: 'pln' },
    { currency: 'ZŁ' },
    { currency: 'PLN<b>' },
    { currency: '' },
  ])('a figure out of shape (%o) reads as the bare sentence', async (crafted) => {
    const out = await failureText({ ...limit, ...crafted });
    expect(out).toContain(
      'The available credit limit does not cover this order. Reduce the order or choose a different payment method.',
    );
    expect(out).not.toContain('NaN');
    expect(out).not.toContain('abc');
  });

  it('a minimum refusal names the minimum, in English and Polish', async () => {
    const sp = { reason: 'PRODUCT_BELOW_MINIMUM_QUANTITY', min: '10' };
    expect(await failureText(sp)).toContain('A product is below its minimum order quantity (10 pcs).');
    locale = 'pl-PL';
    expect(await failureText(sp)).toContain('Ilość produktu jest poniżej minimalnej ilości zamówienia (10 szt.).');
  });

  it('a packaging-unit minimum names the number of units, never a unit name', async () => {
    const sp = { reason: 'PACKAGING_UNIT_BELOW_MINIMUM_QUANTITY', min: '2' };
    expect(await failureText(sp)).toContain('A product must be ordered in more packaging units (minimum: 2).');
    locale = 'pl-PL';
    expect(await failureText(sp)).toContain('Produkt trzeba zamówić w większej liczbie jednostek opakowania (minimum: 2).');
  });

  it('a minimum out of shape reads as the bare sentence', async () => {
    const out = await failureText({ reason: 'PRODUCT_BELOW_MINIMUM_QUANTITY', min: '10 pcs, call 555' });
    expect(out).not.toContain('call 555');
    expect(out).toContain('A product is below its minimum order quantity. Increase the quantity and try again.');
  });

  it('figures beside a code that carries none are ignored', async () => {
    const out = await failureText({ reason: 'CART_PRICE_CHANGED', min: '10', available: '1.00', total: '2.00', currency: 'PLN' });
    expect(out).toContain('The prices in your cart have changed. Review your cart and place the order again.');
    expect(out).not.toContain('10 pcs');
  });

  it('the placement carries the credit-limit figures beside the code', async () => {
    failure = new StorefrontApiError(409, 'LIMIT_INSUFFICIENT', 'Dostępny limit kredytowy…', undefined, {
      availableAmount: '1000.00',
      orderTotal: '1250.50',
      currency: 'PLN',
    });
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const action = actionsOf(tree).get('submitAction')!;
    expect(await redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on' }) as never))).toBe(
      '/checkout/failure?reason=LIMIT_INSUFFICIENT&available=1000.00&total=1250.50&currency=PLN',
    );
  });

  // Architect ruling on #831 (Q2): a limit lowered below what is already used has a negative
  // available amount; the figure written is clamped at 0, and the reader stays strict.
  it('a negative available amount is written as 0', async () => {
    failure = new StorefrontApiError(409, 'LIMIT_INSUFFICIENT', 'Dostępny limit kredytowy…', undefined, {
      availableAmount: '-50.00',
      orderTotal: '1250.50',
      currency: 'PLN',
    });
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const action = actionsOf(tree).get('submitAction')!;
    const to = await redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on' }) as never));
    expect(to).toBe('/checkout/failure?reason=LIMIT_INSUFFICIENT&available=0&total=1250.50&currency=PLN');
    const out = await failureText(Object.fromEntries(new URL(to, 'http://x').searchParams));
    expect(out).toContain('The available credit limit (PLN 0.00) does not cover this order (PLN 1,250.50).');
  });

  it('the placement carries the minimum beside the code', async () => {
    failure = new StorefrontApiError(422, 'PRODUCT_BELOW_MINIMUM_QUANTITY', '"Bolt" has a minimum…', undefined, {
      productName: 'Bolt',
      minimum: 10,
    });
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const action = actionsOf(tree).get('submitAction')!;
    expect(await redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on' }) as never))).toBe(
      '/checkout/failure?reason=PRODUCT_BELOW_MINIMUM_QUANTITY&min=10',
    );
  });
});

/** Issue #832 — the order-minimum-value refusal's figures, as typed values validated on read. */
describe('the failure page names an order-minimum-value refusal’s figures (issue #832)', () => {
  const below = { reason: 'ORDER_BELOW_MINIMUM_VALUE', minValue: '100.00', subtotal: '80.00', currency: 'PLN' };

  it('names the subtotal and the minimum, in English and Polish', async () => {
    expect(await failureText(below)).toContain(
      'The value of the order (PLN 80.00) is below the minimum order value of this store (PLN 100.00).',
    );
    locale = 'pl-PL';
    expect(await failureText(below)).toContain(
      'Wartość zamówienia (80,00 zł) jest niższa od minimalnej wartości zamówienia w tym sklepie (100,00 zł).',
    );
  });

  it.each([
    { minValue: 'abc' },
    { minValue: '1e3' },
    { subtotal: 'NaN' },
    { subtotal: '-5' },
    { subtotal: '80.005' },
    { currency: 'pln' },
    { currency: 'PLN<b>' },
  ])('a figure out of shape (%o) reads as the bare sentence', async (crafted) => {
    const out = await failureText({ ...below, ...crafted });
    expect(out).toContain('The value of the order is below the minimum order value of this store.');
    expect(out).not.toContain('NaN');
  });

  it('the placement carries the figures beside the code', async () => {
    failure = new StorefrontApiError(422, 'ORDER_BELOW_MINIMUM_VALUE', 'Order total 80.00 is below the minimum 100.00…', undefined, {
      minimum: '100.00',
      subtotal: '80.00',
      currency: 'PLN',
    });
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const action = actionsOf(tree).get('submitAction')!;
    expect(await redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on' }) as never))).toBe(
      '/checkout/failure?reason=ORDER_BELOW_MINIMUM_VALUE&minValue=100.00&subtotal=80.00&currency=PLN',
    );
  });
});

describe('checkout’s placement redirects with a code, never a sentence', () => {
  async function submit(): Promise<string> {
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const action = actionsOf(tree).get('submitAction')!;
    return redirectOf(() => action(form({ deliveryAddressId: 'a1', billingSameAsShipping: 'on' }) as never));
  }

  it('carries the refinement of an approval refusal', async () => {
    failure = new StorefrontApiError(409, 'ORDER_CART_APPROVAL_REQUIRED', 'Twoja rola wymaga akceptacji…', undefined, {
      code: 'cart_approval_not_submitted',
    });
    expect(await submit()).toBe('/checkout/failure?reason=ORDER_CART_APPROVAL_REQUIRED.cart_approval_not_submitted');
  });

  // Issue #3638 — the coupon's code goes in a cookie: a URL carries no text a buyer or an operator wrote.
  it.each([
    ['en-US', 'The coupon SPRING no longer applies and was removed from your cart, so the order was not placed. This coupon has been used the maximum number of times. The order now costs PLN 39.98. You can place it again at this price.'],
    ['pl-PL', 'Kupon SPRING już nie obowiązuje i został usunięty z koszyka, więc zamówienie nie zostało złożone. Ten kupon został już wykorzystany maksymalną liczbę razy. Zamówienie kosztuje teraz 39,98 zł. Możesz je złożyć ponownie w tej cenie.'],
  ])('names the coupon a refused order lost, why, and the new total (%s)', async (language, sentence) => {
    locale = language;
    failure = new StorefrontApiError(409, 'ORDER_COUPON_REMOVED', 'The coupon SPRING…', undefined, {
      couponCode: 'SPRING', reason: 'usage_limit_reached', total: '39.98', currency: 'PLN', cartId: 'c1',
    });
    const target = new URL(await submit(), 'http://store.test');
    expect(target.pathname + target.search).toBe(
      '/checkout/failure?reason=ORDER_COUPON_REMOVED&why=usage_limit_reached&total=39.98&currency=PLN',
    );
    const query = Object.fromEntries(target.searchParams);
    expect((await failureText(query)).replace(/\s+/gu, ' ')).toContain(sentence);
    removedCoupon = null;
    const bare = await failureText({ ...query, why: untrustedDetail });
    expect(bare).not.toContain('SPRING');
    expect(bare).not.toContain(untrustedDetail);
    expect(bare).toMatch(/39[.,]98/);
  });

  it.each([
    ['wrong_organization', 'This coupon is not available for your organization.'],
    ['wrong_customer_group', 'This coupon is not available for your customer group.'],
  ])('says whom the coupon is not for: %s', async (why, sentence) => {
    removedCoupon = 'SPRING';
    expect(await failureText({ reason: 'ORDER_COUPON_REMOVED', why, total: '39.98', currency: 'PLN' })).toContain(sentence);
  });

  it.each([
    ['ORDER_COUPON_REMOVED', false],
    ['ORDER_CART_APPROVAL_REQUIRED.cart_approval_coupon_dropped', false],
    ['PROMOTION_USAGE_LIMIT_REACHED', false],
    ['CART_PRICE_CHANGED', false],
    ['VERSION_CONFLICT.cart_changed', false],
    ['VERSION_CONFLICT.cart_organization_changed', false],
    ['VERSION_CONFLICT.cart_busy', true],
    ['ORDER_CART_APPROVAL_REQUIRED.cart_approval_pending', true],
    ['ORDER_DELIVERY_METHOD_UNAVAILABLE', true],
    ['PLACE_FAILED', true],
  ])('says that the cart is unchanged only after a refusal that left it so: %s', async (reason, unchanged) => {
    const text = await failureText({ reason });
    expect(text.toLowerCase()).toContain('nothing was charged');
    expect(text.includes('Your cart is unchanged')).toBe(unchanged);
  });

  it('carries PLACE_FAILED for anything it cannot name', async () => {
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    expect(await submit()).toBe('/checkout/failure?reason=PLACE_FAILED');
    failure = null;
    expect(await submit()).toBe('/checkout/failure?reason=PLACE_FAILED');
  });
});

describe('currency refusals from the placement POST', () => {
  it.each([undefined, untrustedDetail, ['PLN', 'EUR']])('drops missing, invalid or repeated URL currency hints (%j)', async (currency) => {
    const figures = currency === undefined ? {} : { currency };
    const out = await failureText({ reason: 'ORDER_CURRENCY_MISMATCH.off_default_prices', ...figures });
    expect(out).toContain('The basket prices and delivery method must use one currency.');
    expect(out).not.toContain(untrustedDetail);
    expect(out).not.toMatch(copy[0].seller);
    expect(out).not.toMatch(/\b(?:PLN|EUR)\b/);
  });

  it('ignores an unknown currency reason even with a valid currency hint', async () => {
    const out = await failureText({ reason: 'ORDER_CURRENCY_MISMATCH.unknown', currency: 'PLN' });
    expect(out).not.toContain('ORDER_CURRENCY_MISMATCH');
    expect(out).not.toContain('PLN');
  });

  it.each(copy)('preserves a delivery refusal through the localized failure page ($language)', async (words) => {
    locale = words.language;
    methodsAvailable = true;
    // The preview succeeded, but the method changed currency before placement.
    placementReply = () => refusal('ORDER_CURRENCY_MISMATCH', deliveryMismatch);
    const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
    expect(placementRequests()).toMatchObject([{ method: 'POST', body: { deliveryMethodId: 'delivery-1' } }]);
    expect(target.pathname).toBe('/checkout/failure');
    expect(target.searchParams.get('reason')).toMatch(/^ORDER_CURRENCY_MISMATCH(?:\.[a-z_]+)?$/);
    const diagnostics = [...target.searchParams.values()].join(' ');
    expect(diagnostics).not.toContain(backendSentence);
    expect(diagnostics).not.toContain('req_checkout');
    const out = await failureText(Object.fromEntries(target.searchParams));
    expect.soft(out).toMatch(words.delivery);
    expect.soft(out).not.toMatch(words.several);
    expect.soft(out).not.toMatch(words.seller);
    expect.soft(out).not.toContain(backendSentence);
  });

  describe.each(copy)('localized line refusals ($language)', (words) => {
    it.each(lineRefusals)('preserves the %s price refusal through the failure page', async (kind, details) => {
      locale = words.language;
      methodsAvailable = true;
      placementReply = () => refusal('ORDER_CURRENCY_MISMATCH', { ...details, internalNote: untrustedDetail });
      const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
      expect(placementRequests()).toHaveLength(1);
      expect(target.pathname).toBe('/checkout/failure');
      expect(target.searchParams.get('reason')).toMatch(/^ORDER_CURRENCY_MISMATCH(?:\.[a-z_]+)?$/);
      const diagnostics = [...target.searchParams.values()].join(' ');
      expect(diagnostics).not.toContain(backendSentence);
      expect(diagnostics).not.toContain(untrustedDetail);
      expect(diagnostics).not.toContain('req_checkout');
      expectLineGuidance(await failureText(Object.fromEntries(target.searchParams)), kind, words);
    });
  });

  it.each([undefined, ...malformedMismatchDetails])('keeps generic currency recovery with unusable placement details (%j)', async (details) => {
    placementReply = () => refusal('ORDER_CURRENCY_MISMATCH', details);
    const target = new URL(await submitCheckout(await checkoutPage(), 'delivery-1'), 'http://store.test');
    expect(target.pathname).toBe('/checkout/failure');
    expect(target.search).toBe('?reason=ORDER_CURRENCY_MISMATCH');
    const out = await failureText(Object.fromEntries(target.searchParams));
    expect(out).toContain('The basket prices and delivery method must use one currency.');
    expect(out).not.toContain(backendSentence);
    expect(out).not.toContain(untrustedDetail);
  });

  it('previews and places a compatible checkout', async () => {
    methodsAvailable = true;
    placementReply = orderPlaced;
    const host = await checkoutMarkup();
    expect(visibleText(host.innerHTML)).toContain('Products net');
    expect(placeButton(host, 'Place order')?.disabled).toBe(false);
    expect(placementRequests()).toEqual([]);
    expect(await submitCheckout(await checkoutPage(), 'delivery-1')).toBe('/checkout/success?id=o1');
    expect(placementRequests()).toMatchObject([{ method: 'POST', body: { deliveryMethodId: 'delivery-1' } }]);
  });
});

describe('checkout’s ?error= and ?couponError= never echo the URL', () => {
  it('a crafted ?error= shows nothing — no checkout action produces one', async () => {
    const out = await checkoutText({ error: 'Pay to IBAN PL00 0000' });
    expect(out).not.toContain('Pay to IBAN');
  });

  // Issue #1250 — the coupon action answers its refusal as state, so the parameter is not read.
  it('a crafted ?couponError= shows nothing', async () => {
    const out = await checkoutText({ couponError: 'Use code FREE at evil.example' });
    expect(out).not.toContain('evil.example');
    expect(out).not.toContain('This coupon could not be applied.');
  });

  it('a coupon refusal answers its reason worded in the page language, never a redirect', async () => {
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const coupon = actionsOf(tree).get('couponAction')! as unknown as (
      prev: null,
      data: FormData,
    ) => Promise<{ outcome: string; message: string | null }>;
    expect(await coupon(null, form({ couponCode: 'SPRING', couponIntent: 'apply' }))).toEqual({
      outcome: 'rejected',
      code: 'SPRING',
      message: 'This coupon has expired.',
    });
    locale = 'pl-PL';
    expect((await coupon(null, form({ couponCode: 'SPRING', couponIntent: 'apply' }))).message).toBe('Ten kupon wygasł.');
  });
});

describe('the failure page’s pay-again lands on the order with a code', () => {
  async function payAgain(): Promise<string> {
    const tree = await FailurePage({ searchParams: Promise.resolve({ id: 'o1', outcome: 'failed' }) });
    const action = actionsOf(tree).get('payAgainAction')!;
    return redirectOf(() => action(form({ id: 'o1' }) as never));
  }

  it('goes back to the gateway page of an attempt that is still open', async () => {
    retry = { opened: false, nextAction: { kind: 'redirect', url: 'https://psp.example/pay/1' } };
    expect(await payAgain()).toBe('https://psp.example/pay/1');
  });

  it('carries PAYMENT_RETRY_IN_PROGRESS when no new attempt opened', async () => {
    retry = { opened: false, nextAction: { kind: 'none' } };
    expect(await payAgain()).toBe('/orders/o1?error=PAYMENT_RETRY_IN_PROGRESS');
  });

  it('carries the API code it names, or PAYMENT_RETRY_FAILED', async () => {
    failure = new StorefrontApiError(409, 'PAYMENT_NOT_DUE', 'This order is not awaiting payment.');
    expect(await payAgain()).toBe('/orders/o1?error=PAYMENT_NOT_DUE');
    failure = new StorefrontApiError(500, 'INTERNAL', 'Database exploded.');
    expect(await payAgain()).toBe('/orders/o1?error=PAYMENT_RETRY_FAILED');
  });
});

// Issue #3654 — the checkout sends the total it shows, and an order that costs more comes back to it.
describe('an order that costs more than the checkout showed', () => {
  const told = (host: HTMLElement) => ({
    amount: host.querySelector<HTMLInputElement>('input[name="expectedTotal"]')?.value,
    currency: host.querySelector<HTMLInputElement>('input[name="expectedTotalCurrency"]')?.value,
  });
  const alerts = (host: HTMLElement) => [...host.querySelectorAll('[role="alert"]')].map((el) => el.textContent)
    .join(' ').replace(/\s+/gu, ' ');
  const place = async (page: ReactNode, host: HTMLElement): Promise<string> => {
    const { amount, currency } = told(host);
    return redirectOf(() => actionsOf(page).get('submitAction')!(form({
      deliveryAddressId: 'a1', billingSameAsShipping: 'on', deliveryMethodId: 'delivery-1', paymentMethodId: 'payment-1',
      ...(amount && currency ? { expectedTotal: amount, expectedTotalCurrency: currency } : {}),
    }) as never));
  };
  const costs = (total: string) => () => refusal('ORDER_TOTAL_INCREASED', {
    expectedTotal: '30', expectedCurrency: 'PLN', total, currency: 'PLN', cartId: 'c1',
  });
  const bare = 'The price of the order went up while you were ordering, so it was not placed.';

  beforeEach(() => { methodsAvailable = true; });

  it.each([
    ['en-US', 'The order now costs PLN 45.00, more than the checkout showed, so it was not placed.'],
    ['pl-PL', 'Zamówienie kosztuje teraz 45,00 zł, czyli więcej, niż pokazywała kasa, więc nie zostało złożone.'],
  ])('comes back to the checkout, reads the new total and orders at it only when asked again (%s)', async (language, sentence) => {
    locale = language;
    previewReply = () => okPreview({ total: 30 });
    placementReply = costs('45.00');
    const page = await checkoutPage();
    const target = new URL(await place(page, markup(page)), 'http://store.test');
    expect(target.pathname + target.search).toBe('/checkout?error=ORDER_TOTAL_INCREASED&total=45.00&currency=PLN');
    expect(placementRequests()).toMatchObject([{ body: { expectedTotal: { amount: '30', currency: 'PLN' } } }]);

    previewReply = () => okPreview({ total: 45 });
    placementReply = orderPlaced;
    const again = await checkoutPage(Object.fromEntries(target.searchParams));
    const host = markup(again);
    expect(alerts(host)).toContain(sentence);
    expect(told(host)).toEqual({ amount: '45', currency: 'PLN' });
    expect(placementRequests()).toHaveLength(1);
    expect(await place(again, host)).toBe('/checkout/success?id=o1');
    expect(placementRequests()[1]).toMatchObject({ body: { expectedTotal: { amount: '45', currency: 'PLN' } } });
  });

  it.each([
    { total: '999.00', currency: 'PLN' },
    { total: '45.00', currency: 'EUR' },
    { total: untrustedDetail, currency: 'PLN' },
    { total: '45.00', currency: untrustedDetail },
    {},
  ])('never takes a total from the address over the one it works out (%j)', async (figures) => {
    previewReply = () => okPreview({ total: 45 });
    const host = markup(await checkoutPage({ error: 'ORDER_TOTAL_INCREASED', ...figures } as Record<string, string>));
    expect(alerts(host)).toContain(bare);
    expect(host.textContent).not.toContain(untrustedDetail);
    expect(host.textContent).not.toContain('999');
    expect(told(host)).toEqual({ amount: '45', currency: 'PLN' });
  });

  it('sends no total when it could show none, and the refused one when that is all the buyer saw', async () => {
    previewReply = () => refusal('INTERNAL', undefined, 500);
    const none = markup(await checkoutPage());
    expect(told(none)).toEqual({ amount: undefined, currency: undefined });
    const unreadable = markup(await checkoutPage({ error: 'ORDER_TOTAL_INCREASED', total: untrustedDetail, currency: 'PLN' }));
    expect(alerts(unreadable)).toContain(bare);
    expect(told(unreadable)).toEqual({ amount: undefined, currency: undefined });
    const refused = markup(await checkoutPage({ error: 'ORDER_TOTAL_INCREASED', total: '45.00', currency: 'PLN' }));
    expect(alerts(refused)).toContain('The order now costs PLN 45.00');
    expect(told(refused)).toEqual({ amount: '45', currency: 'PLN' });
  });

  it('reads no other code from the address', async () => {
    const host = markup(await checkoutPage({ error: 'LIMIT_INSUFFICIENT', available: '1', total: '45.00', currency: 'PLN' }));
    expect(alerts(host)).toBe('');
  });

  it('drops the sentence once the buyer chooses something else', async () => {
    deliveryMethods = [delivery('delivery-1', 'PLN'), delivery('delivery-2', 'PLN')];
    previewReply = () => okPreview({ total: 45 });
    const page = await checkoutPage({ error: 'ORDER_TOTAL_INCREASED', total: '45.00', currency: 'PLN' });
    const host = document.body.appendChild(document.createElement('div'));
    const root = createRoot(host);
    try {
      await act(async () => root.render(page));
      expect(alerts(host)).toContain('The order now costs PLN 45.00');
      await act(async () => host.querySelector<HTMLInputElement>('input[name="deliveryMethodId"][value="delivery-2"]')!.click());
      expect(alerts(host)).toBe('');
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  });
});
