// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { CartSummary } from '../../lib/api/cart';
import type { DeliveryMethodSummary, PaymentMethodSummary } from '../../lib/api/methods';
import { visibleText } from '../account/i18n/text';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * Issue #3642 — a refused placement sent the buyer to `/checkout/failure`, whose "Try again"
 * opened a fresh checkout: the note, the delivery and payment methods and the pickup point were
 * lost. The checkout action now keeps them with `orders` (`PUT /api/v1/checkout/draft`) on every
 * refusal, before it redirects, and drops them once an order is placed; the page reads them back
 * and fills the form. Nothing the buyer typed goes into a URL.
 *
 * The backend is a `fetch` double: these cases see exactly what the storefront asks of it.
 */

const CART_ID = '00000000-0000-4000-8000-00000000c001';
const PARCEL = '00000000-0000-4000-8000-00000000d001';
const COURIER = '00000000-0000-4000-8000-00000000d002';
const TRANSFER = '00000000-0000-4000-8000-00000000e001';
const CARD = '00000000-0000-4000-8000-00000000e002';
const NOTE = 'Please call 30 minutes before delivery: gate code 4471.';
const POINT_ID = 'WAW01A-LOCKER';
const POINT_LABEL = 'Locker by the station';

let locale = 'en-US';
let cart: CartSummary;
let deliveryMethods: DeliveryMethodSummary[];
let paymentMethods: PaymentMethodSummary[];
let storedDraft: unknown;
let draftRead: () => Response;
let draftWrite: (body: unknown) => Response;
let placementReply: () => Response;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale, salesChannelCode: 'pl-shop', viewerSession: 'sess' },
    modules: { isPresent: (id: string) => id !== 'product_reviews' && id !== 'related_payers', presentIds: [], absentIds: [] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/cart', async (importOriginal) => ({
  ...await importOriginal<typeof import('../../lib/api/cart')>(),
  getCart: async () => ({ cart }),
  applyCartCoupon: async () => ({ outcome: 'applied' }),
  clearCartCoupon: async () => undefined,
}));
vi.mock('../../lib/api/organization', () => ({
  listAddresses: async () => [],
  createAddress: async () => ({ id: 'a1' }),
}));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => [] }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => deliveryMethods,
  listPaymentMethods: async () => paymentMethods,
  listPaymentMethodsForPayer: async () => [],
}));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'pricing_unavailable', getProductDisplayMode: async () => ({ displayMode: 'net_only' }) }));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [] }));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
vi.mock('../../lib/api/quick-order', () => ({
  // The buyer's saved defaults point elsewhere: a matching draft wins over them.
  getResolvedQuickOrderDefaults: async () => ({ deliveryMethodId: COURIER, paymentMethodId: CARD }),
}));
vi.mock('../../lib/api/account', () => ({ getMe: async () => null }));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({ BeginCheckoutTracker: () => null }));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');

const DRAFT_PATH = '/api/v1/checkout/draft';
const requests: Array<{ path: string; method: string; body: unknown }> = [];

const fetchBackend = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const method = init?.method ?? 'GET';
  const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown;
  requests.push({ path, method, body });
  if (path === DRAFT_PATH && method === 'GET') return draftRead();
  if (path === DRAFT_PATH && method === 'PUT') return draftWrite(body);
  if (path === DRAFT_PATH && method === 'DELETE') return new Response(null, { status: 204 });
  if (path === '/api/v1/orders/preview-total') {
    return Response.json({ data: { subtotal: 30, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0,
      total: 30, currency: 'PLN', belowMinimumLines: [], quoteCommitmentRefusal: null } });
  }
  if (path === '/api/v1/orders' && method === 'POST') return placementReply();
  throw new Error(`Unexpected checkout test request: ${method} ${path}`);
});

function delivery(id: string, name: string): DeliveryMethodSummary {
  return { id, code: id, name: { 'en-US': name, 'pl-PL': `${name} PL` }, cost: { amount: 0, currency: 'PLN' }, status: 'active', adapter: 'personal_pickup', rendererKey: null };
}

function payment(id: string, name: string): PaymentMethodSummary {
  return { id, code: id, name: { 'en-US': name, 'pl-PL': `${name} PL` }, kind: 'bank_transfer', status: 'active', adapter: 'bank_transfer', additionalPrice: 0, rendererKey: null };
}

function basket(id = CART_ID): CartSummary {
  return {
    id,
    customerAccountId: 'acc-1',
    organizationId: 'org-1',
    anonymousCartToken: null,
    items: [{ id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 10, currency: 'PLN' }, productName: 'Bolt' }],
    itemCount: 1,
    subtotal: { amount: 30, currency: 'PLN' },
    grandTotal: { amount: 30, currency: 'PLN' },
  };
}

function refusal(code: string, details?: unknown, status = 409): Response {
  return Response.json({ error: { code, message: 'Backend sentence.', details, requestId: 'req_1' } }, { status });
}

function draftWith(overrides: Record<string, unknown> = {}) {
  return {
    cartId: CART_ID,
    customerNote: NOTE,
    deliveryMethodId: PARCEL,
    paymentMethodId: TRANSFER,
    deliveryPoint: { methodId: PARCEL, provider: 'lockers', pointId: POINT_ID, label: POINT_LABEL },
    labels: { deliveryMethod: 'Parcel locker', paymentMethod: 'Bank transfer' },
    ...overrides,
  };
}

const filledForm = () => form({
  deliveryAddressId: 'a1',
  billingSameAsShipping: 'on',
  deliveryMethodId: PARCEL,
  paymentMethodId: TRANSFER,
  customerNote: NOTE,
  deliveryPointProvider: 'lockers',
  deliveryPointId: POINT_ID,
  deliveryPointMethodId: PARCEL,
  deliveryPointLabel: POINT_LABEL,
});

async function submit(data: FormData = filledForm()): Promise<string> {
  const page = await CheckoutPage({ searchParams: Promise.resolve({}) });
  const action = actionsOf(page).get('submitAction')!;
  requests.length = 0;
  return redirectOf(() => action(data as never));
}

function draftWrites() {
  return requests.filter(({ path, method }) => path === DRAFT_PATH && method === 'PUT');
}

async function checkoutHost(): Promise<HTMLElement> {
  const tree: ReactNode = await CheckoutPage({ searchParams: Promise.resolve({}) });
  const host = document.createElement('div');
  host.innerHTML = renderToString(<>{tree}</>);
  return host;
}

function checked(host: HTMLElement, name: string): string | null {
  return host.querySelector<HTMLInputElement>(`input[type="radio"][name="${name}"][checked]`)?.value ?? null;
}

function noteOf(host: HTMLElement): string {
  return host.querySelector<HTMLTextAreaElement>('textarea[name="customerNote"]')?.value ?? '';
}

function statusText(host: HTMLElement): string {
  return [...host.querySelectorAll('[role="status"]')].map((node) => node.textContent ?? '').join(' ');
}

beforeEach(() => {
  locale = 'en-US';
  cart = basket();
  deliveryMethods = [delivery(COURIER, 'Courier'), delivery(PARCEL, 'Parcel locker')];
  paymentMethods = [payment(CARD, 'Card'), payment(TRANSFER, 'Bank transfer')];
  storedDraft = null;
  draftRead = () => Response.json({ data: storedDraft });
  draftWrite = (body) => {
    storedDraft = body;
    return Response.json({ data: body });
  };
  placementReply = () => refusal('CART_PRICE_CHANGED');
  requests.length = 0;
  vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
  vi.stubGlobal('fetch', fetchBackend);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('a refused placement keeps the buyer’s checkout choices (issue #3642)', () => {
  it.each([
    ['a known refusal code', () => refusal('CART_PRICE_CHANGED'), /^\/checkout\/failure\?reason=CART_PRICE_CHANGED/],
    ['an unknown refusal code', () => refusal('SOMETHING_NEW', undefined, 500), /^\/checkout\/failure\?reason=PLACE_FAILED$/],
    ['a currency mismatch', () => refusal('ORDER_CURRENCY_MISMATCH', { orderCurrency: 'PLN', lineCurrencies: ['PLN'], deliveryMethodCurrency: 'EUR' }),
      /^\/checkout\/failure\?reason=ORDER_CURRENCY_MISMATCH/],
  ])('writes the draft for %s, then redirects', async (_case, reply, target) => {
    placementReply = reply;
    const to = await submit();
    expect(to).toMatch(target);
    expect(draftWrites()).toHaveLength(1);
    expect(draftWrites()[0]!.body).toEqual({
      cartId: CART_ID,
      customerNote: NOTE,
      deliveryMethodId: PARCEL,
      paymentMethodId: TRANSFER,
      deliveryPoint: { methodId: PARCEL, provider: 'lockers', pointId: POINT_ID, label: POINT_LABEL },
      // The addresses as placement resolved them (review of PR #3669).
      deliveryAddressId: 'a1',
      billingAddressId: 'a1',
      billingSameAsShipping: true,
      companyInvoice: false,
      // The labels are the methods' names in the page language, read from the method lists.
      labels: { deliveryMethod: 'Parcel locker', paymentMethod: 'Bank transfer' },
    });
    // The draft is written before the redirect leaves the action.
    const placement = requests.findIndex(({ path }) => path === '/api/v1/orders');
    const write = requests.findIndex(({ path, method }) => path === DRAFT_PATH && method === 'PUT');
    expect(write).toBeGreaterThan(placement);
  });

  it('never puts the note or the pickup point into the redirect URL', async () => {
    for (const reply of [() => refusal('CART_PRICE_CHANGED'), () => refusal('ORDER_CURRENCY_MISMATCH', { orderCurrency: 'PLN', lineCurrencies: ['EUR', 'PLN'] })]) {
      placementReply = reply;
      const to = decodeURIComponent(await submit());
      expect(to).not.toContain('30 minutes');
      expect(to).not.toContain('4471');
      expect(to).not.toContain(POINT_ID);
      expect(to).not.toContain(POINT_LABEL);
      expect(to).not.toContain(PARCEL);
    }
  });

  it('labels a method in the page language', async () => {
    locale = 'pl-PL';
    await submit();
    expect(draftWrites()[0]!.body).toMatchObject({ labels: { deliveryMethod: 'Parcel locker PL', paymentMethod: 'Bank transfer PL' } });
  });

  it('does not keep a point chosen for another delivery method than the selected one', async () => {
    const data = filledForm();
    data.set('deliveryMethodId', COURIER);
    await submit(data);
    const body = draftWrites()[0]!.body as Record<string, unknown>;
    expect(body.deliveryMethodId).toBe(COURIER);
    expect(body).not.toHaveProperty('deliveryPoint');
  });

  it('still redirects to the failure page when the draft cannot be written', async () => {
    draftWrite = () => refusal('INTERNAL', undefined, 503);
    expect(await submit()).toMatch(/^\/checkout\/failure\?reason=CART_PRICE_CHANGED/);
    draftWrite = () => {
      throw new Error('fetch failed');
    };
    expect(await submit()).toMatch(/^\/checkout\/failure\?reason=CART_PRICE_CHANGED/);
  });

  it('clears the draft once the order is placed, before the success redirect', async () => {
    placementReply = () => Response.json({ data: { id: 'o1', nextAction: { kind: 'none' } } }, { status: 201 });
    expect(await submit()).toBe('/checkout/success?id=o1');
    expect(requests.filter(({ path }) => path === DRAFT_PATH).map(({ method }) => method)).toEqual(['DELETE']);
  });

  it('still lands on the success page when clearing the draft fails', async () => {
    placementReply = () => Response.json({ data: { id: 'o1', nextAction: { kind: 'none' } } }, { status: 201 });
    const original = fetchBackend.getMockImplementation()!;
    fetchBackend.mockImplementation(async (url, init) => {
      if (new URL(String(url)).pathname === DRAFT_PATH && init?.method === 'DELETE') throw new Error('fetch failed');
      return original(url, init);
    });
    try {
      expect(await submit()).toBe('/checkout/success?id=o1');
    } finally {
      fetchBackend.mockImplementation(original);
    }
  });
});

describe('checkout reopens with the kept choices (issue #3642)', () => {
  it('restores the note and both methods over the buyer’s saved defaults', async () => {
    storedDraft = draftWith();
    const host = await checkoutHost();
    expect(noteOf(host)).toBe(NOTE);
    expect(checked(host, 'deliveryMethodId')).toBe(PARCEL);
    expect(checked(host, 'paymentMethodId')).toBe(TRANSFER);
    // The kept pickup point is in the form, and the buyer can see it.
    expect(host.querySelector<HTMLInputElement>('input[name="kept.deliveryPointId"]')?.value).toBe(POINT_ID);
    expect(host.querySelector<HTMLInputElement>('input[name="kept.deliveryMethodId"]')?.value).toBe(PARCEL);
    expect(host.querySelector<HTMLInputElement>('input[name="kept.deliveryPointProvider"]')?.value).toBe('lockers');
    expect(visibleText(host.innerHTML)).toContain(POINT_LABEL);
  });

  it('a reload reads the draft again: it is not consumed', async () => {
    storedDraft = draftWith();
    await checkoutHost();
    const host = await checkoutHost();
    expect(noteOf(host)).toBe(NOTE);
    expect(requests.filter(({ path, method }) => path === DRAFT_PATH && method !== 'GET')).toEqual([]);
  });

  it('names a delivery method that is no longer offered, and drops the pickup point with it', async () => {
    storedDraft = draftWith();
    deliveryMethods = [delivery(COURIER, 'Courier')];
    const host = await checkoutHost();
    const notices = statusText(host);
    expect(notices).toContain('The delivery method Parcel locker is no longer available. Another one is selected, please check it.');
    expect(notices).toContain(POINT_LABEL);
    expect(host.querySelector('input[name="kept.deliveryPointId"]')).toBeNull();
    // The rest is still restored.
    expect(noteOf(host)).toBe(NOTE);
    expect(checked(host, 'paymentMethodId')).toBe(TRANSFER);
  });

  it('names a payment method that is no longer offered', async () => {
    storedDraft = draftWith();
    paymentMethods = [payment(CARD, 'Card')];
    const host = await checkoutHost();
    expect(statusText(host)).toContain('The payment method Bank transfer is no longer available. Another one is selected, please check it.');
    expect(checked(host, 'deliveryMethodId')).toBe(PARCEL);
  });

  it('names a vanished method in Polish', async () => {
    locale = 'pl-PL';
    storedDraft = draftWith();
    deliveryMethods = [delivery(COURIER, 'Courier')];
    paymentMethods = [payment(CARD, 'Card')];
    const notices = statusText(await checkoutHost());
    expect(notices).toContain('Metoda dostawy Parcel locker nie jest już dostępna. Zaznaczono inną, sprawdź ją.');
    expect(notices).toContain('Metoda płatności Bank transfer nie jest już dostępna. Zaznaczono inną, sprawdź ją.');
  });

  it('ignores a draft kept for another cart', async () => {
    storedDraft = draftWith({ cartId: '00000000-0000-4000-8000-00000000c999' });
    const host = await checkoutHost();
    expect(noteOf(host)).toBe('');
    expect(checked(host, 'deliveryMethodId')).toBe(COURIER);
    expect(checked(host, 'paymentMethodId')).toBe(CARD);
    expect(statusText(host)).not.toContain('no longer available');
    expect(host.querySelector('input[name="kept.deliveryPointId"]')).toBeNull();
  });

  it('renders checkout as usual when the draft cannot be read', async () => {
    draftRead = () => refusal('INTERNAL', undefined, 503);
    const host = await checkoutHost();
    expect(noteOf(host)).toBe('');
    expect(checked(host, 'deliveryMethodId')).toBe(COURIER);
  });
});
