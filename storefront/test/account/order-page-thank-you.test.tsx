import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { ReactElement } from 'react';
import { isJustPlaced, justPlacedOrderHref } from '../../lib/orders/just-placed';
import { visibleText } from './i18n/text';

/**
 * Issue #3286: the order page thanked for every order, also one refunded weeks ago. It thanks for
 * an order placed a moment ago, as the address says and the order's own age confirms, and heads any
 * other by its number. The purchase conversion does not depend on which of the two is shown.
 */
const NOW = Date.parse('2026-12-25T12:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const ID = '11111111-2222-4333-8444-555555555555';
let order: Record<string, unknown>;
let session: string | undefined;

vi.mock('../../lib/session', () => ({ getSessionCookie: async () => session }));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en-US', modules: { isPresent: () => false } }),
}));
vi.mock('../../lib/i18n/navigation', () => ({
  localeRedirect: async (to: string) => { throw new Error(`redirect ${to}`); },
  localizedPath: async (path: string) => path,
}));
vi.mock('../../lib/api/account', () => ({ getMe: async () => null }));
vi.mock('../../lib/api/orders', async () => ({
  ...(await vi.importActual<typeof import('../../lib/api/orders')>('../../lib/api/orders')),
  getMyOrder: async () => order,
  listOrderComments: async () => [],
}));
vi.mock('../../lib/api/invoices', () => ({ listMyOrderInvoices: async () => [], invoiceDownloadUrl: () => '#' }));
vi.mock('../../components/analytics/EcommerceTrackers', () => ({
  PurchaseTracker: ({ orderId }: { orderId: string }) => <span data-purchase-tracker={orderId} />,
}));

const { default: OrderPage } = await import('../../app/(account)/orders/[id]/page');
const page = async (query: Record<string, string> = {}): Promise<string> =>
  renderToString((await OrderPage({ params: Promise.resolve({ id: ID }), searchParams: Promise.resolve(query) })) as ReactElement);
const heading = (html: string): string => visibleText(/<h1[^>]*>.*?<\/h1>/.exec(html)![0]);
const placedAgo = (ms: number): string => new Date(NOW - ms).toISOString();

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  session = 'session-cookie';
  order = {
    id: ID, businessId: 'ORD-7', status: 'new', paymentStatus: 'paid', items: [], itemGroups: [], currency: 'PLN',
    subtotal: 0, taxTotal: 0, discountTotal: 0, deliveryTotal: 0, total: 123, placedAt: placedAgo(HOUR),
    paymentMethod: { id: 'p1', code: 'payu', name: 'PayU', kind: 'gateway' }, deliveryMethod: { id: 'd1', code: 'courier', name: 'Courier', cost: 0 },
    deliveryAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' }, billingAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' }, nextAction: null,
  };
});
afterEach(() => vi.useRealTimers());

describe('the heading of the order page (issue #3286)', () => {
  it.each([
    ['a one-click order', { placed: '1' }],
    ['a return from a payment provider', { payment: 'returned' }],
  ])('thanks after %s, and again on a reload', async (_name, query) => {
    for (const html of [await page(query), await page(query)]) {
      expect(heading(html)).toBe('Thank you — order placed');
      expect(visibleText(html)).toContain('Order ORD-7 has been received.');
    }
  });

  it('is the order’s number when the order is opened from the list, however new', async () => {
    const html = await page();
    expect(heading(html)).toBe('Order ORD-7');
    expect(visibleText(html)).not.toContain('Thank you');
  });

  it.each([
    ['a day old', { placedAt: placedAgo(24 * HOUR) }],
    ['cancelled', { status: 'cancelled' }],
    ['refunded', { paymentStatus: 'refunded' }],
  ])('is the number for an order that is %s, whatever the address says', async (_name, change) => {
    order = { ...order, ...change };
    expect(heading(await page({ placed: '1' }))).toBe('Order ORD-7');
    expect(heading(await page({ payment: 'returned' }))).toBe('Order ORD-7');
  });

  it('does not decide whether the purchase is reported', async () => {
    for (const query of [{ placed: '1' }, {}]) expect(await page(query)).toContain(`data-purchase-tracker="${ID}"`);
  });

  it('is kept through a sign-in', async () => {
    session = undefined;
    await expect(page({ placed: '1' })).rejects.toThrow(`redirect /login?next=${encodeURIComponent(justPlacedOrderHref(ID))}`);
    await expect(page()).rejects.toThrow(`redirect /login?next=/orders/${ID}`);
  });
});

describe('isJustPlaced', () => {
  const placed = (ms: number) => ({ status: 'new', paymentStatus: 'awaiting_payment', placedAt: placedAgo(ms) });
  it('holds for less than 24 hours', () => {
    expect(isJustPlaced({ placed: '1' }, placed(24 * HOUR - 1), NOW)).toBe(true);
    expect(isJustPlaced({ placed: '1' }, placed(24 * HOUR), NOW)).toBe(false);
  });
  it.each([{}, { placed: '0' }, { payment: 'failed' }, { payment: 'cancelled' }])('does not hold for %o', (query) => {
    expect(isJustPlaced(query, placed(0), NOW)).toBe(false);
  });
});
