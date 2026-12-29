import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Organization, Tax } from '../../helpers/package-entities.js';
import { setupBackendServer, teardownBackendServer, type BackendServerHandle } from '../../helpers/test-server.js';
import {
  SEED_ADDRESS_BILLING_ID,
  SEED_ADDRESS_DELIVERY_ID,
  SEED_DELIVERY_METHOD_ID,
  SEED_PAYMENT_METHOD_ID,
  topUpStock,
} from '../../helpers/seed-commerce.js';
import { SEED_PRODUCT_101_ID } from '../../helpers/seed-catalog.js';
import { TEST_CUSTOMER_ID, TEST_ORGANIZATION_ID } from '../../helpers/test-actors.js';
import { acceptedQuoteRequest, convertQuoteRequestToCart } from '../../helpers/quote-conversion.js';
import { withModuleOff } from '../../helpers/off-state.js';
import { ADMIN, makeAddress, makeOrganization } from './fixtures.js';

/**
 * Issue #3309, step 2 — an open quote shows the VAT the order placed from it will charge: that of the
 * payer it shows, at the country of the address it prints for them. While the payer is not shown, the
 * VAT is the buyer's, so that nobody learns from a rate who pays.
 */
const BUYER = TEST_ORGANIZATION_ID;
const CUSTOMER = { b2b_session: 'stub-customer-session' };
const stamp = randomUUID().slice(0, 8);
const RATES = { PL: 0.23, DE: 0.19 } as const;

interface Rates { id: string; taxRate: number; taxRateStatus: string }

describe("an open quote shows its payer's VAT (issue #3309)", () => {
  let h: BackendServerHandle;
  const payers = { polish: '', german: '', exempt: '', oneAddress: '' };
  const billing: Record<string, string> = {};
  const sql = <T = Record<string, unknown>>(statement: string, params: unknown[] = []) =>
    h.em().getConnection().execute(statement, params) as Promise<T[]>;

  async function read<T>(url: string, cookies: Record<string, string>): Promise<T> {
    const res = await h.app.inject({ method: 'GET', url, cookies });
    expect(res.statusCode, res.body).toBe(200);
    return (res.json() as { data: T }).data;
  }

  /** The rate of the quote on the buyer's and the administrator's detail and list. */
  async function ratesOf(id: string): Promise<{ customer: number[]; admin: number[] }> {
    const both = async (cookies: Record<string, string>, base: string, query: string) => {
      const detail = await read<Rates>(`${base}/${id}`, cookies);
      const row = (await read<Rates[]>(`${base}${query}`, cookies)).find((candidate) => candidate.id === id)!;
      expect([detail.taxRateStatus, row.taxRateStatus]).toEqual(['single', 'single']);
      return [detail.taxRate, row.taxRate];
    };
    return {
      customer: await both(CUSTOMER, '/api/v1/quote-requests', ''),
      admin: await both(ADMIN, '/api/v1/admin/quote-requests', '?scope=all&pageSize=100'),
    };
  }
  const everywhere = (rate: number) => ({ customer: [rate, rate], admin: [rate, rate] });

  beforeAll(async () => {
    h = await setupBackendServer();
    await topUpStock(h.em(), [SEED_PRODUCT_101_ID]);
    const em = h.em();
    for (const [country, rate] of Object.entries(RATES)) {
      em.create(Tax, { code: `quote-payer-${country}-${stamp}`, name: country, rate: rate.toFixed(4), country, isDefault: country === 'PL' });
    }
    await em.flush();
    const setting = await h.app.inject({
      method: 'PUT',
      url: '/api/v1/admin/settings/related_payers.enabled/value',
      cookies: ADMIN,
      payload: { scope: 'all', value: true },
    });
    expect(setting.statusCode, setting.body).toBe(200);
    for (const key of ['polish', 'german', 'exempt', 'oneAddress'] as const) {
      const id = await makeOrganization(h.em(), `Quote VAT ${key}`);
      payers[key] = id;
      billing[id] = await makeAddress(h.em(), id, 'billing');
      await sql(`update "addresses" set "is_default" = true, "country" = ? where "id" = ?`, [key === 'german' ? 'DE' : 'PL', billing[id]]);
      if (key === 'exempt') await h.em().nativeUpdate(Organization, { id }, { vatStatus: 'vat_exempt' });
      // The link allows one address, in another country than the payer's default one.
      if (key === 'oneAddress') {
        billing[id] = await makeAddress(h.em(), id, 'billing');
        await sql(`update "addresses" set "country" = 'DE' where "id" = ?`, [billing[id]]);
      }
      const link = await h.app.inject({
        method: 'POST',
        url: `/api/v1/admin/organizations/${BUYER}/related-payers`,
        cookies: ADMIN,
        payload: { payerOrganizationId: id, ...(key === 'oneAddress' ? { addressScope: { kind: 'one', billingAddressId: billing[id] } } : {}) },
      });
      expect(link.statusCode, link.body).toBe(201);
    }
  }, 180_000);

  beforeEach(async () => {
    await sql(`update "carts" set "status" = 'completed' where "customer_account_id" = ? and "status" = 'active'`, [TEST_CUSTOMER_ID]);
  });

  afterAll(async () => {
    await sql(`delete from "taxes" where "code" like ?`, [`quote-payer-%-${stamp}`]);
    await teardownBackendServer(h);
  });

  it.each([
    ['the buyer', null, RATES.PL],
    ['a payer of the same VAT', 'polish', RATES.PL],
    ['a payer in another country', 'german', RATES.DE],
    ['a payer exempt from VAT', 'exempt', 0],
    ['a payer whose link allows one address, in another country', 'oneAddress', RATES.DE],
  ] as const)('paid by %s: the quote shows the gross the order charges', async (_who, key, rate) => {
    const payer = key === null ? BUYER : payers[key];
    const quote = await acceptedQuoteRequest(h, { quantity: 4, payerOrganizationId: payer });
    expect(await ratesOf(quote.id)).toEqual(everywhere(rate));

    await convertQuoteRequestToCart(h, quote.id);
    const placed = await h.app.inject({
      method: 'POST',
      url: '/api/v1/orders',
      cookies: CUSTOMER,
      payload: {
        deliveryAddressId: SEED_ADDRESS_DELIVERY_ID,
        deliveryMethodId: SEED_DELIVERY_METHOD_ID,
        paymentMethodId: SEED_PAYMENT_METHOD_ID,
        ...(key === null ? { billingAddressId: SEED_ADDRESS_BILLING_ID } : { billingAddressId: billing[payer], payerOrganizationId: payer }),
      },
    });
    expect(placed.statusCode, placed.body).toBe(201);
    const order = (placed.json() as { data: { id: string } }).data;
    const [line] = await sql<{ net: string; tax_rate: string }>(
      `select ("unit_price" * "quantity")::text as "net", "tax_rate"::text from "order_items" where "order_id" = ?`,
      [order.id],
    );
    const gross = (net: number, taxRate: number) => Math.round(net * (1 + taxRate) * 100) / 100;
    expect(gross(quote.quantity * quote.agreedUnitPrice, rate)).toBe(gross(Number(line!.net), Number(line!.tax_rate)));
  });

  it("a request nobody has answered shows the buyer's VAT, on the lists too: the payer is not shown yet", async () => {
    const quote = await acceptedQuoteRequest(h, { payerOrganizationId: payers.exempt });
    await sql(`update "quote_requests" set "payer_fixed_at" = null, "status" = 'Pending' where "id" = ?`, [quote.id]);
    const detail = await read<{ parties?: { payer?: unknown } }>(`/api/v1/quote-requests/${quote.id}`, CUSTOMER);
    expect(detail.parties).not.toHaveProperty('payer');
    expect(await ratesOf(quote.id)).toEqual(everywhere(RATES.PL));
  });

  it("keeps the payer's VAT while the quote prints the payer, though it can no longer pay", async () => {
    const quote = await acceptedQuoteRequest(h, { payerOrganizationId: payers.german });
    await withModuleOff('related_payers', 'deactivated', async () => {
      expect(await ratesOf(quote.id)).toEqual(everywhere(RATES.DE));
    });
  });

  it("shows the buyer's VAT where the quote names nobody", async () => {
    const quote = await acceptedQuoteRequest(h, { payerOrganizationId: payers.german });
    await sql(`update "quote_requests" set "payer_organization_id" = null where "id" = ?`, [quote.id]);
    expect(await ratesOf(quote.id)).toEqual(everywhere(RATES.PL));
  });
});
