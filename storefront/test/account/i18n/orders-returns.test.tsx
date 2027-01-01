import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderToString } from 'react-dom/server';
import type { OrderSummary } from '../../../lib/api/orders';
import type { ReturnCaseDetail } from '../../../lib/api/returns';
import { POLISH_DIACRITIC, visibleText, withoutZloty } from './text';

/**
 * Issue #85 — the account's order and return pages render the shop's language:
 * the list and detail of each, the order's payment status (a code until now)
 * and the return's kind and author (codes too), in `en-US` and `pl-PL`.
 */

let locale = 'en-US';

const order: OrderSummary = {
  id: '11111111-2222-4333-8444-555555555555',
  businessId: 'ORD-2001-2026',
  organizationId: 'org-1',
  status: 'new',
  paymentStatus: 'awaiting_payment',
  deliveryAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
  billingAddress: { recipientName: 'Jan Kowalski', street: 'Prosta 1', city: 'Warszawa', postalCode: '00-001', country: 'PL' },
  deliveryMethod: { id: 'd1', code: 'courier', name: 'Courier', cost: 0 },
  paymentMethod: { id: 'p1', code: 'bank_transfer', name: 'Payment', kind: 'bank_transfer' },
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
  nextAction: { kind: 'awaiting_transfer' },
} as OrderSummary;

const returnCase: ReturnCaseDetail = {
  id: 'r1',
  rmaNumber: null,
  kind: 'complaint',
  orderId: order.id,
  reference: '#00000000',
  offPlatform: false,
  productLabel: 'Widget',
  lineCount: 1,
  purchaseDate: null,
  customerAccountId: 'member-1',
  statusCode: 'submitted',
  statusLabel: 'Submitted',
  totalRefundAmount: 0,
  currency: 'PLN',
  submittedAt: '2026-08-22T10:00:00.000Z',
  resolutionType: null,
  rejectionReason: null,
  freeReturnEligible: false,
  items: [{ id: 'ri1', productName: 'Widget', quantity: 1, defaultRefundAmount: 50, approvedRefundAmount: 0 }],
  comments: [
    { id: 'c1', authorKind: 'admin', body: 'We are looking into it.', isCustomerVisible: true, createdAt: '2026-08-23T10:00:00.000Z' },
  ],
};

let orders: OrderSummary[] = [];
let returns: ReturnCaseDetail[] = [];

vi.mock('../../../lib/session', () => ({ getSessionCookie: async () => 'session-cookie' }));
vi.mock('../../../lib/server-context', () => ({
  getServerContext: async () => ({ locale, ctx: { locale }, modules: { isPresent: () => true, presentIds: [], absentIds: [] } }),
}));
vi.mock('../../../lib/api/orders', async () => {
  const actual = await vi.importActual<typeof import('../../../lib/api/orders')>('../../../lib/api/orders');
  return {
    ...actual,
    listMyOrders: async () => orders,
    getMyOrder: async () => order,
    listOrderComments: async () => [],
  };
});
// Feature 170 — the order and returns pages read the member's role; this *Member* holds its
// defaults, so it reorders, clones to a quote request and files returns as today.
vi.mock('../../../lib/api/account', () => ({
  getMe: async () => ({
    customerAccount: { id: 'member-1', organizationRole: { id: 'role-1', kind: 'member', name: 'Member' }, permissions: ['carts.create', 'quote_requests.create', 'returns.create'] },
    organization: { id: 'org-1', name: 'Acme', isPersonal: false },
    impersonation: null,
  }),
}));
vi.mock('../../../lib/api/returns', () => ({
  getWithdrawalAvailability: async () => ({ available: false }),
  getReturnable: async () => ({ eligible: false }),
  listMyReturns: async () => returns,
  getMyReturn: async () => returnCase,
  addReturnComment: async () => undefined,
}));
vi.mock('../../../lib/api/invoices', async (original) => ({
  ...(await original<typeof import('../../../lib/api/invoices')>()),
  getOrderTransferDetails: async () => ({ kind: 'account', bankName: '', bankAccount: '00 1111 2222', swift: '', title: 'ORD-2001-2026' }),
  listMyOrderInvoices: async () => [
    { id: 'inv1', kind: 'invoice', number: 'FV/1/2026' },
    { id: 'cor1', kind: 'correction', number: 'KOR/1/2026' },
  ],
  invoiceDownloadUrl: () => '#',
}));
vi.mock('../../../lib/api/payments', () => ({ retryOrderPayment: async () => ({ opened: false }) }));
vi.mock('../../../components/analytics/EcommerceTrackers', () => ({ PurchaseTracker: () => null }));

async function render(element: unknown): Promise<string> {
  return visibleText(renderToString((await element) as React.ReactElement));
}

describe('account orders — the shop language (issue #85)', () => {
  beforeEach(() => {
    orders = [];
  });

  it('renders the empty list in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/orders/page');
    locale = 'en-US';
    const en = await render(Page());
    expect(en).toContain('Orders');
    expect(en).toContain('You don\'t have any orders yet.');
    expect(en).toContain('Browse the catalog');
    locale = 'pl-PL';
    const pl = await render(Page());
    expect(pl).toContain('Zamówienia');
    expect(pl).toContain('Nie masz jeszcze żadnych zamówień.');
    expect(pl).toContain('Przeglądaj katalog');
  });

  it('renders the list with a payment status label, not its code', async () => {
    orders = [order];
    const { default: Page } = await import('../../../app/(account)/orders/page');
    locale = 'en-US';
    const en = await render(Page());
    // Issue #662 — the order number comes first.
    expect(en).toContain('Order Placed Status Payment Total gross');
    expect(en).toContain('Awaiting payment');
    expect(en).not.toContain('awaiting_payment');
    locale = 'pl-PL';
    const pl = await render(Page());
    expect(pl).toContain('Zamówienie Data złożenia Status Płatność Razem brutto');
    expect(pl).toContain('Oczekuje na płatność');
  });

  it('links the order number itself to the order, first in its row (issue #662)', async () => {
    orders = [order];
    const { default: Page } = await import('../../../app/(account)/orders/page');
    locale = 'en-US';
    const html = renderToString((await Page()) as React.ReactElement);
    const row = html.slice(html.indexOf('<tbody>'));
    const cells = row.match(/<td[^>]*>[\s\S]*?<\/td>/g) ?? [];
    expect(cells[0]).toContain(`href="/orders/${order.id}"`);
    expect(cells[0]).toContain('ORD-2001-2026');
    // A storefront link inherits the text colour; the account tables' shared
    // link class marks it as one (issue #1178).
    expect(cells[0]).toMatch(/<a[^>]*class="b2b-account__link"/);
    // One link per row: the number replaces the separate "Open" column.
    expect(row.match(/<a /g)).toHaveLength(1);
    expect(visibleText(row)).not.toContain('Open');
    // Header and cells stay in step.
    expect(html.match(/<th[ >]/g)).toHaveLength(cells.length);
  });

  it('renders the order detail in English', async () => {
    const { default: Page } = await import('../../../app/(account)/orders/[id]/page');
    locale = 'en-US';
    const text = await render(Page({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    // Issue #3286 — an order opened later is headed by its number; the thank-you has tests of its own.
    expect(text).toContain('Order ORD-2001-2026');
    expect(text).not.toContain('Thank you');
    expect(text).toContain('Please pay by bank transfer to this account:');
    expect(text).toContain('Order again → cart');
    expect(text).toContain('Download invoice FV/1/2026');
    // Issue #3284 — a correction is named as one.
    expect(text).toContain('Download corrective invoice KOR/1/2026');
    expect(text).toContain('Order status');
    expect(text).toContain('Payment status Awaiting payment');
    // Issue #3798 — how it is paid and delivered, and where to.
    expect(text).toContain('Delivery and payment Payment method Payment Delivery method Courier Delivery address Jan Kowalski');
    expect(text).toContain('Invoice address Jan Kowalski');
    expect(text).toContain('Product Qty Unit price net Line total gross');
    expect(text).toContain('SKU: SKU-1');
    expect(text).toContain('Products net PLN 100.00');
    expect(text).toContain('This order is awaiting payment. Use the bank-transfer details above to pay.');
    expect(text).toContain('No comments yet.');
    expect(text).toContain('Add comment');
    expect(text).not.toMatch(POLISH_DIACRITIC);
  });

  it('renders the order detail in Polish', async () => {
    const { default: Page } = await import('../../../app/(account)/orders/[id]/page');
    locale = 'pl-PL';
    const text = await render(Page({ params: Promise.resolve({ id: order.id }), searchParams: Promise.resolve({}) }));
    expect(text).toContain('Zamówienie ORD-2001-2026');
    expect(text).not.toContain('Dziękujemy');
    expect(text).toContain('Zamów ponownie → koszyk');
    expect(text).toContain('Pobierz fakturę FV/1/2026');
    expect(text).toContain('Pobierz fakturę korygującą KOR/1/2026');
    expect(text).toContain('Status płatności Oczekuje na płatność');
    expect(text).toContain('Dostawa i płatność Metoda płatności Payment Metoda dostawy Courier Adres dostawy Jan Kowalski');
    expect(text).toContain('Dane do faktury');
    expect(text).toContain('Produkt Ilość Cena jednostkowa netto Wartość brutto');
    expect(text).toContain('Produkty netto 100,00 zł');
    expect(text).toContain('To zamówienie oczekuje na płatność.');
    expect(text).toContain('Nie ma jeszcze komentarzy.');
    expect(text).toContain('Dodaj komentarz');
  });
});

describe('account returns — the shop language (issue #85)', () => {
  beforeEach(() => {
    returns = [];
  });

  it('renders the list in both languages, with the kind as a word', async () => {
    const { default: Page } = await import('../../../app/(account)/returns/page');
    locale = 'en-US';
    expect(await render(Page())).toContain('You don’t have any returns yet.');
    returns = [returnCase];
    const en = await render(Page());
    expect(en).toContain('Returns & complaints');
    expect(en).toContain('Submitted Case Product Type Status Refund');
    expect(en).toContain('Complaint');
    expect(withoutZloty(en)).not.toMatch(POLISH_DIACRITIC);
    locale = 'pl-PL';
    const pl = await render(Page());
    expect(pl).toContain('Zwroty i reklamacje');
    expect(pl).toContain('Data zgłoszenia Zgłoszenie Produkt Rodzaj Status Kwota zwrotu');
    expect(pl).toContain('Reklamacja');
  });

  // `specs/180-off-platform-complaints/` D-4: the link names the case by its reference.
  it('marks the case link of a return as a link (issue #1178)', async () => {
    const { default: Page } = await import('../../../app/(account)/returns/page');
    locale = 'en-US';
    returns = [returnCase];
    const html = renderToString((await Page()) as React.ReactElement);
    expect(html).toMatch(/<a[^>]*class="b2b-account__link"[^>]*href="\/returns\/r1"[^>]*>#00000000<\/a>|<a[^>]*href="\/returns\/r1"[^>]*class="b2b-account__link"[^>]*>#00000000<\/a>/);
  });

  it('renders the case in both languages', async () => {
    const { default: Page } = await import('../../../app/(account)/returns/[id]/page');
    locale = 'en-US';
    const en = await render(Page({ params: Promise.resolve({ id: '00000000-0000-4000-8000-0000000000e1' }) }));
    expect(en).toContain('← Back to returns');
    // 180 D-4 — a case without an RMA number is titled by its reference.
    expect(en).toContain('Complaint #00000000');
    expect(en).toMatch(/Status: Submitted\s*Complaint/);
    expect(en).toContain('Conversation');
    expect(en).toContain('Customer service');
    expect(en).toContain('Add a message');
    expect(en).not.toMatch(POLISH_DIACRITIC);
    locale = 'pl-PL';
    const pl = await render(Page({ params: Promise.resolve({ id: '00000000-0000-4000-8000-0000000000e1' }) }));
    expect(pl).toContain('← Wróć do zwrotów');
    expect(pl).toContain('Reklamacja #00000000');
    expect(pl).toMatch(/Status: Submitted\s*Reklamacja/);
    expect(pl).toContain('Korespondencja');
    expect(pl).toContain('Obsługa klienta');
    expect(pl).toContain('Dodaj wiadomość');
  });
});
