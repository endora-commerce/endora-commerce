import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import { SEED_PAYMENT_METHOD_ID } from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { systemDefaultSalesChannelId } from '../../helpers/sales-channel-fixtures.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { Organization, PaymentMethod } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { ADMIN, makeAddress, makeOrganization } from '../related_payers/fixtures.js';
import { withSystemScope } from '../../../src/tenancy/escape-hatch.js';
import { registryCache } from '../../../src/kernel/lifecycle/registry-cache.js';

/**
 * These tests use persisted data and the real catalogue route.
 */
describe('persisted surcharge catalogue compatibility (#2467)', () => {
  let h: BackendServerHandle;
  let channelId: string;
  let channelProbe: ChannelAssortment;
  let quoteProbe: ChannelAssortment;
  const buyer = { b2b_session: 'stub-customer-session' };
  const sql = (query: string, params: unknown[] = []) => h.em().getConnection().execute(query, params);

  beforeAll(async () => {
    h = await setupBackendServer();
    channelId = await systemDefaultSalesChannelId(h.em());
    // Seed access before the first buyer request populates the access cache.
    channelProbe = await seedProbeChannelAssortment(h.em(), 'surcharge-channel');
    quoteProbe = await seedProbeChannelAssortment(h.em(), 'surcharge-quote', { currency: 'EUR' });
    const added = await h.app.inject({ method: 'POST', url: '/api/v1/cart/items', cookies: buyer,
      payload: { productId: SEED_PRODUCT_101_ID, quantity: 2 } });
    expect(added.statusCode, added.body).toBe(200);
    const lines = await sql(`select i.currency from cart_items i join carts c on c.id = i.cart_id
      where c.customer_account_id = ? and c.sales_channel_id = ? and c.status = 'active'`, [TEST_CUSTOMER_ID, channelId]);
    expect(lines.map((line: { currency: string }) => line.currency)).toEqual(['PLN']);
  });
  afterAll(async () => { if (h) await teardownBackendServer(h); });

  async function catalogue(channelCode?: string, payer?: string, purpose?: 'preferences'): Promise<string[]> {
    const query = new URLSearchParams();
    if (payer) query.set('payerOrganizationId', payer);
    if (purpose) query.set('purpose', purpose);
    const response = await h.app.inject({ method: 'GET',
      url: `/api/v1/payment-methods${query.size ? `?${query}` : ''}`, cookies: buyer,
      headers: channelCode ? { 'x-sales-channel': channelCode } : {},
    });
    expect(response.statusCode, response.body).toBe(200);
    return response.json().data.map((row: { id: string }) => row.id);
  }

  async function createMethod(code: string, currency: string | null, adapter = 'bank_transfer'): Promise<string> {
    const em = h.em().fork();
    const method = em.create(PaymentMethod, { code, name: { 'en-US': code }, kind: 'bank_transfer',
      adapter, additionalPrice: currency ? '10.00' : '0.00', currency,
      statusOnPending: 'new', statusOnSuccess: 'paid', statusOnFailure: 'on_hold' });
    await em.persist(method).flush();
    return method.id;
  }

  async function allowPayments(organizationId: string, paymentMethodIds: string[]): Promise<void> {
    await withSystemScope('test: surcharge catalogue restrictions', async () => {
      const org = await h.em().fork().findOneOrFail(Organization, { id: organizationId });
      await h.organizations.restrictionService.replaceAllowLists(organizationId, {
        expectedVersion: org.version, paymentMethodIds, deliveryMethodIds: [], warehouseIds: [],
      });
    });
  }

  it.each([
    { amount: '10.00', currency: 'PLN', offered: true },
    { amount: '10.00', currency: 'EUR', offered: false },
    { amount: '0.00', currency: null, offered: true },
  ])('offers $amount/$currency: $offered on a PLN basket', async ({ amount, currency, offered }) => {
    await sql('update payment_methods set additional_price = ?, currency = ? where id = ?', [amount, currency, SEED_PAYMENT_METHOD_ID]);
    const res = await h.app.inject({ method: 'GET', url: '/api/v1/payment-methods', cookies: buyer });
    expect(res.statusCode, res.body).toBe(200);
    const ids = res.json().data.map((row: { id: string }) => row.id);
    expect(ids.includes(SEED_PAYMENT_METHOD_ID)).toBe(offered);
  });

  it('still excludes an inactive method even when its surcharge currency matches', async () => {
    await sql("update payment_methods set additional_price = 10, currency = 'PLN', status = 'inactive' where id = ?", [SEED_PAYMENT_METHOD_ID]);
    try {
      const res = await h.app.inject({ method: 'GET', url: '/api/v1/payment-methods', cookies: buyer });
      expect(res.statusCode, res.body).toBe(200);
      expect(res.json().data.map((row: { id: string }) => row.id)).not.toContain(SEED_PAYMENT_METHOD_ID);
    } finally {
      await sql("update payment_methods set status = 'active' where id = ?", [SEED_PAYMENT_METHOD_ID]);
    }
  });

  it.each(['PLN', null])('retains channel restrictions for surcharge currency %s', async (currency) => {
    const probe = channelProbe;
    const restricted = await createMethod(`restricted-${currency ?? 'free'}`, currency);
    const unrestricted = await createMethod(`unrestricted-${currency ?? 'free'}`, currency);
    await sql('insert into sales_channel_payment_methods (sales_channel_id, payment_method_id) values (?, ?)',
      [probe.id, restricted]);
    expect(await catalogue()).not.toContain(restricted);
    expect(await catalogue()).toContain(unrestricted);
    expect(await catalogue(probe.code)).toContain(restricted);
    expect(await catalogue(probe.code)).toContain(unrestricted);
  });

  it.each(['PLN', null])('retains registered-adapter restrictions for surcharge currency %s', async (currency) => {
    const registered = await createMethod(`registered-${currency ?? 'free'}`, currency);
    const unknown = await createMethod(`unknown-${currency ?? 'free'}`, currency, 'unregistered-surcharge-probe');
    const ids = await catalogue();
    expect(ids).toContain(registered);
    expect(ids).not.toContain(unknown);
  });

  it.each(['PLN', null])('excludes an unavailable adapter owner for surcharge currency %s', async (currency) => {
    const method = await createMethod(`adapter-off-${currency ?? 'free'}`, currency);
    expect(await catalogue()).toContain(method);
    const enabled = registryCache.enabledIds();
    try {
      registryCache.__setEnabledForTesting(enabled.filter((id) => id !== 'payments'));
      expect(await catalogue()).not.toContain(method);
    } finally {
      registryCache.__setEnabledForTesting(enabled);
    }
    expect(await catalogue()).toContain(method);
  });

  it('uses the channel currency even when carts is absent or the stored basket is off-currency', async () => {
    await sql(`update cart_items set currency = 'EUR' where cart_id in
      (select id from carts where customer_account_id = ? and sales_channel_id = ? and status = 'active')`,
    [TEST_CUSTOMER_ID, channelId]);
    const eur = await createMethod('carts-absent-eur', 'EUR');
    const pln = await createMethod('carts-absent-pln', 'PLN');
    const free = await createMethod('carts-absent-free', null);
    const enabled = registryCache.enabledIds();
    try {
      expect(await catalogue()).toContain(pln);
      expect(await catalogue()).not.toContain(eur);
      registryCache.__setEnabledForTesting(enabled.filter((id) => id !== 'carts'));
      const ids = await catalogue();
      expect(ids).toContain(pln);
      expect(ids).toContain(free);
      expect(ids).not.toContain(eur);
    } finally {
      registryCache.__setEnabledForTesting(enabled);
      await sql(`update cart_items set currency = 'PLN' where cart_id in
        (select id from carts where customer_account_id = ? and sales_channel_id = ? and status = 'active')`,
      [TEST_CUSTOMER_ID, channelId]);
    }
    expect(await catalogue()).toContain(pln);
    expect(await catalogue()).not.toContain(eur);
  });

  it('intersects the validated payer allow-list with channel currency, independently of the buyer allow-list', async () => {
    const payer = await makeOrganization(h.em(), 'Surcharge payer');
    const unrelated = await makeOrganization(h.em(), 'Unrelated surcharge payer');
    await makeAddress(h.em(), payer);
    const setting = await h.app.inject({ method: 'PUT', url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN, payload: { scope: 'all', value: true } });
    expect(setting.statusCode, setting.body).toBe(200);
    const link = await h.app.inject({ method: 'POST',
      url: `/api/v1/admin/organizations/${TEST_ORGANIZATION_ID}/related-payers`,
      cookies: ADMIN, payload: { payerOrganizationId: payer } });
    expect(link.statusCode, link.body).toBe(201);
    const matching = await createMethod('payer-matching', 'PLN');
    const mismatch = await createMethod('payer-mismatching', 'EUR');
    const free = await createMethod('payer-free', null);
    const buyerOnly = await createMethod('buyer-only', 'PLN');
    await allowPayments(payer, [matching, mismatch, free]);
    await allowPayments(TEST_ORGANIZATION_ID, [buyerOnly]);
    try {
      expect(await catalogue()).toEqual([buyerOnly]);
      const ids = await catalogue(undefined, payer);
      expect(ids).toContain(matching);
      expect(ids).toContain(free);
      expect(ids).not.toContain(mismatch);
      expect(ids).not.toContain(buyerOnly);
      const refused = await h.app.inject({ method: 'GET',
        url: `/api/v1/payment-methods?payerOrganizationId=${unrelated}`, cookies: buyer });
      expect(refused.statusCode).toBeGreaterThanOrEqual(400);
      expect(refused.statusCode).toBeLessThan(500);
      expect(refused.json().data).toBeUndefined();
    } finally {
      await allowPayments(TEST_ORGANIZATION_ID, []);
    }
  });

  it('does not offer EUR surcharges for a historical EUR quote basket after the channel default becomes PLN', async () => {
    const probe = quoteProbe;
    const headers = { 'x-sales-channel': probe.code };
    const created = await h.app.inject({ method: 'POST', url: '/api/v1/quote-requests', cookies: buyer, headers,
      payload: { items: [{ productId: probe.soldHereId, quantity: 2, desiredUnitPrice: 10 }] } });
    expect(created.statusCode, created.body).toBe(201);
    const quote = created.json().data;
    const priced = await h.app.inject({ method: 'PATCH', url: `/api/v1/admin/quote-requests/${quote.id}`,
      cookies: ADMIN, headers: { 'if-match': `"${quote.version}"` },
      payload: { items: [{ productId: probe.soldHereId, quantity: 2, agreedUnitPrice: 7 }] } });
    expect(priced.statusCode, priced.body).toBe(200);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${quote.id}`, cookies: buyer });
    expect(detail.statusCode, detail.body).toBe(200);
    const accepted = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${quote.id}/accept-revision`,
      cookies: buyer, payload: { expectedRevisionNumber: detail.json().data.currentRevisionNumber } });
    expect(accepted.statusCode, accepted.body).toBe(200);
    const converted = await h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${quote.id}/convert-to-order`,
      cookies: buyer, headers, payload: {} });
    expect(converted.statusCode, converted.body).toBe(200);
    const lines = await sql('select currency from cart_items where cart_id = ?', [converted.json().data.cartId]);
    expect(lines.map((line: { currency: string }) => line.currency)).toEqual(['EUR']);
    const eur = await createMethod('quote-eur', 'EUR');
    const pln = await createMethod('quote-pln', 'PLN');
    const free = await createMethod('quote-free', null);
    const restricted = await createMethod('quote-other-channel-pln', 'PLN');
    const unregistered = await createMethod('quote-unregistered-pln', 'PLN', 'unregistered-surcharge-probe');
    const excluded = await createMethod('quote-not-allowed-pln', 'PLN');
    await sql('insert into sales_channel_payment_methods (sales_channel_id, payment_method_id) values (?, ?)', [channelProbe.id, restricted]);
    await sql("update sales_channels set default_currency = 'PLN' where id = ?", [probe.id]);
    await h.salesChannels.cache.invalidate(probe.code);
    const ids = await catalogue(probe.code);
    expect(ids).not.toContain(eur);
    expect(ids).toContain(free);
    expect(ids).toContain(pln);
    await allowPayments(TEST_ORGANIZATION_ID, [pln, free, restricted, unregistered]);
    try {
      const preferences = await catalogue(probe.code, undefined, 'preferences');
      expect(preferences).toContain(pln);
      expect(preferences).toContain(free);
      expect(preferences).not.toContain(restricted);
      expect(preferences).not.toContain(unregistered);
      expect(preferences).not.toContain(excluded);
    } finally {
      await allowPayments(TEST_ORGANIZATION_ID, []);
    }
  });
});

// Placement and credit-reservation obligations are executable in
// orders/payment-surcharge-currency.test.ts; fresh-ORM and SQL NULL assertions
// are in contract/payment_methods/admin-routes.test.ts.
