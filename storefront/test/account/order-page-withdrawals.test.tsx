import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { WithdrawalAvailability } from '@endora-commerce/contracts';
import type { OrderSummary } from '../../lib/api/orders';

/** Issue #905 — the order's page after a withdrawal: when, where the case stands, and the way to it. */

const order: OrderSummary = {
  id: '11111111-2222-4333-8444-555555555555',
  businessId: 'ORD-2001-2026',
  organizationId: 'org-1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
  billingAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
  deliveryMethod: { id: 'd1', code: 'courier', name: 'Courier', cost: 0 },
  paymentMethod: { id: 'p1', code: 'payu_pbl', name: 'Payment', kind: 'gateway' },
  items: [
    {
      id: 'i1',
      productId: 'prod-1',
      variantId: null,
      quantity: 2,
      unitPrice: 50,
      taxRate: 23,
      lineTotal: 100,
      productSnapshot: { sku: 'SKU-1', name: 'Widget', primaryAssetUrl: null },
      variantSnapshot: null,
    },
  ],
  subtotal: 100,
  taxTotal: 23,
  discountTotal: 0,
  deliveryTotal: 0,
  total: 123,
  currency: 'PLN',
  customerNote: null,
  placedAt: '2026-08-21T10:00:00.000Z',
  nextAction: null,
};

const currentOrder = order;
const answer = vi.hoisted(() => vi.fn());

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en', ctx: { locale: 'en-US' }, modules: { isPresent: () => true, presentIds: [], absentIds: [] } }),
}));
vi.mock('../../lib/api/orders', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/orders')>(
    '../../lib/api/orders',
  );
  return {
    ...actual,
    getMyOrder: async () => currentOrder,
    listOrderComments: async () => [],
    addOrderComment: async () => undefined,
    cancelMyOrder: async () => currentOrder,
    cloneOrderToQuote: async () => ({ quoteRequestId: 'q1' }),
    reorderOrder: async () => ({ cartId: 'c1', checkoutUrl: '/cart', unavailableItems: [] }),
  };
});
vi.mock('../../lib/api/returns', () => ({ getWithdrawalAvailability: answer, getReturnable: async () => ({ eligible: false }) }));
vi.mock('../../lib/api/invoices', () => ({
  getOrderTransferDetails: async () => null,
  listMyOrderInvoices: async () => [],
  invoiceDownloadUrl: () => '#',
}));
vi.mock('../../lib/api/payments', () => ({ retryOrderPayment: async () => ({ opened: false }) }));

vi.mock('../../components/analytics/EcommerceTrackers', () => ({
  PurchaseTracker: ({ order: payload, orderId }: { order: { transactionId: string; value: number }; orderId: string }) => (
    <span data-purchase-tracker={orderId} data-transaction={payload.transactionId} data-value={payload.value} />
  ),
}));

async function renderOrderPage(searchParams: Record<string, string> = {}): Promise<string> {
  const { default: OrderConfirmationPage } = await import('../../app/(account)/orders/[id]/page');
  const element = await OrderConfirmationPage({
    params: Promise.resolve({ id: order.id }),
    searchParams: Promise.resolve(searchParams),
  });
  return renderToString(element as React.ReactElement);
}

const CASE = '7c3d0e22-2222-4222-8222-222222222222';
const sent = { returnCaseId: CASE, reference: '#7C3D0E22', statusLabel: 'Submitted', submittedAt: '2026-08-30T22:30:00.000Z' };
const availability = (over: Partial<WithdrawalAvailability>) => ({ available: false, reason: 'nothing_to_withdraw', periodEndsAt: null, timeZone: 'Europe/Warsaw', ...over });
const page = async () => (await renderOrderPage()).replace(/<!-- -->/g, '');

beforeEach(() => {
  answer.mockReset();
});

describe('order page — a withdrawal already sent (#905)', () => {
  it('says when, in the shop’s time zone, and where the case stands, and leads to it', async () => {
    answer.mockResolvedValue(availability({ sent: [sent] }));
    const html = await page();
    expect(html).toMatch(/You sent a withdrawal on [^.]*31[^.]*\. Status: Submitted\./);
    expect(html).toMatch(new RegExp(`href="[^"]*/returns/${CASE}"[^>]*>See the case #7C3D0E22`));
    expect(html).not.toContain('Withdraw from contract here');
  });

  it('asks for it in the language of the page, which the status is named in', async () => {
    answer.mockResolvedValue(availability({ sent: [sent] }));
    await page();
    expect(answer).toHaveBeenCalledWith('session-cookie', order.id, expect.objectContaining({ locale: 'en-US' }));
  });

  it('says only that it was sent, which holds also once it is cancelled', async () => {
    answer.mockResolvedValue(availability({ sent: [{ ...sent, statusLabel: 'Cancelled' }] }));
    const html = await page();
    expect(html).toMatch(/You sent a withdrawal on [^.]*\. Status: Cancelled\./);
    expect(html).not.toContain('You withdrew from the contract');
    const { tForLocale } = await import('../../lib/i18n/messages');
    expect(tForLocale('pl-PL')('account.withdraw.sent')).toBe('Oświadczenie o odstąpieniu wysłano {date}. Status: {status}.');
  });

  it('still offers the withdrawal from what is left', async () => {
    answer.mockResolvedValue({ ...availability({ sent: [sent] }), available: true });
    const html = await page();
    expect(html).toContain('See the case');
    expect(html).toContain('Withdraw from contract here');
  });

  it.each([
    ['nothing was sent', () => answer.mockResolvedValue(availability({ sent: [] }))],
    ['it cannot be read', () => answer.mockRejectedValue(new Error('no answer'))],
  ])('says nothing when %s', async (_what, given) => {
    given();
    expect(await page()).not.toContain('See the case');
  });
});
