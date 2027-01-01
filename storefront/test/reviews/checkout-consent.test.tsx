// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ProductReviewRequestConsentState } from '@endora-commerce/contracts';
import { StorefrontApiError } from '../../lib/api/client';
import { MESSAGES } from '../../lib/i18n/messages';
import { actionsOf, form, redirectOf } from '../url-errors/actions';

/**
 * `specs/215-product-reviews/` T103a — the review-request consent at the checkout (FR-064, FR-066;
 * contracts/storefront-rendering.md §7). Whatever becomes of the consent, the order is placed and the
 * buyer sees its confirmation.
 */
let locale = 'en-US';
let present = true;
let impersonating = false;
let account: 'read' | 'failed' | 'slow' = 'read';
let placed: { id: string; nextAction?: { kind: string; url: string } } | Error;

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'sess',
  getAnonCartCookie: async () => null,
  setAnonCartCookie: async () => undefined,
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({
    locale,
    ctx: { locale },
    modules: { isPresent: (id: string) => id !== 'product_reviews' || present, presentIds: [], absentIds: [] },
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
      items: [
        { id: 'l1', productId: 'p1', variantId: null, quantity: 3, unitPrice: { amount: 10, currency: 'PLN' }, productName: 'Bolt' },
      ],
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
  placeOrder: async () => {
    if (placed instanceof Error) throw placed;
    return placed;
  },
  previewOrderTotal: async () => null,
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
vi.mock('../../lib/api/account', () => ({
  getMe: async () => {
    if (account === 'failed') throw new Error('fetch failed');
    if (account === 'slow') await new Promise((resolve) => setTimeout(resolve, 100));
    return { impersonation: impersonating ? { impersonatorAdminUserId: 'admin-1' } : null };
  },
}));
vi.mock('../../components/CreditLimitWidget', () => ({ CreditLimitWidget: () => null }));

const CONSENT = '/api/v1/me/product-reviews/request-consent';
const ORDER = '00000000-0000-4000-8000-0000000000e1';
const HASH = 'a'.repeat(64);
const TEXT = 'SENTINEL I agree to e-mails asking for a review.';
const STATE: ProductReviewRequestConsentState = { offered: true, active: false, grantedAt: null, source: null, wording: { text: TEXT, notice: 'The controller of your data is Acme Ltd.', privacyPolicyUrl: 'https://acme.test/privacy', textHash: HASH } };
let state: ProductReviewRequestConsentState | Error | 'never';
let refusal: Error | 'never' | null;
const calls: Array<{ method: string; path: string; body?: unknown }> = [];
vi.mock('../../lib/api/mutations', () => ({
  apiGetAuthed: async ({ path }: { path: string }) => {
    calls.push({ method: 'GET', path });
    if (state === 'never') return await new Promise(() => undefined);
    if (state instanceof Error) throw state;
    return state;
  },
  apiMutate: async ({ method, path, body }: { method: string; path: string; body?: unknown }) => {
    calls.push({ method, path, body });
    if (refusal === 'never') return await new Promise(() => undefined);
    if (refusal) throw refusal;
    return { data: state };
  },
}));

const { default: CheckoutPage } = await import('../../app/(commerce)/checkout/page');
const checkout = () => CheckoutPage({ searchParams: Promise.resolve({}) });
async function box(): Promise<HTMLInputElement | null> {
  const doc = new DOMParser().parseFromString(renderToString(<>{await checkout()}</>), 'text/html');
  return doc.querySelector<HTMLInputElement>('input[name="reviewRequestConsent"]');
}
const TICKED = { reviewRequestConsent: 'on', reviewRequestConsentTextHash: HASH };
async function place(fields: Record<string, string>): Promise<string> {
  const submit = actionsOf(await checkout()).get('submitAction') as (data: FormData) => Promise<void>;
  calls.length = 0;
  return await redirectOf(() => submit(form(fields)));
}
const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

beforeEach(() => {
  locale = 'en-US';
  present = true;
  impersonating = false;
  account = 'read';
  placed = { id: ORDER };
  state = STATE;
  refusal = null;
  calls.length = 0;
  warn.mockClear();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the review-request consent at the checkout', () => {
  it.each(['en-US', 'pl-PL'])('is an unticked, optional box in a group of its own, labelled with the API’s text (%s)', async (language) => {
    locale = language;
    const input = await box();
    expect(input?.type).toBe('checkbox');
    expect(input?.hasAttribute('checked')).toBe(false);
    expect(input?.required).toBe(false);
    expect(input?.closest('label')?.textContent).toContain(TEXT);
    const group = input?.closest('fieldset');
    const notice = group?.querySelector(`#${input!.getAttribute('aria-describedby')!}`);
    expect(notice?.textContent).toContain('The controller of your data is Acme Ltd.');
    expect(notice?.closest('label')).toBeNull();
    // In a tab of its own, so that what is filled in at the checkout stays.
    expect(notice?.querySelector('a[target="_blank"]')?.getAttribute('href')).toBe('https://acme.test/privacy');
    expect(group?.querySelector('legend')?.textContent).toBe(MESSAGES[language]!['reviews.requests.checkoutLegend']);
    expect(group?.querySelectorAll('input:not([type="hidden"])')).toHaveLength(1);
    expect(group?.querySelector<HTMLInputElement>('input[type="hidden"]')?.value).toBe(HASH);
  });

  it.each([
    ['no requests are sent', () => (state = { ...STATE, offered: false })],
    ['the shop has not said who sends', () => (state = { ...STATE, offered: false, wording: null })],
    ['the customer agreed already', () => (state = { ...STATE, active: true })],
    ['the state cannot be read', () => (state = new Error('fetch failed'))],
    ['an administrator acts for the customer', () => (impersonating = true)],
    ['nobody can tell who is acting', () => (account = 'failed')],
  ])('is not shown where %s', async (_name, arrange) => {
    arrange();
    expect(await box()).toBeNull();
  });

  it('is read together with the rest of the page, not after it', async () => {
    vi.useFakeTimers();
    account = 'slow';
    const shown = box();
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toEqual([{ method: 'GET', path: CONSENT }]);
    await vi.advanceTimersByTimeAsync(50);
    expect(await shown).not.toBeNull();
  });

  it('does not hold the checkout for a slow answer', async () => {
    vi.useFakeTimers();
    state = 'never';
    const shown = box();
    await vi.advanceTimersByTimeAsync(500);
    expect(await shown).toBeNull();
  });

  it('with the module off asks nothing, shows nothing and sends nothing', async () => {
    present = false;
    expect(await box()).toBeNull();
    expect(calls).toEqual([]);
    expect(await place(TICKED)).toBe(`/checkout/success?id=${ORDER}`);
    expect(calls).toEqual([]);
  });

  it('a ticked box is recorded once with the placed order and the text that was shown', async () => {
    expect(await place(TICKED)).toBe(`/checkout/success?id=${ORDER}`);
    expect(calls).toEqual([
      { method: 'POST', path: CONSENT, body: { source: 'checkout', orderId: ORDER, textHash: HASH } },
    ]);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is recorded before the buyer leaves for a payment gateway', async () => {
    placed = { id: ORDER, nextAction: { kind: 'redirect_to_gateway', url: 'https://pay.example.test/1' } };
    expect(await place(TICKED)).toBe('https://pay.example.test/1');
    expect(calls).toHaveLength(1);
  });

  it('an unticked box, and an order that was not placed, record nothing', async () => {
    expect(await place({ reviewRequestConsentTextHash: HASH })).toBe(`/checkout/success?id=${ORDER}`);
    placed = new Error('fetch failed');
    expect(await place(TICKED)).toContain('/checkout/failure?reason=');
    expect(calls).toEqual([]);
  });

  it.each([
    ['a server error', new StorefrontApiError(500, 'INTERNAL', TEXT), 'INTERNAL'],
    ['the module switched off since', new StorefrontApiError(503, 'MODULE_DISABLED', TEXT), 'MODULE_DISABLED'],
    ['a wording that changed since', new StorefrontApiError(409, 'COMMUNICATION_CONSENT_TEXT_CHANGED', TEXT), 'COMMUNICATION_CONSENT_TEXT_CHANGED'],
    ['a network error', new TypeError(`fetch failed: ${TEXT}`), 'UNAVAILABLE'],
  ])('%s leaves the confirmation as it is, and is logged once without the text', async (_name, error, code) => {
    refusal = error;
    expect(await place(TICKED)).toBe(`/checkout/success?id=${ORDER}`);
    expect(warn).toHaveBeenCalledOnce();
    expect(warn.mock.calls[0]?.[1]).toEqual({ orderId: ORDER, code });
    expect(JSON.stringify(warn.mock.calls)).not.toContain('SENTINEL');
  });

  it('a consent that is never answered holds the confirmation for three seconds at most', async () => {
    refusal = 'never';
    vi.useFakeTimers();
    const target = place(TICKED);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(await target).toBe(`/checkout/success?id=${ORDER}`);
    expect(warn.mock.calls[0]?.[1]).toEqual({ orderId: ORDER, code: 'TIMEOUT' });
  });
});
