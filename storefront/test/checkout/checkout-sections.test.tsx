// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import { ERROR_CODES } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { MESSAGES } from '../../lib/i18n/messages';
import { defineCheckoutSection, type CheckoutSection } from '../../lib/checkout/sections/contract';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * Issue #2681 — the checkout's extension point, as a shop meets it: a section of its own in
 * `lib/checkout/local-sections.tsx`, gated on its module, bounded, isolated, handing its input to
 * `order.place` under its module's key, and worded by its own refusals. The section here stands in
 * for the `example` deployment's `checkout_section_fixture`, whose backend half the contract test
 * `backend/test/contract/orders/place-order-extensions.contract.test.ts` holds.
 */
const FIXTURE = 'checkout_section_fixture';
const ORDER = '00000000-0000-4000-8000-0000000000e1';
const SENTINEL = 'SENTINEL-2681';
const REFUSAL_KEY = 'reviews.requests.checkoutLegend';

let absent: Set<string>;
let impersonating = false;
let consentOffered = false;
let placed: Array<Record<string, unknown>>;
let answers: Array<{ id: string; nextAction?: { kind: string; url: string } } | Error>;
let drafts: unknown[];
let local: CheckoutSection[];
let hidden: string[];
const loads: string[] = [];

vi.mock('../../lib/checkout/local-sections', () => ({
  get localSections() {
    return local;
  },
  get hiddenSections() {
    return hidden;
  },
}));
vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
  readRemovedCouponFlash: async () => null,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale: 'en-US',
    ctx: { locale: 'en-US' },
    modules: { isPresent: (id: string) => !absent.has(id), presentIds: [], absentIds: [...absent] },
  }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
vi.mock('../../lib/api/cart', () => ({
  CART_UNAVAILABLE: 'cart-unavailable',
  getCart: async () => ({
    cart: {
      id: 'c1',
      customerAccountId: 'acc-1',
      organizationId: 'org-1',
      anonymousCartToken: null,
      items: [{ id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 10, currency: 'PLN' }, productName: 'Bolt' }],
      itemCount: 1,
      subtotal: { amount: 30, currency: 'PLN' },
    },
  }),
  applyCartCoupon: async () => ({}),
  clearCartCoupon: async () => undefined,
}));
vi.mock('../../lib/api/organization', () => ({ listAddresses: async () => [], createAddress: async () => ({ id: 'a1' }) }));
vi.mock('../../lib/api/related-payers', () => ({ listCheckoutPayers: async () => [] }));
vi.mock('../../lib/api/methods', () => ({ listDeliveryMethods: async () => [], listPaymentMethods: async () => [] }));
vi.mock('../../lib/api/pricing', () => ({ PRICING_UNAVAILABLE: 'pricing_unavailable', getProductDisplayMode: async () => null }));
vi.mock('../../lib/api/dictionary', () => ({ listCountries: async () => [] }));
vi.mock('../../lib/api/orders', () => ({
  placeOrder: async (_session: string, body: Record<string, unknown>) => {
    placed.push(structuredClone(body));
    const answer = answers.shift() ?? { id: ORDER };
    if (answer instanceof Error) throw answer;
    return answer;
  },
  previewOrderTotal: async () => null,
  getMyOrder: async () => {
    throw new Error('not read');
  },
}));
vi.mock('../../lib/api/credit-limit', () => ({ getMyCreditLimit: async () => null }));
vi.mock('../../lib/api/checkout-draft', () => ({
  readCheckoutDraft: async () => null,
  writeCheckoutDraft: async (_session: string, draft: unknown) => {
    drafts.push(draft);
  },
  clearCheckoutDraft: async () => undefined,
}));
vi.mock('../../lib/api/quick-order', () => ({ getResolvedQuickOrderDefaults: async () => null }));
vi.mock('../../lib/api/account', () => ({
  getMe: async () => ({ impersonation: impersonating ? { impersonatorAdminUserId: 'admin-1' } : null }),
}));
vi.mock('../../lib/api/mutations', () => ({
  // The review-request consent's read: nothing offered unless a case offers it.
  apiGetAuthed: async () =>
    consentOffered
      ? { offered: true, active: false, grantedAt: null, source: null, wording: { text: 'I agree to review e-mails.', notice: 'Acme Ltd.', privacyPolicyUrl: 'https://acme.test/privacy', textHash: 'a'.repeat(64) } }
      : { offered: false, active: false, grantedAt: null, source: null, wording: null },
  apiMutate: async () => ({ data: null }),
}));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));

/** The fixture's section: one text field, handed to its module as `deliveryNote`. */
function noteSection(overrides: Partial<CheckoutSection<{ label: string }>> = {}): CheckoutSection {
  return defineCheckoutSection<{ label: string }>({
    id: `${FIXTURE}.deliveryNote`,
    order: 10,
    fields: ['deliveryNote'],
    load: async () => {
      loads.push(`${FIXTURE}.deliveryNote`);
      return { label: 'Delivery note' };
    },
    render: ({ label }) => (
      <label>
        {label}
        <input name="deliveryNote" />
      </label>
    ),
    extension: (fields) => fields.get('deliveryNote') || undefined,
    refusals: { CHECKOUT_SECTION_FIXTURE_REFUSED: REFUSAL_KEY },
    ...overrides,
  });
}

function plainSection(id: string, order: number, overrides: Partial<CheckoutSection> = {}): CheckoutSection {
  return defineCheckoutSection({
    id,
    order,
    fields: [],
    load: async () => {
      loads.push(id);
      return true;
    },
    render: () => <p data-section={id}>{id}</p>,
    ...overrides,
  });
}

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');
const { default: FailurePage } = await import('../../app/(commerce)/checkout/failure/page');
const checkout = () => CheckoutPage({ searchParams: Promise.resolve({}) });
async function page(): Promise<Document> {
  return new DOMParser().parseFromString(renderToString(<>{await checkout()}</>), 'text/html');
}
async function place(fields: Record<string, string>): Promise<string> {
  const submit = actionsOf(await checkout()).get('submitAction') as (data: FormData) => Promise<void>;
  placed.length = 0;
  return await redirectOf(() => submit(form(fields)));
}
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  absent = new Set();
  impersonating = false;
  consentOffered = false;
  placed = [];
  answers = [];
  drafts = [];
  local = [noteSection()];
  hidden = [];
  loads.length = 0;
  warn.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a shop’s own checkout section', () => {
  it('renders at the mount point, between the customer note and the order review', async () => {
    const doc = await page();
    const field = doc.querySelector('input[name="deliveryNote"]');
    expect(field).not.toBeNull();
    const note = doc.querySelector('textarea[name="customerNote"]')!;
    expect(note.compareDocumentPosition(field!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it('hands what the buyer entered to its module, under the module’s key and its own name', async () => {
    expect(await place({ deliveryNote: 'Gate code 1234', customerNote: 'not mine' })).toBe(`/checkout/success?id=${ORDER}`);
    expect(placed).toHaveLength(1);
    expect(placed[0]!['extensions']).toEqual({ [FIXTURE]: { deliveryNote: 'Gate code 1234' } });
  });

  it('reads only the fields it declares', async () => {
    let seen: unknown = 'unread';
    local = [noteSection({ extension: (fields) => (seen = [fields.get('customerNote'), fields.getAll('deliveryNote')]) })];
    await place({ deliveryNote: 'x', customerNote: 'not mine' });
    expect(seen).toEqual([null, ['x']]);
  });

  it('sends no `extensions` at all when no section hands a value — the body an unchanged checkout sends', async () => {
    await place({ customerNote: 'hello' });
    expect(placed).toHaveLength(1);
    expect('extensions' in placed[0]!).toBe(false);
  });

  it('with its module off: no read, no markup, no key, no afterPlaced; back on, all of it again', async () => {
    const after = vi.fn(async () => undefined);
    local = [noteSection({ afterPlaced: after })];
    absent = new Set([FIXTURE]);
    expect((await page()).querySelector('input[name="deliveryNote"]')).toBeNull();
    expect(loads).toEqual([]);
    expect(await place({ deliveryNote: 'x' })).toBe(`/checkout/success?id=${ORDER}`);
    expect('extensions' in placed[0]!).toBe(false);
    expect(after).not.toHaveBeenCalled();

    absent = new Set();
    expect((await page()).querySelector('input[name="deliveryNote"]')).not.toBeNull();
    await place({ deliveryNote: 'x' });
    expect(placed[0]!['extensions']).toEqual({ [FIXTURE]: { deliveryNote: 'x' } });
    expect(after).toHaveBeenCalledOnce();
  });

  it.each([
    ['its read fails', () => (local = [noteSection({ load: async () => Promise.reject(new Error(SENTINEL)) }), plainSection('other.one', 20)])],
    ['its render throws', () => (local = [noteSection({ render: () => { throw new Error(SENTINEL); } }), plainSection('other.one', 20)])],
  ])('disappears alone when %s', async (_name, arrange) => {
    arrange();
    const doc = await page();
    expect(doc.querySelector('input[name="deliveryNote"]')).toBeNull();
    expect(doc.querySelector('[data-section="other.one"]')).not.toBeNull();
    expect(doc.querySelector('textarea[name="customerNote"]')).not.toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
  });

  it('does not hold the checkout past half a second for a slow read', async () => {
    vi.useFakeTimers();
    local = [noteSection({ load: () => new Promise(() => undefined) }), plainSection('other.one', 20)];
    const shown = page();
    await vi.advanceTimersByTimeAsync(500);
    const doc = await shown;
    expect(doc.querySelector('input[name="deliveryNote"]')).toBeNull();
    expect(doc.querySelector('[data-section="other.one"]')).not.toBeNull();
  });

  it('is removed by `hiddenSections`', async () => {
    local = [noteSection(), plainSection('other.one', 20)];
    hidden = [`${FIXTURE}.deliveryNote`];
    const doc = await page();
    expect(doc.querySelector('input[name="deliveryNote"]')).toBeNull();
    expect(doc.querySelector('[data-section="other.one"]')).not.toBeNull();
  });

  it('renders in `order`, then `id`', async () => {
    local = [plainSection('zed.one', 5), plainSection('alpha.one', 5), plainSection('first.one', 1)];
    const doc = await page();
    expect([...doc.querySelectorAll('[data-section]')].map((node) => node.getAttribute('data-section'))).toEqual([
      'first.one',
      'alpha.one',
      'zed.one',
    ]);
  });

  it('a buyer-only section is not shown to an administrator acting for the customer; the others are', async () => {
    local = [noteSection({ buyerOnly: true }), plainSection('other.one', 20)];
    impersonating = true;
    let doc = await page();
    expect(doc.querySelector('input[name="deliveryNote"]')).toBeNull();
    expect(doc.querySelector('[data-section="other.one"]')).not.toBeNull();
    impersonating = false;
    doc = await page();
    expect(doc.querySelector('input[name="deliveryNote"]')).not.toBeNull();
  });
});

describe('the review-request consent, as the section `product_reviews.requestConsent`', () => {
  it('is not offered to an administrator acting for the customer, while the shop’s own section still is', async () => {
    consentOffered = true;
    const consent = (doc: Document) => doc.querySelector('input[name="reviewRequestConsent"]');
    expect(consent(await page())).not.toBeNull();
    impersonating = true;
    const doc = await page();
    expect(consent(doc)).toBeNull();
    expect(doc.querySelector('input[name="reviewRequestConsentTextHash"]')).toBeNull();
    expect(doc.querySelector('input[name="deliveryNote"]')).not.toBeNull();
  });

  it('renders after a section of a lower order and before one of a higher', async () => {
    consentOffered = true;
    local = [plainSection('late.one', 150), plainSection('early.one', 50)];
    const doc = await page();
    const consent = doc.querySelector('input[name="reviewRequestConsent"]')!;
    const before = (a: Element, b: Element) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
    expect(before(doc.querySelector('[data-section="early.one"]')!, consent)).toBe(true);
    expect(before(consent, doc.querySelector('[data-section="late.one"]')!)).toBe(true);
  });
});

describe('a key the backend says no present module takes', () => {
  const unclaimed = (...keys: string[]) =>
    new StorefrontApiError(
      422,
      ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED,
      `No present hook module claims ${keys.join(', ')} ${SENTINEL}`,
      'req-1',
      keys.map((key) => ({ path: `extensions.${key}`, issue: 'unclaimed' })),
    );

  it('places the order once more without exactly that key, the body otherwise the same, and logs the code only', async () => {
    local = [noteSection(), plainSection('second_mod.ref', 20, { extension: () => 'PO-7' })];
    answers = [unclaimed(FIXTURE)];
    expect(await place({ deliveryNote: SENTINEL, customerNote: 'hello' })).toBe(`/checkout/success?id=${ORDER}`);
    expect(placed).toHaveLength(2);
    const { extensions: first, ...firstRest } = placed[0]!;
    const { extensions: second, ...secondRest } = placed[1]!;
    expect(first).toEqual({ [FIXTURE]: { deliveryNote: SENTINEL }, second_mod: { ref: 'PO-7' } });
    expect(second).toEqual({ second_mod: { ref: 'PO-7' } });
    // The same placement, its idempotency key included: the checkout sends none, and the retry none either.
    expect(secondRest).toEqual(firstRest);
    expect('idempotencyKey' in secondRest).toBe(false);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[1]).toEqual({ code: ERROR_CODES.COMMAND_EXTENSION_UNCLAIMED });
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
  });

  it('drops `extensions` entirely when no key is left, and runs no afterPlaced of the dropped module', async () => {
    const after = vi.fn(async () => undefined);
    local = [noteSection({ afterPlaced: after })];
    answers = [unclaimed(FIXTURE)];
    expect(await place({ deliveryNote: 'x' })).toBe(`/checkout/success?id=${ORDER}`);
    expect(placed).toHaveLength(2);
    expect('extensions' in placed[1]!).toBe(false);
    expect(after).not.toHaveBeenCalled();
  });

  it('retries once only: a second refusal is the buyer’s failure', async () => {
    local = [noteSection(), plainSection('second_mod.ref', 20, { extension: () => 'PO-7' })];
    answers = [unclaimed(FIXTURE), unclaimed('second_mod')];
    expect(await place({ deliveryNote: 'x' })).toBe('/checkout/failure?reason=PLACE_FAILED');
    expect(placed).toHaveLength(2);
  });

  it('is not retried when the refusal names no key the checkout sent', async () => {
    answers = [unclaimed('someone_else')];
    expect(await place({ deliveryNote: 'x' })).toBe('/checkout/failure?reason=PLACE_FAILED');
    expect(placed).toHaveLength(1);
  });
});

describe('a refusal of the section’s module', () => {
  const refusal = () => new StorefrontApiError(422, 'CHECKOUT_SECTION_FIXTURE_REFUSED', `refused ${SENTINEL}`);

  it('takes the buyer to the failure page with its code, worded by the section', async () => {
    answers = [refusal()];
    const to = await place({ deliveryNote: SENTINEL });
    expect(to).toBe('/checkout/failure?reason=CHECKOUT_SECTION_FIXTURE_REFUSED');
    const doc = new DOMParser().parseFromString(
      renderToString(<>{await FailurePage({ searchParams: Promise.resolve({ reason: 'CHECKOUT_SECTION_FIXTURE_REFUSED' }) })}</>),
      'text/html',
    );
    expect(doc.body.textContent).toContain(MESSAGES['en-US']![REFUSAL_KEY]);
  });

  it('reads as the generic failure while no present section names the code', async () => {
    absent = new Set([FIXTURE]);
    answers = [refusal()];
    expect(await place({ deliveryNote: 'x' })).toBe('/checkout/failure?reason=PLACE_FAILED');
  });

  it('keeps the draft without what the section’s fields held', async () => {
    answers = [refusal()];
    await place({ deliveryNote: SENTINEL, customerNote: 'kept' });
    expect(drafts).toHaveLength(1);
    expect(JSON.stringify(drafts[0])).toContain('kept');
    expect(JSON.stringify(drafts[0])).not.toContain(SENTINEL);
  });
});

describe('after the order is placed', () => {
  it('waits three seconds at most for every section’s afterPlaced together, then sends the buyer on', async () => {
    vi.useFakeTimers();
    const never = () => new Promise<void>(() => undefined);
    local = [noteSection({ afterPlaced: never }), plainSection('other.one', 20, { afterPlaced: never })];
    let settled: string | null = null;
    const target = place({}).then((to) => (settled = to));
    await vi.advanceTimersByTimeAsync(2_999);
    expect(settled).toBeNull();
    await vi.advanceTimersByTimeAsync(1);
    expect(await target).toBe(`/checkout/success?id=${ORDER}`);
    expect(warn.mock.calls.map((call) => call[1])).toEqual([
      { section: `${FIXTURE}.deliveryNote`, orderId: ORDER, code: 'TIMEOUT' },
      { section: 'other.one', orderId: ORDER, code: 'TIMEOUT' },
    ]);
  });

  it('runs before the buyer leaves for a payment gateway, and a failure leaves the order as it is', async () => {
    const order: string[] = [];
    local = [
      noteSection({ afterPlaced: async () => void order.push('note') }),
      plainSection('other.one', 20, { afterPlaced: async () => Promise.reject(new StorefrontApiError(500, 'INTERNAL', SENTINEL)) }),
    ];
    answers = [{ id: ORDER, nextAction: { kind: 'redirect_to_gateway', url: 'https://pay.example.test/1' } }];
    expect(await place({ deliveryNote: 'x' })).toBe('https://pay.example.test/1');
    expect(order).toEqual(['note']);
    expect(warn.mock.calls.map((call) => call[1])).toEqual([{ section: 'other.one', orderId: ORDER, code: 'INTERNAL' }]);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(SENTINEL);
  });

  it('hands afterPlaced the section’s own fields and the order', async () => {
    const after = vi.fn(async () => undefined);
    local = [noteSection({ afterPlaced: after })];
    await place({ deliveryNote: 'x', customerNote: 'not mine' });
    const [fields, orderId] = after.mock.calls[0] as unknown as [{ get(name: string): string | null }, string];
    expect([fields.get('deliveryNote'), fields.get('customerNote'), orderId]).toEqual(['x', null, ORDER]);
  });
});
