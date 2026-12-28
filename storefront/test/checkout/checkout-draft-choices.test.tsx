// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToString } from 'react-dom/server';
import type { CheckoutPayer } from '@endora-commerce/contracts';
import type { CartSummary } from '../../lib/api/cart';
import type { DeliveryMethodSummary, PaymentMethodSummary } from '../../lib/api/methods';
import type { AddressSummary } from '../../lib/api/organization';
import { registerShippingMethodRenderer } from '../../lib/shipping-renderers/registry';
import { KeptDeliveryChoice } from '../../components/checkout/KeptDeliveryChoice';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * Issue #3642, review of PR #3669 — what checkout keeps after a refused order goes beyond the note
 * and the methods: the delivery and billing addresses as placement resolved them (a newly typed
 * address included, so the retry selects it rather than creating it twice), the invoice company
 * name and tax ID, the payer and its billing address, and a carrier's pickup point with its
 * `shippingAdapterData`. A kept carrier value never displaces a new choice in the carrier's own
 * picker, and is sent only while its delivery method is the selected one.
 *
 * The backend is a `fetch` double for the draft, the preview and the placement; the address book,
 * the payers and the methods are module doubles.
 */

const CART_ID = '00000000-0000-4000-8000-00000000c001';
const LOCKERS = '00000000-0000-4000-8000-00000000d001';
const COURIER = '00000000-0000-4000-8000-00000000d002';
const TRANSFER = '00000000-0000-4000-8000-00000000e001';
const CARD = '00000000-0000-4000-8000-00000000e002';
const PAYER_TERMS = '00000000-0000-4000-8000-00000000e003';
const ADDR_DEFAULT = '00000000-0000-4000-8000-0000000000a1';
const ADDR_OTHER = '00000000-0000-4000-8000-0000000000a2';
const ADDR_NEW = '00000000-0000-4000-8000-0000000000a3';
const BILL_DEFAULT = '00000000-0000-4000-8000-0000000000b1';
const BILL_OTHER = '00000000-0000-4000-8000-0000000000b2';
const PAYER = '00000000-0000-4000-8000-0000000000f1';
const PAYER_FIXED = '00000000-0000-4000-8000-0000000000f2';
const PAYER_BILL_1 = '00000000-0000-4000-8000-0000000000f3';
const PAYER_BILL_2 = '00000000-0000-4000-8000-0000000000f4';
const PAYER_OTHER = '00000000-0000-4000-8000-0000000000f5';

let cart: CartSummary;
let addresses: AddressSummary[];
let created: Array<{ kind: string; street: string }>;
let createFails: 'billing' | null;
let payers: CheckoutPayer[];
let deliveryMethods: DeliveryMethodSummary[];
let storedDraft: unknown;
let placementReply: () => Response;
/** What the fake carrier picker holds: empty, or a choice the buyer made in it. */
let picker: { pointId: string; target: string } | null;
/** The buyer's Organization is a personal (B2C) one: company data is opt-in (`companyInvoice`). */
let personal: boolean;
/** The payer the preview says a quote names (#3309), or none. */
let quotePayer: { payerOrganizationId: string | null; refusal: null } | null;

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
  applyCartCoupon: async () => ({ outcome: 'applied' }),
  clearCartCoupon: async () => undefined,
}));
vi.mock('../../lib/api/organization', () => ({
  listAddresses: async () => addresses,
  createAddress: async (_session: string, payload: { kind: 'delivery' | 'billing'; street: string; recipientName: string; city: string; postalCode: string; country: string }) => {
    if (createFails === payload.kind) throw new Error('fetch failed');
    created.push({ kind: payload.kind, street: payload.street });
    const id = payload.kind === 'delivery' ? ADDR_NEW : BILL_OTHER;
    addresses = [...addresses, address(id, payload.kind, payload.street)];
    return { id };
  },
}));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => payers }));
vi.mock('../../lib/api/methods', () => ({
  listDeliveryMethods: async () => deliveryMethods,
  listPaymentMethods: async () => [payment(CARD, 'Card'), payment(TRANSFER, 'Bank transfer')],
  listPaymentMethodsForPayer: async (_s: string, _c: unknown, payerId: string) =>
    payerId === PAYER || payerId === PAYER_FIXED || payerId === PAYER_OTHER ? [payment(TRANSFER, 'Bank transfer'), payment(PAYER_TERMS, 'Payer terms')] : [],
}));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'pricing_unavailable', getProductDisplayMode: async () => ({ displayMode: 'net_only' }) }));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [{ code: 'PL', label: 'Poland' }] }));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
vi.mock('../../lib/api/quick-order', () => ({
  getResolvedQuickOrderDefaults: async () => ({ deliveryMethodId: COURIER, paymentMethodId: CARD, shippingAddressId: ADDR_DEFAULT }),
}));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ impersonation: null, organization: { name: 'Buyer Org', legalName: 'Buyer Org Ltd', taxId: 'PL5260001246', status: 'active', canTransact: true, isPersonal: personal } }),
}));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({ BeginCheckoutTracker: () => null }));

registerShippingMethodRenderer('fake-lockers', ({ method, defaultChecked }) => (
  <label>
    <input type="radio" name="deliveryMethodId" value={method.id} defaultChecked={defaultChecked} /> Lockers
    {/* A carrier's picker writes its fields first in the form, empty until the buyer picks. */}
    <input type="hidden" name="deliveryPointProvider" value={picker ? 'lockers' : ''} />
    <input type="hidden" name="deliveryPointId" value={picker?.pointId ?? ''} />
    <input type="hidden" name="deliveryPointMethodId" value={picker ? method.id : ''} />
    <input type="hidden" name="deliveryPointLabel" value={picker ? `Locker ${picker.pointId}` : ''} />
    <input type="hidden" name="shippingAdapterData.targetPoint" value={picker?.target ?? ''} />
  </label>
));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');

const DRAFT_PATH = '/api/v1/checkout/draft';
const requests: Array<{ path: string; method: string; body: unknown }> = [];
const fetchBackend = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
  const path = new URL(String(url)).pathname;
  const method = init?.method ?? 'GET';
  const body = init?.body === undefined ? undefined : JSON.parse(String(init.body)) as unknown;
  requests.push({ path, method, body });
  if (path === DRAFT_PATH && method === 'GET') return Response.json({ data: storedDraft });
  if (path === DRAFT_PATH && method === 'PUT') {
    storedDraft = body;
    return Response.json({ data: body });
  }
  if (path === DRAFT_PATH && method === 'DELETE') return new Response(null, { status: 204 });
  if (path === '/api/v1/orders/preview-total') {
    return Response.json({ data: { subtotal: 30, taxTotal: 0, deliveryTotal: 0, paymentSurcharge: 0, discountTotal: 0,
      total: 30, currency: 'PLN', belowMinimumLines: [], quoteCommitmentRefusal: null, ...(quotePayer ? { quotePayer } : {}) } });
  }
  if (path === '/api/v1/orders' && method === 'POST') return placementReply();
  throw new Error(`Unexpected checkout test request: ${method} ${path}`);
});

function address(id: string, kind: 'delivery' | 'billing', street: string): AddressSummary {
  return { id, organizationId: 'org-1', kind, recipientName: 'Jan Kowalski', street, city: 'Warszawa', postalCode: '00-001', country: 'PL', phone: null, isDefault: false };
}

function delivery(id: string, name: string, rendererKey: string | null = null): DeliveryMethodSummary {
  return { id, code: id, name: { 'en-US': name }, cost: { amount: 0, currency: 'PLN' }, status: 'active', adapter: 'personal_pickup', rendererKey };
}

function payment(id: string, name: string): PaymentMethodSummary {
  return { id, code: id, name: { 'en-US': name }, kind: 'bank_transfer', status: 'active', adapter: 'bank_transfer', additionalPrice: 0, rendererKey: null };
}

function payerOf(id: string, name: string): CheckoutPayer {
  return {
    payerOrganizationId: id, name, taxId: 'PL1234563218', commercialTerms: 'buyer', creditAvailable: null, creditCurrency: null, paymentMethodIds: null,
    billingAddresses: [
      { id: PAYER_BILL_1, recipientName: 'Payer AP', street: 'First 1', city: 'Kraków', postalCode: '30-001', country: 'PL', phone: null },
      { id: PAYER_BILL_2, recipientName: 'Payer AP', street: 'Second 2', city: 'Kraków', postalCode: '30-002', country: 'PL', phone: null },
    ],
  } as CheckoutPayer;
}

function basket(): CartSummary {
  return {
    id: CART_ID, customerAccountId: 'acc-1', organizationId: 'org-1', anonymousCartToken: null,
    items: [{ id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 10, currency: 'PLN' }, productName: 'Bolt' }],
    itemCount: 1, subtotal: { amount: 30, currency: 'PLN' }, grandTotal: { amount: 30, currency: 'PLN' },
  };
}

const refused = () => Response.json({ error: { code: 'CART_PRICE_CHANGED', message: 'x', requestId: 'r' } }, { status: 409 });
const placed = () => Response.json({ data: { id: 'o1', nextAction: { kind: 'none' } } }, { status: 201 });

function draftWith(overrides: Record<string, unknown> = {}) {
  return {
    cartId: CART_ID,
    deliveryMethodId: COURIER,
    paymentMethodId: TRANSFER,
    deliveryAddressId: ADDR_OTHER,
    billingSameAsShipping: false,
    billingAddressId: BILL_OTHER,
    billingCompanyName: 'Kept Company sp. z o.o.',
    billingTaxId: 'PL7740001454',
    labels: { deliveryMethod: 'Courier', paymentMethod: 'Bank transfer' },
    ...overrides,
  };
}

async function page(): Promise<ReactNode> {
  return CheckoutPage({ searchParams: Promise.resolve({}) });
}

async function submit(data: FormData, tree?: ReactNode): Promise<string> {
  const action = actionsOf(tree ?? await page()).get('submitAction')!;
  requests.length = 0;
  return redirectOf(() => action(data as never));
}

async function host(): Promise<{ root: HTMLElement; tree: ReactNode }> {
  const tree = await page();
  const root = document.createElement('div');
  root.innerHTML = renderToString(<>{tree}</>);
  return { root, tree };
}

/** The form as the browser would submit it, from the server render. */
function formDataOf(root: HTMLElement): FormData {
  return new FormData(root.querySelector('form')!);
}

const valueOf = (root: HTMLElement, selector: string) => root.querySelector<HTMLInputElement | HTMLSelectElement>(selector)?.value ?? null;
const checkedRadio = (root: HTMLElement, name: string) =>
  root.querySelector<HTMLInputElement>(`input[type="radio"][name="${name}"][checked]`)?.value ?? null;
const statusText = (root: HTMLElement) => [...root.querySelectorAll('[role="status"]')].map((n) => n.textContent ?? '').join(' ');
const draftWrites = () => requests.filter(({ path, method }) => path === DRAFT_PATH && method === 'PUT');
const placementBody = () => requests.find(({ path, method }) => path === '/api/v1/orders' && method === 'POST')?.body as Record<string, unknown>;

beforeEach(() => {
  cart = basket();
  addresses = [
    address(ADDR_DEFAULT, 'delivery', 'Default 1'),
    address(ADDR_OTHER, 'delivery', 'Other 2'),
    address(BILL_DEFAULT, 'billing', 'Billing 1'),
    address(BILL_OTHER, 'billing', 'Billing 2'),
  ];
  created = [];
  createFails = null;
  payers = [];
  deliveryMethods = [delivery(COURIER, 'Courier'), delivery(LOCKERS, 'Lockers', 'fake-lockers')];
  storedDraft = null;
  placementReply = refused;
  picker = null;
  personal = false;
  quotePayer = null;
  requests.length = 0;
  vi.stubEnv('BACKEND_BASE_URL', 'http://backend.test');
  vi.stubGlobal('fetch', fetchBackend);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('addresses and invoice data are kept (issue #3642, review 1)', () => {
  it('keeps the resolved addresses, the "same as delivery" choice and the invoice data', async () => {
    await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER,
      deliveryAddressId: ADDR_OTHER, billingAddressId: BILL_OTHER,
      billingCompanyName: 'Kept Company sp. z o.o.', billingTaxId: 'PL7740001454',
    }));
    expect(draftWrites()[0]!.body).toMatchObject({
      deliveryAddressId: ADDR_OTHER, billingAddressId: BILL_OTHER, billingSameAsShipping: false,
      billingCompanyName: 'Kept Company sp. z o.o.', billingTaxId: 'PL7740001454',
    });
  });

  it('reopens with the kept addresses and invoice data, not the defaults', async () => {
    storedDraft = draftWith();
    const { root } = await host();
    expect(valueOf(root, 'select[name="deliveryAddressId"]')).toBe(ADDR_OTHER);
    expect(root.querySelector<HTMLInputElement>('input[name="billingSameAsShipping"]')?.checked).toBe(false);
    expect(valueOf(root, 'select[name="billingAddressId"]')).toBe(BILL_OTHER);
    expect(valueOf(root, 'input[name="billingCompanyName"]')).toBe('Kept Company sp. z o.o.');
    expect(valueOf(root, 'input[name="billingTaxId"]')).toBe('PL7740001454');
  });

  it('keeps "same as delivery" when it was ticked', async () => {
    storedDraft = draftWith({ billingSameAsShipping: true, billingAddressId: ADDR_OTHER });
    const { root } = await host();
    expect(root.querySelector<HTMLInputElement>('input[name="billingSameAsShipping"]')?.checked).toBe(true);
  });

  it('a newly typed address is selected on the retry and never created twice', async () => {
    await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER, billingSameAsShipping: 'on',
      delivery_recipientName: 'Jan Kowalski', delivery_street: 'Typed 9', delivery_city: 'Warszawa',
      delivery_postalCode: '00-009', delivery_country: 'PL',
    }));
    expect(created).toEqual([{ kind: 'delivery', street: 'Typed 9' }]);
    expect(draftWrites()[0]!.body).toMatchObject({ deliveryAddressId: ADDR_NEW, billingSameAsShipping: true });

    // "Try again": the page reopens with the new address selected; submitting it as rendered
    // places on that address and creates nothing.
    placementReply = placed;
    const { root, tree } = await host();
    expect(valueOf(root, 'select[name="deliveryAddressId"]')).toBe(ADDR_NEW);
    expect(await submit(formDataOf(root), tree)).toBe('/checkout/success?id=o1');
    expect(created).toHaveLength(1);
    expect(placementBody()).toMatchObject({ deliveryAddressId: ADDR_NEW, billingAddressId: ADDR_NEW });
  });

  it('still keeps the delivery address created before a later step failed', async () => {
    createFails = 'billing';
    expect(await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER,
      delivery_recipientName: 'Jan', delivery_street: 'Typed 9', delivery_city: 'Warszawa', delivery_postalCode: '00-009', delivery_country: 'PL',
      billing_recipientName: 'Jan', billing_street: 'Bill 9', billing_city: 'Warszawa', billing_postalCode: '00-009', billing_country: 'PL',
    }))).toMatch(/^\/checkout\/failure\?reason=PLACE_FAILED/);
    expect(draftWrites()[0]!.body).toMatchObject({ deliveryAddressId: ADDR_NEW });
  });

  it('an address that is gone falls back to the default, with a notice', async () => {
    storedDraft = draftWith({ deliveryAddressId: '00000000-0000-4000-8000-0000000000a9', billingAddressId: '00000000-0000-4000-8000-0000000000b9' });
    const { root } = await host();
    expect(valueOf(root, 'select[name="deliveryAddressId"]')).toBe(ADDR_DEFAULT);
    expect(statusText(root)).toContain('The delivery address you chose is no longer available. Another one is selected, please check it.');
    expect(statusText(root)).toContain('The billing address you chose is no longer available. Another one is selected, please check it.');
  });
});

describe('the payer is kept (issue #3642, review 2)', () => {
  beforeEach(() => {
    payers = [payerOf(PAYER, 'Acme Payer')];
  });

  it('keeps the payer, its billing address, and labels the method from the payer’s list', async () => {
    await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: PAYER_TERMS, deliveryAddressId: ADDR_OTHER,
      payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2,
    }));
    expect(draftWrites()[0]!.body).toMatchObject({
      payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Acme Payer', paymentMethod: 'Payer terms' },
    });
  });

  it('selects the kept payer, its billing address and the payer’s method again', async () => {
    storedDraft = draftWith({ payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Acme Payer', paymentMethod: 'Payer terms' } });
    const { root } = await host();
    expect(valueOf(root, 'select[name="payerOrganizationId"]')).toBe(PAYER);
    expect(valueOf(root, 'select[name="payerBillingAddressId"]')).toBe(PAYER_BILL_2);
    expect(checkedRadio(root, 'paymentMethodId')).toBe(PAYER_TERMS);
    expect(statusText(root)).not.toContain('no longer available');
  });

  it('names a payer that is gone, not its method', async () => {
    payers = [];
    storedDraft = draftWith({ payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Acme Payer', paymentMethod: 'Payer terms' } });
    const { root } = await host();
    const notices = statusText(root);
    expect(notices).toContain('The payer Acme Payer is no longer available. Your own organization is selected, please check it.');
    expect(notices).not.toContain('Payer terms');
  });

  it('a payer fixed by the cart wins over the kept one', async () => {
    payers = [payerOf(PAYER, 'Acme Payer'), { ...payerOf(PAYER_FIXED, 'Fixed Payer'), commercialTerms: 'payer' } as CheckoutPayer];
    cart = { ...basket(), buyingFor: { organizationId: PAYER_FIXED, name: 'Fixed Payer', terms: 'payer' } };
    storedDraft = draftWith({ payerOrganizationId: PAYER, paymentMethodId: PAYER_TERMS, labels: { payer: 'Acme Payer' } });
    const { root } = await host();
    expect(valueOf(root, 'input[name="payerOrganizationId"]')).toBe(PAYER_FIXED);
    expect(statusText(root)).not.toContain('Acme Payer');
  });
});

describe('a carrier’s pickup point and adapter data (issue #3642, review 3 and 4)', () => {
  const keptAtLockers = () => draftWith({
    deliveryMethodId: LOCKERS,
    deliveryPoint: { methodId: LOCKERS, provider: 'lockers', pointId: 'KEPT01', label: 'Locker KEPT01' },
    shippingAdapterData: { methodId: LOCKERS, values: { targetPoint: 'KEPT01' } },
    labels: { deliveryMethod: 'Lockers', paymentMethod: 'Bank transfer' },
  });

  it('keeps the adapter data with the point and its method', async () => {
    picker = { pointId: 'NEW02', target: 'NEW02' };
    const { root, tree } = await host();
    const data = formDataOf(root);
    data.set('deliveryMethodId', LOCKERS);
    await submit(data, tree);
    expect(draftWrites()[0]!.body).toMatchObject({
      deliveryMethodId: LOCKERS,
      deliveryPoint: { methodId: LOCKERS, provider: 'lockers', pointId: 'NEW02' },
      shippingAdapterData: { methodId: LOCKERS, values: { targetPoint: 'NEW02' } },
    });
  });

  it('with the carrier’s picker empty, the kept point and adapter data reach the placement', async () => {
    storedDraft = keptAtLockers();
    placementReply = placed;
    const { root, tree } = await host();
    expect(checkedRadio(root, 'deliveryMethodId')).toBe(LOCKERS);
    expect(await submit(formDataOf(root), tree)).toBe('/checkout/success?id=o1');
    expect(placementBody()).toMatchObject({
      deliveryMethodId: LOCKERS,
      deliveryPoint: { provider: 'lockers', pointId: 'KEPT01', label: 'Locker KEPT01' },
      shippingAdapterData: { targetPoint: 'KEPT01' },
    });
  });

  it('a new choice in the carrier’s picker beats the kept one', async () => {
    storedDraft = keptAtLockers();
    picker = { pointId: 'NEW02', target: 'NEW02' };
    placementReply = placed;
    const { root, tree } = await host();
    await submit(formDataOf(root), tree);
    expect(placementBody()).toMatchObject({
      deliveryPoint: { provider: 'lockers', pointId: 'NEW02' },
      shippingAdapterData: { targetPoint: 'NEW02' },
    });
  });

  it('kept point and adapter data are not sent with another delivery method', async () => {
    storedDraft = keptAtLockers();
    placementReply = placed;
    const { root, tree } = await host();
    const data = formDataOf(root);
    data.set('deliveryMethodId', COURIER);
    await submit(data, tree);
    expect(placementBody()).toMatchObject({ deliveryMethodId: COURIER });
    expect(placementBody()).not.toHaveProperty('deliveryPoint');
    expect(placementBody()).not.toHaveProperty('shippingAdapterData');
  });

  it('shows "Pickup point" only while its delivery method is selected', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    await act(async () => {
      root.render(
        <form>
          <input type="radio" name="deliveryMethodId" value={LOCKERS} defaultChecked aria-label="lockers" />
          <input type="radio" name="deliveryMethodId" value={COURIER} aria-label="courier" />
          <KeptDeliveryChoice methodId={LOCKERS}>
            <span>Pickup point: Locker KEPT01</span>
            <input type="hidden" name="kept.deliveryPointId" value="KEPT01" />
          </KeptDeliveryChoice>
        </form>,
      );
    });
    expect(container.textContent).toContain('Pickup point: Locker KEPT01');
    const [lockers, courier] = [...container.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    await act(async () => {
      courier!.click();
    });
    expect(container.textContent).not.toContain('Pickup point');
    expect(new FormData(container.querySelector('form')!).get('kept.deliveryPointId')).toBeNull();
    await act(async () => {
      lockers!.click();
    });
    expect(container.textContent).toContain('Pickup point: Locker KEPT01');
    await act(async () => root.unmount());
    container.remove();
  });
});

describe('additions for #3654, which reuses the draft (issue #3642)', () => {
  it('a typed delivery and billing address are saved once each: placing again adds no copy', async () => {
    const before = addresses.length;
    await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER,
      delivery_recipientName: 'Jan', delivery_street: 'Typed 9', delivery_city: 'Warszawa', delivery_postalCode: '00-009', delivery_country: 'PL',
      billing_recipientName: 'Jan', billing_street: 'Bill 9', billing_city: 'Warszawa', billing_postalCode: '00-009', billing_country: 'PL',
    }));
    expect(draftWrites()[0]!.body).toMatchObject({ deliveryAddressId: ADDR_NEW, billingAddressId: BILL_OTHER, billingSameAsShipping: false });
    expect(addresses.length).toBe(before + 2);

    placementReply = placed;
    const { root, tree } = await host();
    expect(valueOf(root, 'select[name="deliveryAddressId"]')).toBe(ADDR_NEW);
    expect(valueOf(root, 'select[name="billingAddressId"]')).toBe(BILL_OTHER);
    expect(await submit(formDataOf(root), tree)).toBe('/checkout/success?id=o1');
    // Exactly one new address of each kind, from the first attempt only.
    expect(addresses.length).toBe(before + 2);
    expect(created).toEqual([{ kind: 'delivery', street: 'Typed 9' }, { kind: 'billing', street: 'Bill 9' }]);
    expect(placementBody()).toMatchObject({ deliveryAddressId: ADDR_NEW, billingAddressId: BILL_OTHER });
  });

  it('a personal account keeps the company-invoice choice with the typed company name and tax ID', async () => {
    personal = true;
    await submit(form({
      deliveryMethodId: COURIER, paymentMethodId: TRANSFER, deliveryAddressId: ADDR_OTHER, billingSameAsShipping: 'on',
      companyInvoice: 'on', billingCompanyName: 'Jan Kowalski Consulting', billingTaxId: 'PL7740001454',
    }));
    expect(draftWrites()[0]!.body).toMatchObject({
      companyInvoice: true, billingCompanyName: 'Jan Kowalski Consulting', billingTaxId: 'PL7740001454',
    });

    const { root } = await host();
    expect(root.querySelector<HTMLInputElement>('input[name="companyInvoice"]')?.checked).toBe(true);
    expect(valueOf(root, 'input[name="billingCompanyName"]')).toBe('Jan Kowalski Consulting');
    expect(valueOf(root, 'input[name="billingTaxId"]')).toBe('PL7740001454');
  });

  it('a personal account that did not ask for a company invoice gets none back', async () => {
    personal = true;
    await submit(form({ deliveryMethodId: COURIER, paymentMethodId: TRANSFER, deliveryAddressId: ADDR_OTHER, billingSameAsShipping: 'on' }));
    expect(draftWrites()[0]!.body).toMatchObject({ companyInvoice: false });
    const { root } = await host();
    expect(root.querySelector<HTMLInputElement>('input[name="companyInvoice"]')?.checked).toBe(false);
    expect(root.querySelector('input[name="billingCompanyName"]')).toBeNull();
  });

  it('restores when /checkout is opened directly, with no referrer, query or failure page', async () => {
    storedDraft = draftWith({ customerNote: 'Opened straight away.' });
    const tree = await CheckoutPage({ searchParams: Promise.resolve({}) });
    const root = document.createElement('div');
    root.innerHTML = renderToString(<>{tree}</>);
    expect(root.querySelector<HTMLTextAreaElement>('textarea[name="customerNote"]')?.value).toBe('Opened straight away.');
    expect(valueOf(root, 'select[name="deliveryAddressId"]')).toBe(ADDR_OTHER);
    expect(valueOf(root, 'input[name="billingCompanyName"]')).toBe('Kept Company sp. z o.o.');
    // Only the draft was read to get there: nothing about where the buyer came from.
    expect(requests.filter(({ path }) => path === DRAFT_PATH).map(({ method }) => method)).toEqual(['GET']);
  });
});

describe('a payer the page fixes keeps what was kept for it (issue #3642, last review round)', () => {
  const previewBodies = () => requests
    .filter(({ path }) => path === '/api/v1/orders/preview-total')
    .map(({ body }) => body as Record<string, unknown>);

  beforeEach(() => {
    payers = [payerOf(PAYER, 'Acme Payer'), { ...payerOf(PAYER_FIXED, 'Fixed Payer'), commercialTerms: 'payer' } as CheckoutPayer];
    cart = { ...basket(), buyingFor: { organizationId: PAYER_FIXED, name: 'Fixed Payer', terms: 'payer' } };
  });

  it('ticks the kept payment method, and the first preview is counted for it', async () => {
    storedDraft = draftWith({ payerOrganizationId: PAYER_FIXED, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Fixed Payer', paymentMethod: 'Payer terms' } });
    const { root } = await host();
    expect(checkedRadio(root, 'paymentMethodId')).toBe(PAYER_TERMS);
    expect(previewBodies()[0]).toMatchObject({ paymentMethodId: PAYER_TERMS, payerOrganizationId: PAYER_FIXED });
  });

  it('selects the fixed payer’s kept billing address again', async () => {
    storedDraft = draftWith({ payerOrganizationId: PAYER_FIXED, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Fixed Payer' } });
    const { root } = await host();
    expect(valueOf(root, 'select[name="payerBillingAddressId"]')).toBe(PAYER_BILL_2);
    expect(previewBodies()[0]).toMatchObject({ billingAddressId: PAYER_BILL_2 });
  });

  it('names the fixed payer’s kept billing address when it is gone', async () => {
    storedDraft = draftWith({ payerOrganizationId: PAYER_FIXED, payerBillingAddressId: '00000000-0000-4000-8000-0000000000f9',
      paymentMethodId: PAYER_TERMS, labels: { payer: 'Fixed Payer' } });
    const { root } = await host();
    expect(valueOf(root, 'select[name="payerBillingAddressId"]')).toBe(PAYER_BILL_1);
    expect(statusText(root)).toContain('The billing address you chose is no longer available. Another one is selected, please check it.');
  });

  it('a kept payer other than the fixed one leaves the payer’s first address, with no notice', async () => {
    storedDraft = draftWith({ payerOrganizationId: PAYER, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Acme Payer' } });
    const { root } = await host();
    expect(valueOf(root, 'select[name="payerBillingAddressId"]')).toBe(PAYER_BILL_1);
    expect(statusText(root)).not.toContain('no longer available');
  });

  it('the quote’s payer wins over a kept one, and its kept payment method comes back', async () => {
    cart = basket();
    payers = [payerOf(PAYER, 'Quote Payer'), payerOf(PAYER_OTHER, 'Other Payer')];
    quotePayer = { payerOrganizationId: PAYER, refusal: null };
    storedDraft = draftWith({ payerOrganizationId: PAYER_OTHER, payerBillingAddressId: PAYER_BILL_2, paymentMethodId: PAYER_TERMS,
      labels: { payer: 'Other Payer', paymentMethod: 'Payer terms' } });
    const { root } = await host();
    expect(formDataOf(root).get('payerOrganizationId')).toBe(PAYER);
    expect(checkedRadio(root, 'paymentMethodId')).toBe(PAYER_TERMS);
    expect(previewBodies().at(-1)).toMatchObject({ payerOrganizationId: PAYER, paymentMethodId: PAYER_TERMS });
    expect(statusText(root)).not.toContain('no longer available');
  });
});

describe('carrier data too long for the draft (issue #3642, last review round)', () => {
  it.each([
    ['a value over 1000 characters', 'targetPoint', 'x'.repeat(1001)],
    ['a key over 100 characters', 'k'.repeat(101), 'KRA010'],
  ])('%s leaves out the adapter data only', async (_case, key, value) => {
    await submit(form({
      deliveryMethodId: LOCKERS, paymentMethodId: TRANSFER, deliveryAddressId: ADDR_OTHER, billingSameAsShipping: 'on',
      customerNote: 'Kept despite the carrier.',
      deliveryPointProvider: 'lockers', deliveryPointId: 'KRA010', deliveryPointMethodId: LOCKERS,
      [`shippingAdapterData.${key}`]: value,
    }));
    const body = draftWrites()[0]!.body as Record<string, unknown>;
    expect(body).not.toHaveProperty('shippingAdapterData');
    expect(body).toMatchObject({
      customerNote: 'Kept despite the carrier.', deliveryMethodId: LOCKERS, deliveryAddressId: ADDR_OTHER,
      deliveryPoint: { methodId: LOCKERS, provider: 'lockers', pointId: 'KRA010' },
    });
  });
});
