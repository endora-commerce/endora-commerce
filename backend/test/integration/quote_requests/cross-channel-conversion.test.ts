import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { SalesChannel } from '@endora-commerce/platform/kernel';
import { Cart, CartItem } from '../../helpers/package-entities.js';
import { seedProbeChannelAssortment, type ChannelAssortment } from '../../helpers/channel-assortment-fixture.js';
import { acceptedQuoteRequest } from '../../helpers/quote-conversion.js';
import { TEST_CUSTOMER_ID } from '../../helpers/test-actors.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';

const BUYER = { b2b_session: 'stub-customer-session' };
const ADMIN = { b2b_session: 'stub-admin-session' };
const EUR_STOREFRONT = 'https://eur-storefront.example.test';

interface Converted {
  cartId: string;
  checkoutUrl: string;
}

/**
 * `specs/199-quote-request-parties/` T037 (FR-024, research R-09, contracts/admin-api.md §7,
 * US2-5, US2-7) — a quote converts on the channel it was raised on, not on the channel the buyer
 * happens to be browsing:
 *
 * - an approved EUR quote converted from the PLN storefront seeds the buyer's EUR-channel basket
 *   at the agreed EUR prices, and `checkoutUrl` is the EUR storefront's absolute checkout;
 * - with no storefront address for that channel: `409 RFQ_CHANNEL_MISMATCH`, nothing written.
 *   Decision D1 (checkpoint A): the address is the channel's own `sales_channels.storefront_url`
 *   only — `STOREFRONT_BASE_URL` does not count — and one the backend cannot vouch for (not
 *   `https:`/`http:`, userinfo, a path) counts as none;
 * - converted on its own channel: the relative checkout, as before;
 * - a legacy quote recorded on no channel keeps today's behaviour: the request's channel.
 *
 * The probe channel's only currency is EUR, and the default channel's is PLN.
 */
describe('quote conversion across sales channels (199 T037)', () => {
  let h: BackendServerHandle;
  let probe: ChannelAssortment;
  let defaultChannelId = '';

  /** Raised on the EUR probe channel, priced and accepted: `Approved`. */
  async function approvedEurQuote(agreedUnitPrice: number): Promise<string> {
    const created = await h.app.inject({
      method: 'POST',
      url: '/api/v1/quote-requests',
      cookies: BUYER,
      headers: { 'x-sales-channel': probe.code },
      payload: { items: [{ productId: probe.soldHereId, quantity: 3, desiredUnitPrice: 10 }] },
    });
    expect(created.statusCode, created.body).toBe(201);
    const rfq = (created.json() as { data: { id: string; version: number } }).data;
    const priced = await h.app.inject({
      method: 'PATCH',
      url: `/api/v1/admin/quote-requests/${rfq.id}`,
      cookies: ADMIN,
      headers: { 'if-match': `"${rfq.version}"` },
      payload: { items: [{ productId: probe.soldHereId, quantity: 3, agreedUnitPrice }] },
    });
    expect(priced.statusCode, priced.body).toBe(200);
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${rfq.id}`, cookies: BUYER });
    const { currentRevisionNumber } = (detail.json() as { data: { currentRevisionNumber: number } }).data;
    const accepted = await h.app.inject({
      method: 'POST',
      url: `/api/v1/quote-requests/${rfq.id}/accept-revision`,
      cookies: BUYER,
      payload: { expectedRevisionNumber: currentRevisionNumber },
    });
    expect(accepted.statusCode, accepted.body).toBe(200);
    return rfq.id;
  }

  const convert = (id: string, headers: Record<string, string> = {}) =>
    h.app.inject({ method: 'POST', url: `/api/v1/quote-requests/${id}/convert-to-order`, cookies: BUYER, headers, payload: {} });

  /** The probe channel's own `sales_channels.storefront_url` (D1: the only address that counts). */
  async function probeStorefront(value: string | null): Promise<void> {
    if (value === null) {
      await h.app.inject({ method: 'DELETE', url: `/api/v1/admin/settings/sales_channels.storefront_url/values?salesChannelCodes=${probe.code}`, cookies: ADMIN });
      return;
    }
    const res = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/sales_channels.storefront_url/value',
      cookies: ADMIN,
      payload: { scope: 'subset', salesChannelCodes: [probe.code], value },
    });
    expect(res.statusCode, res.body).toBe(200);
  }

  const probeBaskets = () => h.em().fork().find(Cart, { customerAccountId: TEST_CUSTOMER_ID, salesChannelId: probe.id });

  beforeAll(async () => {
    h = await setupBackendServer();
    probe = await seedProbeChannelAssortment(h.em(), 'xconv', { currency: 'EUR' });
    defaultChannelId = (await h.em().findOneOrFail(SalesChannel, { systemDefault: true })).id;
  }, 60_000);

  afterEach(async () => {
    vi.unstubAllEnvs();
    await probeStorefront(null);
  });

  afterAll(async () => {
    // `quote_requests_sales_channel_fk` is `on delete restrict` — release the probe channel.
    await h
      .em()
      .getConnection()
      .execute('update "quote_requests" set "sales_channel_id" = null where "sales_channel_id" = ?', [probe.id]);
    await teardownBackendServer(h);
  });

  it('with no storefront address for the quote channel: 409 RFQ_CHANNEL_MISMATCH, nothing written (US2-7)', async () => {
    const id = await approvedEurQuote(9);
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    const before = (await probeBaskets()).length;
    const res = await convert(id);
    expect(res.statusCode, res.body).toBe(409);
    const error = (res.json() as { error: { code: string; details?: Record<string, unknown> } }).error;
    expect(error.code).toBe('RFQ_CHANNEL_MISMATCH');
    expect(error.details).toEqual({ salesChannelId: probe.id, salesChannelName: `Assortment probe ${probe.code}` });
    expect((await probeBaskets()).length).toBe(before);
    // FR-024 — the buyer's quote detail names the same store, so the page the refusal lands on can
    // say it without the name travelling in the URL; the channel id stays admin-only.
    const detail = await h.app.inject({ method: 'GET', url: `/api/v1/quote-requests/${id}`, cookies: BUYER });
    const data = (detail.json() as { data: Record<string, unknown> }).data;
    expect(data['salesChannelName']).toBe(`Assortment probe ${probe.code}`);
    expect(data).not.toHaveProperty('salesChannelId');
  });

  it('the platform-wide STOREFRONT_BASE_URL is not the quote channel\'s address: 409 (D1)', async () => {
    const id = await approvedEurQuote(9);
    vi.stubEnv('STOREFRONT_BASE_URL', 'https://platform.example.test');
    const before = (await probeBaskets()).length;
    const res = await convert(id);
    expect(res.statusCode, res.body).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('RFQ_CHANNEL_MISMATCH');
    expect((await probeBaskets()).length).toBe(before);
  });

  it.each(['javascript:alert(1)', '//evil.example', 'https://u@evil.example', 'https://eur-storefront.example.test/shop'])(
    'a channel address the backend cannot vouch for (%s) counts as none: 409 (D1)',
    async (value) => {
      const id = await approvedEurQuote(9);
      vi.stubEnv('STOREFRONT_BASE_URL', '');
      await probeStorefront(value);
      const before = (await probeBaskets()).length;
      const res = await convert(id);
      expect(res.statusCode, res.body).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('RFQ_CHANNEL_MISMATCH');
      expect((await probeBaskets()).length).toBe(before);
    },
  );

  it('an EUR quote converted from the PLN storefront fills the EUR basket and links its checkout (US2-5)', async () => {
    const id = await approvedEurQuote(9.5);
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    await probeStorefront(`${EUR_STOREFRONT}/`);
    const res = await convert(id);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: Converted }).data;
    const cart = await h.em().fork().findOneOrFail(Cart, { id: data.cartId });
    expect(cart.salesChannelId).toBe(probe.id);
    const items = await h.em().fork().find(CartItem, { cartId: data.cartId });
    expect(items.map((i) => ({ currency: i.currency, unitPrice: Number(i.unitPrice) }))).toEqual([{ currency: 'EUR', unitPrice: 9.5 }]);
    expect(data.checkoutUrl).toBe(`${EUR_STOREFRONT}/checkout?cartId=${data.cartId}&fromRfq=${id}`);
  });

  it('converted on its own channel: the relative checkout, as before', async () => {
    const id = await approvedEurQuote(8);
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    const res = await convert(id, { 'x-sales-channel': probe.code });
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: Converted }).data;
    expect((await h.em().fork().findOneOrFail(Cart, { id: data.cartId })).salesChannelId).toBe(probe.id);
    expect(data.checkoutUrl).toBe(`/checkout?cartId=${data.cartId}&fromRfq=${id}`);
  });

  it('a legacy quote recorded on no channel converts on the request channel', async () => {
    const rfq = await acceptedQuoteRequest(h);
    await h.em().getConnection().execute('update "quote_requests" set "sales_channel_id" = null where "id" = ?', [rfq.id]);
    vi.stubEnv('STOREFRONT_BASE_URL', '');
    const res = await convert(rfq.id);
    expect(res.statusCode, res.body).toBe(200);
    const data = (res.json() as { data: Converted }).data;
    expect((await h.em().fork().findOneOrFail(Cart, { id: data.cartId })).salesChannelId).toBe(defaultChannelId);
    expect(data.checkoutUrl).toBe(`/checkout?cartId=${data.cartId}&fromRfq=${rfq.id}`);
  });
});
