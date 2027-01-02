// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { renderToString } from 'react-dom/server';
import type { CheckoutPayer } from '@endora-commerce/contracts';
import type { CartSummary } from '../../lib/api/cart';
import type { DeliveryMethodSummary, PaymentMethodSummary } from '../../lib/api/methods';
import type { AddressSummary } from '../../lib/api/organization';
import { actionsOf, redirectOf } from '../url-errors/actions';

/**
 * Issue #3654 — an order refused because it costs more reopens the checkout with the same payer,
 * methods, addresses and note, so the total the buyer confirms is the one placement counts.
 *
 * The backend is a `fetch` double that prices an order by its payer and its methods, in the preview
 * and in the placement alike, and refuses one that costs more than `expectedTotal`.
 */

const CART_ID = '00000000-0000-4000-8000-00000000c001';
const PICKUP = '00000000-0000-4000-8000-00000000d001';
const COURIER = '00000000-0000-4000-8000-00000000d002';
const CARD = '00000000-0000-4000-8000-00000000e001';
const TRANSFER = '00000000-0000-4000-8000-00000000e002';
const SAVED = '00000000-0000-4000-8000-0000000000a1';
const TYPED = '00000000-0000-4000-8000-0000000000a2';
const PAYER = '00000000-0000-4000-8000-0000000000f1';
const PAYER_BILL_1 = '00000000-0000-4000-8000-0000000000f3';
const PAYER_BILL_2 = '00000000-0000-4000-8000-0000000000f4';

let cart: CartSummary;
let addresses: AddressSummary[];
let payers: CheckoutPayer[];
let draft: unknown;
let created: number;
let courierPrice: number;
/** The payer a quote names, which the page learns from its first preview. */
let quoted: boolean;
let me: unknown;
let orders: Array<Record<string, unknown>>;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { locale: 'en-US', salesChannelCode: 'pl-shop', viewerSession: 'sess' },
    modules: { isPresent: (id: string) => id !== 'product_reviews', presentIds: [], absentIds: [] },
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
}));
vi.mock('../../lib/api/organization', () => ({
  listAddresses: async () => addresses,
  createAddress: async (_session: string, body: Partial<AddressSummary>) => {
    created += 1;
    addresses = [...addresses, { ...address(TYPED), ...body }];
    return { id: TYPED };
  },
}));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => payers }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => [delivery(PICKUP), delivery(COURIER)],
  listPaymentMethods: async () => [payment(CARD), payment(TRANSFER)],
  listPaymentMethodsForPayer: async () => [payment(CARD), payment(TRANSFER)],
}));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'pricing_unavailable', getProductDisplayMode: async () => ({ displayMode: 'net_only' }) }));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [{ code: 'PL', label: 'Poland' }] }));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
vi.mock('../../lib/api/quick-order', () => ({ getResolvedQuickOrderDefaults: async () => null }));
vi.mock('../../lib/api/account', () => ({ getMe: async () => me }));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({ BeginCheckoutTracker: () => null }));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');

/** 30.00 of goods, the courier's price, 3.00 for the transfer, and a tenth off on the payer's terms. */
function totalOf(body: Record<string, unknown>): number {
  const goods = body.payerOrganizationId === PAYER ? 27 : 30;
  return goods + (body.deliveryMethodId === COURIER ? courierPrice : 0) + (body.paymentMethodId === TRANSFER ? 3 : 0);
}

const fetchBackend = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
  const path = new URL(String(url)).pathname;
  const method = init?.method ?? 'GET';
  const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, unknown>;
  if (path === '/api/v1/checkout/draft') {
    if (method === 'GET') return Response.json({ data: draft });
    draft = method === 'PUT' ? body : null;
    return method === 'PUT' ? Response.json({ data: body }) : new Response(null, { status: 204 });
  }
  const total = totalOf(body);
  if (path === '/api/v1/orders/preview-total') {
    return Response.json({ data: { subtotal: 30, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0,
      total, currency: 'PLN', belowMinimumLines: [], quoteCommitmentRefusal: null,
      ...(quoted ? { quotePayer: { payerOrganizationId: PAYER, refusal: null } } : {}) } });
  }
  if (path !== '/api/v1/orders') throw new Error(`Unexpected checkout test request: ${method} ${path}`);
  orders.push(body);
  const expected = body.expectedTotal as { amount: string; currency: string } | undefined;
  return expected && Number(expected.amount) < total
    ? Response.json({ error: { code: 'ORDER_TOTAL_INCREASED', message: 'x', requestId: 'r', details: {
        expectedTotal: expected.amount, expectedCurrency: 'PLN', total: total.toFixed(2), currency: 'PLN', cartId: CART_ID,
      } } }, { status: 409 })
    : Response.json({ data: { id: 'o1', nextAction: { kind: 'none' } } }, { status: 201 });
};

function address(id: string): AddressSummary {
  return { id, organizationId: 'org-1', kind: 'delivery', recipientName: 'Jan Kowalski', street: id, city: 'Warszawa', postalCode: '00-001', country: 'PL', phone: null, isDefault: false };
}

function delivery(id: string): DeliveryMethodSummary {
  return { id, code: id, name: { 'en-US': id }, cost: { amount: 0, currency: 'PLN' }, status: 'active', adapter: 'personal_pickup', rendererKey: null };
}

function payment(id: string): PaymentMethodSummary {
  return { id, code: id, name: { 'en-US': id }, kind: 'bank_transfer', status: 'active', adapter: 'bank_transfer', additionalPrice: 0, rendererKey: null };
}

function payer(terms: 'buyer' | 'payer'): CheckoutPayer {
  const billing = (id: string) => ({ id, recipientName: 'Payer AP', street: id, city: 'Kraków', postalCode: '30-001', country: 'PL', phone: null });
  return {
    payerOrganizationId: PAYER, name: 'Acme Payer', taxId: 'PL1234563218', commercialTerms: terms, creditAvailable: null, creditCurrency: null,
    paymentMethodIds: null, billingAddresses: [billing(PAYER_BILL_1), billing(PAYER_BILL_2)],
  } as CheckoutPayer;
}

interface Opened { tree: ReactNode; form: HTMLFormElement; alert: string }

async function open(query: Record<string, string> = {}): Promise<Opened> {
  const tree = await CheckoutPage({ searchParams: Promise.resolve(query) });
  const root = document.createElement('div');
  root.innerHTML = renderToString(<>{tree}</>);
  return {
    tree, form: root.querySelector('form')!,
    alert: [...root.querySelectorAll('[role="alert"]')].map((el) => el.textContent).join(' ').replace(/\s+/gu, ' '),
  };
}

const place = ({ tree }: Opened, data: FormData): Promise<string> =>
  redirectOf(() => actionsOf(tree).get('submitAction')!(data as never));

/** The form as rendered, with the buyer's choices and the total the summary shows for them. */
function chosen({ form }: Opened, choices: Record<string, string>): FormData {
  const data = new FormData(form);
  for (const [name, value] of Object.entries(choices)) data.set(name, value);
  data.set('expectedTotal', String(totalOf(Object.fromEntries(data))));
  return data;
}

/** Places, is refused for the courier's new price, and orders again from the page as it reopens. */
async function refusedThenPlaced(choices: Record<string, string>): Promise<Opened> {
  const first = await open();
  const data = chosen(first, choices);
  courierPrice = 20;
  const target = new URL(await place(first, data), 'http://store.test');
  expect(target.pathname).toBe('/checkout');
  const again = await open(Object.fromEntries(target.searchParams));
  expect(orders).toHaveLength(1);
  expect(await place(again, new FormData(again.form))).toBe('/checkout/success?id=o1');
  return again;
}

beforeEach(() => {
  cart = {
    id: CART_ID, customerAccountId: 'acc-1', organizationId: 'org-1', anonymousCartToken: null,
    items: [{ id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 10, currency: 'PLN' }, productName: 'Bolt' }],
    itemCount: 1, subtotal: { amount: 30, currency: 'PLN' }, grandTotal: { amount: 30, currency: 'PLN' },
  };
  addresses = [address(SAVED)];
  payers = [];
  draft = null;
  created = 0;
  courierPrice = 10;
  quoted = false;
  orders = [];
  me = null;
  vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
  vi.stubGlobal('fetch', fetchBackend);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('ordering again after a higher total', () => {
  it('names the payer the cart fixes, and its method, so the confirmed total is the one counted', async () => {
    payers = [payer('payer')];
    cart = { ...cart, buyingFor: { organizationId: PAYER, name: 'Acme Payer', terms: 'payer' } };
    const again = await refusedThenPlaced({ deliveryMethodId: COURIER, paymentMethodId: TRANSFER, payerBillingAddressId: PAYER_BILL_2 });
    expect(again.alert).toContain('The order now costs PLN 50.00');
    const same = { payerOrganizationId: PAYER, billingAddressId: PAYER_BILL_2, deliveryMethodId: COURIER, paymentMethodId: TRANSFER };
    expect(orders).toMatchObject([
      { ...same, expectedTotal: { amount: '40', currency: 'PLN' } },
      { ...same, expectedTotal: { amount: '50', currency: 'PLN' } },
    ]);
  });

  it('names the payer the buyer chose, and its method', async () => {
    payers = [payer('buyer')];
    const again = await refusedThenPlaced({
      payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2, deliveryMethodId: COURIER, paymentMethodId: TRANSFER,
    });
    expect(again.alert).toContain('The order now costs PLN 50.00');
    expect(orders[1]).toMatchObject({ payerOrganizationId: PAYER, billingAddressId: PAYER_BILL_2, paymentMethodId: TRANSFER,
      expectedTotal: { amount: '50', currency: 'PLN' } });
  });

  it('names the payer a quote fixes, and confirms the total worked out for that payer', async () => {
    quoted = true;
    payers = [payer('buyer')];
    const again = await refusedThenPlaced({ deliveryMethodId: COURIER, paymentMethodId: TRANSFER, payerBillingAddressId: PAYER_BILL_2 });
    // 53.00 would be the total of the first preview, asked before the page knew the payer.
    expect(again.alert).toContain('The order now costs PLN 50.00');
    const same = { payerOrganizationId: PAYER, billingAddressId: PAYER_BILL_2, deliveryMethodId: COURIER, paymentMethodId: TRANSFER };
    expect(orders).toMatchObject([
      { ...same, expectedTotal: { amount: '40', currency: 'PLN' } },
      { ...same, expectedTotal: { amount: '50', currency: 'PLN' } },
    ]);
  });

  it('keeps the note, the methods and a typed address, which is saved once', async () => {
    const again = await refusedThenPlaced({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER, customerNote: 'Please call first.', deliveryAddressId: '',
      delivery_recipientName: 'Jan', delivery_street: 'Typed 9', delivery_city: 'Warszawa', delivery_postalCode: '00-009', delivery_country: 'PL',
    });
    expect(again.alert).toContain('The order now costs PLN 53.00');
    expect(orders[1]).toMatchObject({ deliveryAddressId: TYPED, deliveryMethodId: COURIER, paymentMethodId: TRANSFER,
      customerNote: 'Please call first.', expectedTotal: { amount: '53', currency: 'PLN' } });
    expect(created).toBe(1);
  });

  it('saves the chosen registered address once, also when the order goes again from the first page', async () => {
    me = {
      customerAccount: { id: 'acc-1', permissions: ['addresses.manage'] }, impersonation: null,
      organization: { id: 'org-1', name: 'Acme', legalName: 'Acme Sp. z o.o.', isPersonal: false, canTransact: true, taxId: null,
        registeredAddress: { street: 'Siedziby 5', postalCode: '00-950', city: 'Warszawa', country: 'PL' } },
    };
    const first = await open();
    const data = chosen(first, { deliveryMethodId: COURIER, paymentMethodId: TRANSFER, billingRegisteredAddress: '1' });
    data.delete('billingSameAsShipping');
    expect(created).toBe(0);
    courierPrice = 20;
    await place(first, data);
    expect(addresses.at(-1)).toMatchObject({ kind: 'billing', recipientName: 'Acme Sp. z o.o.', street: 'Siedziby 5', postalCode: '00-950' });
    // The checkout as it reopens has it chosen among the saved ones.
    expect(new FormData((await open()).form).get('billingAddressId')).toBe(TYPED);
    // Back in the browser, and the same page sent again.
    data.set('expectedTotal', '53');
    expect(await place(first, data)).toBe('/checkout/success?id=o1');
    expect(created).toBe(1);
    expect(orders.map((order) => order.billingAddressId)).toEqual([TYPED, TYPED]);
  });

  it('tells no figure when the page reopens on other choices, and confirms what it shows', async () => {
    const first = await open();
    const data = chosen(first, { deliveryMethodId: COURIER, paymentMethodId: TRANSFER });
    courierPrice = 20;
    const target = new URL(await place(first, data), 'http://store.test');
    draft = null; // The draft could not be kept: the page opens on its own defaults.
    const again = await open(Object.fromEntries(target.searchParams));
    expect(again.alert).toContain('The price of the order went up while you were ordering');
    expect(again.alert).not.toContain('53');
    expect(new FormData(again.form).get('expectedTotal')).toBe('30');
  });
});
