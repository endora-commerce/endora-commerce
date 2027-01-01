import { describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { OrderSummary } from '../../lib/api/orders';

/**
 * Issue #3757 — the order's page after a return of an order nobody has paid:
 * less is left to pay, and a new online payment, which would take the full
 * total, is not offered.
 */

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

let currentOrder: OrderSummary = order;
let transfer: object;
const ACCOUNT = { kind: 'account', bankAccount: 'PL61', bankName: null, swift: null, title: 'ORD-2001-2026' };

vi.mock('../../lib/session', () => ({
  getSessionCookie: async () => 'session-cookie',
}));
vi.mock('../../lib/server-context', () => ({
  getServerContext: async () => ({ locale: 'en', modules: { isPresent: () => true, presentIds: [], absentIds: [] } }),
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
vi.mock('../../lib/api/returns', () => ({ getWithdrawalAvailability: async () => ({ available: false }), getReturnable: async () => ({ eligible: false }) }));
vi.mock('../../lib/api/invoices', () => ({
  getOrderTransferDetails: async () => transfer,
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

const textOf = async (over: Partial<OrderSummary>, details: object = ACCOUNT): Promise<string> => {
  transfer = details;
  currentOrder = { ...order, ...over };
  return (await renderOrderPage()).replace(/<!-- -->/g, '').replace(/<[^>]+>/g, ' ').replace(/[\s\u00a0]+/g, ' ');
};
const byTransfer = { paymentMethod: { ...order.paymentMethod, kind: 'bank_transfer' } };

describe('order page — a return lowered what is left to pay (issue #3757)', () => {
  it('asks for the transfer of the lowered amount', async () => {
    const text = await textOf({ ...byTransfer, amountDue: { lowered: 23, due: 100 } });
    expect(text).toContain('Returned goods lowered what you have to pay by PLN 23.00. Left to pay: PLN 100.00.');
    expect(text).toMatch(/Amount PLN 100\.00/);
    expect(text).not.toMatch(/Amount PLN 123\.00/);
  });

  it('says that the amount is lower than a proforma may say (#3765)', async () => {
    const proforma = { kind: 'proforma', number: 'PF 1/2026' };
    expect(await textOf({ ...byTransfer, amountDue: { lowered: 23, due: 100 } }, proforma)).toContain(
      'A return has lowered the amount: pay PLN 100.00, even if the proforma says more.',
    );
    expect(await textOf(byTransfer, proforma)).not.toContain('A return has lowered');
  });

  it('asks for nothing once everything came back', async () => {
    const text = await textOf({ ...byTransfer, amountDue: { lowered: 123, due: 0 } });
    expect(text).toContain('Nothing is left to pay for this order.');
    expect(text).not.toContain('PL61');
    expect(text).not.toContain('This order is awaiting payment.');
  });

  it('offers no new online payment, and says whom to ask', async () => {
    expect(await textOf({ paymentStatus: 'failed' })).toContain('Pay again');
    const text = await textOf({ paymentStatus: 'failed', amountDue: { lowered: 23, due: 100 } });
    expect(text).not.toContain('Pay again');
    expect(text).toContain('This amount cannot be paid online. Contact the shop to pay it.');
  });

  it.each(['awaiting_payment', 'failed'])('names the amount on the button when the rest can be paid online (%s, #3886)', async (paymentStatus) => {
    const text = await textOf({ paymentStatus, amountDue: { lowered: 23, due: 100 }, restPayableOnline: true });
    expect(text).toMatch(/If you have already paid, do not pay again: it can take a while until the payment shows here\. +Pay PLN 100\.00/);
    expect(text).not.toContain('Contact the shop');
    expect(text).not.toContain('Pay again');
  });

  it('says nothing of it on an order that is paid', async () => {
    expect(await textOf({ paymentStatus: 'paid', amountDue: { lowered: 23, due: 100 } })).not.toContain('Left to pay');
  });
});

describe('order page — paying an unpaid order (issue #3796)', () => {
  it('leads back to a started payment, and says whom to ask when its page is gone', async () => {
    const text = await textOf({});
    expect(text).toContain('Pay for this order');
    expect(text).toContain('If you have started a payment, the button takes you back to it. If its page no longer works, contact the shop.');
    expect(text).not.toContain('Your payment did not go through.');
    expect(await textOf({ paymentStatus: 'failed' })).toContain('Your payment did not go through.');
  });

  it.each(['cancelled', 'completed'])('offers no payment on a %s order, and does not say that it waits for one', async (status) => {
    currentOrder = { ...order, status, paymentStatus: 'failed' };
    const html = await renderOrderPage({ payment: 'failed' });
    expect(html).not.toContain('Pay again');
    expect(html).not.toContain('still waiting for payment');
  });
});
