import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { orderTransferDetailsResponseSchema, type OrderTransferDetails } from '@endora-commerce/contracts';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { ensureSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { Invoice, Order } from '../../helpers/package-entities.js';
import { TEST_CUSTOMER_RFQ_ID } from '../../helpers/test-actors.js';
import { seedOtherTestCustomer } from '../../helpers/seed-organizations.js';
import { clearSellerSettings, CUSTOMER_COOKIE, seedInvoiceableOrder, setSellerSettings } from './helpers.js';

/**
 * Issue #3291 — `GET /api/v1/orders/:id/transfer-details`: how the buyer pays an order placed with a
 * bank transfer. It gives the seller's account out, so most of what is held here is who does not
 * get it, and when.
 */
describe('invoices — how a buyer pays by bank transfer (issue #3291)', () => {
  const AUDIT = { actorAdminUserId: '00000000-0000-0000-0000-000000000000' };
  const ACCOUNT = { kind: 'account', bankName: 'Example Bank S.A.', bankAccount: '00 1234 5678 0000 0000 0000 0000', swift: 'EXMPPLPW' };
  let h: BackendServerHandle;
  let channelId: string;

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await ensureSalesChannelId(h.em(), 'inv-transfer');
    await seedOtherTestCustomer(h.em());
  });
  afterAll(async () => {
    await clearSellerSettings(h);
    await teardownBackendServer(h);
  });
  beforeEach(async () => {
    await setSellerSettings(h);
  });

  async function placed(
    change: Partial<Pick<Order, 'status' | 'paymentStatus' | 'paymentMethodSnapshot'>> = {},
    seed: Parameters<typeof seedInvoiceableOrder>[1] = {},
  ): Promise<{ id: string; businessId: string }> {
    const { orderId } = await seedInvoiceableOrder(h.em(), { salesChannelId: channelId, paymentStatus: 'awaiting_payment', ...seed });
    const em = h.em();
    const order = await em.findOneOrFail(Order, { id: orderId });
    order.status = 'new';
    Object.assign(order, change);
    await em.flush();
    return { id: orderId, businessId: order.businessId };
  }
  const ask = (orderId: string, cookies: Record<string, string> = CUSTOMER_COOKIE) =>
    h.app.inject({ method: 'GET', url: `/api/v1/orders/${orderId}/transfer-details`, cookies });
  async function details(orderId: string): Promise<OrderTransferDetails | null> {
    const res = await ask(orderId);
    expect(res.statusCode, res.body).toBe(200);
    return orderTransferDetailsResponseSchema.parse(res.json()).data;
  }

  it('gives the account and the order’s number, and nothing else of the seller’s', async () => {
    const order = await placed();
    const res = await ask(order.id);
    expect(res.json()).toEqual({ data: { ...ACCOUNT, title: order.businessId } });
    expect(res.body).not.toContain('Example Seller');
    expect(res.body).not.toContain('1234567890');
  });

  it('names the proforma once one is ready, and not while it is pending', async () => {
    const order = await placed();
    const em = h.em();
    const proforma = em.create(Invoice, { orderId: order.id, kind: 'proforma', number: 'PF 1/2026', currency: 'PLN', total: '6648.15', status: 'pending' });
    await em.persist(proforma).flush();
    expect((await details(order.id))?.kind).toBe('account');
    proforma.status = 'ready';
    await em.flush();
    expect(await details(order.id)).toEqual({ kind: 'proforma', number: 'PF 1/2026' });
  });

  it('says that the shop sends the details when no account is filled in', async () => {
    const order = await placed();
    await clearSellerSettings(h);
    expect(await details(order.id)).toEqual({ kind: 'sent_by_shop' });
  });

  it('needs no VAT number or company data beside the account', async () => {
    const order = await placed();
    await clearSellerSettings(h);
    await h.settings.adminService.setValueForAllChannels('invoices.seller.company_data', { bankAccount: ' 11 2222 ' }, null, AUDIT);
    expect(await details(order.id)).toEqual({ kind: 'account', bankName: '', bankAccount: '11 2222', swift: '', title: order.businessId });
  });

  it('reads the settings of the order’s sales channel, whatever channel the request names', async () => {
    const own = await placed();
    const elsewhere = await placed({}, { salesChannelId: await ensureSalesChannelId(h.em(), 'inv-transfer-b') });
    await h.settings.adminService.setValueForSubset(
      'invoices.seller.company_data', ['inv-transfer-b'], { bankAccount: '99 9999' }, null, AUDIT,
    );
    expect(await details(own.id)).toMatchObject({ bankAccount: ACCOUNT.bankAccount });
    expect(await details(elsewhere.id)).toMatchObject({ bankAccount: '99 9999' });
  });

  it.each([
    ['paid', { paymentStatus: 'paid' as const }],
    ['refunded', { paymentStatus: 'refunded' as const }],
    ['cancelled', { status: 'cancelled' }],
    ['placed with another payment method', { paymentMethodSnapshot: { code: 'pm', name: 'PM', kind: 'pickup' as const } }],
  ])('gives nothing for an order that is %s', async (_name, change) => {
    expect(await details((await placed(change)).id)).toBeNull();
  });

  it('gives nothing to a colleague who may read the order', async () => {
    const order = await placed({}, { placedByCustomerAccountId: TEST_CUSTOMER_RFQ_ID });
    // The Organization's Administrator reads every order of it, this one included.
    expect(await details(order.id)).toBeNull();
    const res = await ask(order.id, { b2b_session: 'stub-customer-session-rfq' });
    expect(res.json()).toMatchObject({ data: ACCOUNT });
  });

  it('answers 404 to anyone who may not read the order, and refuses a visitor', async () => {
    const order = await placed({}, { placedByCustomerAccountId: TEST_CUSTOMER_RFQ_ID });
    expect((await ask(order.id, { b2b_session: 'stub-empty-draft-customer-session' })).statusCode).toBe(404);
    expect((await ask(order.id, { b2b_session: 'stub-customer-session-other-org' })).statusCode).toBe(404);
    expect((await ask('not-an-id')).statusCode).toBe(404);
    expect([401, 403]).toContain((await ask(order.id, {})).statusCode);
  });
});
